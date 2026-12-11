import { mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Agent, Inbox } from '@deepseek-ai/dsh-agent'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import { applyMemoryHooks } from '../src/hooks.ts'
import type { LiveSettings } from '../src/settings.ts'

const BLOCK = 'Access Claude-Mem Rules + Tools: ~/.claude-mem/RULES-AND-TOOLS.md\n\n### Nov 21, 2026\n1 12:20a ○ probe'

function settings(): LiveSettings {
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
  }
}

/** Flush the microtasks an async hook handler leaves behind. */
const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

interface Harness {
  readonly inject: ReturnType<typeof vi.fn>
  readonly context: ReturnType<typeof vi.fn>
  readonly debug: ReturnType<typeof vi.fn>
  readonly emit: (event: string, ...args: unknown[]) => void
}

/** Register the real hooks against a stand-in context, so the wiring is what runs. */
function harness(overrides: Partial<LiveSettings> = {}): Harness {
  const handlers: Record<string, ((...args: unknown[]) => unknown)[]> = {}
  const debug = vi.fn()
  const ctx = {
    on: (event: string, handler: (...args: unknown[]) => unknown) => {
      ;(handlers[event] ??= []).push(handler)
      return () => {}
    },
    logger: { debug },
  } as unknown as Parameters<typeof applyMemoryHooks>[0]
  const context = vi.fn(async () => BLOCK)
  const worker = { context } as unknown as Parameters<typeof applyMemoryHooks>[1]
  applyMemoryHooks(ctx, worker, () => ({ ...settings(), ...overrides }))
  return {
    inject: vi.fn(),
    context,
    debug,
    emit: (event, ...args) => {
      for (const handler of handlers[event] ?? []) handler(...args)
    },
  }
}

function fakeAgent(inject: ReturnType<typeof vi.fn>, id = 'session-1'): Agent {
  return { session: { id, header: { cwd: 'C:/work' } }, inject } as unknown as Agent
}

describe('injection wiring', () => {
  it('suppresses a compaction while the session-start block is still in flight', async () => {
    const { inject, context, debug, emit } = harness()
    const agent = fakeAgent(inject)

    emit('agent/created', { agent })
    await tick()
    expect(inject).toHaveBeenCalledTimes(1)

    emit('session/event', { id: 'session-1' }, { type: 'compaction/end', data: {} })
    await tick()
    expect(inject).toHaveBeenCalledTimes(1)
    expect(context).toHaveBeenCalledTimes(1)
    expect(debug).toHaveBeenCalledTimes(1)
    expect(String(debug.mock.calls[0]?.[0])).toContain('still in flight')
  })

  it('injects again once the queued message reaches the transcript', async () => {
    const { inject, emit } = harness()
    const agent = fakeAgent(inject)

    emit('agent/created', { agent })
    await tick()
    const id = (inject.mock.calls[0]?.[0] as { id?: string }).id

    emit('session/event', { id: 'session-1' }, { type: 'user/message', data: { id } })
    emit('session/event', { id: 'session-1' }, { type: 'compaction/end', data: {} })
    await tick()

    expect(inject).toHaveBeenCalledTimes(2)
  })
  /** Point the rules reader at a temp data directory for one test. */
  function withRulesFile(content: string | undefined): { restore: () => void } {
    const root = mkdtempSync(join(tmpdir(), 'dsh-rules-'))
    const previous = process.env.CLAUDE_MEM_DATA_DIR
    if (content !== undefined) writeFileSync(join(root, 'MY-RULES.md'), content)
    process.env.CLAUDE_MEM_DATA_DIR = root
    return {
      restore: () => {
        if (previous === undefined) delete process.env.CLAUDE_MEM_DATA_DIR
        else process.env.CLAUDE_MEM_DATA_DIR = previous
        rmSync(root, { recursive: true, force: true })
      },
    }
  }

  /** The text of the first injected message. */
  function injectedText(inject: ReturnType<typeof vi.fn>): string {
    const message = inject.mock.calls[0]?.[0] as { content?: { text?: string }[] } | undefined
    return message?.content?.[0]?.text ?? ''
  }

  it('puts the approved rules ahead of the block when the switch is on', async () => {
    const scope = withRulesFile('# My Rules\n\n- When writing code: discuss first.\n\n@~/.claude-mem/RULES-AND-TOOLS.md\n')
    try {
      const { inject, emit } = harness({ injectRules: true })
      emit('agent/created', { agent: fakeAgent(inject) })
      await tick()
      const text = injectedText(inject)
      expect(text.startsWith('# My Rules')).toBe(true)
      expect(text).toContain('discuss first')
      expect(text).toContain(BLOCK)
      expect(text).not.toContain('@~/.claude-mem/RULES-AND-TOOLS.md')
    } finally {
      scope.restore()
    }
  })

  it('leaves the block alone while the switch is off', async () => {
    const scope = withRulesFile('# My Rules\n\n- Keep replies short.\n')
    try {
      const { inject, emit } = harness()
      emit('agent/created', { agent: fakeAgent(inject) })
      await tick()
      expect(injectedText(inject)).toBe(BLOCK)
    } finally {
      scope.restore()
    }
  })

  it('reconciles durable nextStep across dispose and resume without stacking duplicates', async () => {
    const { context, emit } = harness()
    const nextStep: UserMessage[] = []
    const makeResumedAgent = () => {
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
        clear: vi.fn(),
        append: vi.fn(),
        prepend: vi.fn(),
        replace,
        remove,
        splice: vi.fn(),
      } as unknown as Inbox
      const agent = { session: { id: 'session-1', header: { cwd: 'C:/work' } }, inject, inbox } as unknown as Agent
      return { agent, inject, replace, remove }
    }

    // 1. First resume injects the initial block into the durable inbox.
    const first = makeResumedAgent()
    emit('agent/created', { agent: first.agent })
    await tick()
    expect(first.inject).toHaveBeenCalledTimes(1)
    expect(nextStep).toHaveLength(1)
    const firstId = nextStep[0]!.id

    // 2. Agent is disposed without canceling the durable inbox, then resumed with identical context.
    emit('agent/disposed', { agent: first.agent })
    const second = makeResumedAgent()
    emit('agent/created', { agent: second.agent })
    await tick()
    expect(second.inject).not.toHaveBeenCalled()
    expect(second.replace).not.toHaveBeenCalled()
    expect(nextStep).toHaveLength(1)
    expect(nextStep[0]?.id).toBe(firstId)

    // 3. Disposed again, worker now returns updated context: refreshed in place, still 1 item.
    emit('agent/disposed', { agent: second.agent })
    const updatedBlock = `${BLOCK}\n2 12:30a ○ fresh`
    context.mockResolvedValueOnce(updatedBlock)
    const third = makeResumedAgent()
    emit('agent/created', { agent: third.agent })
    await tick()
    expect(third.inject).not.toHaveBeenCalled()
    expect(third.replace).toHaveBeenCalledTimes(1)
    expect(nextStep).toHaveLength(1)
    expect(nextStep[0]?.content[0]).toEqual({ type: 'text', text: updatedBlock })
  })

  it('aborts injection if agent/disposed fires while worker.context is still pending', async () => {
    const { inject, context, emit } = harness()
    let release!: (value: string) => void
    context.mockImplementationOnce(
      () => new Promise<string>(resolve => {
        release = resolve
      }),
    )
    const agent = fakeAgent(inject)

    emit('agent/created', { agent })
    emit('agent/disposed', { agent })
    release(BLOCK)
    await tick()

    expect(inject).not.toHaveBeenCalled()
  })
})
describe('read gate wiring', () => {
  const roots: string[] = []

  function workspace(bytes: number): string {
    const root = mkdtempSync(join(tmpdir(), 'dsh-gate-'))
    roots.push(root)
    writeFileSync(join(root, 'big.ts'), 'x'.repeat(bytes))
    return root
  }

  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
  })

  /** Register the real hooks with the gate on and run one pre-execute. */
  async function gate(root: string, epochOf: (mtimeMs: number) => number) {
    const handlers: Record<string, ((...args: unknown[]) => unknown)[]> = {}
    const ctx = {
      on: (event: string, handler: (...args: unknown[]) => unknown) => {
        ;(handlers[event] ??= []).push(handler)
        return () => {}
      },
      logger: { debug: () => {} },
    } as unknown as Parameters<typeof applyMemoryHooks>[0]
    const file = join(root, 'big.ts')
    const byFile = vi.fn(async () => [{ id: 1, title: 'note', createdAtEpoch: epochOf(statSync(file).mtimeMs) }])
    const worker = { byFile } as unknown as Parameters<typeof applyMemoryHooks>[1]
    const base = settings()
    applyMemoryHooks(ctx, worker, () => ({ ...base, fileContextGate: true, autoStartWorker: false }))
    let allowed = false
    const next = async () => {
      allowed = true
      return { kind: 'allow' } as never
    }
    const exec = {
      name: 'read',
      arguments: { file_path: 'big.ts' },
      agent: { session: { id: 'session-1', header: { cwd: root } } },
    } as never
    const decision = await handlers['tools/pre-execute']![0]!(exec, next) as { kind?: string } | undefined
    return { decision, allowed }
  }

  it('denies a full read while the file is still covered by memory', async () => {
    const root = workspace(40 * 1024)
    const { decision, allowed } = await gate(root, mtimeMs => mtimeMs + 60_000)
    expect(allowed).toBe(false)
    expect(decision?.kind).toBe('deny')
  })

  it('lets the read through once the file changed after its notes', async () => {
    const root = workspace(40 * 1024)
    const { decision, allowed } = await gate(root, mtimeMs => mtimeMs - 1)
    expect(allowed).toBe(true)
    expect(decision?.kind).toBe('allow')
  })

  it('leaves a file under the gate size alone', async () => {
    const root = workspace(4 * 1024)
    const { allowed } = await gate(root, mtimeMs => mtimeMs + 60_000)
    expect(allowed).toBe(true)
  })
})
