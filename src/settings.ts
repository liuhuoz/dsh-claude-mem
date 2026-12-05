/**
 * Resolved settings the plugin acts on.
 *
 * Fields the settings page edits are declared `.volatile()` in the schema, so
 * schemastery hands the plugin a cell rather than a value: the host writes that
 * cell in place when the user edits the field, which is what makes an edit take
 * effect without remounting the plugin. Everything below therefore reads the
 * captured config lazily — at the moment a hook or a request needs the value,
 * never once at startup.
 * @module dsh-claude-mem/settings
 */

/** The in-session seats the read-only control can occupy; `none` hides it. */
export const SESSION_SEATS = ['composer', 'header', 'dock', 'none'] as const

/** One in-session seat choice. */
export type SessionSeat = (typeof SESSION_SEATS)[number]

/** Plain, resolved settings: what the rest of the plugin consumes. */
export interface LiveSettings {
  readonly baseUrl: string
  readonly project: string
  readonly platformSource: string
  readonly hookPath: string
  readonly ingest: boolean
  readonly summarize: boolean
  readonly autoStartWorker: boolean
  readonly workState: boolean
  /** Put claude-mem's approved My Rules into the session-start block. */
  readonly injectRules: boolean
  readonly fileContext: boolean
  readonly fileContextGate: boolean
  readonly fileContextTools: readonly string[]
  readonly subagents: boolean
  readonly smart: boolean
  readonly corpora: boolean
  readonly toolFilter: { readonly names: readonly string[] }
  readonly timeoutMs: number
  readonly dedupe: boolean
  /** The left-sidebar entry switch; off until the user turns it on. */
  readonly sidebarEntry: boolean
  /** Where the read-only control appears; a seat switched off is not registered. */
  readonly sessionSeat: SessionSeat
  readonly seatHero: boolean
}

/** Defaults mirroring the schema; used when a host hands over an empty config. */
const DEFAULTS = {
  baseUrl: '',
  project: '',
  platformSource: '',
  hookPath: '',
  ingest: true,
  summarize: true,
  autoStartWorker: true,
  workState: true,
  injectRules: false,
  fileContext: false,
  fileContextGate: false,
  subagents: true,
  smart: true,
  corpora: true,
  timeoutMs: 30_000,
  dedupe: true,
  sidebarEntry: false,
  sessionSeat: 'composer',
  seatHero: true,
} as const

/**
 * The platform identity this plugin writes into claude-mem.
 *
 * claude-mem keys a session on `(platform_source, content_session_id)` and
 * resolves every capture through that pair, so one session's writes must all
 * carry the same value. A live setting would let a toggle split one session
 * into two rows, which is why the identity is a constant and not a field.
 */
export const DSH_PLATFORM = 'dsh'

export const DEFAULT_TOOL_NAMES: readonly string[] = ['read', 'write', 'edit', 'bash', 'pwsh', 'subagent', 'subagent_fork']

/** The schema default is derived from these two lists, so they are the only place a default lives. */
export const DEFAULT_FILE_CONTEXT_TOOLS: readonly string[] = ['read']

/**
 * Read a possibly-volatile field. A `.volatile()` field arrives as a cell with
 * `get()`; anything else arrives as the value itself. A cell still carrying its
 * default is indistinguishable from a written one, so the default is applied
 * before the cell wrapper and never after.
 */
function read<T>(value: unknown, fallback: T): T {
  let current = value
  if (current !== null && typeof current === 'object' && typeof (current as { get?: unknown }).get === 'function') {
    current = (current as { get(): unknown }).get()
  }
  if (current === undefined || current === null) return fallback
  return current as T
}

function readText(value: unknown, fallback: string): string {
  const text = read<unknown>(value, fallback)
  return typeof text === 'string' ? text : fallback
}

function readFlag(value: unknown, fallback: boolean): boolean {
  const flag = read<unknown>(value, fallback)
  return typeof flag === 'boolean' ? flag : fallback
}

/** Read one in-session seat choice; an unknown value falls back. */
function readSeat(value: unknown, fallback: SessionSeat): SessionSeat {
  const current = read<unknown>(value, fallback)
  return typeof current === 'string' && (SESSION_SEATS as readonly string[]).includes(current)
    ? current as SessionSeat
    : fallback
}

function readStringList(value: unknown, fallback: readonly string[]): readonly string[] {
  const list = read<unknown>(value, undefined)
  if (!Array.isArray(list)) return fallback
  const strings = list.filter((name): name is string => typeof name === 'string')
  return strings.length === 0 ? fallback : strings
}

function readToolNames(value: unknown): readonly string[] {
  const filter = read<unknown>(value, undefined)
  if (filter === null || typeof filter !== 'object') return DEFAULT_TOOL_NAMES
  const names = (filter as { names?: unknown }).names
  const list = read<unknown>(names, undefined)
  if (!Array.isArray(list)) return DEFAULT_TOOL_NAMES
  const strings = list.filter((name): name is string => typeof name === 'string')
  return strings.length === 0 ? DEFAULT_TOOL_NAMES : strings
}

/**
 * Project the captured plugin config into plain settings.
 * @param raw - the config cordis resolved for this plugin instance.
 * @returns resolved settings, valid for this call only.
 */
export function resolveSettings(raw: unknown): LiveSettings {
  const source = (raw ?? {}) as Record<string, unknown>
  return {
    baseUrl: readText(source.baseUrl, DEFAULTS.baseUrl),
    project: readText(source.project, DEFAULTS.project),
    platformSource: readText(source.platformSource, DEFAULTS.platformSource),
    hookPath: readText(source.hookPath, DEFAULTS.hookPath),
    ingest: readFlag(source.ingest, DEFAULTS.ingest),
    summarize: readFlag(source.summarize, DEFAULTS.summarize),
    autoStartWorker: readFlag(source.autoStartWorker, DEFAULTS.autoStartWorker),
    workState: readFlag(source.workState, DEFAULTS.workState),
    injectRules: readFlag(source.injectRules, DEFAULTS.injectRules),
    fileContext: readFlag(source.fileContext, DEFAULTS.fileContext),
    fileContextGate: readFlag(source.fileContextGate, DEFAULTS.fileContextGate),
    fileContextTools: readStringList(source.fileContextTools, DEFAULT_FILE_CONTEXT_TOOLS),
    subagents: readFlag(source.subagents, DEFAULTS.subagents),
    smart: readFlag(source.smart, DEFAULTS.smart),
    corpora: readFlag(source.corpora, DEFAULTS.corpora),
    toolFilter: { names: readToolNames(source.toolFilter) },
    timeoutMs: read<number>(source.timeoutMs, DEFAULTS.timeoutMs),
    dedupe: readFlag(source.dedupe, DEFAULTS.dedupe),
    sidebarEntry: readFlag(source.sidebarEntry, DEFAULTS.sidebarEntry),
    sessionSeat: readSeat(source.sessionSeat, DEFAULTS.sessionSeat),
    seatHero: readFlag(source.seatHero, DEFAULTS.seatHero),
  }
}
