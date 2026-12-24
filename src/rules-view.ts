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
  readonly where?: string
}

/** The rule this one was replaced by, as claude-mem reports it. */
export interface RuleReplacement {
  readonly ruleId: string
  readonly at: string | null
  readonly atIso?: string
}

/** One rule claude-mem considers similar to this one. */
export interface RuleSimilar {
  readonly ruleId: string
  readonly score: number
  readonly semantic?: boolean
  readonly status: string
  readonly when: string
  readonly then: string
}

/** One rule, flattened from the worker's record. */
export interface RuleView {
  readonly id: string
  readonly scopeId: string
  readonly then: string
  readonly when: string
  /** UI-only derived scope tier, looked up from `ruleScopes` through `scopeId`. */
  readonly scopeTier: 'everywhere' | 'project' | 'situation'
  /** UI-only derived scope name, looked up from `ruleScopes` through `scopeId`. */
  readonly scopeName: string
  readonly status: string
  readonly setBy: string
  readonly source: string
  readonly timesSeen: number
  readonly latestDaysAgo: number
  readonly latestAt: string
  /** The same moment as `latestAt`, in ISO form. */
  readonly latestAtIso?: string
  /** The rule that replaced this one, when the chain has moved on. */
  readonly replacedBy?: RuleReplacement
  readonly quotes: readonly RuleQuote[]
  readonly quotesOmitted: number
  /** Version of the rule the merge request carries back as `sourceVersions`. */
  readonly mergeVersion?: string
  readonly similarTo?: readonly RuleSimilar[]
  readonly records?: readonly Record<string, unknown>[]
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
  readonly closeToRejected?: readonly Record<string, unknown>[]
}

/** Everything one tab render needs. */
export interface RulesSnapshot {
  readonly rules: readonly RuleView[]
  readonly ruleScopes: readonly RuleScopeView[]
  readonly rulesFile: RulesFileView | null
  readonly rulesLearning: RulesLearningView | null
  readonly rulesReadError?: string | null
  readonly progressRun?: Record<string, unknown> | null
  readonly fetchedAt: number
}

/** The tiers a rule can belong to, in the order the file groups them. */
export const RULE_TIERS = ['everywhere', 'project', 'situation'] as const

/** The parts of a rule that decide whether two rules can be merged. */
export interface MergeScope {
  readonly scopeTier: 'everywhere' | 'project' | 'situation'
  readonly scopeName: string
  readonly when: string
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function tierOf(scopeId: string): 'everywhere' | 'project' | 'situation' {
  const head = scopeId.split(':')[0]
  return head === 'project' || head === 'situation' ? head : 'everywhere'
}

function quotesOf(value: unknown): RuleQuote[] {
  if (!Array.isArray(value)) return []
  const out: RuleQuote[] = []
  for (const entry of value) {
    const item = record(entry)
    const quote = text(item?.quote)
    if (quote.length === 0) continue
    const atIso = text(item?.atIso)
    const where = text(item?.where)
    out.push({
      quote,
      at: text(item?.at),
      kind: text(item?.kind),
      ...(atIso.length === 0 ? {} : { atIso }),
      ...(where.length === 0 ? {} : { where }),
    })
  }
  return out
}

function replacementOf(value: unknown): RuleReplacement | undefined {
  if (typeof value === 'string') return value.length > 0 ? { ruleId: value, at: null } : undefined
  const item = record(value)
  if (item === undefined) return undefined
  const ruleId = text(item.ruleId)
  if (ruleId.length === 0) return undefined
  const at = typeof item.at === 'string' ? item.at : null
  const atIso = text(item.atIso)
  return { ruleId, at, ...(atIso.length === 0 ? {} : { atIso }) }
}

function similarToOf(value: unknown): RuleSimilar[] | undefined {
  if (!Array.isArray(value)) return undefined
  const out: RuleSimilar[] = []
  for (const entry of value) {
    const item = record(entry)
    if (item === undefined) continue
    const ruleId = text(item.ruleId)
    const score = typeof item.score === 'number' && Number.isFinite(item.score) ? item.score : undefined
    if (ruleId.length === 0 || score === undefined) continue
    out.push({
      ruleId,
      score,
      ...(item.semantic === true ? { semantic: true } : {}),
      status: text(item.status),
      when: text(item.when),
      then: text(item.then),
    })
  }
  return out.length === 0 ? undefined : out
}

function recordsOf(value: unknown): Record<string, unknown>[] | undefined {
  if (!Array.isArray(value)) return undefined
  const out: Record<string, unknown>[] = []
  for (const entry of value) {
    const item = record(entry)
    if (item !== undefined) out.push(item)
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
function ruleOf(value: unknown, scopes: ReadonlyMap<string, RuleScopeView>): RuleView | undefined {
  const item = record(value)
  if (item === undefined) return undefined
  const id = text(item.id)
  const then = text(item.then)
  if (id.length === 0 || then.length === 0) return undefined
  const scopeId = text(item.scopeId)
  const scope = scopes.get(scopeId)
  const scopeTier = scope?.tier ?? tierOf(scopeId)
  const scopeName = scopeTier === 'everywhere' ? '' : scope?.name ?? ''
  const latestAtIso = text(item.latestAtIso)
  const replacedBy = replacementOf(item.replacedBy)
  const mergeVersion = text(item.mergeVersion)
  const similarTo = similarToOf(item.similarTo)
  const records = recordsOf(item.records)
  return {
    id,
    scopeId,
    then,
    when: text(item.when),
    scopeTier,
    scopeName,
    status: text(item.status),
    setBy: text(item.setBy),
    source: text(item.source),
    timesSeen: count(item.timesSeen),
    latestDaysAgo: count(item.latestDaysAgo),
    latestAt: text(item.latestAt),
    ...(latestAtIso.length === 0 ? {} : { latestAtIso }),
    ...(replacedBy === undefined ? {} : { replacedBy }),
    quotes: quotesOf(item.quotes),
    quotesOmitted: count(item.quotesOmitted),
    ...(mergeVersion.length === 0 ? {} : { mergeVersion }),
    ...(similarTo === undefined ? {} : { similarTo }),
    ...(records === undefined ? {} : { records }),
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
  const closeToRejected = Array.isArray(item.closeToRejected)
    ? item.closeToRejected.flatMap(entry => {
      const entryItem = record(entry)
      return entryItem === undefined ? [] : [entryItem]
    })
    : undefined
  return {
    preferencesFound: count(item.preferencesFound),
    newSuggestions: count(item.newSuggestions),
    reviewsRead: count(item.reviewsRead),
    ...(closeToRejected === undefined ? {} : { closeToRejected }),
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
  const ruleScopes = scopes.map(scopeOf).filter((scope): scope is RuleScopeView => scope !== undefined)
  const scopeMap = new Map(ruleScopes.map(scope => [scope.id, scope]))
  const rulesReadError = typeof model.rulesReadError === 'string'
    ? model.rulesReadError
    : model.rulesReadError === null ? null : undefined
  const progressRunItem = record(model.progressRun)
  const progressRun = model.progressRun === null ? null : progressRunItem
  return {
    rules: rules.map(rule => ruleOf(rule, scopeMap)).filter((rule): rule is RuleView => rule !== undefined),
    ruleScopes,
    rulesFile: fileOf(model.rulesFile),
    rulesLearning: learningOf(model.rulesLearning),
    ...(rulesReadError === undefined ? {} : { rulesReadError }),
    ...(progressRun === undefined ? {} : { progressRun }),
    fetchedAt: now,
  }
}

/** Parse the `files:` paths of a file rule, or null for any other condition. */
export function fileRulePaths(when: string): string[] | null {
  const match = /^files\s*[:：](.*)$/is.exec(when.trim())
  if (match === null) return null
  const paths = (match[1] ?? '').split(/[,，]/).map(part => part.trim().replaceAll('\\', '/').replace(/^\.\//, ''))
  const invalid = paths.length > 12 || paths.some(part => part.length === 0 || part.length > 300 || /[:\r\n\0\[\]{}]/.test(part) || part.split('/').some(segment => segment.length === 0 || segment === '.' || segment === '..' || (segment.includes('**') && segment !== '**')))
  if (invalid) return []
  return [...new Set(paths)].sort()
}

/** The scope and trigger two merge sources must share. */
export function mergeGroupKey(rule: MergeScope): string {
  const when = rule.when.trim()
  return JSON.stringify([
    rule.scopeTier,
    rule.scopeTier === 'everywhere' ? '' : rule.scopeName.trim(),
    fileRulePaths(when) ?? when,
  ])
}

/** Whether two rules may be merged together. */
export function sameMergeGroup(left: MergeScope, right: MergeScope): boolean {
  return mergeGroupKey(left) === mergeGroupKey(right)
}

/** Whether a rule carries everything a merge source needs. */
export function ruleMergeable(rule: RuleView): boolean {
  return (rule.status === 'on' || rule.status === 'off' || rule.status === 'suggested') && rule.mergeVersion !== undefined
}

/** Whether a rule can be added beside the first picked source. */
export function ruleSelectableForMerge(rule: RuleView, anchor: RuleView | undefined): boolean {
  return ruleMergeable(rule) && (anchor === undefined || sameMergeGroup(rule, anchor))
}

/** Whether at least two mergeable rules share a scope and trigger. */
export function hasMergePair(rules: readonly RuleView[]): boolean {
  const eligible = rules.filter(ruleMergeable)
  for (let left = 0; left < eligible.length; left += 1) {
    for (let right = left + 1; right < eligible.length; right += 1) {
      const a = eligible[left]
      const b = eligible[right]
      if (a !== undefined && b !== undefined && sameMergeGroup(a, b)) return true
    }
  }
  return false
}

/** One group of mutually similar active rules that can be merged together. */
export interface SimilarMergeGroup {
  /** First rule of the group; a merge launched from the group keeps its id. */
  readonly anchorId: string
  /** Every rule in the group, anchor first: the order of `sourceRuleIds`. */
  readonly ruleIds: readonly string[]
  /** Whether any rule in the group calls another member semantically similar. */
  readonly semantic: boolean
  /** Highest similarity score among the pairs in the group. */
  readonly score: number
}

/** The entry linking two rules, preferring the left rule's own `similarTo`. */
function similarBetween(left: RuleView, right: RuleView): RuleSimilar | undefined {
  const direct = left.similarTo?.find(entry => entry.ruleId === right.id)
  if (direct !== undefined) return direct
  return right.similarTo?.find(entry => entry.ruleId === left.id)
}

/** The largest group of merge sources the worker accepts. */
const MERGE_GROUP_LIMIT = 20

/**
 * Group active rules claude-mem calls similar into disjoint merge candidates.
 *
 * Mirrors the official work-view grouping: only enabled rules take part, both
 * rules must share a scope and trigger, the link is read in either direction,
 * rules are picked by match count then occurrences, and one rule belongs to at
 * most one group. Each group is capped at the worker's 20 merge sources.
 */
export function similarMergeGroups(rules: readonly RuleView[]): SimilarMergeGroup[] {
  const candidates = rules.filter(rule => rule.status === 'on' && ruleMergeable(rule))
  const ranked = candidates.map((rule, index) => {
    const matches: { readonly other: RuleView; readonly entry: RuleSimilar }[] = []
    for (const other of candidates) {
      if (other === rule || other.id === rule.id) continue
      if (!sameMergeGroup(rule, other)) continue
      const entry = similarBetween(rule, other)
      if (entry !== undefined) matches.push({ other, entry })
    }
    matches.sort((left, right) => Number(right.entry.semantic === true) - Number(left.entry.semantic === true) || right.entry.score - left.entry.score)
    return { rule, matches, index }
  })
  ranked.sort((left, right) => right.matches.length - left.matches.length || right.rule.timesSeen - left.rule.timesSeen || left.index - right.index)
  const grouped = new Set<string>()
  const groups: SimilarMergeGroup[] = []
  for (const { rule, matches } of ranked) {
    if (grouped.has(rule.id)) continue
    const members: RuleView[] = [rule]
    for (const match of matches) {
      if (members.length >= MERGE_GROUP_LIMIT) break
      if (grouped.has(match.other.id)) continue
      members.push(match.other)
    }
    if (members.length < 2) continue
    for (const member of members) grouped.add(member.id)
    const ids = new Set(members.map(member => member.id))
    const semantic = members.some(member => (member.similarTo ?? []).some(entry => entry.semantic === true && entry.ruleId !== member.id && ids.has(entry.ruleId)))
    let best = 0
    for (let left = 0; left < members.length; left += 1) {
      for (let right = left + 1; right < members.length; right += 1) {
        const a = members[left]
        const b = members[right]
        if (a === undefined || b === undefined) continue
        const entry = similarBetween(a, b)
        if (entry !== undefined && entry.score > best) best = entry.score
      }
    }
    groups.push({
      anchorId: rule.id,
      ruleIds: members.map(member => member.id),
      semantic,
      score: Math.round(best * 100) / 100,
    })
  }
  return groups
}

/** The candidate group a picked selection currently equals, in any click order. */
export function activeSimilarGroup(
  groups: readonly SimilarMergeGroup[],
  picked: readonly string[],
): SimilarMergeGroup | undefined {
  return groups.find(group => group.ruleIds.length === picked.length && group.ruleIds.every(id => picked.includes(id)))
}

/** The pieces of a source rule the merge dialog edits. */
export interface MergeDraftSource {
  readonly id: string
  readonly then: string
}

/** The merge dialog's kept-target and requirement draft state. */
export interface MergeDraft {
  /** Source kept as the merged rule; absent when the merge will create a new rule. */
  readonly keepId?: string
  /** The requirement text in the editor. */
  readonly then: string
  /** An edited requirement overwritten by an adoption, available to restore once. */
  readonly undo?: string
}

/**
 * Start the dialog from its kept rule when there is one, otherwise from the
 * longest requirement so the editor carries the most detail.
 */
export function initialMergeDraft(sources: readonly MergeDraftSource[], keepId?: string): MergeDraft {
  const kept = keepId === undefined ? undefined : sources.find(source => source.id === keepId)
  const seed = kept ?? sources.reduce<MergeDraftSource | undefined>((best, source) => (best === undefined || source.then.length > best.then.length ? source : best), undefined)
  return {
    ...(kept === undefined ? {} : { keepId: kept.id }),
    then: seed?.then ?? '',
  }
}

/**
 * Keep one source and bring its requirement into the editor. A manual edit that
 * gets replaced is preserved for undo; adopting an already kept rule is a no-op
 * unless forced by the explicit Use this one action.
 */
export function adoptMergeSource(draft: MergeDraft, source: MergeDraftSource, initialThen: string, force = false): MergeDraft {
  if (!force && draft.keepId === source.id) return draft
  const undo = source.then !== draft.then && draft.then !== initialThen && draft.undo === undefined ? draft.then : draft.undo
  return {
    keepId: source.id,
    then: source.then,
    ...(undo === undefined ? {} : { undo }),
  }
}

/** Take over a manual edit of the requirement; it is no longer an adopt overwrite. */
export function editMergeDraft(draft: MergeDraft, then: string): MergeDraft {
  return {
    ...(draft.keepId === undefined ? {} : { keepId: draft.keepId }),
    then,
  }
}

/** Merge into a new rule instead of keeping any source; the current draft stays. */
export function resetMergeKeep(draft: MergeDraft): MergeDraft {
  return {
    ...(draft.undo === undefined ? {} : { undo: draft.undo }),
    then: draft.then,
  }
}

/** Restore the requirement an adoption replaced, if one is waiting. */
export function undoMergeDraft(draft: MergeDraft): MergeDraft {
  if (draft.undo === undefined) return draft
  return {
    ...(draft.keepId === undefined ? {} : { keepId: draft.keepId }),
    then: draft.undo,
  }
}

/** The official merge change body, built only from the picked sources and rule. */
export interface MergeChangeDraft {
  readonly action: 'merge'
  readonly sourceRuleIds: readonly string[]
  readonly sourceVersions: readonly string[]
  readonly intoRuleId?: string
  readonly rule: {
    readonly scopeTier: 'everywhere' | 'project' | 'situation'
    readonly scopeName: string
    readonly when: string
    readonly then: string
  }
}

export function mergeChangeFor(
  sources: readonly RuleView[],
  rule: MergeChangeDraft['rule'],
  options?: { readonly intoRuleId?: string },
): MergeChangeDraft | undefined {
  if (sources.length < 2) return undefined
  const intoRuleId = options?.intoRuleId
  if (intoRuleId !== undefined && !sources.some(source => source.id === intoRuleId)) return undefined
  const sourceVersions: string[] = []
  for (const source of sources) {
    if (source.mergeVersion === undefined) return undefined
    sourceVersions.push(source.mergeVersion)
  }
  return {
    action: 'merge',
    sourceRuleIds: sources.map(source => source.id),
    sourceVersions,
    ...(intoRuleId === undefined ? {} : { intoRuleId }),
    rule,
  }
}
