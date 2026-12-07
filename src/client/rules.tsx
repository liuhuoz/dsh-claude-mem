/**
 * The My Rules tab: what claude-mem learned, what is in use, and the file the
 * rules are written to.
 *
 * Everything arrives through the plugin's host bridge: the renderer's origin is
 * refused by the worker, and the generated file is not readable from the page.
 * @module dsh-claude-mem/client/rules
 */

import { useCallback, useEffect, useState } from 'react'
import { ruleStrength, type RuleScopeView, type RuleView, type RulesSnapshot } from '../rules-view.js'
import type { Translate } from './messages.js'

/** Host route that returns the rules snapshot. */
const RULES_PATH = '/api/dsh-claude-mem/rules'

/** Host route that returns the generated MY-RULES.md. */
const RULES_FILE_PATH = '/api/dsh-claude-mem/rules-file'

/** How many cards one collapsed section shows. */
const COLLAPSED = 3

/** The file reading the preview dialog renders. */
interface FileReading {
  readonly path: string
  readonly exists: boolean
  readonly text: string
  readonly bytes: number
}

type Load =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error' }
  | { readonly kind: 'ready'; readonly snapshot: RulesSnapshot }

const styles = {
  root: { display: 'flex', flexDirection: 'column', gap: 10, flex: '1 1 auto', minHeight: 0 } as const,
  head: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16 } as const,
  title: { margin: 0, fontSize: 15, fontWeight: 600, lineHeight: '22px' } as const,
  sub: { margin: '3px 0 0', fontSize: 12, lineHeight: '18px', color: 'var(--dsw-alias-label-tertiary)' } as const,
  stats: { display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 9 } as const,
  stat: { background: 'var(--dsw-alias-bg-layer-1)', border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 10, padding: '9px 12px', textAlign: 'left' } as const,
  statClick: { cursor: 'pointer', font: 'inherit', color: 'inherit' } as const,
  statKey: { fontSize: 11, color: 'var(--dsw-alias-label-tertiary)' } as const,
  statValue: { fontSize: 13, marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } as const,
  scroll: { flex: 1, minHeight: 0, overflowY: 'auto', paddingBottom: 24, paddingRight: 2 } as const,
  sectionTitle: { margin: '14px 0 8px', fontSize: 11.5, fontWeight: 600, letterSpacing: '.04em', textTransform: 'uppercase', color: 'var(--dsw-alias-label-secondary)' } as const,
  count: { color: 'var(--dsw-alias-label-tertiary)', fontWeight: 400, letterSpacing: 0, textTransform: 'none', marginLeft: 6, fontSize: 11 } as const,
  rules: { display: 'flex', flexDirection: 'column', gap: 8 } as const,
  card: { background: 'var(--dsw-alias-bg-layer-1)', border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 10, padding: '11px 12px' } as const,
  top: { display: 'flex', gap: 9, alignItems: 'flex-start' } as const,
  lead: { flex: 'none', width: 54, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, paddingTop: 2 } as const,
  tag: { fontSize: 10.5, lineHeight: '16px', padding: '0 7px', borderRadius: 999, whiteSpace: 'nowrap' } as const,
  body: { minWidth: 0, flex: 1 } as const,
  text: { fontSize: 13, lineHeight: '19px' } as const,
  when: { color: 'var(--dsw-alias-label-secondary)', fontSize: 12, marginTop: 2 } as const,
  meta: { display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: '4px 8px', marginTop: 6, fontSize: 11, color: 'var(--dsw-alias-label-tertiary)' } as const,
  requests: { fontSize: 12, fontWeight: 600, color: 'var(--dsw-alias-text-accent)' } as const,
  empty: { border: '1px dashed var(--dsw-alias-border-l2)', borderRadius: 10, padding: '18px 14px', textAlign: 'center', color: 'var(--dsw-alias-label-tertiary)', fontSize: 12.5 } as const,
  more: { marginTop: 8, textAlign: 'center' } as const,
  overlay: { position: 'fixed', inset: 0, background: '#00000059', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16, zIndex: 60 } as const,
  dialog: { width: 'min(660px, 100vw - 32px)', maxHeight: 'min(620px, 82vh)', background: 'var(--dsw-alias-bg-layer-1)', border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 12, display: 'flex', flexDirection: 'column', overflow: 'hidden' } as const,
  dialogHead: { display: 'flex', alignItems: 'flex-start', gap: 12, padding: '14px 18px 12px', borderBottom: '1px solid var(--dsw-alias-border-l2)' } as const,
  dialogBody: { flex: 1, minHeight: 0, overflow: 'auto', padding: '14px 18px' } as const,
  dialogFoot: { display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 8, padding: '10px 14px', borderTop: '1px solid var(--dsw-alias-border-l2)' } as const,
  pre: { margin: 0, font: '12px/1.65 ui-monospace, Consolas, monospace', whiteSpace: 'pre-wrap', wordBreak: 'break-word', color: 'var(--dsw-alias-label-primary)' } as const,
  dcard: { display: 'flex', alignItems: 'flex-start', gap: 12, padding: '10px 0', borderTop: '1px solid var(--dsw-alias-border-l3)' } as const,
} as const

/** Strength bars: three columns, filled per evidence level. */
function Bars({ level, label }: { level: 'strong' | 'steady' | 'light'; label: string }): JSX.Element {
  const filled = level === 'strong' ? 3 : level === 'steady' ? 2 : 1
  const color = 'var(--dsw-alias-text-accent)'
  const muted = 'var(--dsw-alias-border-l2)'
  return (
    <span title={label} aria-label={label} style={{ display: 'inline-flex', alignItems: 'flex-end', gap: 2, height: 12 }}>
      {[5, 8, 11].map((height, index) => (
        <i key={height} style={{ display: 'block', width: 3, height, borderRadius: 1, background: index < filled ? color : muted }} />
      ))}
    </span>
  )
}

/** Scope tags for an in-use rule, stacked in the card's lead column. */
function Tags({ rule, t }: { rule: RuleView; t: Translate }): JSX.Element {
  const labels = {
    everywhere: t('rulesScopeGlobal'),
    project: t('rulesScopeProject'),
    situation: t('rulesScopeSituation'),
  }
  const tone = {
    everywhere: { background: 'color-mix(in srgb, #16a34a 14%, transparent)', color: '#15803d' },
    project: { background: 'color-mix(in srgb, #2563eb 14%, transparent)', color: '#2563eb' },
    situation: { background: 'color-mix(in srgb, #b45309 14%, transparent)', color: '#b45309' },
  } as const
  return (
    <>
      <span style={{ ...styles.tag, ...tone[rule.scopeTier] }}>{labels[rule.scopeTier]}</span>
      {rule.when.length > 0 ? (
        <span style={{ ...styles.tag, background: 'var(--dsw-alias-interactive-bg-hover)', color: 'var(--dsw-alias-label-secondary)' }}>{t('rulesCondition')}</span>
      ) : null}
    </>
  )
}

/** One rule card. */
function RuleCard({ rule, inUse, t }: { rule: RuleView; inUse: boolean; t: Translate }): JSX.Element {
  const strength = ruleStrength(rule.timesSeen, rule.latestDaysAgo)
  const strengthLabel = strength === 'strong' ? t('rulesStrengthStrong') : strength === 'steady' ? t('rulesStrengthSteady') : t('rulesStrengthLight')
  const ago = rule.latestDaysAgo === 0 ? t('rulesAgoToday') : rule.latestDaysAgo === 1 ? t('rulesAgoYesterday') : t('rulesAgoDays', { count: Math.round(rule.latestDaysAgo) })
  return (
    <article style={styles.card}>
      <div style={styles.top}>
        <span style={styles.lead}>{inUse ? <Tags rule={rule} t={t} /> : <Bars level={strength} label={strengthLabel} />}</span>
        <div style={styles.body}>
          <div style={styles.text}>{rule.then}</div>
          {rule.when.length > 0 && !inUse ? <div style={styles.when}>{rule.when}</div> : null}
          <div style={styles.meta}>
            <span style={styles.requests}>{t('rulesRequests', { count: rule.timesSeen })}</span>
            <span>·</span>
            <span>{ago}</span>
            {rule.quotes.length > 0 ? (
              <>
                <span>·</span>
                <span title={rule.quotes[0]?.quote}>{rule.quotes[0]?.at}</span>
              </>
            ) : null}
          </div>
        </div>
      </div>
    </article>
  )
}

/** The tab: header, counters, the two sections, and the read-only dialogs. */
export function RulesTab({ t }: { t: Translate }): JSX.Element {
  const [load, setLoad] = useState<Load>({ kind: 'loading' })
  const [inUseOpen, setInUseOpen] = useState(false)
  const [suggestOpen, setSuggestOpen] = useState(false)
  const [file, setFile] = useState<FileReading | undefined>(undefined)
  const [dismissedOpen, setDismissedOpen] = useState(false)

  const reload = useCallback(async () => {
    setLoad({ kind: 'loading' })
    try {
      const response = await fetch(RULES_PATH, { headers: { accept: 'application/json' } })
      const payload = await response.json() as { ok?: boolean; snapshot?: RulesSnapshot }
      if (!response.ok || payload.ok !== true || payload.snapshot === undefined) {
        setLoad({ kind: 'error' })
        return
      }
      setLoad({ kind: 'ready', snapshot: payload.snapshot })
    } catch {
      setLoad({ kind: 'error' })
    }
  }, [])

  useEffect(() => {
    void reload()
  }, [reload])

  const openFile = useCallback(async () => {
    try {
      const response = await fetch(RULES_FILE_PATH, { headers: { accept: 'application/json' } })
      const reading = await response.json() as FileReading
      setFile(reading)
    } catch {
      setFile({ path: '', exists: false, text: '', bytes: 0 })
    }
  }, [])

  if (load.kind === 'loading') return <div style={styles.empty}>{t('rulesLoading')}</div>
  if (load.kind === 'error') {
    return (
      <div style={styles.empty}>
        <div>{t('rulesUnavailable')}</div>
        <div style={{ marginTop: 10 }}><button type="button" onClick={() => void reload()}>{t('rulesRetry')}</button></div>
      </div>
    )
  }

  const rules = load.snapshot.rules
  const byRequests = (a: RuleView, b: RuleView): number => b.timesSeen - a.timesSeen || a.latestDaysAgo - b.latestDaysAgo
  const inUse = rules.filter(rule => rule.status === 'on').sort(byRequests)
  const suggested = rules.filter(rule => rule.status === 'suggested').sort(byRequests)
  const dismissed = rules.filter(rule => rule.status === 'dismissed').sort(byRequests)

  const section = (key: 'inUse' | 'suggest', list: readonly RuleView[], open: boolean, setOpen: (next: boolean) => void, empty: string, inUseCard: boolean): JSX.Element => (
    <>
      <h3 style={styles.sectionTitle}>
        {key === 'inUse' ? t('rulesInUse') : t('rulesSuggestions')}
        <span style={styles.count}>· {list.length}</span>
      </h3>
      {list.length === 0 ? (
        <div style={styles.empty}>{empty}</div>
      ) : (
        <>
          <div style={styles.rules}>
            {(open ? list : list.slice(0, COLLAPSED)).map(rule => <RuleCard key={rule.id} rule={rule} inUse={inUseCard} t={t} />)}
          </div>
          {list.length > COLLAPSED ? (
            <div style={styles.more}>
              <button type="button" onClick={() => setOpen(!open)}>{open ? t('rulesCollapse') : t('rulesExpand', { count: list.length })}</button>
            </div>
          ) : null}
        </>
      )}
    </>
  )

  return (
    <div style={styles.root}>
      <div style={styles.head}>
        <div>
          <h2 style={styles.title}>{t('rulesTitle')}</h2>
          <p style={styles.sub}>{t('rulesSubtitle')}</p>
        </div>
      </div>
      <div style={styles.stats}>
        <button type="button" style={{ ...styles.stat, ...styles.statClick }} onClick={() => void openFile()} title={t('rulesPreviewTitle')}>
          <div style={styles.statKey}>{t('rulesStatFile')}</div>
          <div style={styles.statValue}>{load.snapshot.rulesFile?.path ?? '—'}</div>
        </button>
        <div style={styles.stat}><div style={styles.statKey}>{t('rulesStatApproved')}</div><div style={styles.statValue}>{inUse.length}</div></div>
        <div style={styles.stat}><div style={styles.statKey}>{t('rulesStatSuggested')}</div><div style={styles.statValue}>{suggested.length}</div></div>
        <button type="button" style={{ ...styles.stat, ...styles.statClick }} onClick={() => setDismissedOpen(true)} title={t('rulesStatDismissed')}>
          <div style={styles.statKey}>{t('rulesStatDismissed')}</div>
          <div style={styles.statValue}>{dismissed.length}</div>
        </button>
      </div>
      <div style={styles.scroll}>
        {section('inUse', inUse, inUseOpen, setInUseOpen, t('rulesEmptyInUse'), true)}
        {section('suggest', suggested, suggestOpen, setSuggestOpen, t('rulesEmptySuggested'), false)}
      </div>

      {file !== undefined ? (
        <div style={styles.overlay} onClick={event => { if (event.target === event.currentTarget) setFile(undefined) }}>
          <section style={styles.dialog}>
            <div style={styles.dialogHead}>
              <div style={{ minWidth: 0 }}>
                <h3 style={{ margin: 0, fontSize: 14, fontWeight: 600 }}>{t('rulesPreviewTitle')}</h3>
                <p style={{ margin: '4px 0 0', fontSize: 11.5, color: 'var(--dsw-alias-label-tertiary)', overflow: 'hidden', textOverflow: 'ellipsis' }}>{file.path}</p>
              </div>
              <button type="button" onClick={() => setFile(undefined)} style={{ marginLeft: 'auto', border: 'none', background: 'transparent', cursor: 'pointer', color: 'var(--dsw-alias-label-tertiary)' }}>✕</button>
            </div>
            <div style={styles.dialogBody}>
              {file.exists ? <pre style={styles.pre}>{file.text}</pre> : <div style={styles.empty}>{t('rulesFileMissing')}</div>}
            </div>
            <div style={styles.dialogFoot}>
              <button type="button" disabled={!file.exists} onClick={() => { void navigator.clipboard?.writeText(file.path) }}>{t('rulesCopyPath')}</button>
              <button type="button" onClick={() => setFile(undefined)}>{t('rulesClose')}</button>
            </div>
          </section>
        </div>
      ) : null}

      {dismissedOpen ? (
        <div style={styles.overlay} onClick={event => { if (event.target === event.currentTarget) setDismissedOpen(false) }}>
          <section style={styles.dialog}>
            <div style={styles.dialogHead}>
              <div>
                <h3 style={{ margin: 0, fontSize: 14, fontWeight: 600 }}>{t('rulesStatDismissed')}</h3>
                <p style={{ margin: '4px 0 0', fontSize: 11.5, color: 'var(--dsw-alias-label-tertiary)' }}>{dismissed.length}</p>
              </div>
              <button type="button" onClick={() => setDismissedOpen(false)} style={{ marginLeft: 'auto', border: 'none', background: 'transparent', cursor: 'pointer', color: 'var(--dsw-alias-label-tertiary)' }}>✕</button>
            </div>
            <div style={styles.dialogBody}>
              {dismissed.length === 0 ? <div style={styles.empty}>{t('rulesEmptyDismissed')}</div> : (
                <div style={styles.rules}>
                  {dismissed.map(rule => (
                    <div key={rule.id} style={styles.dcard}>
                      <span style={{ ...styles.text, flex: 1, minWidth: 0 }}>{rule.then}</span>
                      <button type="button" title={t('rulesRestore')} disabled>{t('rulesRestore')}</button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
        </div>
      ) : null}
    </div>
  )
}
