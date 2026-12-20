/**
 * Writing a merged rule back into claude-mem.
 *
 * claude-mem keeps rules as append-only `work_state_entries` rows under the
 * `my-rules` list and regenerates `MY-RULES.md` from the folded result. A merge
 * is two writes at once — the new rule and a `replaced` copy of every rule it
 * absorbs — so it cannot be expressed as consecutive calls to the worker's
 * one-rule-at-a-time API: a reader arriving between them would see the new rule
 * sitting beside the old ones. This module owns that one write, and it mirrors
 * the worker's own encoding so the result folds exactly like a rule saved by
 * claude-mem: the fourteen fields of one entry, the 2 000-character cap that
 * drops quotes from the tail, and the markdown the rules file carries.
 *
 * Host-only by construction: the page never opens the database, and the shared
 * projection in `rules-view.ts` stays free of Node built-ins.
 * @module dsh-claude-mem/rules-merge
 */

import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, relative, sep } from 'node:path'
import { myRulesDirectory } from './rules.js'
import type { RulesSnapshot } from './rules-view.js'

/** The work-state list claude-mem files rules under. */
export const RULES_LIST_NAME = 'my-rules'

/** Longest requirement the worker accepts, in characters. */
export const MERGE_THEN_LIMIT = 600

/** Longest condition the worker accepts, in characters. */
export const MERGE_WHEN_LIMIT = 300

/** Longest project or situation name the worker accepts, in characters. */
export const MERGE_SCOPE_LIMIT = 80

/** Longest single quote an entry carries, in characters. */
export const MERGE_QUOTE_LIMIT = 200

/** How many quotes one entry keeps. */
export const MERGE_QUOTE_KEEP = 3

/** Longest serialized entry the worker accepts, measured as JSON characters. */
export const MERGE_FIELDS_MAX = 2_000

/** Fewest and most rules one merge may absorb. */
export const MERGE_SOURCE_MIN = 2
export const MERGE_SOURCE_MAX = 20

/** Longest rule id the worker accepts. */
export const MERGE_SOURCE_ID_LIMIT = 80

/** Length of one rule's `mergeVersion` digest. */
export const MERGE_VERSION_LENGTH = 64

/** The tiers a rule can sit in, in the order the rules file groups them. */
export const RULE_TIER_ORDER = ['everywhere', 'project', 'situation'] as const

/** The scopes a merged rule can be written to. */
export type MergeTier = (typeof RULE_TIER_ORDER)[number]

/** A rule that comes after the user needs one, marked as such. */
export class RuleTooLongError extends Error {
  constructor() {
    super('This rule is too long to save. Shorten it.')
    this.name = 'RuleTooLongError'
  }
}

/** One quoted request, as a rule entry carries it. */
export interface MergeQuote {
  readonly quote: string
  /** The moment the quote was captured, in ISO form. */
  readonly atIso?: string
}

/** One rule entry, in the shape claude-mem writes. */
export interface MergeRuleInput {
  readonly ruleId: string
  readonly scopeTier: MergeTier
  readonly scopeName: string
  readonly when: string
  readonly then: string
  readonly setBy: string
  readonly status: string
  readonly source: string
  readonly replacedBy?: string | null
  readonly replacedAt?: string | null
  readonly timesSeen: number
  readonly latestAt?: string | null
  readonly quotes: readonly MergeQuote[]
  readonly quotesTotal?: number
}

/** The rule body the merge dialog submits. */
export interface MergeRuleDraft {
  readonly scopeTier: MergeTier
  readonly scopeName: string
  readonly when: string
  readonly then: string
}

/** The whole body of one merge request. */
export interface MergeRequest {
  readonly sourceRuleIds: readonly string[]
  readonly sourceVersions: readonly string[]
  readonly intoRuleId?: string
  readonly rule: MergeRuleDraft
}

/** Why a merge request was refused before any rule was read. */
export type MergeProblem = 'body' | 'sources' | 'versions' | 'rule'

/** One stored entry: the row id and its serialized fields. */
export interface StoredRuleRow {
  readonly id: number
  readonly fields: string
}

/** A validated merge request, or the field that failed. */
export type MergeRequestResult =
  | { readonly ok: true; readonly request: MergeRequest }
  | { readonly ok: false; readonly problem: MergeProblem }

/** Why a merge was refused after the stored rules were read. */
export type MergeConflict = {
  readonly ok: false
  readonly reason: 'missing' | 'status' | 'scope' | 'version' | 'target'
  readonly ruleId: string
}

/** The entries one merge appends, and the rules that follow from them. */
export interface MergePlan {
  readonly savedRuleId: string
  readonly entries: Record<string, unknown>[]
  readonly rules: Record<string, unknown>[]
}

/** A planned merge, or the conflict that stopped it. */
export type MergePlanResult = { readonly ok: true; readonly plan: MergePlan } | MergeConflict

/** The rules file as the merge writes it. */
export interface RulesFileRender {
  readonly markdown: string
  readonly approvedCount: number
}

/** claude-mem's evidence score: occurrences discounted by how old the newest is. */
export function mergeScore(timesSeen: number, latestAt: string, now = Date.now()): number {
  const parsed = Date.parse(latestAt)
  const days = Number.isFinite(parsed) ? Math.max(0, (now - parsed) / 86_400_000) : 365
  return timesSeen / (1 + days / 7)
}

/**
 * Cut one string to a character count without splitting a surrogate pair.
 *
 * Mirrors the worker's own clip: the ellipsis takes the last character's slot,
 * and a high surrogate that would be orphaned pulls the cut back one further.
 * @param text - the text to clip.
 * @param limit - the most characters to keep, ellipsis included.
 * @returns the text, clipped when it was too long.
 */
export function clipText(text: string, limit: number): string {
  if (text.length <= limit) return text
  let cut = Math.max(0, limit - 1)
  const before = text.charCodeAt(cut - 1)
  if (before >= 0xd800 && before <= 0xdbff) cut -= 1
  return `${text.slice(0, cut)}…`
}

/**
 * Serialize quotes the way a rule entry stores them: one line per quote, at
 * most three, each `YYYY-MM-DD HH:MM | text` in UTC.
 * @param quotes - the quotes to serialize.
 * @returns the newline-joined text, empty when there is nothing to store.
 */
export function formatQuotes(quotes: readonly MergeQuote[]): string {
  return quotes.slice(0, MERGE_QUOTE_KEEP).map(quote => {
    const parsed = quote.atIso === undefined ? Number.NaN : Date.parse(quote.atIso)
    const stamp = Number.isFinite(parsed) ? new Date(parsed).toISOString().slice(0, 16).replace('T', ' ') : ''
    return `${stamp} | ${clipText(quote.quote.replace(/\s+/g, ' ').trim(), MERGE_QUOTE_LIMIT)}`
  }).join('\n')
}

/**
 * Read the quotes back out of a stored entry.
 *
 * The worker keeps them as text, so an entry that is being re-written as
 * `replaced` has to be parsed before it can be encoded again. A line without
 * the datestamp keeps its quote and loses the timestamp, exactly as the worker
 * reads it.
 * @param value - the stored `quotes` field.
 * @returns the quotes, in the order they were stored.
 */
export function parseQuotes(value: unknown): MergeQuote[] {
  if (typeof value !== 'string') return []
  const out: MergeQuote[] = []
  for (const line of value.split(/\r?\n/)) {
    const match = /^(\d{4}-\d{2}-\d{2}(?: \d{2}:\d{2})?)?\s*\|\s*(.+)$/.exec(line.trim())
    if (match === null) continue
    const stamp = match[1]
    const quote = match[2]
    if (quote === undefined) continue
    const atIso = stamp === undefined ? undefined : `${stamp.replace(' ', 'T')}${stamp.length > 10 ? ':00Z' : ''}`
    out.push(atIso === undefined ? { quote } : { quote, atIso })
  }
  return out
}

/**
 * Encode one rule as the entry fields claude-mem stores.
 *
 * Field order and the trim match the worker's own encoder: quotes are kept
 * newest-first (at most three) and dropped from the tail while the serialized
 * entry is longer than the worker accepts, with `quotes_total` recording how
 * many there were. A requirement long enough to overflow on its own is refused
 * rather than silently cut.
 * @param input - the rule to encode.
 * @returns the fields object, ready to serialize.
 * @throws RuleTooLongError when the entry cannot fit even without quotes.
 */
export function ruleFields(input: MergeRuleInput): Record<string, unknown> {
  const fields: Record<string, unknown> = {
    task: `Rule: ${input.ruleId}`,
    rule_id: input.ruleId,
    scope_tier: input.scopeTier,
    scope_name: input.scopeTier === 'everywhere' ? 'Everywhere' : input.scopeName,
    when: input.when,
    then: input.then,
    set_by: input.setBy,
    status: input.status,
    source: input.source,
    replaced_by: input.replacedBy ?? null,
    replaced_at: input.replacedAt ?? null,
    quotes: formatQuotes(input.quotes),
    times_seen: input.timesSeen,
    latest_at: input.latestAt ?? null,
  }
  let kept = input.quotes.slice(0, MERGE_QUOTE_KEEP)
  const total = Math.max(input.quotes.length, input.quotesTotal ?? 0)
  if (total > kept.length) fields.quotes_total = total
  while (JSON.stringify(fields).length > MERGE_FIELDS_MAX && kept.length > 0) {
    kept = kept.slice(0, -1)
    fields.quotes = formatQuotes(kept)
    fields.quotes_total = total
  }
  if (JSON.stringify(fields).length > MERGE_FIELDS_MAX) throw new RuleTooLongError()
  return fields
}

/** One object, when the value is a plain one. */
function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function tierOf(value: unknown): MergeTier {
  return value === 'project' || value === 'situation' ? value : 'everywhere'
}

/** Normalize one quote's text the way claude-mem compares quotes. */
function normalizeQuoteKey(quote: string): string {
  return quote.trim().replace(/\s+/g, ' ').toLowerCase()
}

/** Parse the `files:` paths of a file rule, or null for any other condition. */
function fileRulePaths(when: string): string[] | null {
  const match = /^files\s*[:：](.*)$/is.exec(when.trim())
  if (match === null) return null
  const paths = (match[1] ?? '').split(/[,，]/).map(part => part.trim().replaceAll('\\', '/').replace(/^\.\//, ''))
  const invalid = paths.length > 12 || paths.some(part => part.length === 0 || part.length > 300 || /[:\r\n\0\[\]{}]/.test(part) || part.split('/').some(segment => segment.length === 0 || segment === '.' || segment === '..' || (segment.includes('**') && segment !== '**')))
  if (invalid) return []
  return [...new Set(paths)].sort()
}

/** The scope and trigger a merge requires its sources to share. */
function groupKeyOf(rule: { readonly scopeTier: MergeTier; readonly scopeName: string; readonly when: string }): string {
  const when = rule.when.trim()
  return JSON.stringify([
    rule.scopeTier,
    rule.scopeTier === 'everywhere' ? '' : rule.scopeName.trim(),
    fileRulePaths(when) ?? when,
  ])
}

/** Whether two rules may be merged together: same scope and same normalized trigger. */
export function sameMergeGroup(
  left: { readonly scopeTier: MergeTier; readonly scopeName: string; readonly when: string },
  right: { readonly scopeTier: MergeTier; readonly scopeName: string; readonly when: string },
): boolean {
  return groupKeyOf(left) === groupKeyOf(right)
}

/** The requirement as the rules file dedupe key sees it. */
function normalizedThen(then: string): string {
  return then.trim().replace(/\s+/g, ' ').replace(/[。.]$/, '')
}

/**
 * A deterministic version for one stored rule, used only by the old-worker fallback
 * (newer workers send their own `mergeVersion`).
 */
export function localRuleVersion(rule: MergeRuleInput): string {
  const canonical = {
    ruleId: rule.ruleId,
    scopeTier: rule.scopeTier,
    scopeName: rule.scopeTier === 'everywhere' ? 'Everywhere' : rule.scopeName,
    when: rule.when,
    then: rule.then,
    setBy: rule.setBy,
    status: rule.status,
    source: rule.source,
    replacedBy: rule.replacedBy ?? null,
    replacedAt: rule.replacedAt ?? null,
    timesSeen: rule.timesSeen,
    latestAt: rule.latestAt ?? null,
    quotes: rule.quotes.map(quote => ({ quote: quote.quote, ...(quote.atIso === undefined ? {} : { atIso: quote.atIso }) })),
    quotesTotal: rule.quotesTotal ?? 0,
  }
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex')
}

/** Version each current rule in the stored rows. */
export function mergeVersionsOf(rows: readonly StoredRuleRow[]): Map<string, string> {
  const versions = new Map<string, string>()
  for (const [ruleId, fields] of foldRules(rows)) {
    const rule = ruleOfFields(fields)
    if (rule !== undefined) versions.set(ruleId, localRuleVersion(rule))
  }
  return versions
}

/** Fill in the fallback version for rules whose old worker sent no `mergeVersion`. */
export function withLocalMergeVersions(snapshot: RulesSnapshot, rows: readonly StoredRuleRow[]): RulesSnapshot {
  if (snapshot.rules.length === 0) return snapshot
  const versions = mergeVersionsOf(rows)
  return {
    ...snapshot,
    rules: snapshot.rules.map(rule => {
      if (rule.mergeVersion !== undefined) return rule
      const version = versions.get(rule.id)
      return version === undefined ? rule : { ...rule, mergeVersion: version }
    }),
  }
}

/** Combine the quotes of the source rules the way the official merge does. */
export function mergeQuotes(sources: readonly MergeRuleInput[]): { readonly quotes: MergeQuote[]; readonly total: number } {
  const merged = new Map<string, MergeQuote>()
  for (const source of sources) {
    for (const quote of source.quotes) {
      const body = quote.quote.trim()
      if (body.length === 0) continue
      const key = normalizeQuoteKey(body)
      const existing = merged.get(key)
      const parsed = quote.atIso === undefined ? Number.NaN : Date.parse(quote.atIso)
      const existingParsed = existing?.atIso === undefined ? Number.NaN : Date.parse(existing.atIso)
      if (existing === undefined || (Number.isFinite(parsed) && (!Number.isFinite(existingParsed) || parsed > existingParsed))) {
        merged.set(key, quote.atIso === undefined ? { quote: body } : { quote: body, atIso: quote.atIso })
      }
    }
  }
  const ordered = [...merged.values()].sort((left, right) => (Date.parse(right.atIso ?? '') || 0) - (Date.parse(left.atIso ?? '') || 0))
  return { quotes: ordered.slice(0, MERGE_QUOTE_KEEP), total: ordered.length }
}

/** Aggregate occurrences with the official overlap discount. */
export function mergeTimesSeen(sources: readonly MergeRuleInput[]): number {
  const seen = new Set<string>()
  let total = 0
  for (const source of sources) {
    const own = new Set(source.quotes.map(quote => normalizeQuoteKey(quote.quote)).filter(token => token.length > 0))
    const overlap = [...own].filter(token => seen.has(token)).length
    const count = Math.max(1, source.timesSeen || 1)
    total = own.size > 0 && overlap === own.size
      ? Math.max(total, count)
      : total + Math.max(0, count - overlap)
    for (const token of own) seen.add(token)
  }
  return total
}

/** The newest source timestamp, or now when none parses. */
function mergeLatestAt(sources: readonly MergeRuleInput[], nowIso: string): string {
  let latest = Number.NaN
  for (const source of sources) {
    const parsed = source.latestAt === undefined || source.latestAt === null ? Number.NaN : Date.parse(source.latestAt)
    if (!Number.isFinite(parsed)) continue
    latest = Number.isFinite(latest) ? Math.max(latest, parsed) : parsed
  }
  return Number.isFinite(latest) ? new Date(latest).toISOString() : nowIso
}


/**
 * Fold the stored rows into the rule each id currently stands for.
 *
 * Entries are append-only: a later row for the same `rule_id` is a patch over
 * the earlier one, which is how claude-mem's own reader resolves them. Rules
 * appear in the order they were first written, so the fold is stable.
 * @param rows - the `my-rules` rows, oldest first.
 * @returns one effective fields object per rule id.
 */
export function foldRules(rows: readonly StoredRuleRow[]): Map<string, Record<string, unknown>> {
  const folded = new Map<string, Record<string, unknown>>()
  for (const row of rows) {
    let parsed: unknown
    try {
      parsed = JSON.parse(row.fields)
    } catch {
      continue
    }
    const item = record(parsed)
    const ruleId = text(item?.rule_id)
    if (item === undefined || ruleId === undefined || ruleId.length === 0) continue
    folded.set(ruleId, { ...(folded.get(ruleId) ?? {}), ...item })
  }
  return folded
}

/**
 * Read one folded entry as the encoder's input.
 * @param fields - the folded fields of one rule.
 * @returns the rule, or undefined when the entry carries no id or text.
 */
export function ruleOfFields(fields: Record<string, unknown>): MergeRuleInput | undefined {
  const ruleId = text(fields.rule_id)
  const then = text(fields.then)
  if (ruleId === undefined || then === undefined) return undefined
  const replacedBy = text(fields.replaced_by)
  const replacedAt = text(fields.replaced_at)
  const latestAt = text(fields.latest_at)
  return {
    ruleId,
    scopeTier: tierOf(fields.scope_tier),
    scopeName: text(fields.scope_name) ?? '',
    when: text(fields.when) ?? '',
    then,
    setBy: text(fields.set_by) ?? 'owner',
    status: text(fields.status) ?? 'on',
    source: text(fields.source) ?? 'you',
    replacedBy: replacedBy ?? null,
    replacedAt: replacedAt ?? null,
    timesSeen: count(fields.times_seen),
    latestAt: latestAt ?? null,
    quotes: parseQuotes(fields.quotes),
    quotesTotal: count(fields.quotes_total),
  }
}

/**
 * Validate one merge request before the database is touched.
 *
 * Mirrors the official request fields: sources, their versions, an optional
 * surviving rule, and the merged rule body. Unknown keys (notably `quotes`)
 * are refused.
 * @param raw - the parsed request body.
 * @returns the normalized request, or the field that failed.
 */
export function mergeRequestOf(raw: unknown): MergeRequestResult {
  const item = record(raw)
  if (item === undefined) return { ok: false, problem: 'body' }
  if (item.action !== undefined && item.action !== 'merge') return { ok: false, problem: 'body' }
  const allowed = new Set(['action', 'ruleId', 'sourceRuleIds', 'sourceVersions', 'intoRuleId', 'rule'])
  if (Object.keys(item).some(key => !allowed.has(key))) return { ok: false, problem: 'body' }
  const ids = item.sourceRuleIds
  if (!Array.isArray(ids) || ids.length < MERGE_SOURCE_MIN || ids.length > MERGE_SOURCE_MAX) return { ok: false, problem: 'sources' }
  if (ids.some(id => typeof id !== 'string' || id.length === 0 || id.length > MERGE_SOURCE_ID_LIMIT)) return { ok: false, problem: 'sources' }
  const sourceRuleIds = [...new Set(ids as string[])]
  if (sourceRuleIds.length !== ids.length) return { ok: false, problem: 'sources' }
  const versionItems = item.sourceVersions
  if (!Array.isArray(versionItems) || versionItems.length < MERGE_SOURCE_MIN || versionItems.length > MERGE_SOURCE_MAX) return { ok: false, problem: 'versions' }
  if (versionItems.some(version => typeof version !== 'string' || version.length !== MERGE_VERSION_LENGTH)) return { ok: false, problem: 'versions' }
  if (versionItems.length !== sourceRuleIds.length) return { ok: false, problem: 'versions' }
  const sourceVersions = versionItems as string[]
  let intoRuleId: string | undefined
  if (item.intoRuleId !== undefined) {
    if (typeof item.intoRuleId !== 'string' || item.intoRuleId.length === 0 || item.intoRuleId.length > MERGE_SOURCE_ID_LIMIT) return { ok: false, problem: 'sources' }
    if (!sourceRuleIds.includes(item.intoRuleId)) return { ok: false, problem: 'sources' }
    intoRuleId = item.intoRuleId
  }
  const rule = record(item.rule)
  if (rule === undefined) return { ok: false, problem: 'rule' }
  if (Object.keys(rule).some(key => !['scopeTier', 'scopeName', 'when', 'then'].includes(key))) return { ok: false, problem: 'rule' }
  const scopeTier = text(rule.scopeTier)
  if (scopeTier !== 'everywhere' && scopeTier !== 'project' && scopeTier !== 'situation') return { ok: false, problem: 'rule' }
  const when = text(rule.when)
  const then = text(rule.then)
  if (when === undefined || then === undefined) return { ok: false, problem: 'rule' }
  const scopeName = (text(rule.scopeName) ?? '').trim()
  if (scopeTier !== 'everywhere' && scopeName.length === 0) return { ok: false, problem: 'rule' }
  if (scopeName.length > MERGE_SCOPE_LIMIT || when.length > MERGE_WHEN_LIMIT) return { ok: false, problem: 'rule' }
  if (then.trim().length === 0 || then.length > MERGE_THEN_LIMIT) return { ok: false, problem: 'rule' }
  return {
    ok: true,
    request: {
      sourceRuleIds,
      sourceVersions,
      ...(intoRuleId === undefined ? {} : { intoRuleId }),
      rule: { scopeTier, scopeName, when: when.trim(), then: then.trim() },
    },
  }
}

/**
 * Plan the entries one merge appends.
 *
 * Every selected rule has to still be there, still be able to move, share the
 * same scope and trigger, and still match the versions the page sent. The
 * merged rule keeps the target rule's id when `intoRuleId` names one, otherwise
 * it gets a new `own_` id. Quotes, occurrence counts and the newest timestamp
 * are computed from the source rules the way the official merge does.
 * @param rows - the `my-rules` rows, oldest first.
 * @param request - the validated request.
 * @param now - the merge time, in epoch milliseconds.
 * @returns the planned entries, or the rule that blocked the merge.
 */
export function planMerge(rows: readonly StoredRuleRow[], request: MergeRequest, now = Date.now()): MergePlanResult {
  const folded = foldRules(rows)
  const sources: MergeRuleInput[] = []
  for (const id of request.sourceRuleIds) {
    const fields = folded.get(id)
    const rule = fields === undefined ? undefined : ruleOfFields(fields)
    if (rule === undefined) return { ok: false, reason: 'missing', ruleId: id }
    if (!['on', 'off', 'suggested'].includes(rule.status)) return { ok: false, reason: 'status', ruleId: id }
    sources.push(rule)
  }
  if (sources.length < MERGE_SOURCE_MIN) return { ok: false, reason: 'missing', ruleId: request.sourceRuleIds[0] ?? '' }
  const first = sources[0]
  if (first !== undefined) {
    for (const rule of sources) {
      if (!sameMergeGroup(first, rule)) return { ok: false, reason: 'scope', ruleId: rule.ruleId }
    }
  }
  if (request.sourceVersions.length !== sources.length) {
    return { ok: false, reason: 'version', ruleId: request.sourceRuleIds[0] ?? '' }
  }
  for (const [index, rule] of sources.entries()) {
    if (request.sourceVersions[index] !== localRuleVersion(rule)) {
      return { ok: false, reason: 'version', ruleId: rule.ruleId }
    }
  }
  let target: MergeRuleInput | undefined
  if (request.intoRuleId !== undefined) {
    target = sources.find(rule => rule.ruleId === request.intoRuleId)
    if (target === undefined) return { ok: false, reason: 'target', ruleId: request.intoRuleId }
  }
  const nowIso = new Date(now).toISOString()
  const savedRuleId = target !== undefined ? target.ruleId : `own_${randomBytes(6).toString('hex')}`
  const quoteMerge = mergeQuotes(sources)
  const quotesTotal = Math.max(quoteMerge.total, ...sources.map(rule => rule.quotesTotal ?? 0))
  const merged: MergeRuleInput = {
    ruleId: savedRuleId,
    scopeTier: request.rule.scopeTier,
    scopeName: request.rule.scopeTier === 'everywhere' ? 'Everywhere' : request.rule.scopeName.trim(),
    when: request.rule.when.trim(),
    then: request.rule.then.trim(),
    setBy: target !== undefined ? (target.setBy === 'learned' ? 'approved' : target.setBy) : 'owner',
    status: sources.every(rule => rule.status === 'off') ? 'off' : 'on',
    source: target?.source ?? 'you',
    replacedBy: null,
    replacedAt: null,
    timesSeen: mergeTimesSeen(sources),
    latestAt: mergeLatestAt(sources, nowIso),
    quotes: quoteMerge.quotes,
    quotesTotal,
  }
  const mergedFields = ruleFields(merged)
  const entries: Record<string, unknown>[] = [mergedFields]
  const effective = new Map(folded)
  for (const rule of sources) {
    if (rule.ruleId === savedRuleId) continue
    const replacedFields = ruleFields({ ...rule, status: 'replaced', replacedBy: savedRuleId, replacedAt: nowIso })
    entries.push(replacedFields)
    effective.set(rule.ruleId, replacedFields)
  }
  effective.set(savedRuleId, mergedFields)
  return { ok: true, plan: { savedRuleId, entries, rules: [...effective.values()] } }
}
/**
 * Render `MY-RULES.md` from the rules claude-mem would render.
 *
 * Matches the worker's own G8 renderer: only rules that are on and were set by
 * the owner or approved by them; duplicate renderings collapse to one key
 * preferring the owner's copy; groups are ordered by tier then name; within a
 * group the owner's rules come first and evidence breaks ties; only the
 * `When …:` form lowers the requirement's first letter.
 * @param rules - the folded rule fields, every status included.
 * @param importLine - the trailing `@` line; omitted means no import line.
 * @param now - the render time, for the evidence ordering.
 * @returns the markdown and how many rules it put in use.
 */
export function renderRulesFile(rules: Iterable<Record<string, unknown>>, importLine?: string, now = Date.now()): RulesFileRender {
  const deduped = new Map<string, MergeRuleInput>()
  for (const fields of rules) {
    const rule = ruleOfFields(fields)
    if (rule === undefined) continue
    if (rule.status !== 'on') continue
    if (rule.setBy !== 'owner' && rule.setBy !== 'approved') continue
    const key = JSON.stringify([groupKeyOf(rule), normalizedThen(rule.then)])
    const existing = deduped.get(key)
    if (existing === undefined || (rule.setBy === 'owner' && existing.setBy !== 'owner')) deduped.set(key, rule)
  }
  const live = [...deduped.values()]
  const groups = new Map<string, { tier: MergeTier; name: string; rules: MergeRuleInput[] }>()
  for (const rule of live) {
    const key = rule.scopeTier === 'everywhere' ? 'everywhere' : `${rule.scopeTier}:${rule.scopeName}`
    const group = groups.get(key) ?? { tier: rule.scopeTier, name: rule.scopeName, rules: [] }
    group.rules.push(rule)
    groups.set(key, group)
  }
  const ordered = [...groups.values()].sort((left, right) => {
    const byTier = RULE_TIER_ORDER.indexOf(left.tier) - RULE_TIER_ORDER.indexOf(right.tier)
    return byTier !== 0 ? byTier : left.name.localeCompare(right.name)
  })
  const lines = ['# My Rules', '', 'How I want agents to work. Written by claude-mem from the rules I set or approved in My Rules.']
  for (const group of ordered) {
    const heading = group.tier === 'project' ? `In ${group.name}` : group.tier === 'situation' ? group.name : 'Everywhere'
    lines.push('', `## ${heading}`, '')
    const rank = (rule: MergeRuleInput): number => (rule.setBy === 'owner' ? 0 : 1)
    group.rules.sort((left, right) => rank(left) - rank(right) || mergeScore(right.timesSeen, right.latestAt ?? '', now) - mergeScore(left.timesSeen, left.latestAt ?? '', now))
    for (const rule of group.rules) {
      if (rule.when.length > 0) {
        const then = rule.then.charAt(0).toLowerCase() + rule.then.slice(1)
        lines.push(`- When ${rule.when}: ${then}`)
      } else {
        lines.push(`- ${rule.then}`)
      }
    }
  }
  if (importLine !== undefined && importLine.length > 0) lines.push('', importLine)
  return { markdown: `${lines.join('\n')}\n`, approvedCount: live.length }
}
/** The file claude-mem keeps the rendered rules in. */
export const RULES_FILE_NAME = 'MY-RULES.md'

/** The file the rules file imports beside itself. */
export const RULES_AND_TOOLS_FILE = 'RULES-AND-TOOLS.md'

/**
 * Absolute path of the database claude-mem keeps its work state in.
 * @param env - process environment, injectable for tests.
 * @returns the path the plugin writes to.
 */
export function databasePath(env: Record<string, string | undefined> = process.env): string {
  return join(myRulesDirectory(env), 'claude-mem.db')
}

/** A path as the rules file writes it: relative to home, forward slashes. */
function homeRelative(path: string): string {
  const home = homedir()
  const rel = relative(home, path)
  if (rel.length === 0 || rel.startsWith('..')) return path.split(sep).join('/')
  return `~/${rel.split(sep).join('/')}`
}

/**
 * Read the rows that make up the rules list.
 * @param path - the database file.
 * @returns the rows, oldest first.
 */
export async function readRuleRows(path: string = databasePath()): Promise<StoredRuleRow[]> {
  const { DatabaseSync } = await import('node:sqlite')
  const database = new DatabaseSync(path, { readOnly: true })
  try {
    const statement = database.prepare('SELECT id, fields FROM work_state_entries WHERE list_name = ? ORDER BY id')
    const rows = statement.all(RULES_LIST_NAME) as readonly { id?: unknown; fields?: unknown }[]
    return rows.flatMap(row => {
      const id = typeof row.id === 'number' ? row.id : Number.NaN
      const fields = text(row.fields)
      if (!Number.isFinite(id) || fields === undefined) return []
      return [{ id, fields }]
    })
  } finally {
    database.close()
  }
}

/**
 * Append entries to the rules list in one transaction.
 *
 * The project is the one the existing rows carry, so a merge files its rows
 * where claude-mem would have filed them; a database without any confirms by
 * falling back to the home directory's name, which is what the worker uses.
 * @param path - the database file.
 * @param entries - the fields objects to append, in order.
 * @param now - the append time, in epoch milliseconds.
 * @returns the inserted row ids.
 * @throws when the database is locked past the timeout or the entry is refused.
 */
export async function appendRuleRows(path: string, entries: readonly Record<string, unknown>[], now = Date.now()): Promise<number[]> {
  if (entries.length === 0) return []
  const { DatabaseSync } = await import('node:sqlite')
  const database = new DatabaseSync(path)
  try {
    database.exec('PRAGMA busy_timeout = 5000')
    const latest = database.prepare("SELECT project FROM work_state_entries WHERE list_name = ? ORDER BY id DESC LIMIT 1").all(RULES_LIST_NAME) as readonly { project?: unknown }[]
    const project = text(latest[0]?.project) ?? basename(homedir())
    const createdAt = new Date(now).toISOString()
    database.exec('BEGIN IMMEDIATE')
    try {
      const insert = database.prepare('INSERT INTO work_state_entries (project, list_name, fields, created_at, created_at_epoch) VALUES (?, ?, ?, ?, ?)')
      const ids: number[] = []
      for (const fields of entries) {
        const result = insert.run(project, RULES_LIST_NAME, JSON.stringify(fields), createdAt, now)
        ids.push(Number(result.lastInsertRowid))
      }
      database.exec('COMMIT')
      return ids
    } catch (error) {
      database.exec('ROLLBACK')
      throw error
    }
  } finally {
    database.close()
  }
}

/**
 * The `@` import line the rules file ends with.
 *
 * The existing file is the authority: claude-mem writes that line, and keeping
 * it verbatim means a merge never rewrites how Claude Code finds the companion
 * file. A file that has none falls back to the path beside it.
 * @param path - the rules file.
 * @returns the line to append, `@` included.
 */
export async function rulesImportLine(path: string): Promise<string> {
  try {
    const existing = await readFile(path, 'utf8')
    const found = existing.split(/\r?\n/).map(line => line.trim()).filter(line => line.startsWith('@')).pop()
    if (found !== undefined && found.length > 1) return found
  } catch {
    /* the file is regenerated from scratch below */
  }
  return `@${homeRelative(join(dirname(path), RULES_AND_TOOLS_FILE)).replaceAll(' ', '\\ ')}`
}

/**
 * Write the rules file atomically: a sibling temporary file, then a rename.
 * @param path - the rules file.
 * @param markdown - the text to write.
 */
export async function writeRulesFile(path: string, markdown: string): Promise<void> {
  const directory = dirname(path)
  await mkdir(directory, { recursive: true })
  const temporary = join(directory, `.MY-RULES.md.${randomUUID()}.tmp`)
  try {
    await writeFile(temporary, markdown, { encoding: 'utf8', mode: 0o644, flag: 'wx' })
    await rename(temporary, path)
  } catch (error) {
    await unlink(temporary).catch(() => undefined)
    throw error
  }
}

/** What one merge did, for the route to report. */
export interface MergeOutcome {
  readonly savedRuleId: string
  readonly rulesPath: string
  readonly rowIds: readonly number[]
  readonly approvedCount: number
}

/**
 * Apply one merge: plan it, append it in one transaction, then rewrite the file.
 *
 * The file is rendered from the merged rows rather than from a worker read, so
 * a stale worker view cannot drop the rule that was just written.
 * @param request - the validated request.
 * @param options - the database path and rules path, defaulting to claude-mem's.
 * @returns what was written.
 * @throws RuleTooLongError when the merged text cannot be stored.
 */
export async function applyMerge(
  request: MergeRequest,
  options: { readonly databasePath?: string; readonly rulesPath?: string; readonly now?: number } = {},
): Promise<MergeOutcome | MergeConflict> {
  const now = options.now ?? Date.now()
  const rows = await readRuleRows(options.databasePath ?? databasePath())
  const planned = planMerge(rows, request, now)
  if (!planned.ok) return planned
  const database = options.databasePath ?? databasePath()
  const rulesPath = options.rulesPath ?? join(dirname(database), RULES_FILE_NAME)
  const rowIds = await appendRuleRows(database, planned.plan.entries, now)
  const rendered = renderRulesFile(planned.plan.rules, await rulesImportLine(rulesPath), now)
  await writeRulesFile(rulesPath, rendered.markdown)
  return { savedRuleId: planned.plan.savedRuleId, rulesPath, rowIds, approvedCount: rendered.approvedCount }
}
