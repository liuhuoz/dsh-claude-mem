import { describe, expect, it } from 'vitest'
import { mergeOutcomeOf, ruleChangeOf } from '../src/rules-bridge.ts'
import { RuleTooLongError } from '../src/rules-merge.ts'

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
  })

  it('drops fields the worker would reject', () => {
    const change = ruleChangeOf({ action: 'edit', ruleId: 'x', rule: { scopeTier: 'everywhere', scopeName: '', when: '', then: 'ok', extra: 1 } })
    expect(change?.rule).toEqual({ scopeTier: 'everywhere', scopeName: '', when: '', then: 'ok' })
  })
})

describe('mergeOutcomeOf', () => {
  const body = {
    sourceRuleIds: ['pref_a', 'pref_b'],
    rule: { scopeTier: 'everywhere', scopeName: '', when: '', then: '合并后的规则' },
    quotes: [{ quote: '先出方案', atIso: '2026-12-05T05:00:00.000Z' }],
  }

  it('answers 400 for a body that is not a merge', async () => {
    expect(await mergeOutcomeOf(null)).toEqual({ status: 400, body: { ok: false, code: 'invalid', field: 'body' } })
    expect((await mergeOutcomeOf({ sourceRuleIds: ['pref_a'] })).body.field).toBe('sources')
  })

  it('answers 200 with the rule it saved', async () => {
    const answer = await mergeOutcomeOf(body, async () => ({ savedRuleId: 'own_1', rulesPath: '/tmp/MY-RULES.md', rowIds: [1, 2, 3], approvedCount: 1 }))
    expect(answer.status).toBe(200)
    expect(answer.body).toEqual({ ok: true, status: 200, savedRuleId: 'own_1', approvedCount: 1 })
  })

  it('answers 409 when a source moved under the selection', async () => {
    const answer = await mergeOutcomeOf(body, async () => ({ ok: false, reason: 'status', ruleId: 'pref_b' }))
    expect(answer).toEqual({ status: 409, body: { ok: false, code: 'conflict', reason: 'status', ruleId: 'pref_b' } })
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
