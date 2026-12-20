import { describe, expect, it } from 'vitest'
import { parseRulesSnapshot, ruleScore, ruleStrength } from '../src/rules-view.ts'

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

  it('derives the scope from ruleScopes and falls back to the older fields', () => {
    const withScopes = parseRulesSnapshot({
      rules: [{ id: 'pref_a', then: 'x', scopeId: 'situation:review' }],
      ruleScopes: [{ id: 'situation:review', tier: 'situation', name: '审阅时' }],
    }, 1)?.rules[0]
    expect(withScopes?.scopeTier).toBe('situation')
    expect(withScopes?.scopeName).toBe('审阅时')
    const older = parseRulesSnapshot({
      rules: [{ id: 'pref_b', then: 'x', scopeId: 'project:old', scopeName: 'old' }],
    }, 1)?.rules[0]
    expect(older?.scopeTier).toBe('project')
    expect(older?.scopeName).toBe('old')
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
