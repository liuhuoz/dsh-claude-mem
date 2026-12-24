import { describe, expect, it } from 'vitest'
import {
  fileRulePaths,
  hasMergePair,
  mergeChangeFor,
  parseRulesSnapshot,
  ruleMergeable,
  ruleScore,
  ruleSelectableForMerge,
  ruleStrength,
  sameMergeGroup,
  similarMergeGroups,
  type RuleView,
} from '../src/rules-view.ts'

const payload = {
  model: {
    rules: [
      {
        id: 'pref_1',
        then: '先给方案再动手',
        when: '改代码之前',
        scopeId: 'project:dsh-claude-mem',
        status: 'on',
        setBy: 'approved',
        source: 'request-progress',
        timesSeen: 9,
        latestDaysAgo: 2,
        latestAt: 'Dec 5',
        latestAtIso: '2026-12-05T05:00:00.000Z',
        replacedBy: { ruleId: 'pref_0', at: 'Dec 1, 2:00 pm', atIso: '2026-12-01T06:00:00.000Z' },
        mergeVersion: 'a'.repeat(64),
        similarTo: [{ ruleId: 'pref_2', score: 0.5, status: 'on', when: '', then: '其它规则' }],
        records: [{ kind: 'Prompt', label: 'Your prompt', at: 'Dec 5', fact: 'your-prompt' }],
        quotes: [
          { quote: '先出方案', at: 'Dec 5, 1:00 pm', atIso: '2026-12-05T05:00:00.000Z', kind: 'directive', where: 'prompt' },
          { quote: '' },
        ],
        quotesOmitted: 2,
      },
      {
        id: 'pref_2',
        then: '始终使用中文',
        when: '',
        scopeId: 'everywhere',
        status: 'on',
        setBy: 'owner',
        source: 'you',
        timesSeen: 1,
        latestDaysAgo: 0,
        latestAt: 'Dec 5',
        quotes: [],
        quotesOmitted: 0,
      },
      { id: 'bad', then: '' },
    ],
    ruleScopes: [
      { id: 'project:dsh-claude-mem', tier: 'project', name: 'dsh-claude-mem' },
      { id: 'everywhere', tier: 'everywhere', name: 'Everywhere' },
    ],
    rulesFile: { path: '~/.claude-mem/MY-RULES.md', approvedCount: 1, loadedInClaudeCode: false },
    rulesLearning: {
      preferencesFound: 33,
      newSuggestions: 29,
      reviewsRead: 37,
      closeToRejected: [{ ruleId: 'pref_9', rejectedThen: 'old' }],
    },
    rulesReadError: null,
    progressRun: { label: 'request-progress', lastRunAt: 'Dec 5' },
  },
}

describe('ruleStrength', () => {
  it('is strong from four or more weighted occurrences', () => {
    expect(ruleStrength(8, 0)).toBe('strong')
  })

  it('is steady between one and a half and four', () => {
    expect(ruleStrength(2, 0)).toBe('steady')
    expect(ruleStrength(9, 14)).toBe('steady')
  })

  it('is light below one and a half', () => {
    expect(ruleStrength(1, 30)).toBe('light')
  })

  it('discounts old evidence', () => {
    expect(ruleScore(4, 0)).toBeGreaterThan(ruleScore(4, 28))
  })
})

describe('parseRulesSnapshot', () => {
  it('reads the official nested payload and drops unusable rules', () => {
    const snapshot = parseRulesSnapshot(payload, 1_000)
    expect(snapshot?.rules).toHaveLength(2)
    expect(snapshot?.rules[0]?.scopeTier).toBe('project')
    expect(snapshot?.rules[0]?.scopeName).toBe('dsh-claude-mem')
    expect(snapshot?.rules[1]?.scopeTier).toBe('everywhere')
    expect(snapshot?.rules[1]?.scopeName).toBe('')
    expect(snapshot?.rules[0]?.quotes).toHaveLength(1)
    expect(snapshot?.rules[0]?.quotesOmitted).toBe(2)
    expect(snapshot?.rulesFile?.approvedCount).toBe(1)
    expect(snapshot?.rulesLearning?.newSuggestions).toBe(29)
    expect(snapshot?.rulesLearning?.closeToRejected).toEqual([{ ruleId: 'pref_9', rejectedThen: 'old' }])
    expect(snapshot?.rulesReadError).toBeNull()
    expect(snapshot?.progressRun?.label).toBe('request-progress')
    expect(snapshot?.fetchedAt).toBe(1_000)
  })

  it('carries the official fields of one rule', () => {
    const rule = parseRulesSnapshot(payload, 1_000)?.rules[0]
    expect(rule?.scopeId).toBe('project:dsh-claude-mem')
    expect(rule?.latestAtIso).toBe('2026-12-05T05:00:00.000Z')
    expect(rule?.replacedBy).toEqual({
      ruleId: 'pref_0',
      at: 'Dec 1, 2:00 pm',
      atIso: '2026-12-01T06:00:00.000Z',
    })
    expect(rule?.quotes[0]).toEqual({
      quote: '先出方案',
      at: 'Dec 5, 1:00 pm',
      kind: 'directive',
      atIso: '2026-12-05T05:00:00.000Z',
      where: 'prompt',
    })
    expect(rule?.mergeVersion).toBe('a'.repeat(64))
    expect(rule?.similarTo).toEqual([{ ruleId: 'pref_2', score: 0.5, status: 'on', when: '', then: '其它规则' }])
    expect(rule?.records?.[0]?.fact).toBe('your-prompt')
  })

  it('accepts a replacement pointer that arrives as a bare id', () => {
    const snapshot = parseRulesSnapshot({ rules: [{ id: 'pref_2', then: 'x', replacedBy: 'pref_3' }] }, 1)
    expect(snapshot?.rules[0]?.replacedBy).toEqual({ ruleId: 'pref_3', at: null })
  })

  it('derives the scope from ruleScopes', () => {
    const withScopes = parseRulesSnapshot({
      rules: [{ id: 'pref_a', then: 'x', scopeId: 'situation:review' }],
      ruleScopes: [{ id: 'situation:review', tier: 'situation', name: '审阅时' }],
    }, 1)?.rules[0]
    expect(withScopes?.scopeTier).toBe('situation')
    expect(withScopes?.scopeName).toBe('审阅时')
    const unlisted = parseRulesSnapshot({
      rules: [{ id: 'pref_b', then: 'x', scopeId: 'project:old', scopeName: 'old' }],
    }, 1)?.rules[0]
    expect(unlisted?.scopeTier).toBe('project')
    expect(unlisted?.scopeName).toBe('')
  })

  it('leaves the optional fields off when the worker does not send them', () => {
    const rule = parseRulesSnapshot({ rules: [{ id: 'pref_2', then: 'x', quotes: [{ quote: 'q', at: 'Dec 1', kind: 'directive' }] }] }, 1)?.rules[0]
    expect(rule?.latestAtIso).toBeUndefined()
    expect(rule?.replacedBy).toBeUndefined()
    expect(rule?.mergeVersion).toBeUndefined()
    expect(rule?.similarTo).toBeUndefined()
    expect(rule?.records).toBeUndefined()
    expect(rule?.quotes[0]?.atIso).toBeUndefined()
    expect(rule?.quotes[0]?.where).toBeUndefined()
  })

  it('accepts a flat payload from earlier workers', () => {
    const snapshot = parseRulesSnapshot({ rules: payload.model.rules }, 5)
    expect(snapshot?.rules).toHaveLength(2)
    expect(snapshot?.rulesFile).toBeNull()
  })

  it('rejects a payload that is not a snapshot', () => {
    expect(parseRulesSnapshot({ model: { requests: [] } })).toBeUndefined()
    expect(parseRulesSnapshot(null)).toBeUndefined()
    expect(parseRulesSnapshot('nope')).toBeUndefined()
  })
})

function viewRule(overrides: Partial<RuleView> = {}): RuleView {
  return {
    id: 'pref_a',
    scopeId: 'everywhere',
    then: 'x',
    when: '',
    scopeTier: 'everywhere',
    scopeName: '',
    status: 'on',
    setBy: 'approved',
    source: 'request-progress',
    timesSeen: 1,
    latestDaysAgo: 0,
    latestAt: 'Dec 1',
    quotes: [],
    quotesOmitted: 0,
    mergeVersion: 'a'.repeat(64),
    ...overrides,
  }
}

describe('merge helpers', () => {
  it('normalizes file triggers and requires the same scope', () => {
    expect(sameMergeGroup(
      { scopeTier: 'project', scopeName: 'repo', when: 'files: b.ts, a.ts' },
      { scopeTier: 'project', scopeName: 'repo', when: 'files: a.ts，b.ts' },
    )).toBe(true)
    expect(sameMergeGroup(
      { scopeTier: 'project', scopeName: 'repo', when: 'files: a.ts' },
      { scopeTier: 'project', scopeName: 'repo', when: 'files: b.ts' },
    )).toBe(false)
    expect(fileRulePaths('files: ../bad')).toEqual([])
  })

  it('requires a merge version, an eligible status and a matching anchor', () => {
    expect(ruleMergeable(viewRule())).toBe(true)
    expect(ruleMergeable(viewRule({ mergeVersion: undefined }))).toBe(false)
    expect(ruleMergeable(viewRule({ status: 'dismissed' }))).toBe(false)
    const anchor = viewRule({ scopeId: 'project:repo', scopeTier: 'project', scopeName: 'repo', when: 'w' })
    expect(ruleSelectableForMerge(viewRule({ id: 'pref_b', scopeId: 'project:repo', scopeTier: 'project', scopeName: 'repo', when: 'w' }), anchor)).toBe(true)
    expect(ruleSelectableForMerge(viewRule({ id: 'pref_b', scopeId: 'global', when: 'w' }), anchor)).toBe(false)
  })

  it('finds at least one compatible merge pair', () => {
    expect(hasMergePair([viewRule(), viewRule({ id: 'pref_b', scopeId: 'project:repo', scopeTier: 'project', scopeName: 'repo' })])).toBe(false)
    expect(hasMergePair([viewRule(), viewRule({ id: 'pref_b' })])).toBe(true)
    expect(hasMergePair([viewRule(), viewRule({ id: 'pref_b', mergeVersion: undefined })])).toBe(false)
  })

  it('builds a merge change without quotes', () => {
    const change = mergeChangeFor(
      [viewRule({ id: 'pref_a' }), viewRule({ id: 'pref_b', mergeVersion: 'b'.repeat(64) })],
      { scopeTier: 'everywhere', scopeName: '', when: '', then: 'merged' },
    )
    expect(change).toEqual({
      action: 'merge',
      sourceRuleIds: ['pref_a', 'pref_b'],
      sourceVersions: ['a'.repeat(64), 'b'.repeat(64)],
      rule: { scopeTier: 'everywhere', scopeName: '', when: '', then: 'merged' },
    })
    expect(change !== undefined && 'quotes' in change).toBe(false)
    expect(mergeChangeFor([viewRule()], { scopeTier: 'everywhere', scopeName: '', when: '', then: 'x' })).toBeUndefined()
    expect(mergeChangeFor([viewRule(), viewRule({ id: 'pref_b', mergeVersion: undefined })], { scopeTier: 'everywhere', scopeName: '', when: '', then: 'x' })).toBeUndefined()
  })

  it('includes intoRuleId only when the target is one of the sources', () => {
    const sources = [viewRule({ id: 'pref_a' }), viewRule({ id: 'pref_b', mergeVersion: 'b'.repeat(64) })]
    const rule = { scopeTier: 'everywhere' as const, scopeName: '', when: '', then: 'merged' }
    expect(mergeChangeFor(sources, rule, { intoRuleId: 'pref_a' })).toEqual({
      action: 'merge',
      sourceRuleIds: ['pref_a', 'pref_b'],
      sourceVersions: ['a'.repeat(64), 'b'.repeat(64)],
      intoRuleId: 'pref_a',
      rule,
    })
    expect(mergeChangeFor(sources, rule, { intoRuleId: 'pref_c' })).toBeUndefined()
    expect(mergeChangeFor(sources, rule, { intoRuleId: '' })).toBeUndefined()
    expect(mergeChangeFor([viewRule(), viewRule({ id: 'pref_b', mergeVersion: undefined })], rule, { intoRuleId: 'pref_a' })).toBeUndefined()
    expect(mergeChangeFor(sources, rule, { intoRuleId: 'pref_a' }) !== undefined && 'quotes' in mergeChangeFor(sources, rule, { intoRuleId: 'pref_a' })!).toBe(false)
  })
})

type RuleSimilarEntry = NonNullable<RuleView['similarTo']>[number]

function similar(ruleId: string, score: number, semantic = false): RuleSimilarEntry {
  return { ruleId, score, ...(semantic ? { semantic: true } : {}), status: 'on', when: '', then: ruleId }
}

describe('similarMergeGroups', () => {
  it('counts two mutually pointing rules as one group', () => {
    const left = viewRule({ id: 'pref_a', timesSeen: 2, similarTo: [similar('pref_b', 0.93, true)] })
    const right = viewRule({ id: 'pref_b', similarTo: [similar('pref_a', 0.93, true)] })
    expect(similarMergeGroups([left, right])).toEqual([
      { anchorId: 'pref_a', ruleIds: ['pref_a', 'pref_b'], semantic: true, score: 0.93 },
    ])
  })

  it('returns one group per independent pair', () => {
    const first = viewRule({ id: 'pref_a', timesSeen: 1, similarTo: [similar('pref_b', 0.5)] })
    const second = viewRule({ id: 'pref_b', timesSeen: 1 })
    const third = viewRule({ id: 'pref_c', timesSeen: 6, similarTo: [similar('pref_d', 0.8)] })
    const fourth = viewRule({ id: 'pref_d', timesSeen: 4, similarTo: [similar('pref_c', 0.8)] })
    expect(similarMergeGroups([first, second, third, fourth])).toEqual([
      { anchorId: 'pref_c', ruleIds: ['pref_c', 'pref_d'], semantic: false, score: 0.8 },
      { anchorId: 'pref_a', ruleIds: ['pref_a', 'pref_b'], semantic: false, score: 0.5 },
    ])
  })

  it('keeps one rule out of two groups when candidates overlap', () => {
    const a = viewRule({ id: 'pref_a', similarTo: [similar('pref_b', 0.8)] })
    const b = viewRule({ id: 'pref_b', similarTo: [similar('pref_a', 0.8), similar('pref_c', 0.92, true)] })
    const c = viewRule({ id: 'pref_c', similarTo: [similar('pref_b', 0.92, true)] })
    expect(similarMergeGroups([a, b, c])).toEqual([
      { anchorId: 'pref_b', ruleIds: ['pref_b', 'pref_c', 'pref_a'], semantic: true, score: 0.92 },
    ])
  })

  it('accepts a link named by only one side and ignores self or missing targets', () => {
    const a = viewRule({ id: 'pref_a', similarTo: [similar('pref_b', 0.5)] })
    const b = viewRule({ id: 'pref_b' })
    expect(similarMergeGroups([a, b])).toEqual([
      { anchorId: 'pref_a', ruleIds: ['pref_a', 'pref_b'], semantic: false, score: 0.5 },
    ])
    const self = viewRule({ id: 'pref_s', similarTo: [similar('pref_s', 1), similar('pref_ghost', 0.9)] })
    const other = viewRule({ id: 'pref_o', similarTo: [similar('pref_ghost', 0.8)] })
    expect(similarMergeGroups([self, other])).toEqual([])
  })

  it('uses only active, mergeable rules', () => {
    const pair = (status: RuleView['status'], missingVersion = false) => [
      viewRule({ id: 'pref_a', status, mergeVersion: missingVersion ? undefined : 'a'.repeat(64), similarTo: [similar('pref_b', 0.9)] }),
      viewRule({ id: 'pref_b', status, similarTo: [similar('pref_a', 0.9)] }),
    ]
    expect(similarMergeGroups(pair('suggested'))).toEqual([])
    expect(similarMergeGroups(pair('off'))).toEqual([])
    expect(similarMergeGroups(pair('dismissed'))).toEqual([])
    expect(similarMergeGroups(pair('on', true))).toEqual([])
  })

  it('requires the same scope and normalized trigger', () => {
    const project = { scopeId: 'project:repo', scopeTier: 'project' as const, scopeName: 'repo' }
    const left = viewRule({ ...project, id: 'pref_a', when: 'files: b.ts, a.ts', similarTo: [similar('pref_b', 0.7)] })
    const right = viewRule({ ...project, id: 'pref_b', when: 'files: a.ts，b.ts', similarTo: [similar('pref_a', 0.7)] })
    expect(similarMergeGroups([left, right])).toHaveLength(1)
    expect(similarMergeGroups([left, viewRule({ ...project, id: 'pref_b', when: 'files: c.ts', similarTo: [similar('pref_a', 0.7)] })])).toEqual([])
    expect(similarMergeGroups([left, viewRule({ id: 'pref_b', scopeId: 'project:other', scopeTier: 'project', scopeName: 'other', when: 'files: b.ts, a.ts', similarTo: [similar('pref_a', 0.7)] })])).toEqual([])
  })

  it('returns no groups without similarTo or rules', () => {
    expect(similarMergeGroups([])).toEqual([])
    expect(similarMergeGroups([viewRule(), viewRule({ id: 'pref_b' })])).toEqual([])
  })

  it('reports semantic links and rounds the best score', () => {
    const a = viewRule({ id: 'pref_a', similarTo: [similar('pref_b', 0.8765, true)] })
    const b = viewRule({ id: 'pref_b' })
    expect(similarMergeGroups([a, b])).toEqual([
      { anchorId: 'pref_a', ruleIds: ['pref_a', 'pref_b'], semantic: true, score: 0.88 },
    ])
    const c = viewRule({ id: 'pref_c', similarTo: [similar('pref_d', 0.4)] })
    const d = viewRule({ id: 'pref_d', similarTo: [similar('pref_c', 0.4, true)] })
    expect(similarMergeGroups([c, d])[0]).toMatchObject({ semantic: true, score: 0.4 })
  })

  it('caps each group at the worker limit of twenty sources', () => {
    const others = Array.from({ length: 21 }, (_, index) => viewRule({ id: `pref_${index + 1}` }))
    const anchor = viewRule({ id: 'pref_a', similarTo: others.map(other => similar(other.id, 0.7)) })
    const groups = similarMergeGroups([anchor, ...others])
    expect(groups).toHaveLength(1)
    expect(groups[0]?.anchorId).toBe('pref_a')
    expect(groups[0]?.ruleIds).toEqual(['pref_a', ...others.slice(0, 19).map(other => other.id)])
  })
})
