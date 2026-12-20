import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RULES_BRIDGE_PATH, mergeOutcomeOf, registerRulesBridge, ruleChangeOf } from '../src/rules-bridge.ts'
import { mergeVersionsOf, RuleTooLongError, ruleFields, type MergeRuleInput, type StoredRuleRow } from '../src/rules-merge.ts'

const VERSION_A = 'a'.repeat(64)
const VERSION_B = 'b'.repeat(64)

describe('ruleChangeOf', () => {
  it('accepts a ruleId-only decision', () => {
    expect(ruleChangeOf({ action: 'approve', ruleId: 'pref_1' })).toEqual({ action: 'approve', ruleId: 'pref_1' })
  })

  it('accepts a full rule payload', () => {
    const change = ruleChangeOf({
      action: 'edit',
      ruleId: 'pref_1',
      rule: { scopeTier: 'project', scopeName: 'dsh-claude-mem', when: '', then: '先给方案' },
    })
    expect(change?.rule?.then).toBe('先给方案')
    expect(change?.rule?.scopeTier).toBe('project')
  })

  it('rejects unknown actions and empty rule text', () => {
    expect(ruleChangeOf({ action: 'destroy' })).toBeUndefined()
    expect(ruleChangeOf({ action: 'edit', ruleId: 'x', rule: { scopeTier: 'everywhere', scopeName: '', when: '', then: '   ' } })).toBeUndefined()
  })

  it('rejects unknown scope tiers', () => {
    expect(ruleChangeOf({ action: 'add', rule: { scopeTier: 'galaxy', scopeName: '', when: '', then: 'x' } })).toBeUndefined()
    expect(ruleChangeOf({ action: 'edit', ruleId: 'x', rule: { scopeTier: 'project', scopeName: '  ', when: '', then: 'x' } })).toBeUndefined()
  })

  it('validates file rules like the worker does', () => {
    expect(ruleChangeOf({ action: 'add', rule: { scopeTier: 'everywhere', scopeName: '', when: 'files: src/**', then: 'x' } })).toBeUndefined()
    expect(ruleChangeOf({ action: 'add', rule: { scopeTier: 'project', scopeName: 'repo', when: 'files: ../bad', then: 'x' } })).toBeUndefined()
    expect(ruleChangeOf({ action: 'add', rule: { scopeTier: 'project', scopeName: 'repo', when: 'files: src/**', then: 'x' } })).toBeDefined()
  })

  it('drops fields the worker would reject on ordinary actions', () => {
    const change = ruleChangeOf({ action: 'edit', ruleId: 'x', rule: { scopeTier: 'everywhere', scopeName: '', when: '', then: 'ok', extra: 1 } })
    expect(change?.rule).toEqual({ scopeTier: 'everywhere', scopeName: '', when: '', then: 'ok' })
  })

  it('accepts the official merge fields', () => {
    const change = ruleChangeOf({
      action: 'merge',
      sourceRuleIds: ['pref_a', 'pref_b'],
      sourceVersions: [VERSION_A, VERSION_B],
      intoRuleId: 'pref_a',
      rule: { scopeTier: 'everywhere', scopeName: '', when: '', then: '合并后的规则' },
    })
    expect(change).toEqual({
      action: 'merge',
      sourceRuleIds: ['pref_a', 'pref_b'],
      sourceVersions: [VERSION_A, VERSION_B],
      intoRuleId: 'pref_a',
      rule: { scopeTier: 'everywhere', scopeName: '', when: '', then: '合并后的规则' },
    })
  })

  it('rejects merge bodies missing official fields or carrying quotes', () => {
    const base = {
      action: 'merge',
      sourceRuleIds: ['pref_a', 'pref_b'],
      sourceVersions: [VERSION_A, VERSION_B],
      rule: { scopeTier: 'everywhere', scopeName: '', when: '', then: '合并后的规则' },
    }
    expect(ruleChangeOf({ ...base, quotes: [] })).toBeUndefined()
    expect(ruleChangeOf({ ...base, sourceVersions: undefined })).toBeUndefined()
    expect(ruleChangeOf({ ...base, sourceVersions: ['short', VERSION_B] })).toBeUndefined()
    expect(ruleChangeOf({ ...base, sourceVersions: [VERSION_A] })).toBeUndefined()
    expect(ruleChangeOf({ ...base, sourceRuleIds: ['pref_a', 'pref_a'] })).toBeUndefined()
    expect(ruleChangeOf({ ...base, intoRuleId: 'pref_c' })).toBeUndefined()
    expect(ruleChangeOf({ ...base, rule: { ...base.rule, extra: 1 } })).toBeUndefined()
    expect(ruleChangeOf({ ...base, rule: { ...base.rule, scopeTier: 'project', scopeName: '' } })).toBeUndefined()
    expect(ruleChangeOf({ ...base, rule: { ...base.rule, when: 'files: src/**' } })).toBeUndefined()
    expect(ruleChangeOf({ action: 'merge', sourceRuleIds: ['pref_a', 'pref_b'], sourceVersions: [VERSION_A, VERSION_B] })).toBeUndefined()
  })
})

describe('mergeOutcomeOf', () => {
  const body = {
    action: 'merge',
    sourceRuleIds: ['pref_a', 'pref_b'],
    sourceVersions: [VERSION_A, VERSION_B],
    rule: { scopeTier: 'everywhere', scopeName: '', when: '', then: '合并后的规则' },
  }

  it('answers 400 for a body that is not a merge', async () => {
    expect(await mergeOutcomeOf(null)).toEqual({ status: 400, body: { ok: false, code: 'invalid', field: 'body' } })
    expect((await mergeOutcomeOf({ sourceRuleIds: ['pref_a'] })).body.field).toBe('sources')
    expect((await mergeOutcomeOf({ ...body, sourceVersions: [] })).body.field).toBe('versions')
  })

  it('answers 200 with the rule it saved', async () => {
    const answer = await mergeOutcomeOf(body, async () => ({ savedRuleId: 'own_1', rulesPath: '/tmp/MY-RULES.md', rowIds: [1, 2, 3], approvedCount: 1 }))
    expect(answer.status).toBe(200)
    expect(answer.body).toEqual({ ok: true, status: 200, savedRuleId: 'own_1', approvedCount: 1 })
  })

  it('answers 400 for choices the official merger refuses and 409 for stale versions', async () => {
    const answer = await mergeOutcomeOf(body, async () => ({ ok: false, reason: 'status', ruleId: 'pref_b' }))
    expect(answer).toEqual({
      status: 400,
      body: {
        ok: false,
        code: 'invalid',
        message: 'Select current rules with the same scope and trigger.',
        reason: 'status',
        ruleId: 'pref_b',
      },
    })
    const version = await mergeOutcomeOf(body, async () => ({ ok: false, reason: 'version', ruleId: 'pref_a' }))
    expect(version.status).toBe(409)
    expect(version.body.code).toBe('conflict')
    expect(version.body.message).toBe('The source rules changed. Close this window and select them again.')
  })

  it('answers 400 when the merged text cannot be stored', async () => {
    const answer = await mergeOutcomeOf(body, async () => { throw new RuleTooLongError() })
    expect(answer).toEqual({ status: 400, body: { ok: false, code: 'invalid', field: 'rule' } })
  })

  it('answers 502 when the database is out of reach', async () => {
    const answer = await mergeOutcomeOf(body, async () => { throw new Error('no sqlite') })
    expect(answer).toEqual({ status: 502, body: { ok: false, code: 'unavailable' } })
  })
})

const SCHEMA = `
CREATE TABLE work_state_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project TEXT NOT NULL,
  list_name TEXT NOT NULL,
  fields TEXT NOT NULL,
  created_at TEXT NOT NULL,
  created_at_epoch INTEGER NOT NULL,
  synced_at INTEGER, origin_device_id TEXT, origin_local_id TEXT, sync_rev TEXT NOT NULL DEFAULT '1'
)`

const dirs: string[] = []
const savedDataDir = process.env.CLAUDE_MEM_DATA_DIR

afterEach(async () => {
  vi.unstubAllGlobals()
  if (savedDataDir === undefined) delete process.env.CLAUDE_MEM_DATA_DIR
  else process.env.CLAUDE_MEM_DATA_DIR = savedDataDir
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir !== undefined) await rm(dir, { recursive: true, force: true })
  }
})

function registerForTest(baseUrl = 'http://127.0.0.1:37777'): Map<string, (req: unknown, res: unknown) => Promise<void>> {
  const routes = new Map<string, (req: unknown, res: unknown) => Promise<void>>()
  const ctx = {
    inject(_deps: readonly string[], run: (sctx: unknown) => void) {
      run({
        effect(fn: () => unknown) { fn(); return () => {} },
        get(name: string) {
          if (name === 'webServer') {
            return {
              register(route: { path: string; handler: (req: unknown, res: unknown) => Promise<void> }) {
                routes.set(route.path, route.handler)
                return () => {}
              },
            }
          }
          return undefined
        },
      })
    },
  }
  registerRulesBridge(ctx as never, () => baseUrl)
  return routes
}

function request(method: string, body?: unknown): unknown {
  const payload = body === undefined ? '' : JSON.stringify(body)
  return {
    method,
    headers: { host: '127.0.0.1:4309' },
    async *[Symbol.asyncIterator]() {
      if (payload.length > 0) yield Buffer.from(payload)
    },
  }
}

function response(): { res: unknown; result: { status: number; body: Record<string, unknown> } } {
  const result = { status: 0, body: {} as Record<string, unknown> }
  const res = {
    writeHead(status: number) { result.status = status },
    end(text?: string) { result.body = text === undefined ? {} : JSON.parse(text) as Record<string, unknown> },
  }
  return { res, result }
}

function workerPayload(withVersion: boolean): unknown {
  return {
    model: {
      rules: [
        { id: 'pref_a', then: '先给方案', when: '', scopeId: 'everywhere', status: 'on', setBy: 'approved', source: 'request-progress', timesSeen: 2, latestDaysAgo: 0, latestAt: 'Dec 1', quotes: [], quotesOmitted: 0, ...(withVersion ? { mergeVersion: VERSION_A } : {}) },
        { id: 'pref_b', then: '改之前等审核', when: '', scopeId: 'everywhere', status: 'on', setBy: 'approved', source: 'request-progress', timesSeen: 1, latestDaysAgo: 0, latestAt: 'Dec 1', quotes: [], quotesOmitted: 0, ...(withVersion ? { mergeVersion: VERSION_B } : {}) },
      ],
      ruleScopes: [{ id: 'everywhere', tier: 'everywhere', name: 'Everywhere' }],
    },
  }
}

const mergeBody = {
  action: 'merge',
  sourceRuleIds: ['pref_a', 'pref_b'],
  sourceVersions: [VERSION_A, VERSION_B],
  rule: { scopeTier: 'everywhere', scopeName: '', when: '', then: '合并后的规则' },
}

describe('rules bridge merge routes', () => {
  it('forwards an official merge to the worker without quotes', async () => {
    const calls: Array<{ url: string; body: unknown }> = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) as unknown })
      if (String(url).endsWith('/api/work-view/overview')) {
        return { ok: true, status: 200, json: async () => workerPayload(true) } as Response
      }
      return { ok: true, status: 200, json: async () => ({ ...workerPayload(true) as object, savedRuleId: 'own_1' }) } as Response
    }))
    const routes = registerForTest()
    const { res, result } = response()
    await routes.get(RULES_BRIDGE_PATH)!(request('POST', mergeBody), res)
    expect(result.status).toBe(200)
    expect(result.body.ok).toBe(true)
    expect(result.body.savedRuleId).toBe('own_1')
    expect(calls).toHaveLength(2)
    expect(calls[1]?.url).toContain('/api/work-view/rules')
    expect(calls[1]?.body).toEqual(mergeBody)
    expect(Object.keys(calls[1]?.body as Record<string, unknown>)).not.toContain('quotes')
  })

  it('passes a worker 409 and its snapshot back to the page', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).endsWith('/api/work-view/overview')) {
        return { ok: true, status: 200, json: async () => workerPayload(true) } as Response
      }
      return {
        ok: false,
        status: 409,
        json: async () => ({ error: 'The source rules changed. Close this window and select them again.', snapshot: workerPayload(true) as object }),
      } as Response
    }))
    const routes = registerForTest()
    const { res, result } = response()
    await routes.get(RULES_BRIDGE_PATH)!(request('POST', mergeBody), res)
    expect(result.status).toBe(409)
    expect(result.body.ok).toBe(false)
    expect(result.body.message).toBe('The source rules changed. Close this window and select them again.')
    expect(Array.isArray((result.body.snapshot as { rules?: unknown }).rules)).toBe(true)
  })

  async function oldWorkerFixture(): Promise<{ dir: string; database: string }> {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-rules-bridge-'))
    dirs.push(dir)
    process.env.CLAUDE_MEM_DATA_DIR = dir
    const database = join(dir, 'claude-mem.db')
    const { DatabaseSync } = await import('node:sqlite')
    const db = new DatabaseSync(database)
    db.exec(SCHEMA)
    const insert = db.prepare('INSERT INTO work_state_entries (project, list_name, fields, created_at, created_at_epoch) VALUES (?, ?, ?, ?, ?)')
    for (const [index, seeded] of [
      { ruleId: 'pref_a', then: '先给方案', timesSeen: 2 },
      { ruleId: 'pref_b', then: '改之前等审核', timesSeen: 1 },
    ].entries()) {
      const input: MergeRuleInput = {
        ...seeded, scopeTier: 'everywhere', scopeName: '', when: '', setBy: 'approved', status: 'on',
        source: 'request-progress', latestAt: '2026-12-01T00:00:00.000Z', quotes: [],
      }
      insert.run('p', 'my-rules', JSON.stringify(ruleFields(input)), '2026-12-01T00:00:00.000Z', index + 1)
    }
    db.close()
    return { dir, database }
  }

  async function fixtureRows(database: string): Promise<StoredRuleRow[]> {
    const { DatabaseSync } = await import('node:sqlite')
    const db = new DatabaseSync(database, { readOnly: true })
    const rows = db.prepare('SELECT id, fields FROM work_state_entries ORDER BY id').all() as unknown as StoredRuleRow[]
    db.close()
    return rows
  }

  it('uses the local fallback for an old worker and attaches local versions', async () => {
    const { database } = await oldWorkerFixture()
    const versions = mergeVersionsOf(await fixtureRows(database))
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/api/work-view/overview')) {
        return { ok: true, status: 200, json: async () => workerPayload(false) } as Response
      }
      throw new Error('worker rules route must not be called for an old worker: ' + String(init?.body))
    })
    vi.stubGlobal('fetch', fetchMock)
    const routes = registerForTest()
    const { res, result } = response()
    const body = {
      ...mergeBody,
      sourceVersions: ['pref_a', 'pref_b'].map(id => versions.get(id) as string),
    }
    await routes.get(RULES_BRIDGE_PATH)!(request('POST', body), res)
    expect(result.status).toBe(200)
    expect(result.body.ok).toBe(true)
    expect(String(result.body.savedRuleId).startsWith('own_')).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    const snapshot = result.body.snapshot as { rules?: Array<{ mergeVersion?: string }> }
    expect(snapshot.rules?.every(rule => rule.mergeVersion?.length === 64)).toBe(true)
    expect(await fixtureRows(database)).toHaveLength(5)
    expect(await readFile(join(process.env.CLAUDE_MEM_DATA_DIR as string, 'MY-RULES.md'), 'utf8')).toContain('合并后的规则')
  })

  it('returns 409 with a snapshot when fallback versions are stale', async () => {
    const { database } = await oldWorkerFixture()
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => workerPayload(false) }) as Response))
    const routes = registerForTest()
    const { res, result } = response()
    await routes.get(RULES_BRIDGE_PATH)!(request('POST', { ...mergeBody, sourceVersions: [VERSION_A, VERSION_B] }), res)
    expect(result.status).toBe(409)
    expect(result.body.code).toBe('conflict')
    expect(Array.isArray((result.body.snapshot as { rules?: unknown }).rules)).toBe(true)
    expect(await fixtureRows(database)).toHaveLength(2)
  })
})
