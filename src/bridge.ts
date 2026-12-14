/**
 * Host-side health bridge.
 *
 * The page cannot call the worker itself: the desktop renderer's origin is
 * `dsh-app://app`, and claude-mem answers non-loopback origins with 403. This
 * route runs in the plugin's host process, asks the worker, and hands the page a
 * same-origin answer.
 *
 * The target is caller-supplied because the page tests its unsaved draft, so the
 * route only ever reaches loopback: an arbitrary URL here would be an SSRF hole
 * into anything the host can reach.
 * @module dsh-claude-mem/bridge
 */

import type { Context } from '@deepseek-ai/cordis'
import { HEALTH_BRIDGE_PATH, healthUrl, parseHealth, type McpClientReading } from './probe.js'
import { buildOverview, OVERVIEW_BRIDGE_PATH, type Overview } from './overview.js'
import { mcpClientReading } from './mcp-presence.js'

/** Probe deadline; longer than a healthy round trip, short enough to feel live. */
const PROBE_TIMEOUT_MS = 4_000

/** Minimal shape of the host HTTP response the route writes to. */
interface BridgeResponse {
  writeHead(status: number, headers: Record<string, string>): void
  end(body?: string): void
}

/** Minimal shape of the host HTTP request the route reads. */
interface BridgeRequest {
  url?: string
  headers?: Record<string, string | string[] | undefined>
}

/** Minimal shape of the host connection service that admits HTTP requests. */
interface ConnectionAdmission {
  admit?(request: unknown): unknown
  requestRejection?(request: unknown): unknown
}

/** Read one request header by its lowercased name. */
function headerValue(headers: BridgeRequest['headers'], name: string): string | undefined {
  const raw = headers?.[name]
  const value = Array.isArray(raw) ? raw[0] : raw
  return typeof value === 'string' ? value : undefined
}

/**
 * The host's browser-trust fence, applied locally.
 *
 * The connection service checks the same facts before dispatching a route: the
 * Host must name this loopback listener, a cross-site marker is refused, and an
 * Origin that is present must be the listener's own authority. DSH 0.3 changed
 * the admission answer for page requests (the desktop renderer is not handed a
 * peer for a plain HTTP fetch), so this local copy keeps the guard meaningful
 * when the service cannot judge the request, instead of failing the panel shut.
 * @param request - the inbound HTTP request, as the server received it.
 * @returns true when the request satisfies the loopback fence.
 */
export function trustedLoopbackRequest(request: unknown): boolean {
  if (request === null || typeof request !== 'object') return false
  const headers = (request as BridgeRequest).headers
  const host = headerValue(headers, 'host')
  if (host === undefined) return false
  let hostUrl: URL
  try {
    hostUrl = new URL('http://' + host)
  } catch {
    return false
  }
  const name = hostUrl.hostname
  const loopback = name === '127.0.0.1' || name === 'localhost' || name === '[::1]' || name === '::1'
  if (!loopback) return false
  if (headerValue(headers, 'sec-fetch-site') === 'cross-site') return false
  const origin = headerValue(headers, 'origin')
  if (origin === undefined) return true
  try {
    const originUrl = new URL(origin)
    if (originUrl.protocol !== 'http:' && originUrl.protocol !== 'https:') return false
    return originUrl.host === hostUrl.host
  } catch {
    return false
  }
}

/**
 * Ask the host connection service whether this request may reach the bridge.
 *
 * This mirrors the admission check the sibling host-bridge plugins use: `admit()`
 * where the host exposes it, `requestRejection()` otherwise. An explicit rejection
 * is honoured; a service that throws or answers with a shape this plugin does not
 * recognise falls back to the local loopback fence, because the host runs the same
 * fence before the route is dispatched.
 * @param request - the inbound HTTP request, as the server received it.
 * @param connection - the host connection service, when one is reachable.
 * @returns the status to reject with, or undefined to let the request through.
 */
export function admissionRejection(request: unknown, connection: unknown): number | undefined {
  const local = trustedLoopbackRequest(request) ? undefined : 403
  if (connection === null || typeof connection !== 'object') return local
  const admission = connection as ConnectionAdmission
  if (typeof admission.admit === 'function') {
    try {
      const answer = admission.admit(request)
      if (answer !== null && typeof answer === 'object') {
        if ('rejection' in answer) {
          const rejection = (answer as { rejection?: unknown }).rejection
          if (typeof rejection === 'number') return rejection
        } else if ('peer' in answer) {
          return undefined
        }
      }
    } catch {
      /* the checker could not judge this request; the local fence stands in */
    }
    return local
  }
  if (typeof admission.requestRejection !== 'function') return local
  try {
    const rejection = admission.requestRejection(request)
    if (typeof rejection === 'number') return rejection
  } catch {
    /* fall through to the local fence */
  }
  return local
}

/** A route as `webServer.register` accepts it. */
export interface WebRoute {
  kind: 'exact'
  path: string
  /**
   * The host's authorization policy for the route. DSH 0.2 had no policy
   * field and served every registered route; 0.3 defaults an absent policy to
   * `'required'`, which leaves a page request with no peer to admit and answers
   * 503 before the handler runs. These bridges are already fenced by the host's
   * loopback Host/Origin check and by our own admission guard, so they declare
   * `'anonymous'` to keep the behaviour the plugin shipped with.
   */
  auth?: 'required' | 'anonymous' | 'deny'
  handler: (req: BridgeRequest, res: BridgeResponse) => Promise<void>
}

/** What the page receives: the worker's answer, or why there is none. */
type ProbeOutcome =
  | { ok: true; body: unknown; mcpClient: McpClientReading }
  | { ok: false; code: 'http'; status: number }
  | { ok: false; code: 'unreachable'; message: string }

/**
 * Accept only the loopback worker addresses this plugin can legitimately own.
 * @param raw - the caller's `baseUrl` parameter.
 * @returns the normalized origin, or `undefined` when it is not loopback HTTP.
 */
export function allowedProbeOrigin(raw: string | null | undefined): string | undefined {
  if (typeof raw !== 'string' || raw.trim().length === 0) return undefined
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    return undefined
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
  const host = url.hostname
  const loopback = host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host === '::1'
  return loopback ? url.origin : undefined
}

function writeJson(res: BridgeResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'referrer-policy': 'no-referrer' })
  res.end(JSON.stringify(body))
}

async function probe(origin: string): Promise<ProbeOutcome> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS)
  try {
    const response = await fetch(healthUrl(origin), { signal: controller.signal, headers: { accept: 'application/json' } })
    if (!response.ok) return { ok: false, code: 'http', status: response.status }
    const body: unknown = await response.json()
    return { ok: true, body, mcpClient: await mcpClientReading(origin, parseHealth(body), { signal: controller.signal }) }
  } catch (error: unknown) {
    return { ok: false, code: 'unreachable', message: error instanceof Error ? error.message : String(error) }
  } finally {
    clearTimeout(timer)
  }
}

/** How long one aggregated overview is reused before the next request refetches it. */
const OVERVIEW_CACHE_MS = 45_000

/** Last overview, keyed by the worker URL it was built against. */
let overviewCache: { at: number; baseUrl: string; value: Overview } | undefined

/**
 * Register the overview bridge: one same-origin payload for the panel's data pages.
 *
 * The cache exists so a panel that remounts (tab switch, page reload) does not
 * re-run ten worker calls; it is keyed by base URL so a settings change cannot
 * serve numbers from the previous worker.
 * @param ctx - the plugin's host context.
 * @param baseUrl - resolves the worker URL at request time.
 */
export function registerHealthBridge(ctx: Context): void {
  ctx.inject(['webServer'], (sctx: Context) => {
    sctx.effect(() => {
      const route: WebRoute = {
        kind: 'exact',
        path: HEALTH_BRIDGE_PATH,
        auth: 'anonymous',
        handler: async (req, res) => {
          const target = new URL(req.url ?? '', 'http://placeholder')
          const origin = allowedProbeOrigin(target.searchParams.get('baseUrl'))
          if (origin === undefined) {
            writeJson(res, 400, { ok: false, code: 'bad-request' })
            return
          }
          writeJson(res, 200, await probe(origin))
        },
      }
      const server = (sctx as unknown as { get(name: string): { register(route: WebRoute): () => void } }).get('webServer')
      return server.register(route)
    })
  })
}

/**
 * Register the overview route once the host webserver is available.
 * @param ctx - the plugin's host context.
 * @param baseUrl - resolves the worker URL at request time.
 */
export function registerOverviewBridge(ctx: Context, baseUrl: () => string): void {
  ctx.inject(['webServer'], (sctx: Context) => {
    // Admission lives on the connection service: it applies the Host/Origin fence
    // and the browser's authenticated peer. A host without that service keeps the
    // route open rather than losing the panel.
    let connectionContext: Context = sctx
    ctx.inject(['connection'], (actx: Context) => {
      connectionContext = actx
      actx.effect(() => () => {
        if (connectionContext === actx) connectionContext = sctx
      }, 'dsh-claude-mem: overview admission context')
    })
    const connection = (): unknown => {
      try {
        return (connectionContext as unknown as { get(name: string): unknown }).get('connection')
      } catch {
        return undefined
      }
    }
    sctx.effect(() => {
      const route: WebRoute = {
        kind: 'exact',
        path: OVERVIEW_BRIDGE_PATH,
        auth: 'anonymous',
        handler: async (req, res) => {
          const rejection = admissionRejection(req, connection())
          if (rejection !== undefined) {
            writeJson(res, rejection, { ok: false, code: rejection === 503 ? 'admission-unavailable' : 'unauthorized' })
            return
          }
          const target = baseUrl()
          const now = Date.now()
          if (overviewCache !== undefined && overviewCache.baseUrl === target && now - overviewCache.at < OVERVIEW_CACHE_MS) {
            writeJson(res, 200, overviewCache.value)
            return
          }
          try {
            const value = await buildOverview({ baseUrl: target, now })
            overviewCache = { at: now, baseUrl: target, value }
            writeJson(res, 200, value)
          } catch {
            writeJson(res, 500, { ok: false })
          }
        },
      }
      const server = (sctx as unknown as { get(name: string): { register(route: WebRoute): () => void } }).get('webServer')
      return server.register(route)
    })
  })
}
