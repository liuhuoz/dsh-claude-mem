/**
 * The My Rules snapshot the panel renders, projected from the worker's payload.
 *
 * claude-mem publishes rules inside its work-view overview (`model.rules`); the
 * browser half cannot read that response itself, and it does not need the other
 * ninety percent of the payload. This module owns the projection, the evidence
 * strength claude-mem uses, the evidence walk a merge offers, and nothing else:
 * no Node built-ins, so the client bundle can carry it unchanged.
 * @module dsh-claude-mem/rules-view
 */

/** How strongly the evidence supports a suggestion. */
export type RuleStrength = 'strong' | 'steady' | 'light'

/** One quoted request that the learning run used as evidence. */
export interface RuleQuote {
  readonly quote: string
  readonly at: string
  /** The same moment as `at`, in ISO form: what ordering compares. */
  readonly atIso?: string
  readonly kind: string
}

/** One rule, flattened from the worker's record. */
export interface RuleView {
  readonly id: string
  readonly then: string
  readonly when: string
  readonly scopeTier: 'everywhere' | 'project' | 'situation'
  readonly scopeName: string
  readonly status: string
  readonly setBy: string
  readonly kind: string
  readonly source: string
  readonly timesSeen: number
  readonly latestDaysAgo: number
  readonly latestAt: string
  /** The same moment as `latestAt`, in ISO form. */
  readonly latestAtIso?: string
  /** The rule that replaced this one, when the chain has moved on. */
  readonly replacedBy?: string
  readonly quotes: readonly RuleQuote[]
  readonly quotesOmitted: number
}

/** One scope a rule can sit in. */
export interface RuleScopeView {
  readonly id: string
  readonly tier: 'everywhere' | 'project' | 'situation'
  readonly name: string
}

/** The generated file's state, as the worker reports it. */
export interface RulesFileView {
  readonly path: string
  readonly approvedCount: number
  readonly loadedInClaudeCode: boolean
}

/** Counters from the last learning run. */
export interface RulesLearningView {
  readonly preferencesFound: number
  readonly newSuggestions: number
  readonly reviewsRead: number
}

/** Everything one tab render needs. */
export interface RulesSnapshot {
  readonly rules: readonly RuleView[]
  readonly ruleScopes: readonly RuleScopeView[]
  readonly rulesFile: RulesFileView | null
  readonly rulesLearning: RulesLearningView | null
  readonly fetchedAt: number
}

/** The tiers a rule can belong to, in the order the file groups them. */
export const RULE_TIERS = ['everywhere', 'project', 'situation'] as const

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function tierOf(scopeId: string, scopeName: string): 'everywhere' | 'project' | 'situation' {
  const head = scopeId.split(':')[0]
  if (head === 'project' || head === 'situation') return head
  return scopeName.length > 0 && scopeName !== 'Everywhere' ? 'project' : 'everywhere'
}

function quotesOf(value: unknown): RuleQuote[] {
  if (!Array.isArray(value)) return []
  const out: RuleQuote[] = []
  for (const entry of value) {
    const item = record(entry)
    const quote = text(item?.quote)
    if (quote.length === 0) continue
    const atIso = text(item?.atIso)
    out.push({ quote, at: text(item?.at), kind: text(item?.kind), ...(atIso.length === 0 ? {} : { atIso }) })
  }
  return out
}

/**
 * claude-mem's own evidence score: occurrences discounted by how long ago the
 * newest one was, so four old hits weigh less than four recent ones.
 */
export function ruleScore(timesSeen: number, latestDaysAgo: number): number {
  return timesSeen / (1 + Math.max(0, latestDaysAgo) / 7)
}

/**
 * Bucket that score the way claude-mem does: three bars for strong evidence,
 * two for steady, one for light.
 */
export function ruleStrength(timesSeen: number, latestDaysAgo: number): RuleStrength {
  const score = ruleScore(timesSeen, latestDaysAgo)
  if (score >= 4) return 'strong'
  if (score >= 1.5) return 'steady'
  return 'light'
}

/** Read one rule record, or undefined when it has no id or text to show. */
function ruleOf(value: unknown): RuleView | undefined {
  const item = record(value)
  if (item === undefined) return undefined
  const id = text(item.id)
  const then = text(item.then)
  if (id.length === 0 || then.length === 0) return undefined
  const scopeName = text(item.scopeName)
  const latestAtIso = text(item.latestAtIso)
  // The worker publishes { ruleId }, but an earlier release may send the bare id.
  const replacedBy = typeof item.replacedBy === 'string' ? item.replacedBy : text(record(item.replacedBy)?.ruleId)
  return {
    id,
    then,
    when: text(item.when),
    scopeTier: tierOf(text(item.scopeId), scopeName),
    scopeName: scopeName === 'Everywhere' ? '' : scopeName,
    status: text(item.status),
    setBy: text(item.setBy),
    kind: text(item.kind),
    source: text(item.source),
    timesSeen: count(item.timesSeen),
    latestDaysAgo: count(item.latestDaysAgo),
    latestAt: text(item.latestAt),
    ...(latestAtIso.length === 0 ? {} : { latestAtIso }),
    ...(replacedBy === undefined || replacedBy.length === 0 ? {} : { replacedBy }),
    quotes: quotesOf(item.quotes),
    quotesOmitted: count(item.quotesOmitted),
  }
}

function scopeOf(value: unknown): RuleScopeView | undefined {
  const item = record(value)
  const id = text(item?.id)
  if (item === undefined || id.length === 0) return undefined
  const tier = text(item.tier)
  return {
    id,
    tier: tier === 'project' || tier === 'situation' ? tier : 'everywhere',
    name: text(item.name),
  }
}

function fileOf(value: unknown): RulesFileView | null {
  const item = record(value)
  if (item === undefined) return null
  return {
    path: text(item.path),
    approvedCount: count(item.approvedCount),
    loadedInClaudeCode: item.loadedInClaudeCode === true,
  }
}

function learningOf(value: unknown): RulesLearningView | null {
  const item = record(value)
  if (item === undefined) return null
  return {
    preferencesFound: count(item.preferencesFound),
    newSuggestions: count(item.newSuggestions),
    reviewsRead: count(item.reviewsRead),
  }
}

/**
 * Project the worker's overview into the tab's snapshot.
 *
 * Both shapes are accepted: the payload claude-mem 17.2.x sends nests the data
 * under `model`, while earlier releases put it at the top level. A payload with
 * no rules array is not a snapshot — the caller reports that as an unavailable
 * worker rather than an empty list.
 * @param raw - the worker's JSON response.
 * @param now - the fetch time recorded on the snapshot.
 * @returns the snapshot, or undefined when the payload is not one.
 */
export function parseRulesSnapshot(raw: unknown, now = Date.now()): RulesSnapshot | undefined {
  const outer = record(raw)
  if (outer === undefined) return undefined
  const model = record(outer.model) ?? outer
  const rules = model.rules
  if (!Array.isArray(rules)) return undefined
  const scopes = Array.isArray(model.ruleScopes) ? model.ruleScopes : []
  return {
    rules: rules.map(ruleOf).filter((rule): rule is RuleView => rule !== undefined),
    ruleScopes: scopes.map(scopeOf).filter((scope): scope is RuleScopeView => scope !== undefined),
    rulesFile: fileOf(model.rulesFile),
    rulesLearning: learningOf(model.rulesLearning),
    fetchedAt: now,
  }
}

/** How many generations above the selected rules the evidence walk may climb. */
export const EVIDENCE_MAX_DEPTH = 3

/** How many distinct quotes one merge offers as evidence. */
export const EVIDENCE_LIMIT = 12

/** One distinct quote offered as evidence for a merge. */
export interface RuleEvidence {
  readonly quote: string
  readonly at: string
  /** The same moment as `at`, in ISO form: what ordering compares. */
  readonly atIso?: string
  readonly kind: string
  /** True when the quote came from a rule the selection replaced, not from the selection itself. */
  readonly fromAncestor: boolean
}

function quotedAt(quote: RuleQuote): number {
  const parsed = quote.atIso === undefined ? Number.NaN : Date.parse(quote.atIso)
  return Number.isFinite(parsed) ? parsed : 0
}

/**
 * Collect the distinct quotes behind a selection of rules.
 *
 * A merged rule inherits the evidence of every rule it replaces, so the walk
 * follows `replacedBy` backwards: the selected rules are the first layer, then
 * the rules that named them as their replacement, and so on. Each layer is read
 * newest-first and stops as soon as `limit` distinct quotes are in hand or
 * `maxDepth` generations have been walked; a shared `visited` set keeps a
 * corrupt cycle from looping. Only quotes are inherited — a superseded rule's
 * own `when`/`then` stays out, so a requirement the owner already edited away
 * cannot come back through the chain.
 * @param rules - every rule in the snapshot, replaced ones included.
 * @param sourceIds - the rules the merge was started from.
 * @param maxDepth - how many generations above the selection to walk.
 * @param limit - the most distinct quotes to return.
 * @returns the quotes, each once, parents marked with `fromAncestor`.
 */
export function collectRuleEvidence(
  rules: readonly RuleView[],
  sourceIds: readonly string[],
  maxDepth = EVIDENCE_MAX_DEPTH,
  limit = EVIDENCE_LIMIT,
): RuleEvidence[] {
  const byId = new Map(rules.map(rule => [rule.id, rule]))
  // A rule's replacement names it as replaced, so the edge points from the older
  // rule to the newer one and the walk follows it the other way.
  const ancestors = new Map<string, RuleView[]>()
  for (const rule of rules) {
    const target = rule.replacedBy
    if (target === undefined || target.length === 0) continue
    const list = ancestors.get(target)
    if (list === undefined) ancestors.set(target, [rule])
    else list.push(rule)
  }
  const evidence: RuleEvidence[] = []
  const seen = new Set<string>()
  const visited = new Set<string>()
  let layer: RuleView[] = []
  for (const id of sourceIds) {
    const rule = byId.get(id)
    if (rule === undefined || visited.has(rule.id)) continue
    visited.add(rule.id)
    layer.push(rule)
  }
  for (let depth = 0; depth <= maxDepth && layer.length > 0; depth += 1) {
    const quotes: RuleQuote[] = []
    for (const rule of layer) quotes.push(...rule.quotes)
    quotes.sort((a, b) => quotedAt(b) - quotedAt(a))
    for (const quote of quotes) {
      const key = quote.quote.trim()
      if (key.length === 0 || seen.has(key)) continue
      seen.add(key)
      evidence.push({
        quote: quote.quote,
        at: quote.at,
        kind: quote.kind,
        fromAncestor: depth > 0,
        ...(quote.atIso === undefined ? {} : { atIso: quote.atIso }),
      })
      if (evidence.length >= limit) return evidence
    }
    const next: RuleView[] = []
    for (const rule of layer) {
      for (const ancestor of ancestors.get(rule.id) ?? []) {
        if (visited.has(ancestor.id)) continue
        visited.add(ancestor.id)
        next.push(ancestor)
      }
    }
    layer = next
  }
  return evidence
}

