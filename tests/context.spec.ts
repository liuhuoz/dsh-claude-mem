import { describe, expect, it, vi } from 'vitest'
import type { Agent, Inbox } from '@deepseek-ai/dsh-agent'
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import type { WorkerClient } from '../src/worker.ts'
import type { LiveSettings } from '../src/settings.ts'
import {
  FILE_CONTEXT_MARKER,
  injectSessionContext,
  injectionPending,
  isSessionContextMessage,
  PENDING_INJECTION_LEAK_MS,
  rememberInjection,
  settleInjection,
  type PendingInjection,
} from '../src/hooks.ts'

function settings(overrides: Partial<LiveSettings> = {}): LiveSettings {
  return {
    baseUrl: 'http://127.0.0.1:1',
    project: '',
    platformSource: '',
    hookPath: '',
    ingest: true,
    summarize: true,
    autoStartWorker: false,
    workState: true,
    injectRules: false,
    fileContext: false,
    fileContextGate: false,
    fileContextTools: [],
    subagents: true,
    smart: true,
    corpora: true,
    toolFilter: { names: [] },
    timeoutMs: 1_000,
    dedupe: true,
    ...overrides,
  }
}

function fakeAgent(id = 'session-1', cwd = 'C:/work'): { agent: Agent; inject: ReturnType<typeof vi.fn> } {
  const inject = vi.fn()
  const agent = { session: { id, header: { cwd } }, inject } as unknown as Agent
  return { agent, inject }
}

function fakeWorker(context: string | (() => Promise<string>)): WorkerClient {
  const workState = vi.fn(async () => '- release\n  - [doing] ship')
  return {
    context: vi.fn(typeof context === 'string' ? async () => context : context),
    workState,
  } as unknown as WorkerClient
}

function injectedText(inject: ReturnType<typeof vi.fn>, call = 0): string {
  const message = inject.mock.calls[call]?.[0] as UserMessage
  const block = message.content[0]
  expect(block.type).toBe('text')
  return block.type === 'text' ? block.text : ''
}

const BLOCK = 'Access Claude-Mem Rules + Tools: ~/.claude-mem/RULES-AND-TOOLS.md\n\n### Nov 20, 2026\n1 9:00p ○ one'

describe('injectSessionContext', () => {
  it('injects the block the worker renders, unchanged and once', async () => {
    const { agent, inject } = fakeAgent()
    const worker = fakeWorker(BLOCK)

    await injectSessionContext(worker, agent, settings(), new Map())

    expect(inject).toHaveBeenCalledTimes(1)
    expect(injectedText(inject)).toBe(BLOCK)
    expect(worker.context).toHaveBeenCalledTimes(1)
    expect(worker.context).toHaveBeenCalledWith({ projects: 'work' })
  })

  it('never fetches the work state separately: the block already carries it', async () => {
    const { agent } = fakeAgent()
    const worker = fakeWorker(BLOCK)

    await injectSessionContext(worker, agent, settings(), new Map())

    expect(worker.workState).not.toHaveBeenCalled()
  })

  it('stays silent when the worker has no context', async () => {
    const { agent, inject } = fakeAgent()

    await injectSessionContext(fakeWorker(''), agent, settings(), new Map())

    expect(inject).not.toHaveBeenCalled()
  })

  it('injects the same block whatever the work-state switch says', async () => {
    const enabled = fakeAgent()
    await injectSessionContext(fakeWorker(BLOCK), enabled.agent, settings({ workState: true }), new Map())

    const disabled = fakeAgent()
    await injectSessionContext(fakeWorker(BLOCK), disabled.agent, settings({ workState: false }), new Map())

    expect(injectedText(disabled.inject)).toBe(injectedText(enabled.inject))
  })

  it('never throws when the worker is unavailable', async () => {
    const { agent, inject } = fakeAgent()
    const worker = fakeWorker(async () => {
      throw new Error('ECONNREFUSED')
    })

    await expect(injectSessionContext(worker, agent, settings(), new Map())).resolves.toBeUndefined()
    expect(inject).not.toHaveBeenCalled()
  })
})

describe('in-flight injections', () => {
  it('lets the first trigger win and makes the second step aside', async () => {
    const { agent, inject } = fakeAgent()
    const worker = fakeWorker(BLOCK)
    const pending = new Map<string, PendingInjection>()
    const debug = vi.fn()

    await injectSessionContext(worker, agent, settings(), pending, debug)
    await injectSessionContext(worker, agent, settings(), pending, debug)

    expect(inject).toHaveBeenCalledTimes(1)
    expect(worker.context).toHaveBeenCalledTimes(1)
    expect(debug).toHaveBeenCalledTimes(1)
    expect(String(debug.mock.calls[0]?.[0])).toContain('still in flight')
  })

  it('injects again once the delivery event carries the same id', async () => {
    const { agent, inject } = fakeAgent()
    const worker = fakeWorker(BLOCK)
    const pending = new Map<string, PendingInjection>()

    await injectSessionContext(worker, agent, settings(), pending)
    const id = (inject.mock.calls[0]?.[0] as UserMessage).id

    expect(settleInjection(pending, 'session-1', { type: 'user/message', data: { id } })).toBe(true)
    await injectSessionContext(worker, agent, settings(), pending)

    expect(inject).toHaveBeenCalledTimes(2)
  })

  it('ignores deliveries for another id or another event type', () => {
    const pending = new Map<string, PendingInjection>()
    rememberInjection(pending, 'session-1', 'message-1')

    expect(settleInjection(pending, 'session-1', { type: 'user/message', data: { id: 'other' } })).toBe(false)
    expect(settleInjection(pending, 'session-1', { type: 'step/start', data: {} })).toBe(false)
    expect(injectionPending(pending, 'session-1')).toBe(true)
  })

  it('keeps sessions apart', async () => {
    const first = fakeAgent('session-1')
    const second = fakeAgent('session-2')
    const worker = fakeWorker(BLOCK)
    const pending = new Map<string, PendingInjection>()

    await injectSessionContext(worker, first.agent, settings(), pending)
    await injectSessionContext(worker, second.agent, settings(), pending)

    expect(first.inject).toHaveBeenCalledTimes(1)
    expect(second.inject).toHaveBeenCalledTimes(1)
  })

  it('drops a pending entry once the leak bound passes', () => {
    const pending = new Map<string, PendingInjection>()
    rememberInjection(pending, 'session-1', 'message-1', 1_000)

    expect(injectionPending(pending, 'session-1', 1_000 + PENDING_INJECTION_LEAK_MS - 1)).toBe(true)
    expect(injectionPending(pending, 'session-1', 1_000 + PENDING_INJECTION_LEAK_MS)).toBe(false)
    expect(pending.size).toBe(0)
  })

  it('blocks a concurrent trigger while the first worker fetch is still awaiting', async () => {
    let release!: (value: string) => void
    const deferred = new Promise<string>(resolve => {
      release = resolve
    })
    const { agent, inject } = fakeAgent()
    const worker = fakeWorker(() => deferred)
    const pending = new Map<string, PendingInjection>()
    const debug = vi.fn()

    const first = injectSessionContext(worker, agent, settings(), pending, debug)
    const second = injectSessionContext(worker, agent, settings(), pending, debug)

    expect(worker.context).toHaveBeenCalledTimes(1)
    expect(debug).toHaveBeenCalledTimes(1)
    expect(String(debug.mock.calls[0]?.[0])).toContain('still in flight')

    release(BLOCK)
    await Promise.all([first, second])

    expect(inject).toHaveBeenCalledTimes(1)
    expect(pending.get('session-1')?.phase).toBe('queued')
  })

  it('does not settle a fetching slot when a user/message arrives', () => {
    const pending = new Map<string, PendingInjection>()
    pending.set('session-1', { phase: 'fetching', at: 1_000 })

    expect(settleInjection(pending, 'session-1', { type: 'user/message', data: { id: 'any' } })).toBe(false)
    expect(pending.get('session-1')?.phase).toBe('fetching')
  })

  it('releases the fetching slot on worker error or empty context so later triggers succeed', async () => {
    const { agent, inject } = fakeAgent()
    const pending = new Map<string, PendingInjection>()
    let attempt = 0
    const worker = fakeWorker(async () => {
      attempt += 1
      if (attempt === 1) throw new Error('ECONNREFUSED')
      if (attempt === 2) return ''
      return BLOCK
    })

    await injectSessionContext(worker, agent, settings(), pending)
    expect(pending.size).toBe(0)

    await injectSessionContext(worker, agent, settings(), pending)
    expect(pending.size).toBe(0)

    await injectSessionContext(worker, agent, settings(), pending)
    expect(inject).toHaveBeenCalledTimes(1)
    expect(pending.get('session-1')?.phase).toBe('queued')
  })

  it('drops the result without injecting if the session is disposed mid-fetch', async () => {
    let release!: (value: string) => void
    const deferred = new Promise<string>(resolve => {
      release = resolve
    })
    const { agent, inject } = fakeAgent()
    const worker = fakeWorker(() => deferred)
    const pending = new Map<string, PendingInjection>()

    const running = injectSessionContext(worker, agent, settings(), pending)
    // Simulate agent/disposed clearing the pending map before fetch settles.
    pending.delete('session-1')
    release(BLOCK)
    await running

    expect(inject).not.toHaveBeenCalled()
    expect(pending.size).toBe(0)
  })
})

function queuedMessage(text: string, sourceKind = 'claude-mem'): UserMessage {
  return createUserMessage({
    content: [{ type: 'text', text }],
    source: { kind: sourceKind } as unknown as UserMessage['source'],
  })
}

function fakeAgentWithInbox(initial: UserMessage[] = [], id = 'session-1', cwd = 'C:/work') {
  const nextStep: UserMessage[] = [...initial]
  const inject = vi.fn((message: UserMessage) => {
    nextStep.push(message)
  })
  const remove = vi.fn((messageId: string) => {
    const index = nextStep.findIndex(message => message.id === messageId)
    if (index === -1) return false
    nextStep.splice(index, 1)
    return true
  })
  const replace = vi.fn((messageId: string, next: UserMessage) => {
    const index = nextStep.findIndex(message => message.id === messageId)
    if (index === -1) return false
    nextStep[index] = next
    return true
  })
  const inbox = {
    get nextStep() {
      return nextStep
    },
    nextTurn: [],
    clear: vi.fn(() => {
      nextStep.length = 0
    }),
    append: vi.fn(),
    prepend: vi.fn(),
    replace,
    remove,
    splice: vi.fn(),
  } as unknown as Inbox
  const agent = { session: { id, header: { cwd } }, inject, inbox } as unknown as Agent
  return { agent, inject, remove, replace, nextStep }
}

describe('durable inbox reconciliation', () => {
  it('identifies session context messages while ignoring file-context and other sources', () => {
    expect(isSessionContextMessage(queuedMessage(BLOCK))).toBe(true)
    expect(isSessionContextMessage(queuedMessage(`${FILE_CONTEXT_MARKER}\nsome notes`))).toBe(false)
    expect(isSessionContextMessage(queuedMessage(BLOCK, 'user'))).toBe(false)
  })

  it('reuses an already-queued identical block without writing a duplicate or replacing it', async () => {
    const existing = queuedMessage(BLOCK)
    const { agent, inject, remove, replace, nextStep } = fakeAgentWithInbox([existing])
    const pending = new Map<string, PendingInjection>()
    const debug = vi.fn()

    await injectSessionContext(fakeWorker(BLOCK), agent, settings(), pending, debug)

    expect(inject).not.toHaveBeenCalled()
    expect(replace).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
    expect(nextStep).toEqual([existing])
    expect(pending.get('session-1')).toMatchObject({ phase: 'queued', id: existing.id })
    expect(String(debug.mock.calls[0]?.[0])).toContain('reused')
  })

  it('refreshes an already-queued block in place when the rendered context changed', async () => {
    const stale = queuedMessage(`${BLOCK}\n2 9:05p ○ older`)
    const updated = `${BLOCK}\n3 9:10p ○ newer`
    const { agent, inject, remove, replace, nextStep } = fakeAgentWithInbox([stale])
    const pending = new Map<string, PendingInjection>()
    const debug = vi.fn()

    await injectSessionContext(fakeWorker(updated), agent, settings(), pending, debug)

    expect(inject).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
    expect(replace).toHaveBeenCalledTimes(1)
    expect(nextStep).toHaveLength(1)
    expect(nextStep[0]?.id).not.toBe(stale.id)
    expect(nextStep[0]?.content[0]).toEqual({ type: 'text', text: updated })
    expect(pending.get('session-1')).toMatchObject({ phase: 'queued', id: nextStep[0]?.id })
    expect(String(debug.mock.calls[0]?.[0])).toContain('refreshed in place')
  })

  it('collapses legacy stacked duplicates down to one refreshed entry while leaving other messages untouched', async () => {
    const other = queuedMessage('user steer', 'user')
    const fileCtx = queuedMessage(`${FILE_CONTEXT_MARKER}\nfile notes`)
    const dup1 = queuedMessage('old-1')
    const dup2 = queuedMessage('old-2')
    const dup3 = queuedMessage('old-3')
    const { agent, inject, remove, replace, nextStep } = fakeAgentWithInbox([other, dup1, fileCtx, dup2, dup3])
    const pending = new Map<string, PendingInjection>()

    await injectSessionContext(fakeWorker(BLOCK), agent, settings(), pending)

    expect(inject).not.toHaveBeenCalled()
    expect(remove).toHaveBeenCalledTimes(2)
    expect(remove).toHaveBeenNthCalledWith(1, dup1.id)
    expect(remove).toHaveBeenNthCalledWith(2, dup2.id)
    expect(replace).toHaveBeenCalledTimes(1)
    expect(replace.mock.calls[0]?.[0]).toBe(dup3.id)
    expect(nextStep).toHaveLength(3)
    expect(nextStep[0]).toBe(other)
    expect(nextStep[1]).toBe(fileCtx)
    expect(nextStep[2]?.content[0]).toEqual({ type: 'text', text: BLOCK })
  })

  it('clears a stale queued shadow when the durable inbox was emptied by cancel', async () => {
    const { agent, inject, nextStep } = fakeAgentWithInbox([])
    const pending = new Map<string, PendingInjection>()

    await injectSessionContext(fakeWorker(BLOCK), agent, settings(), pending)
    expect(inject).toHaveBeenCalledTimes(1)
    expect(nextStep).toHaveLength(1)

    // Simulate harness canceling pending next-step items without emitting user/message.
    nextStep.length = 0

    await injectSessionContext(fakeWorker(BLOCK), agent, settings(), pending)
    expect(inject).toHaveBeenCalledTimes(2)
    expect(nextStep).toHaveLength(1)
  })

  it('does not inject a second copy if replace reports the entry already left the inbox', async () => {
    const stale = queuedMessage('stale')
    const { agent, inject, replace } = fakeAgentWithInbox([stale])
    replace.mockReturnValueOnce(false)
    const pending = new Map<string, PendingInjection>()

    await injectSessionContext(fakeWorker(BLOCK), agent, settings(), pending)

    expect(replace).toHaveBeenCalledTimes(1)
    expect(inject).not.toHaveBeenCalled()
    expect(pending.size).toBe(0)
  })
})
