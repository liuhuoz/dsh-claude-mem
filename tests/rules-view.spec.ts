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
        scopeName: 'dsh-claude-mem',
        status: 'on',
        setBy: 'approved',
        kind: 'directive',
        source: 'request-progress',
        timesSeen: 9,
        latestDaysAgo: 2,
        latestAt: 'Dec 5',
        latestAtIso: '2026-12-05T05:00:00.000Z',
        replacedBy: { ruleId: 'pref_0', at: 'Dec 1, 2:00 pm', atIso: '2026-12-01T06:00:00.000Z' },
        quotes: [
          { quote: '先出方案', at: 'Dec 5, 1:00 pm', atIso: '2026-12-05T05:00:00.000Z', kind: 'directive' },
          { quote: '' },
        ],
        quotesOmitted: 2,
      },
      { id: 'bad', then: '' },
    ],
    ruleScopes: [{ id: 'project:dsh-claude-mem', tier: 'project', name: 'dsh-claude-mem' }],
    rulesFile: { path: '~/.claude-mem/MY-RULES.md', approvedCount: 1, loadedInClaudeCode: false },
    rulesLearning: { preferencesFound: 33, newSuggestions: 29, reviewsRead: 37 },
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
  it('reads the nested payload and drops unusable rules', () => {
    const snapshot = parseRulesSnapshot(payload, 1_000)
    expect(snapshot?.rules).toHaveLength(1)
    expect(snapshot?.rules[0]?.scopeTier).toBe('project')
    expect(snapshot?.rules[0]?.quotes).toHaveLength(1)
    expect(snapshot?.rules[0]?.quotesOmitted).toBe(2)
    expect(snapshot?.rulesFile?.approvedCount).toBe(1)
    expect(snapshot?.rulesLearning?.newSuggestions).toBe(29)
    expect(snapshot?.fetchedAt).toBe(1_000)
  })

  it('carries the ISO timestamps and the replacement pointer', () => {
    const rule = parseRulesSnapshot(payload, 1_000)?.rules[0]
    expect(rule?.latestAtIso).toBe('2026-12-05T05:00:00.000Z')
    expect(rule?.replacedBy).toBe('pref_0')
    expect(rule?.quotes[0]?.atIso).toBe('2026-12-05T05:00:00.000Z')
  })

  it('accepts a replacement pointer that arrives as a bare id', () => {
    const snapshot = parseRulesSnapshot({ rules: [{ id: 'pref_2', then: 'x', replacedBy: 'pref_3' }] }, 1)
    expect(snapshot?.rules[0]?.replacedBy).toBe('pref_3')
  })

  it('leaves the optional fields off when the worker does not send them', () => {
    const rule = parseRulesSnapshot({ rules: [{ id: 'pref_2', then: 'x', quotes: [{ quote: 'q', at: 'Dec 1', kind: 'directive' }] }] }, 1)?.rules[0]
    expect(rule?.latestAtIso).toBeUndefined()
    expect(rule?.replacedBy).toBeUndefined()
    expect(rule?.quotes[0]?.atIso).toBeUndefined()
  })

  it('accepts a flat payload from earlier workers', () => {
    const snapshot = parseRulesSnapshot({ rules: payload.model.rules }, 5)
    expect(snapshot?.rules).toHaveLength(1)
    expect(snapshot?.rulesFile).toBeNull()
  })

  it('rejects a payload that is not a snapshot', () => {
    expect(parseRulesSnapshot({ model: { requests: [] } })).toBeUndefined()
    expect(parseRulesSnapshot(null)).toBeUndefined()
    expect(parseRulesSnapshot('nope')).toBeUndefined()
  })
})
