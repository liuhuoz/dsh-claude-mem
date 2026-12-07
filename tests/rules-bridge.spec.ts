import { describe, expect, it } from 'vitest'
import { ruleChangeOf } from '../src/rules-bridge.ts'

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
