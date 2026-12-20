/**
 * Host routes for the My Rules tab.
 *
 * The page cannot reach the worker (its origin is refused) and cannot read the
 * generated file (it runs in the renderer), so the host process owns both: one
 * read of the worker's snapshot, one read of `MY-RULES.md`, one workspace list,
 * one write that forwards a rule change to the worker, and one write that merges
 * several rules at once — the only change the worker cannot make one rule at a
 * time.
 *
 * The write happens on this loopback route, and the worker itself re-checks that
 * a change comes from the local viewer, so the bridge adds no privilege of its
 * own — it only bridges the renderer's origin.
 * @module dsh-claude-mem/rules-bridge
 */

import { readFile, stat } from 'node:fs/promises'
import type { Context } from '@deepseek-ai/cordis'
import { admissionRejection, type WebRoute } from './bridge.js'
import { myRulesPath } from './rules.js'
import {
  applyMerge,
  mergeRequestOf,
  readRuleRows,
  RuleTooLongError,
  withLocalMergeVersions,
  type MergeConflict,
  type MergeOutcome,
  type MergeRequest,
} from './rules-merge.js'
import { parseRulesSnapshot, type RulesSnapshot } from './rules-view.js'

/** One same-origin endpoint: read the rules snapshot. */
export const RULES_BRIDGE_PATH = '/api/dsh-claude-mem/rules'

/** One same-origin endpoint: read the generated MY-RULES.md. */
export const RULES_FILE_BRIDGE_PATH = '/api/dsh-claude-mem/rules-file'

/** One same-origin endpoint: the workspaces a rule can be scoped to. */
export const WORKSPACES_BRIDGE_PATH = '/api/dsh-claude-mem/workspaces'

/** The actions claude-mem's /api/work-view/rules accepts. */
export const RULE_ACTIONS = ['approve', 'edit', 'turn-off', 'turn-on', 'dismiss', 'add', 'replace', 'restore-suggestion', 'merge'] as const

/** One accepted rule action. */
export type RuleAction = (typeof RULE_ACTIONS)[number]

/** The body of one rule change. */
export interface RuleChange {
  readonly action: RuleAction
  readonly ruleId?: string
  readonly rule?: { scopeTier: 'everywhere' | 'project' | 'situation'; scopeName: string; when: string; then: string }
  readonly sourceRuleIds?: readonly string[]
  readonly sourceVersions?: readonly string[]
  readonly intoRuleId?: string
}

/** How long one worker read may take before the route answers unavailable. */
const RULES_TIMEOUT_MS = 10_000

/** Longest requirement the worker accepts; it re-checks the same bound when it saves. */
const THEN_LIMIT = 600

/** Longest project or situation name the worker accepts. */
const SCOPE_NAME_LIMIT = 80

/** Fewest and most rules one merge may absorb. */
const MERGE_SOURCE_MIN = 2
const MERGE_SOURCE_MAX = 20

/** Longest rule id the worker accepts. */
const RULE_ID_LIMIT = 80

/** Length of one rule's merge version digest. */
const MERGE_VERSION_LENGTH = 64

type WireRequest = Parameters<WebRoute['handler']>[0]
type WireResponse = Parameters<WebRoute['handler']>[1]

/** The host's request carries a method even though the shared route type omits it. */
function methodOf(req: WireRequest): string {
  return (req as WireRequest & { method?: string }).method ?? 'GET'
}

function endpoint(baseUrl: string, path: string): string {
  return baseUrl.replace(/\/+$/, '') + path
}

function writeJson(res: WireResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'referrer-policy': 'no-referrer' })
  res.end(JSON.stringify(body))
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

/**
 * Validate one rule change before it is forwarded.
 *
 * The worker validates again with its own schema; this copy exists so a
 * malformed request fails here, where the route can answer 400 with a field
 * name, instead of surfacing as an opaque worker rejection.
 * @param raw - the parsed request body.
 * @returns the normalized change, or undefined when it is not one.
 */
export function ruleChangeOf(raw: unknown): RuleChange | undefined {
  const item = record(raw)
  if (item === undefined) return undefined
  const action = text(item.action)
  if (action === undefined || !(RULE_ACTIONS as readonly string[]).includes(action)) return undefined
  const isMerge = action === 'merge'
  const ruleId = text(item.ruleId)
  if (ruleId !== undefined && (ruleId.length === 0 || ruleId.length > RULE_ID_LIMIT)) return undefined
  const rule = record(item.rule)
  if (isMerge && rule === undefined) return undefined
  let parsedRule: RuleChange['rule']
  if (rule !== undefined) {
    if (isMerge && Object.keys(rule).some(key => !['scopeTier', 'scopeName', 'when', 'then'].includes(key))) return undefined
    const scopeTier = text(rule.scopeTier)
    if (scopeTier !== 'everywhere' && scopeTier !== 'project' && scopeTier !== 'situation') return undefined
    const when = text(rule.when)
    const then = text(rule.then)
    if (when === undefined || then === undefined || then.trim().length === 0) return undefined
    if (when.length > 300 || then.length > THEN_LIMIT) return undefined
    const scopeName = text(rule.scopeName) ?? ''
    if (scopeName.length > SCOPE_NAME_LIMIT) return undefined
    parsedRule = { scopeTier, scopeName, when, then }
  }
  if (!isMerge) {
    if (parsedRule === undefined) {
      return ruleId === undefined ? { action: action as RuleAction } : { action: action as RuleAction, ruleId }
    }
    return {
      action: action as RuleAction,
      ...(ruleId === undefined ? {} : { ruleId }),
      rule: parsedRule,
    }
  }
  const allowed = new Set(['action', 'ruleId', 'rule', 'sourceRuleIds', 'sourceVersions', 'intoRuleId'])
  if (Object.keys(item).some(key => !allowed.has(key))) return undefined
  const ids = item.sourceRuleIds
  if (!Array.isArray(ids) || ids.length < MERGE_SOURCE_MIN || ids.length > MERGE_SOURCE_MAX) return undefined
  if (ids.some(id => typeof id !== 'string' || id.length === 0 || id.length > RULE_ID_LIMIT)) return undefined
  const sourceRuleIds = [...new Set(ids as string[])]
  if (sourceRuleIds.length !== ids.length) return undefined
  const versionItems = item.sourceVersions
  if (!Array.isArray(versionItems) || versionItems.length < MERGE_SOURCE_MIN || versionItems.length > MERGE_SOURCE_MAX) return undefined
  if (versionItems.some(version => typeof version !== 'string' || version.length !== MERGE_VERSION_LENGTH)) return undefined
  if (versionItems.length !== sourceRuleIds.length) return undefined
  const sourceVersions = versionItems as string[]
  let intoRuleId: string | undefined
  if (item.intoRuleId !== undefined) {
    if (typeof item.intoRuleId !== 'string' || item.intoRuleId.length === 0 || item.intoRuleId.length > RULE_ID_LIMIT) return undefined
    if (!sourceRuleIds.includes(item.intoRuleId)) return undefined
    intoRuleId = item.intoRuleId
  }
  if (parsedRule === undefined) return undefined
  return {
    action: 'merge',
    ...(ruleId === undefined ? {} : { ruleId }),
    rule: parsedRule,
    sourceRuleIds,
    sourceVersions,
    ...(intoRuleId === undefined ? {} : { intoRuleId }),
  }
}

/** Read a request body, capped so a malformed caller cannot exhaust memory. */
export async function readJsonBody(req: WireRequest, limit = 64 * 1024): Promise<unknown> {
  const stream = req as unknown as AsyncIterable<Uint8Array>
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of stream) {
    size += chunk.length
    if (size > limit) return undefined
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks.map(part => Buffer.from(part))).toString('utf8'))
  } catch {
    return undefined
  }
}

/** Ask the worker for its overview, which carries the rules snapshot. */
async function fetchSnapshot(baseUrl: string, signal: AbortSignal): Promise<RulesSnapshot | undefined> {
  const response = await fetch(endpoint(baseUrl, '/api/work-view/overview'), { signal, headers: { accept: 'application/json' } })
  if (!response.ok) return undefined
  return parseRulesSnapshot(await response.json())
}

/** Ask the worker for the workspaces it has recorded. */
async function fetchWorkspaces(baseUrl: string, signal: AbortSignal): Promise<string[] | undefined> {
  const response = await fetch(endpoint(baseUrl, '/api/projects'), { signal, headers: { accept: 'application/json' } })
  if (!response.ok) return undefined
  const projects = record(await response.json())?.projects
  if (!Array.isArray(projects)) return undefined
  return projects.filter((name): name is string => typeof name === 'string')
}

/** The generated file, as the preview dialog shows it. */
interface RulesFileReading {
  readonly ok: true
  readonly path: string
  readonly exists: boolean
  readonly text: string
  readonly bytes: number
  readonly modifiedMs: number
}

async function readRulesFile(): Promise<RulesFileReading> {
  const path = myRulesPath()
  try {
    const [text, info] = await Promise.all([readFile(path, 'utf8'), stat(path)])
    return { ok: true, path, exists: true, text, bytes: info.size, modifiedMs: info.mtimeMs }
  } catch {
    return { ok: true, path, exists: false, text: '', bytes: 0, modifiedMs: 0 }
  }
}

/** What the page receives from one rule change. */
interface RuleChangeOutcome {
  readonly ok: boolean
  readonly status: number
  readonly snapshot?: RulesSnapshot
  readonly savedRuleId?: string
  readonly message?: string
}

async function forwardChange(baseUrl: string, change: RuleChange, signal: AbortSignal): Promise<RuleChangeOutcome> {
  const response = await fetch(endpoint(baseUrl, '/api/work-view/rules'), {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(change),
    signal,
  })
  let body: unknown
  try {
    body = await response.json()
  } catch {
    body = undefined
  }
  if (!response.ok) {
    const message = text(record(body)?.error)
    const snapshot = parseRulesSnapshot(body) ?? parseRulesSnapshot(record(body)?.snapshot)
    return {
      ok: false,
      status: response.status,
      ...(message === undefined ? {} : { message }),
      ...(snapshot === undefined ? {} : { snapshot }),
    }
  }
  const snapshot = parseRulesSnapshot(body)
  const savedRuleId = text(record(body)?.savedRuleId)
  return { ok: true, status: 200, ...(snapshot === undefined ? {} : { snapshot }), ...(savedRuleId === undefined ? {} : { savedRuleId }) }
}

/** One route answer: the status to send and the body that goes with it. */
export interface MergeAnswer {
  readonly status: number
  readonly body: Record<string, unknown>
}

/**
 * Run one merge request and turn its outcome into an answer.
 *
 * The worker never sees this write, so the route reports the same ways a save
 * does: 400 for a body it cannot use, 409 for a rule that moved under the
 * selection, 200 for a merge that landed, and 502 when the database itself is
 * out of reach — an old host without `node:sqlite`, or a lock that outlasted
 * the timeout.
 * @param raw - the parsed request body.
 * @param apply - how to write the merge; injectable so the answer can be tested.
 * @returns the status and body to send.
 */
export async function mergeOutcomeOf(
  raw: unknown,
  apply: (request: MergeRequest) => Promise<MergeOutcome | MergeConflict> = applyMerge,
): Promise<MergeAnswer> {
  const parsed = mergeRequestOf(raw)
  if (!parsed.ok) return { status: 400, body: { ok: false, code: 'invalid', field: parsed.problem } }
  let outcome: MergeOutcome | MergeConflict
  try {
    outcome = await apply(parsed.request)
  } catch (error) {
    if (error instanceof RuleTooLongError) return { status: 400, body: { ok: false, code: 'invalid', field: 'rule' } }
    return { status: 502, body: { ok: false, code: 'unavailable' } }
  }
  if ('ok' in outcome) {
    const messages: Record<MergeConflict['reason'], string> = {
      missing: 'That rule is not in your rules.',
      status: 'Select current rules with the same scope and trigger.',
      scope: 'Select current rules with the same scope and trigger.',
      version: 'The source rules changed. Close this window and select them again.',
      target: 'Target rule must be one of the merged rules.',
    }
    return {
      status: 409,
      body: {
        ok: false,
        code: 'conflict',
        message: messages[outcome.reason],
        reason: outcome.reason,
        ruleId: outcome.ruleId,
      },
    }
  }
  return { status: 200, body: { ok: true, status: 200, savedRuleId: outcome.savedRuleId, approvedCount: outcome.approvedCount } }
}

/** Ask the worker for its snapshot, best effort: the page reloads it either way. */
async function withSnapshotVersions(snapshot: RulesSnapshot | undefined): Promise<RulesSnapshot | undefined> {
  if (snapshot === undefined || snapshot.rules.length === 0) return snapshot
  if (snapshot.rules.some(rule => rule.mergeVersion !== undefined)) return snapshot
  try {
    return withLocalMergeVersions(snapshot, await readRuleRows())
  } catch {
    return snapshot
  }
}

async function snapshotOrUndefined(baseUrl: string, signal?: AbortSignal): Promise<RulesSnapshot | undefined> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 3_000)
  try {
    return await withSnapshotVersions(await fetchSnapshot(baseUrl, signal ?? controller.signal))
  } catch {
    return undefined
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Register the routes the My Rules tab uses.
 * @param ctx - the plugin's host context.
 * @param baseUrl - resolves the worker URL at request time.
 */
export function registerRulesBridge(ctx: Context, baseUrl: () => string): void {
  ctx.inject(['webServer'], (sctx: Context) => {
    sctx.effect(() => {
      const connection = (): unknown => {
        try {
          return (sctx as unknown as { get(name: string): unknown }).get('connection')
        } catch {
          return undefined
        }
      }
      const register = (path: string, handler: WebRoute['handler']): (() => void) => {
        const server = (sctx as unknown as { get(name: string): { register(route: WebRoute): () => void } }).get('webServer')
        return server.register({ kind: 'exact', path, auth: 'anonymous', handler })
      }
      const guard = (req: WireRequest, res: WireResponse): boolean => {
        const rejection = admissionRejection(req, connection())
        if (rejection !== undefined) {
          writeJson(res, rejection, { ok: false, code: 'unauthorized' })
          return false
        }
        return true
      }
      const readWithTimeout = async (res: WireResponse, read: (signal: AbortSignal) => Promise<unknown>): Promise<void> => {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), RULES_TIMEOUT_MS)
        try {
          writeJson(res, 200, await read(controller.signal))
        } catch {
          writeJson(res, 502, { ok: false, code: 'unreachable' })
        } finally {
          clearTimeout(timer)
        }
      }
      const stops = [
        register(RULES_BRIDGE_PATH, async (req, res) => {
          if (!guard(req, res)) return
          if (methodOf(req) === 'GET') {
            await readWithTimeout(res, async signal => {
              const snapshot = await withSnapshotVersions(await fetchSnapshot(baseUrl(), signal))
              if (snapshot === undefined) throw new Error('worker')
              return { ok: true, snapshot }
            })
            return
          }
          if (methodOf(req) !== 'POST') {
            writeJson(res, 405, { ok: false, code: 'method' })
            return
          }
          const change = ruleChangeOf(await readJsonBody(req))
          if (change === undefined) {
            writeJson(res, 400, { ok: false, code: 'invalid' })
            return
          }
          if (change.action !== 'merge') {
            await readWithTimeout(res, async signal => {
              const outcome = await forwardChange(baseUrl(), change, signal)
              if (outcome.snapshot === undefined) return outcome
              const snapshot = await withSnapshotVersions(outcome.snapshot)
              return snapshot === undefined ? outcome : { ...outcome, snapshot }
            })
            return
          }
          const controller = new AbortController()
          const timer = setTimeout(() => controller.abort(), RULES_TIMEOUT_MS)
          try {
            const rawSnapshot = await fetchSnapshot(baseUrl(), controller.signal)
            if (rawSnapshot === undefined) {
              writeJson(res, 502, { ok: false, code: 'unreachable' })
              return
            }
            const official = rawSnapshot.rules.some(rule => rule.mergeVersion !== undefined)
            if (official) {
              const outcome = await forwardChange(baseUrl(), change, controller.signal)
              const snapshot = outcome.snapshot === undefined ? undefined : await withSnapshotVersions(outcome.snapshot)
              writeJson(res, outcome.ok ? 200 : outcome.status, { ...outcome, ...(snapshot === undefined ? {} : { snapshot }) })
              return
            }
            const answer = await mergeOutcomeOf(change)
            if (answer.status === 200 || answer.status === 409) {
              const snapshot = await snapshotOrUndefined(baseUrl(), controller.signal)
              if (snapshot !== undefined) answer.body.snapshot = snapshot
            }
            writeJson(res, answer.status, answer.body)
          } catch {
            writeJson(res, 502, { ok: false, code: 'unreachable' })
          } finally {
            clearTimeout(timer)
          }
        }),
        register(RULES_FILE_BRIDGE_PATH, async (req, res) => {
          if (!guard(req, res)) return
          writeJson(res, 200, await readRulesFile())
        }),
        register(WORKSPACES_BRIDGE_PATH, async (req, res) => {
          if (!guard(req, res)) return
          await readWithTimeout(res, async signal => {
            const projects = await fetchWorkspaces(baseUrl(), signal)
            if (projects === undefined) throw new Error('worker')
            return { ok: true, projects }
          })
        }),
      ]
      return () => {
        for (const stop of stops) {
          try {
            stop()
          } catch {
            /* the shell owns its own disposal */
          }
        }
      }
    })
  })
}
