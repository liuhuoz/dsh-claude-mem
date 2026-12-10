import { describe, expect, it } from 'vitest'
import {
  collectRuleEvidence,
  parseRulesSnapshot,
  ruleScore,
  ruleStrength,
  type RuleQuote,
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

function quote(text: string, at = 'Dec 1, 1:00 pm', atIso?: string): RuleQuote {
  return { quote: text, at, kind: 'directive', ...(atIso === undefined ? {} : { atIso }) }
}

function rule(id: string, quotes: readonly RuleQuote[], replacedBy?: string): RuleView {
  return {
    id,
    then: 'x',
    when: '',
    scopeTier: 'everywhere',
    scopeName: '',
    status: 'on',
    setBy: 'approved',
    kind: 'directive',
    source: 'request-progress',
    timesSeen: 1,
    latestDaysAgo: 0,
    latestAt: 'Dec 1',
    quotes,
    quotesOmitted: 0,
    ...(replacedBy === undefined ? {} : { replacedBy }),
  }
}

describe('collectRuleEvidence', () => {
  it('reads the selection newest first and keeps one copy of a repeated quote', () => {
    const rules = [
      rule('pref_a', [quote('older', 'Dec 1, 1:00 pm', '2026-12-01T05:00:00.000Z')]),
      rule('pref_b', [
        quote('newer', 'Dec 5, 1:00 pm', '2026-12-05T05:00:00.000Z'),
        quote('older', 'Dec 2, 1:00 pm', '2026-12-02T05:00:00.000Z'),
      ]),
    ]
    const evidence = collectRuleEvidence(rules, ['pref_a', 'pref_b'])
    expect(evidence.map(item => item.quote)).toEqual(['newer', 'older'])
    expect(evidence.every(item => item.fromAncestor)).toBe(false)
  })

  it('climbs to the rules the selection replaced and marks their evidence', () => {
    const rules = [
      rule('pref_new', [quote('current', 'Dec 5, 1:00 pm', '2026-12-05T05:00:00.000Z')]),
      rule('pref_old', [quote('superseded', 'Dec 1, 1:00 pm', '2026-12-01T05:00:00.000Z')], 'pref_new'),
    ]
    const evidence = collectRuleEvidence(rules, ['pref_new'])
    expect(evidence.map(item => [item.quote, item.fromAncestor])).toEqual([['current', false], ['superseded', true]])
  })

  it('walks at most three generations above the selection', () => {
    const rules = [
      rule('gen0', [quote('e0')]),
      rule('gen1', [quote('e1')], 'gen0'),
      rule('gen2', [quote('e2')], 'gen1'),
      rule('gen3', [quote('e3')], 'gen2'),
      rule('gen4', [quote('e4')], 'gen3'),
    ]
    const evidence = collectRuleEvidence(rules, ['gen0'])
    expect(evidence.map(item => item.quote)).toEqual(['e0', 'e1', 'e2', 'e3'])
  })

  it('stops at twelve distinct quotes', () => {
    const many = Array.from({ length: 20 }, (_, index) => quote('q' + index, 'Dec 1', '2026-12-0' + ((index % 9) + 1) + 'T05:00:00.000Z'))
    const evidence = collectRuleEvidence([rule('pref_a', many)], ['pref_a'])
    expect(evidence).toHaveLength(12)
  })

  it('does not loop on a cycle in the chain', () => {
    const rules = [rule('pref_a', [quote('a')], 'pref_b'), rule('pref_b', [quote('b')], 'pref_a')]
    const evidence = collectRuleEvidence(rules, ['pref_a'])
    expect(evidence.map(item => item.quote)).toEqual(['a', 'b'])
  })

  it('ignores ids that are not in the snapshot and can return nothing', () => {
    expect(collectRuleEvidence([], ['missing'])).toEqual([])
    expect(collectRuleEvidence([rule('pref_a', [quote('  ')])], ['pref_a'])).toEqual([])
  })
})
