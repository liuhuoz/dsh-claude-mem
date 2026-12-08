import { describe, expect, it } from 'vitest'
import {
  canSave,
  createScopeStore,
  quickOps,
  toQuickDraft,
  type QuickDraft,
  type QuickProbe,
} from '../src/client/quick-model.js'

const CLEAN: QuickDraft = { baseUrl: '', sidebarEntry: false, autoStartWorker: true }

const passed: QuickProbe = { kind: 'done', version: '1' }
const failed: QuickProbe = { kind: 'error', text: 'unreachable' }
const idle: QuickProbe = { kind: 'idle' }

describe('toQuickDraft', () => {
  it('reads the three fields with the plugin defaults', () => {
    expect(toQuickDraft(undefined)).toEqual(CLEAN)
  })

  it('treats an absent switch as its default rather than false', () => {
    expect(toQuickDraft({}).autoStartWorker).toBe(true)
    expect(toQuickDraft({ autoStartWorker: false }).autoStartWorker).toBe(false)
    expect(toQuickDraft({ sidebarEntry: true }).sidebarEntry).toBe(true)
  })

  it('ignores a non-string address', () => {
    expect(toQuickDraft({ baseUrl: 42 }).baseUrl).toBe('')
    expect(toQuickDraft({ baseUrl: 'http://127.0.0.1:37777' }).baseUrl).toBe('http://127.0.0.1:37777')
  })
})

describe('quickOps', () => {
  it('only touches the three fields it owns', () => {
    const ops = quickOps({ baseUrl: 'http://127.0.0.1:4000', sidebarEntry: true, autoStartWorker: false })
    expect(ops).toEqual([
      { op: 'set', path: ['baseUrl'], value: 'http://127.0.0.1:4000' },
      { op: 'set', path: ['sidebarEntry'], value: true },
      { op: 'set', path: ['autoStartWorker'], value: false },
    ])
  })

  it('unsets an empty address so the plugin falls back to discovery', () => {
    expect(quickOps({ ...CLEAN, baseUrl: '   ' })[0]).toEqual({ op: 'unset', path: ['baseUrl'] })
  })
})

describe('canSave', () => {
  const changed = { ...CLEAN, sidebarEntry: true }

  it('refuses a clean draft and a busy host', () => {
    expect(canSave(CLEAN, CLEAN, idle, true, false)).toBe(false)
    expect(canSave(changed, CLEAN, idle, false, false)).toBe(false)
    expect(canSave(changed, CLEAN, idle, true, true)).toBe(false)
  })

  it('lets a switch save without a connection test', () => {
    expect(canSave(changed, CLEAN, idle, true, false)).toBe(true)
  })

  it('requires a passing test before an address change', () => {
    const moved = { ...CLEAN, baseUrl: 'http://127.0.0.1:4000' }
    expect(canSave(moved, CLEAN, idle, true, false)).toBe(false)
    expect(canSave(moved, CLEAN, failed, true, false)).toBe(false)
    expect(canSave(moved, CLEAN, passed, true, false)).toBe(true)
    // A worker that answers but is not usable still proves the address is right.
    expect(canSave(moved, CLEAN, { kind: 'warning', text: 'unhealthy' }, true, false)).toBe(true)
  })

  it('compares addresses after trimming', () => {
    const spaced = { ...CLEAN, baseUrl: '  ' }
    expect(canSave(spaced, CLEAN, idle, true, false)).toBe(false)
  })
})

describe('createScopeStore', () => {
  it('hands the scope out and notifies on change', () => {
    const store = createScopeStore()
    let seen = 0
    const stop = store.subscribe(() => { seen += 1 })

    expect(store.read()).toBeUndefined()
    store.attach({ getSnapshot: () => undefined, subscribe: () => () => {}, mutate: () => true })
    expect(store.read()).toBeDefined()
    expect(seen).toBe(1)

    // Attaching the same scope twice is not a change.
    store.attach(store.read())
    expect(seen).toBe(1)

    store.attach(undefined)
    expect(store.read()).toBeUndefined()
    expect(seen).toBe(2)
    stop()
  })
})
