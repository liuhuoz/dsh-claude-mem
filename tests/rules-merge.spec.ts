import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  MERGE_FIELDS_MAX,
  RuleTooLongError,
  appendRuleRows,
  applyMerge,
  clipText,
  foldRules,
  formatQuotes,
  mergeRequestOf,
  parseQuotes,
  planMerge,
  readRuleRows,
  renderRulesFile,
  ruleFields,
  type MergeRequest,
  type MergeRuleInput,
  type StoredRuleRow,
} from '../src/rules-merge.ts'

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

afterEach(async () => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir !== undefined) await rm(dir, { recursive: true, force: true })
  }
})

async function scratch(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-rules-merge-'))
  dirs.push(dir)
  return dir
}

function rule(overrides: Partial<MergeRuleInput> = {}): MergeRuleInput {
  return {
    ruleId: 'pref_a',
    scopeTier: 'everywhere',
    scopeName: '',
    when: '',
    then: '先给方案再动手',
    setBy: 'approved',
    status: 'on',
    source: 'request-progress',
    timesSeen: 3,
    latestAt: '2026-12-01T00:00:00.000Z',
    quotes: [{ quote: '先出方案', atIso: '2026-12-01T05:00:00.000Z' }],
    ...overrides,
  }
}

function row(id: number, fields: MergeRuleInput): StoredRuleRow {
  return { id, fields: JSON.stringify(ruleFields(fields)) }
}

function request(overrides: Partial<MergeRequest> = {}): MergeRequest {
  return {
    sourceRuleIds: ['pref_a', 'pref_b'],
    rule: { scopeTier: 'everywhere', scopeName: '', when: '', then: '先给方案，再动手改代码' },
    quotes: [{ quote: '先出方案', atIso: '2026-12-02T05:00:00.000Z' }],
    ...overrides,
  }
}

describe('clipText', () => {
  it('leaves short text alone and clips long text with an ellipsis', () => {
    expect(clipText('abc', 10)).toBe('abc')
    expect(clipText('a'.repeat(5), 3)).toBe('aa…')
  })

  it('never splits a surrogate pair', () => {
    const text = 'a' + '😀'.repeat(4)
    const clipped = clipText(text, 4)
    expect(clipped.endsWith('…')).toBe(true)
    expect(clipped).toBe('a😀…')
  })
})

describe('formatQuotes', () => {
  it('writes one UTC line per quote, collapsing whitespace', () => {
    expect(formatQuotes([{ quote: '  a   b ', atIso: '2026-12-05T10:24:45.179Z' }])).toBe('2026-12-05 10:24 | a b')
  })

  it('keeps at most three quotes and drops the datestamp it cannot parse', () => {
    const quotes = Array.from({ length: 5 }, (_, index) => ({ quote: 'q' + index, atIso: '2026-12-0' + (index + 1) + 'T00:00:00.000Z' }))
    const text = formatQuotes([...quotes, { quote: 'bare' }])
    expect(text.split('\n')).toHaveLength(3)
    expect(text.split('\n')[0]).toBe('2026-12-01 00:00 | q0')
  })

  it('truncates one long quote at two hundred characters', () => {
    const text = formatQuotes([{ quote: 'x'.repeat(400) }])
    expect(text.length).toBe(3 + 200)
    expect(text.endsWith('…')).toBe(true)
  })
})

describe('parseQuotes', () => {
  it('round-trips what formatQuotes writes', () => {
    const quotes = [
      { quote: 'first', atIso: '2026-12-05T10:24:00.000Z' },
      { quote: 'second', atIso: '2026-12-01T00:00:00.000Z' },
    ]
    // The line carries minutes, so the read-back drops seconds: same moment, coarser.
    const read = parseQuotes(formatQuotes(quotes))
    expect(read.map(item => item.quote)).toEqual(['first', 'second'])
    expect(read.map(item => new Date(String(item.atIso)).toISOString())).toEqual(quotes.map(item => item.atIso))
  })

  it('reads a line without a datestamp and ignores anything malformed', () => {
    expect(parseQuotes(' | bare\nnot a line\n2026-12-05 | dated')).toEqual([
      { quote: 'bare' },
      { atIso: '2026-12-05', quote: 'dated' },
    ])
  })

  it('returns nothing for a non-string', () => {
    expect(parseQuotes(undefined)).toEqual([])
    expect(parseQuotes(7)).toEqual([])
  })
})

describe('ruleFields', () => {
  it('writes the fourteen fields the worker writes', () => {
    const fields = ruleFields(rule({ scopeTier: 'project', scopeName: 'dsh-claude-mem', when: '改代码之前' }))
    expect(Object.keys(fields)).toEqual([
      'task', 'rule_id', 'scope_tier', 'scope_name', 'when', 'then', 'set_by',
      'status', 'source', 'replaced_by', 'replaced_at', 'quotes', 'times_seen', 'latest_at',
    ])
    expect(fields.task).toBe('Rule: pref_a')
    expect(fields.scope_name).toBe('dsh-claude-mem')
    expect(ruleFields(rule()).scope_name).toBe('Everywhere')
  })

  it('records how many quotes were left out', () => {
    const quotes = Array.from({ length: 5 }, (_, index) => ({ quote: 'q' + index }))
    const fields = ruleFields(rule({ quotes }))
    expect(String(fields.quotes).split('\n')).toHaveLength(3)
    expect(fields.quotes_total).toBe(5)
  })

  it('drops quotes from the tail until the entry fits', () => {
    const quotes = Array.from({ length: 3 }, (_, index) => ({ quote: String(index) + 'x'.repeat(199) }))
    const fields = ruleFields(rule({ then: 'y'.repeat(1_500), quotes }))
    expect(JSON.stringify(fields).length).toBeLessThanOrEqual(MERGE_FIELDS_MAX)
    expect(String(fields.quotes).split('\n')).toHaveLength(1)
    expect(fields.quotes_total).toBe(3)
  })

  it('refuses a requirement that cannot fit even without quotes', () => {
    expect(() => ruleFields(rule({ then: 'y'.repeat(2_100), quotes: [] }))).toThrow(RuleTooLongError)
  })
})

describe('foldRules', () => {
  it('lets the newest row for an id patch the older one', () => {
    const rows = [row(1, rule({ then: 'old' })), row(2, rule({ then: 'new', status: 'off' }))]
    const folded = foldRules(rows)
    expect(folded.get('pref_a')?.then).toBe('new')
    expect(folded.get('pref_a')?.status).toBe('off')
  })

  it('skips rows that are not entries and keeps first-seen order', () => {
    const rows: StoredRuleRow[] = [
      { id: 1, fields: 'not json' },
      row(2, rule({ ruleId: 'pref_a' })),
      row(3, rule({ ruleId: 'pref_b' })),
    ]
    expect([...foldRules(rows).keys()]).toEqual(['pref_a', 'pref_b'])
  })
})

describe('mergeRequestOf', () => {
  it('accepts a body with two distinct sources', () => {
    const parsed = mergeRequestOf({ sourceRuleIds: ['a', 'b', 'a'], rule: { scopeTier: 'everywhere', scopeName: '', when: '', then: 'x' } })
    expect(parsed.ok).toBe(true)
    if (parsed.ok) expect(parsed.request.sourceRuleIds).toEqual(['a', 'b'])
  })

  it('refuses a body that is not a merge or carries one source', () => {
    expect(mergeRequestOf(null)).toEqual({ ok: false, problem: 'body' })
    expect(mergeRequestOf({}).problem).toBe('sources')
    expect(mergeRequestOf({ sourceRuleIds: ['a', 'a'], rule: { scopeTier: 'everywhere', scopeName: '', when: '', then: 'x' } }).problem).toBe('sources')
  })

  it('refuses a rule the worker would refuse', () => {
    const base = { sourceRuleIds: ['a', 'b'] }
    expect(mergeRequestOf({ ...base, rule: { scopeTier: 'galaxy', scopeName: '', when: '', then: 'x' } }).problem).toBe('rule')
    expect(mergeRequestOf({ ...base, rule: { scopeTier: 'everywhere', scopeName: '', when: '', then: '   ' } }).problem).toBe('rule')
    expect(mergeRequestOf({ ...base, rule: { scopeTier: 'project', scopeName: '  ', when: '', then: 'x' } }).problem).toBe('rule')
    expect(mergeRequestOf({ ...base, rule: { scopeTier: 'everywhere', scopeName: '', when: 'w'.repeat(301), then: 'x' } }).problem).toBe('rule')
    expect(mergeRequestOf({ ...base, rule: { scopeTier: 'everywhere', scopeName: '', when: '', then: 'x'.repeat(601) } }).problem).toBe('rule')
  })
})

describe('planMerge', () => {
  const rows = [
    row(1, rule({ ruleId: 'pref_a', timesSeen: 9, latestAt: '2026-12-01T00:00:00.000Z' })),
    row(2, rule({ ruleId: 'pref_b', timesSeen: 4, latestAt: '2026-12-05T00:00:00.000Z' })),
  ]

  it('appends the merged rule and a replaced copy of each source', () => {
    const planned = planMerge(rows, request(), 1_000)
    expect(planned.ok).toBe(true)
    if (!planned.ok) return
    expect(planned.plan.savedRuleId.startsWith('own_')).toBe(true)
    expect(planned.plan.entries).toHaveLength(3)
    const [merged, first, second] = planned.plan.entries
    expect(merged?.rule_id).toBe(planned.plan.savedRuleId)
    expect(merged?.status).toBe('on')
    expect(merged?.set_by).toBe('owner')
    expect(merged?.source).toBe('you')
    expect(merged?.times_seen).toBe(9)
    expect(merged?.latest_at).toBe('2026-12-05T00:00:00.000Z')
    expect(first?.status).toBe('replaced')
    expect(first?.replaced_by).toBe(planned.plan.savedRuleId)
    expect(second?.replaced_at).toBe(new Date(1_000).toISOString())
  })

  it('keeps the source text and the merged text apart', () => {
    const planned = planMerge(rows, request(), 1_000)
    if (!planned.ok) throw new Error('expected a plan')
    expect(planned.plan.entries[0]?.then).toBe('先给方案，再动手改代码')
    expect(planned.plan.entries[1]?.then).toBe('先给方案再动手')
  })

  it('refuses a source that is gone or can no longer move', () => {
    const withDismissed = [...rows, row(3, rule({ ruleId: 'pref_c', status: 'dismissed' }))]
    expect(planMerge(withDismissed, request({ sourceRuleIds: ['pref_a', 'pref_c'] }), 1_000)).toEqual({ ok: false, reason: 'status', ruleId: 'pref_c' })
    expect(planMerge(rows, request({ sourceRuleIds: ['pref_a', 'pref_missing'] }), 1_000)).toEqual({ ok: false, reason: 'missing', ruleId: 'pref_missing' })
  })
})

describe('renderRulesFile', () => {
  it('renders the file claude-mem renders', () => {
    const rules = [
      ruleFields(rule({ ruleId: 'pref_a', then: 'Only Describe The Function', when: 'writing copy' })),
      ruleFields(rule({ ruleId: 'pref_b', status: 'off' })),
      ruleFields(rule({ ruleId: 'pref_c', setBy: 'learned', status: 'suggested', then: 'learned' })),
      ruleFields(rule({ ruleId: 'pref_d', scopeTier: 'project', scopeName: 'dsh-claude-mem', then: '小步提交' })),
    ]
    const rendered = renderRulesFile(rules, '@~/.claude-mem/RULES-AND-TOOLS.md', Date.parse('2026-12-06T00:00:00.000Z'))
    expect(rendered.approvedCount).toBe(2)
    expect(rendered.markdown).toBe([
      '# My Rules',
      '',
      'How I want agents to work. Written by claude-mem from the rules I set or approved in My Rules (localhost:37777).',
      '',
      '## Everywhere',
      '',
      '- When writing copy: only Describe The Function',
      '',
      '## In dsh-claude-mem',
      '',
      '- 小步提交',
      '',
      '@~/.claude-mem/RULES-AND-TOOLS.md',
      '',
    ].join('\n'))
  })

  it('orders by who set the rule, then by evidence', () => {
    const rules = [
      ruleFields(rule({ ruleId: 'pref_old', then: 'old', setBy: 'approved', timesSeen: 2, latestAt: '2026-11-01T00:00:00.000Z' })),
      ruleFields(rule({ ruleId: 'pref_new', then: 'new', setBy: 'approved', timesSeen: 20, latestAt: '2026-12-05T00:00:00.000Z' })),
      ruleFields(rule({ ruleId: 'pref_own', then: 'own', setBy: 'owner', timesSeen: 1, latestAt: '2026-01-01T00:00:00.000Z' })),
    ]
    const markdown = renderRulesFile(rules, undefined, Date.parse('2026-12-06T00:00:00.000Z')).markdown
    expect(markdown.split('\n').filter(line => line.startsWith('- '))).toEqual(['- own', '- new', '- old'])
  })

  it('omits the import line when there is none', () => {
    const markdown = renderRulesFile([], undefined).markdown
    expect(markdown.endsWith('(localhost:37777).\n')).toBe(true)
  })
})

describe('appendRuleRows', () => {
  it('files the entry under the project the existing rows carry', async () => {
    const { DatabaseSync } = await import('node:sqlite')
    const database = join(await scratch(), 'claude-mem.db')
    const db = new DatabaseSync(database)
    db.exec(SCHEMA)
    db.prepare('INSERT INTO work_state_entries (project, list_name, fields, created_at, created_at_epoch) VALUES (?, ?, ?, ?, ?)').run('existing', 'my-rules', '{}', '2026-12-01T00:00:00.000Z', 1)
    db.close()
    const ids = await appendRuleRows(database, [ruleFields(rule())], 5)
    expect(ids).toHaveLength(1)
    expect(await readRuleRows(database)).toHaveLength(2)
    const check = new DatabaseSync(database)
    const stored = check.prepare('SELECT project, created_at, created_at_epoch FROM work_state_entries ORDER BY id DESC LIMIT 1').all() as readonly Record<string, unknown>[]
    check.close()
    expect(stored[0]?.project).toBe('existing')
    expect(stored[0]?.created_at).toBe(new Date(5).toISOString())
    expect(stored[0]?.created_at_epoch).toBe(5)
  })

  it('writes nothing when one entry in the batch is refused', async () => {
    const { DatabaseSync } = await import('node:sqlite')
    const database = join(await scratch(), 'claude-mem.db')
    const db = new DatabaseSync(database)
    db.exec(SCHEMA)
    db.close()
    await expect(appendRuleRows(database, [ruleFields(rule()), undefined as unknown as Record<string, unknown>], 5)).rejects.toThrow()
    expect(await readRuleRows(database)).toHaveLength(0)
  })
})

describe('applyMerge', () => {
  it('writes the entries and the rules file in one go', async () => {
    const dir = await scratch()
    const { DatabaseSync } = await import('node:sqlite')
    const database = join(dir, 'claude-mem.db')
    const rulesPath = join(dir, 'MY-RULES.md')
    const db = new DatabaseSync(database)
    db.exec(SCHEMA)
    const insert = db.prepare('INSERT INTO work_state_entries (project, list_name, fields, created_at, created_at_epoch) VALUES (?, ?, ?, ?, ?)')
    for (const [index, seeded] of [
      rule({ ruleId: 'pref_a', then: '先给方案再动手' }),
      rule({ ruleId: 'pref_b', then: '改之前等审核' }),
    ].entries()) {
      insert.run('dsh-claude-mem', 'my-rules', JSON.stringify(ruleFields(seeded)), '2026-12-01T00:00:00.000Z', index + 1)
    }
    db.close()
    await writeFile(rulesPath, '# My Rules\n\n@~/.claude-mem/RULES-AND-TOOLS.md\n', 'utf8')

    const outcome = await applyMerge(request(), { databasePath: database, rulesPath, now: 1_000 })
    expect('savedRuleId' in outcome).toBe(true)
    if (!('savedRuleId' in outcome)) return
    expect(outcome.rowIds).toHaveLength(3)
    expect(outcome.approvedCount).toBe(1)
    const text = await readFile(rulesPath, 'utf8')
    expect(text).toContain('先给方案，再动手改代码')
    expect(text).not.toContain('先给方案再动手')
    expect(text).not.toContain('改之前等审核')
    expect(text.endsWith('@~/.claude-mem/RULES-AND-TOOLS.md\n')).toBe(true)
    expect(await readRuleRows(database)).toHaveLength(5)
  })

  it('leaves the file alone when a source is missing', async () => {
    const dir = await scratch()
    const { DatabaseSync } = await import('node:sqlite')
    const database = join(dir, 'claude-mem.db')
    const rulesPath = join(dir, 'MY-RULES.md')
    const db = new DatabaseSync(database)
    db.exec(SCHEMA)
    db.prepare('INSERT INTO work_state_entries (project, list_name, fields, created_at, created_at_epoch) VALUES (?, ?, ?, ?, ?)').run('p', 'my-rules', JSON.stringify(ruleFields(rule())), '2026-12-01T00:00:00.000Z', 1)
    db.close()
    await writeFile(rulesPath, 'untouched', 'utf8')

    const outcome = await applyMerge(request({ sourceRuleIds: ['pref_a', 'pref_none'] }), { databasePath: database, rulesPath, now: 1_000 })
    expect(outcome).toEqual({ ok: false, reason: 'missing', ruleId: 'pref_none' })
    expect(await readFile(rulesPath, 'utf8')).toBe('untouched')
    expect(await readRuleRows(database)).toHaveLength(1)
  })
})
