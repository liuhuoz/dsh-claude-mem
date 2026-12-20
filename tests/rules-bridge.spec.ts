import { describe, expect, it } from 'vitest'
import { mergeOutcomeOf, ruleChangeOf } from '../src/rules-bridge.ts'
import { RuleTooLongError } from '../src/rules-merge.ts'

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

  it('answers 409 with an official-style conflict message', async () => {
    const answer = await mergeOutcomeOf(body, async () => ({ ok: false, reason: 'status', ruleId: 'pref_b' }))
    expect(answer).toEqual({
      status: 409,
      body: {
        ok: false,
        code: 'conflict',
        message: 'Select current rules with the same scope and trigger.',
        reason: 'status',
        ruleId: 'pref_b',
      },
    })
    const version = await mergeOutcomeOf(body, async () => ({ ok: false, reason: 'version', ruleId: 'pref_a' }))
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
