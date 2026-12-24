/**
 * The My Rules tab: what claude-mem learned, what is in use, and the file the
 * rules are written to. Cards carry the actions claude-mem's own viewer has —
 * approve, turn on or off, ignore, or put back — and a card opens the detail and
 * edit dialog.
 *
 * Everything goes through the plugin's host bridge: the renderer's origin is
 * refused by the worker, and the generated file is not readable from the page.
 * @module dsh-claude-mem/client/rules
 */

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Button, Input, Switch, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ConfigPageForm } from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import { activeSimilarGroup, adoptMergeSource, editMergeDraft, hasMergePair, initialMergeDraft, mergeChangeFor, resetMergeKeep, ruleSelectableForMerge, ruleStrength, similarMergeGroups, undoMergeDraft, type MergeDraft, type RuleView, type RulesSnapshot, type SimilarMergeGroup } from '../rules-view.js'
import { ChevronDownIcon, ChevronUpIcon } from './icon.js'
import type { Translate } from './messages.js'

/** Host route that reads the snapshot and accepts a rule change. */
const RULES_PATH = '/api/dsh-claude-mem/rules'

/** Host route that returns the generated MY-RULES.md. */
const RULES_FILE_PATH = '/api/dsh-claude-mem/rules-file'

/** Host route that returns the workspaces a rule can be scoped to. */
const WORKSPACES_PATH = '/api/dsh-claude-mem/workspaces'

/** Height of a collapsed list: about three cards and the first slice of a fourth. */
const LIST_MAX_HEIGHT = 280

/** Where a capped list sits, so a gradient only shows when something lies beyond it. */
interface ListEdges {
  readonly top: boolean
  readonly bottom: boolean
  readonly overflow: boolean
}

const AT_TOP: ListEdges = { top: true, bottom: false, overflow: false }

function sameEdges(a: ListEdges, b: ListEdges): boolean {
  return a.top === b.top && a.bottom === b.bottom && a.overflow === b.overflow
}

/** How many characters of a rule's requirement the worker accepts. */
const THEN_LIMIT = 600

/** How many characters of a rule's condition the worker accepts. */
const WHEN_LIMIT = 300

/** How long a plain confirmation stays, in milliseconds. */
const TOAST_MS = 3_000

/** A confirmation with an undo stays longer: there has to be time to change one's mind. */
const TOAST_UNDO_MS = 6_000

/** One change the worker accepts. */
type Change = { action: string; ruleId?: string; rule?: { scopeTier: string; scopeName: string; when: string; then: string } }

/** How one action is taken back: the change to send, and what its own toast says. */
interface UndoStep {
  readonly change: Change
  readonly message: string
}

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
  root: { position: 'relative', display: 'flex', flexDirection: 'column', gap: 10, flex: '1 1 auto', minHeight: 0 } as const,
  stats: { display: 'grid', gridTemplateColumns: 'repeat(5, minmax(0, 1fr))', gap: 9 } as const,
  injectRow: { display: 'flex', alignItems: 'center', gap: 8, marginTop: 5 } as const,
  stat: { background: 'var(--dsw-alias-bg-layer-1)', border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 10, padding: '9px 12px', textAlign: 'left' } as const,
  statClick: { cursor: 'pointer', font: 'inherit', color: 'inherit' } as const,
  /** The one line under the tab strip: the page title lives in the tab itself. */
  subtitle: { margin: 0, fontSize: 12, lineHeight: '18px', color: 'var(--dsw-alias-label-tertiary)' } as const,
  statKey: { fontSize: 11, color: 'var(--dsw-alias-label-tertiary)' } as const,
  statValue: { fontSize: 13, marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } as const,
  scroll: { flex: 1, minHeight: 0, overflowY: 'auto', paddingBottom: 24, paddingRight: 2 } as const,
  sectionTitle: { margin: '14px 0 8px', fontSize: 11.5, fontWeight: 600, letterSpacing: '.04em', textTransform: 'uppercase', color: 'var(--dsw-alias-label-secondary)' } as const,
  count: { color: 'var(--dsw-alias-label-tertiary)', fontWeight: 400, letterSpacing: 0, textTransform: 'none', marginLeft: 6, fontSize: 11 } as const,
  sectionHead: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, margin: '14px 0 8px' } as const,
  /** The header's control cluster: search first, then expand, both right-aligned. */
  headActions: { display: 'flex', alignItems: 'center', gap: 6 } as const,
  rules: { display: 'flex', flexDirection: 'column', gap: 8 } as const,
  rulesWrap: { position: 'relative' } as const,
  /**
   * Collapsed: a capped, snapping scroll box. Expanded: the page scrolls instead.
   * The bar is hidden — two stacked scrollbars read as a mistake, and both fades
   * already say there is more that way. Chaining stays on, so a wheel that reaches
   * the end of this list carries on into the page.
   */
  listScroll: {
    maxHeight: LIST_MAX_HEIGHT,
    overflowY: 'auto',
    scrollbarWidth: 'none',
    scrollSnapType: 'y proximity',
    // Moving a card to the top would otherwise make the browser keep the old card in
    // view (scroll anchoring) and leave the list scrolled away from the new one.
    overflowAnchor: 'none',
  } as const,
  listOpen: { overflowY: 'visible' } as const,
  /** Each edge fades into the card's own fill, so it works on dark surfaces too. */
  fadeTop: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    height: 40,
    pointerEvents: 'none',
    borderRadius: '10px 10px 0 0',
    background: 'linear-gradient(to bottom, var(--dsw-alias-bg-layer-1), transparent)',
  } as const,
  fadeBottom: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 40,
    pointerEvents: 'none',
    borderRadius: '0 0 10px 10px',
    background: 'linear-gradient(to top, var(--dsw-alias-bg-layer-1), transparent)',
  } as const,
  card: { background: 'var(--dsw-alias-bg-layer-1)', border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 10, padding: '11px 12px', scrollSnapAlign: 'start' } as const,
  top: { display: 'flex', gap: 9, alignItems: 'flex-start' } as const,
  // Just wide enough for a two-character scope tag and the strength glyph; the
  // column only needed the slack while the tags sat two-up.
  // 2px top + 16px pill + 7px gap + 16px pill lands the two tags on the card's two
  // text lines (19px title line, 6px gap, meta line), so they read as one column.
  lead: { flex: 'none', width: 40, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 7, paddingTop: 2 } as const,
  tag: { fontSize: 10.5, lineHeight: '16px', padding: '0 7px', borderRadius: 999, whiteSpace: 'nowrap' } as const,
  body: { minWidth: 0, flex: 1 } as const,
  text: { fontSize: 13, lineHeight: '19px' } as const,
  when: { color: 'var(--dsw-alias-label-secondary)', fontSize: 12, marginTop: 2 } as const,
  meta: { display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: '4px 8px', marginTop: 6, fontSize: 11, color: 'var(--dsw-alias-label-tertiary)' } as const,
  requests: { fontSize: 12, fontWeight: 600, color: 'var(--dsw-alias-text-accent)' } as const,
  // One fixed width for the widest card (ignore + edit + switch: 35 + 8 + 35 + 8 + 36),
  // so a card with fewer controls keeps the same text column as one with more.
  actions: { flex: 'none', display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 8, width: 122 } as const,
  empty: { border: '1px dashed var(--dsw-alias-border-l2)', borderRadius: 10, padding: '18px 14px', textAlign: 'center', color: 'var(--dsw-alias-label-tertiary)', fontSize: 12.5 } as const,

  backdrop: { position: 'fixed', inset: 0, background: 'var(--dsw-alias-bg-mask-1)', backdropFilter: 'var(--dsw-mask-blur)', zIndex: 60 } as const,
  positioner: { position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16, zIndex: 61 } as const,
  dialog: { width: 'min(660px, 100%)', maxHeight: 'min(620px, 100%)', background: 'var(--dsw-alias-bg-layer-1)', border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 12, display: 'flex', flexDirection: 'column', overflow: 'hidden' } as const,
  wide: { width: 'min(900px, 100%)', height: 'min(640px, 100%)', background: 'var(--dsw-alias-bg-layer-1)', border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 12, display: 'flex', flexDirection: 'column', overflow: 'hidden' } as const,
  dialogHead: { display: 'flex', alignItems: 'flex-start', gap: 12, padding: '14px 18px 12px', borderBottom: '1px solid var(--dsw-alias-border-l2)' } as const,
  dialogBody: { flex: 1, minHeight: 0, overflow: 'auto', padding: '14px 18px' } as const,
  dialogFoot: { display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 8, padding: '10px 14px', borderTop: '1px solid var(--dsw-alias-border-l2)' } as const,
  pre: { margin: 0, font: '12px/1.65 ui-monospace, Consolas, monospace', whiteSpace: 'pre-wrap', wordBreak: 'break-word', color: 'var(--dsw-alias-label-primary)' } as const,
  dcard: {
    display: 'flex',
    alignItems: 'flex-start',
    gap: 12,
    padding: '10px 12px',
    background: 'var(--dsw-alias-bg-layer-3)',
    border: '1px solid var(--dsw-alias-border-l2)',
    borderRadius: 10,
  } as const,
  // Absolute, not fixed: the toast is centred on the tab's own column, the same way
  // dialogs are, instead of on the whole window with its sidebar.
  toast: { position: 'absolute', left: '50%', bottom: 26, transform: 'translateX(-50%)', maxWidth: 'calc(100% - 32px)', display: 'flex', alignItems: 'center', gap: 12, background: 'var(--dsw-alias-label-primary)', color: 'var(--dsw-alias-bg-layer-1)', fontSize: 12, padding: '8px 12px', borderRadius: 10, zIndex: 70 } as const,
  cols: { flex: 1, minHeight: 0, display: 'grid', gridTemplateColumns: 'minmax(0, 1.85fr) minmax(300px, 1fr)' } as const,
  /** The create dialog carries the form alone, so it needs one full-width column. */
  colsSingle: { flex: 1, minHeight: 0, display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)' } as const,
  pane: { minHeight: 0, overflowY: 'auto', padding: '16px 20px 22px', borderRight: '1px solid var(--dsw-alias-border-l2)' } as const,
  editPane: { minHeight: 0, display: 'flex', flexDirection: 'column' } as const,
  form: { flex: 1, minHeight: 0, overflowY: 'auto', padding: '14px 16px 10px', display: 'flex', flexDirection: 'column', gap: 11 } as const,
  field: { display: 'flex', flexDirection: 'column', gap: 4 } as const,
  fieldLabel: { fontSize: 11.5, fontWeight: 600, color: 'var(--dsw-alias-label-primary)' } as const,
  /** The box the Input primitive draws, so native selects and the textarea match it. */
  fieldBox: {
    // The family is set per control instead of here: font plugins such as dsh-fonttune
    // treat every <textarea> as a code surface with a `!important` family, so the
    // requirement field needs an inline `!important` of its own (see the ref effect).
    fontSize: 14,
    lineHeight: '22px',
    color: 'var(--dsw-alias-label-primary)',
    background: 'var(--dsw-alias-bg-layer-1)',
    border: '0.5px solid var(--dsw-alias-border-l4)',
    borderRadius: 'var(--dsw-radius-md)',
    width: '100%',
    boxSizing: 'border-box',
  } as const,
  reads: { fontSize: 12, lineHeight: '19px', color: 'var(--dsw-alias-label-secondary)' } as const,
  quote: { padding: '9px 0', borderTop: '1px solid var(--dsw-alias-border-l3)' } as const,
  quoteAt: { fontSize: 11, color: 'var(--dsw-alias-label-tertiary)' } as const,
  quoteKind: { fontSize: 10.5, padding: '0 6px', borderRadius: 999, background: 'var(--dsw-alias-interactive-bg-hover)', color: 'var(--dsw-alias-label-secondary)', marginLeft: 6 } as const,
  quoteText: { margin: '3px 0 0', fontSize: 12.5, lineHeight: '19px' } as const,
  mergeBadge: {
    position: 'absolute',
    top: -5,
    right: -5,
    minWidth: 14,
    height: 14,
    padding: '0 3px',
    boxSizing: 'border-box',
    borderRadius: 999,
    background: 'var(--dsw-alias-brand-primary)',
    color: 'var(--dsw-alias-label-primary-inverted)',
    boxShadow: '0 0 0 1px var(--dsw-alias-bg-layer-1)',
    fontSize: 9.5,
    fontWeight: 600,
    lineHeight: '14px',
    textAlign: 'center',
    whiteSpace: 'nowrap',
    pointerEvents: 'none',
  } as const,
  mergeBar: { display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 10, background: 'var(--dsw-alias-bg-layer-1)' } as const,
  mergeBarLeft: { display: 'flex', alignItems: 'center', gap: 8, flex: '1 1 0', minWidth: 0 } as const,
  mergeBarText: { fontSize: 12, color: 'var(--dsw-alias-label-secondary)', whiteSpace: 'nowrap' } as const,
  mergeCandidatesLabel: { fontSize: 11, color: 'var(--dsw-alias-label-tertiary)', whiteSpace: 'nowrap', flex: 'none' } as const,
  mergeChipRow: { display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, overflowX: 'auto', overflowY: 'hidden', scrollbarWidth: 'none', padding: '3px', margin: '-3px' } as const,
  mergeChip: { flex: 'none', width: 22, height: 22, padding: 0, borderRadius: 999, border: '1px solid var(--dsw-alias-border-l2)', background: 'transparent', color: 'var(--dsw-alias-label-secondary)', fontSize: 11, fontWeight: 600, lineHeight: '20px', textAlign: 'center', cursor: 'pointer' } as const,
  mergeChipActive: { borderColor: 'var(--dsw-alias-brand-primary)', background: 'color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent)', color: 'var(--dsw-alias-label-primary)' } as const,
  mergeChipDisabled: { opacity: 0.55, cursor: 'not-allowed' } as const,
  mergeKeepTag: { background: 'color-mix(in srgb, var(--dsw-alias-brand-primary) 14%, transparent)', color: 'var(--dsw-alias-label-primary)' } as const,
  mergeHintTag: { background: 'var(--dsw-alias-interactive-bg-hover)', color: 'var(--dsw-alias-label-secondary)' } as const,
  mergeLinkButton: { border: 'none', background: 'transparent', padding: 0, font: 'inherit', fontSize: 11.5, color: 'var(--dsw-alias-brand-primary)', cursor: 'pointer', textDecoration: 'underline', textUnderlineOffset: 2 } as const,
  mergeSource: { padding: '8px 10px', background: 'var(--dsw-alias-bg-layer-3)', border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 10, cursor: 'pointer' } as const,
  /** The rule kept as the merge result, marked the same way a picked card is. */
  mergeSourceKept: {
    borderColor: 'var(--dsw-alias-brand-primary)',
    boxShadow: '0 0 0 1px var(--dsw-alias-brand-primary)',
    background: 'color-mix(in srgb, var(--dsw-alias-brand-primary) 6%, var(--dsw-alias-bg-layer-3))',
  } as const,
  mergeHead: { margin: '14px 0 6px', fontSize: 11, fontWeight: 600, letterSpacing: '.04em', textTransform: 'uppercase', color: 'var(--dsw-alias-label-secondary)' } as const,
} as const

/**
 * The evidence-strength glyph, drawn the way claude-mem draws it: three rounded
 * columns, one to three of them filled, the rest on the idle border. The fill is
 * `currentColor` so the card's own text colour carries it instead of a token that
 * may blend into the surface.
 */
function Bars({ level, label }: { level: 'strong' | 'steady' | 'light'; label: string }): JSX.Element {
  const filled = level === 'strong' ? 3 : level === 'steady' ? 2 : 1
  return (
    <span role="img" title={label} aria-label={label} style={{ display: 'inline-flex', alignItems: 'flex-end', gap: 3, height: 14 }}>
      {[7, 10, 14].map((height, index) => (
        <i
          key={height}
          style={{
            display: 'block',
            width: 5,
            height,
            borderRadius: 999,
            background: index < filled ? 'currentColor' : 'var(--dsw-alias-border-l2)',
          }}
        />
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
        <span style={{ ...styles.tag, background: 'color-mix(in srgb, #7c3aed 14%, transparent)', color: '#6d28d9' }}>{t('rulesCondition')}</span>
      ) : null}
    </>
  )
}

/** The asterisk that marks a field the worker refuses when it is empty. */
function RequiredMark(): JSX.Element {
  return <span aria-hidden="true" style={{ color: '#dc2626', marginLeft: 2 }}>*</span>
}

function PlusIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 5v14" />
      <path d="M5 12h14" />
    </svg>
  )
}

function SearchIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </svg>
  )
}

function RestoreIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 12a9 9 0 1 0 3-6.7" />
      <path d="M3 4v5h5" />
    </svg>
  )
}

function EditIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
    </svg>
  )
}

function CloseIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </svg>
  )
}

function MergeIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 4v3a4 4 0 0 0 4 4h6" />
      <path d="M19 4v3a4 4 0 0 1-4 4H9" />
      <path d="M12 11v9" />
      <path d="m9 17 3 3 3-3" />
    </svg>
  )
}

/** The tick a card shows in merge mode. */
function CheckMark({ checked }: { checked: boolean }): JSX.Element {
  return (
    <span
      aria-hidden="true"
      style={{
        flex: 'none',
        width: 16,
        height: 16,
        marginTop: 2,
        borderRadius: 5,
        // The brand token, not a text token: the panel counts no "text accent", and an
        // undefined var() voids the whole declaration, which hid the tick entirely.
        border: '1px solid ' + (checked ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-border-l4)'),
        background: checked ? 'var(--dsw-alias-brand-primary)' : 'transparent',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      {checked ? (
        <svg viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="var(--dsw-alias-label-primary-inverted)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="m2 6.2 2.6 2.6L10 3.4" />
        </svg>
      ) : null}
    </span>
  )
}

function IgnoreIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 3l18 18" />
      <path d="M10.6 10.6a2 2 0 0 0 2.8 2.8" />
      <path d="M9.9 5.1A10.4 10.4 0 0 1 12 5c5 0 9 4.5 9 7 0 .9-.4 1.9-1.1 2.9" />
      <path d="M6.6 6.6C4.4 8 3 10 3 12c0 2.5 4 7 9 7 1.6 0 3-.4 4.3-1.1" />
    </svg>
  )
}

/**
 * A dialog: the mask covers the whole window (the shell's own mask token and blur),
 * while the card is centred inside the tab, so the dimming stays global and the
 * dialog lands where the page is. Clicking outside the card closes it.
 */
function DialogFrame({ wide, label, onClose, children }: { wide?: boolean; label?: string; onClose: () => void; children: ReactNode }): JSX.Element {
  const frame = useRef<HTMLElement | null>(null)
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const section = frame.current
    section?.focus({ preventScroll: true })
    const onKeyDown = (event: KeyboardEvent): void => {
      const current = frame.current
      if (current === null || event.isComposing) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        close.current()
        return
      }
      if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey) return
      const focusable = Array.from(current.querySelectorAll<HTMLElement>('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'))
        .filter(node => node.getClientRects().length > 0)
      if (focusable.length === 0) {
        event.preventDefault()
        current.focus()
        return
      }
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      const active = document.activeElement
      if (first === undefined || last === undefined) return
      const outside = active === null || active === current || !current.contains(active)
      if (event.shiftKey) {
        if (outside || active === first) {
          event.preventDefault()
          last.focus()
        }
      } else if (outside || active === last) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      if (previous !== null && previous.isConnected) previous.focus({ preventScroll: true })
    }
  }, [])
  return (
    <>
      <div style={styles.backdrop} onClick={onClose} />
      <div style={styles.positioner} onClick={event => { if (event.target === event.currentTarget) onClose() }}>
        <section ref={frame} tabIndex={-1} aria-label={label} style={{ ...(wide === true ? styles.wide : styles.dialog), outline: 'none' }} role="dialog" aria-modal="true">{children}</section>
      </div>
    </>
  )
}

/** Words and tints for the four evidence kinds claude-mem records. */
const KIND_TONE: Record<string, { readonly background: string; readonly color: string }> = {
  directive: { background: 'color-mix(in srgb, #2563eb 14%, transparent)', color: '#2563eb' },
  correction: { background: 'color-mix(in srgb, #b45309 14%, transparent)', color: '#b45309' },
  praise: { background: 'color-mix(in srgb, #16a34a 14%, transparent)', color: '#15803d' },
  frustration: { background: 'color-mix(in srgb, #dc2626 14%, transparent)', color: '#dc2626' },
}

/** The localized word for one evidence kind; an unknown kind keeps its own text. */
function kindLabel(kind: string, t: Translate): string {
  if (kind === 'directive') return t('rulesKindDirective')
  if (kind === 'correction') return t('rulesKindCorrection')
  if (kind === 'praise') return t('rulesKindPraise')
  if (kind === 'frustration') return t('rulesKindFrustration')
  return kind
}
/** The detail and edit dialog one card opens. */
function EditorDialog({ rule, create, inUse, projects, t, busy, onCancel, onSave }: {
  rule?: RuleView
  /** No evidence to show: one column, the form only. */
  create?: boolean
  inUse: boolean
  projects: readonly string[]
  t: Translate
  busy: boolean
  onCancel: () => void
  onSave: (action: 'edit' | 'approve' | 'add', rule: { scopeTier: string; scopeName: string; when: string; then: string }) => void
}): JSX.Element {
  const [tier, setTier] = useState(rule?.scopeTier ?? 'everywhere')
  const [project, setProject] = useState(rule !== undefined && rule.scopeTier === 'project' ? rule.scopeName : (projects[0] ?? ''))
  const [situation, setSituation] = useState(rule !== undefined && rule.scopeTier === 'situation' ? rule.scopeName : '')
  const [when, setWhen] = useState(rule?.when ?? '')
  const [then, setThen] = useState(rule?.then ?? '')
  const area = useRef<HTMLTextAreaElement | null>(null)

  useLayoutEffect(() => {
    const element = area.current
    if (element === null) return
    // A font plugin styles every <textarea> as a code surface with `!important`, which
    // outranks a plain inline style. An inline `!important` wins, so the prose field
    // keeps the same face and weight as the surrounding <Input> and <select>.
    element.style.setProperty('font-family', 'inherit', 'important')
    element.style.setProperty('font-weight', 'inherit', 'important')
  }, [])

  useEffect(() => {
    const element = area.current
    if (element === null) return
    element.style.height = 'auto'
    element.style.height = Math.min(element.scrollHeight, 360) + 'px'
  }, [then])

  const tooLong = then.trim().length > THEN_LIMIT
  const invalid = then.trim().length === 0
    ? t('rulesValidationThen')
    : tooLong
      ? t('rulesValidationThenLength')
      : tier === 'project' && project.trim().length === 0
        ? t('rulesValidationProject')
        : tier === 'situation' && situation.trim().length === 0
          ? t('rulesValidationSituation')
          : ''
  const scopeName = tier === 'everywhere' ? '' : tier === 'project' ? project : situation.trim()
  const reads = [tier === 'project' ? project : tier === 'situation' ? (situation.trim() || '…') : '', when.trim() ? when.trim() + '：' : '', then.trim() || '…'].filter(Boolean).join(' ')
  const scopeLabel = tier === 'everywhere' ? t('rulesScopeGlobal') : tier === 'project' ? t('rulesScopeProject') : t('rulesScopeSituation')

  const submit = (action: 'edit' | 'approve' | 'add'): void => {
    if (invalid.length > 0) return
    onSave(action, { scopeTier: tier, scopeName, when: when.trim(), then: then.trim() })
  }

  return (
    <DialogFrame wide={create !== true} onClose={onCancel}>
        <div style={styles.dialogHead}>
          <div style={{ minWidth: 0 }}>
            <h3 style={{ margin: 0, fontSize: 14, fontWeight: 600 }}>{create === true ? t('rulesNewTitle') : inUse ? t('rulesEditTitle') : t('rulesEditSuggestion')}</h3>
            <p style={{ margin: '4px 0 0', fontSize: 11.5, color: 'var(--dsw-alias-label-tertiary)', lineHeight: '17px' }}>
              {create === true ? t('rulesNewSub') : inUse ? t('rulesEditSubInUse') : t('rulesEditSubSuggestion')}
            </p>
          </div>
          <div style={{ marginLeft: 'auto' }}>
            <Button size="sm" variant="ghost" aria-label={t('rulesCancel')} onClick={onCancel}><CloseIcon /></Button>
          </div>
        </div>
        <div style={create === true ? styles.colsSingle : styles.cols}>
          {create === true || rule === undefined ? null : (
          <div style={styles.pane}>
            <p style={{ margin: '0 0 12px', fontSize: 14, lineHeight: '22px' }}>{rule.then}</p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 14px', fontSize: 11.5, color: 'var(--dsw-alias-label-tertiary)' }}>
              <span>{t('rulesDetailScope')}: {scopeLabel}{rule.scopeName.length > 0 ? ' · ' + rule.scopeName : ''}</span>
              {rule.when.length > 0 ? <span>{t('rulesDetailWhen')}: {rule.when}</span> : null}
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 14px', fontSize: 11.5, color: 'var(--dsw-alias-label-tertiary)', marginTop: 8 }}>
              <span>{t('rulesDetailRequests')}: {rule.timesSeen}</span>
              <span>{t('rulesDetailLast')}: {rule.latestDaysAgo === 0 ? t('rulesAgoToday') : rule.latestDaysAgo === 1 ? t('rulesAgoYesterday') : t('rulesAgoDays', { count: Math.round(rule.latestDaysAgo) })}</span>
              <span>{t('rulesDetailSource')}: {rule.source}</span>
            </div>
            <h4 style={{ margin: '16px 0 6px', fontSize: 11, fontWeight: 600, letterSpacing: '.04em', textTransform: 'uppercase', color: 'var(--dsw-alias-label-secondary)' }}>{t('rulesEvidence')}</h4>
            {rule.quotes.length === 0 ? <p style={{ fontSize: 12, color: 'var(--dsw-alias-label-tertiary)' }}>{t('rulesDetailNone')}</p> : (
              <div>
                {rule.quotes.map((quote, index) => (
                  <div key={index} style={styles.quote}>
                    <span style={styles.quoteAt}>{quote.at}</span>
                    {quote.kind.length > 0 ? <span style={{ ...styles.quoteKind, ...KIND_TONE[quote.kind] }}>{kindLabel(quote.kind, t)}</span> : null}
                    <p style={styles.quoteText}>“{quote.quote}”</p>
                  </div>
                ))}
              </div>
            )}
          </div>
          )}
          <div style={styles.editPane}>
            <div style={styles.form}>
              <label style={styles.field}>
                <span style={styles.fieldLabel}>{t('rulesScopeLabel')}</span>
                <select style={{ ...styles.fieldBox, fontFamily: 'inherit', height: 32, padding: '0 8px' }} value={tier} onChange={event => setTier(event.target.value as RuleView['scopeTier'])}>
                  <option value="everywhere">{t('rulesScopeEveryone')}</option>
                  <option value="project">{t('rulesScopeProjectOption')}</option>
                  <option value="situation">{t('rulesScopeSituationOption')}</option>
                </select>
              </label>
              {tier === 'project' ? (
                <label style={styles.field}>
                  <span style={styles.fieldLabel}>{t('rulesProjectLabel')}<RequiredMark /></span>
                  <select required style={{ ...styles.fieldBox, fontFamily: 'inherit', height: 32, padding: '0 8px' }} value={project} onChange={event => setProject(event.target.value)}>
                    {projects.map(name => <option key={name} value={name}>{name}</option>)}
                  </select>
                </label>
              ) : null}
              {tier === 'situation' ? (
                <label style={styles.field}>
                  <span style={styles.fieldLabel}>{t('rulesSituationLabel')}<RequiredMark /></span>
                  <Input required value={situation} placeholder={t('rulesSituationPlaceholder')} onChange={event => setSituation(event.target.value)} />
                </label>
              ) : null}
              <label style={styles.field}>
                <span style={styles.fieldLabel}>
                  {t('rulesWhenLabel')}
                  <span style={{ marginLeft: 6, fontWeight: 400, fontSize: 10.5, color: 'var(--dsw-alias-label-tertiary)' }}>{t('rulesOptional')}</span>
                </span>
                <Input value={when} placeholder={t('rulesWhenPlaceholder')} onChange={event => setWhen(event.target.value)} />
              </label>
              <label style={styles.field}>
                <span style={styles.fieldLabel}>
                  {t('rulesThenLabel')}
                  <RequiredMark />
                  <span style={{ marginLeft: 8, fontWeight: 400, color: tooLong ? '#b45309' : 'var(--dsw-alias-label-tertiary)' }}>
                    {then.trim().length}/{THEN_LIMIT}
                  </span>
                </span>
                <textarea required ref={area} style={{ ...styles.fieldBox, padding: '6px 8px', resize: 'none' }} value={then} placeholder={t('rulesThenPlaceholder')} onChange={event => setThen(event.target.value)} />
              </label>
              <div style={styles.field}>
                <span style={styles.fieldLabel}>{t('rulesReads')}</span>
                <span style={styles.reads}>{reads}</span>
              </div>
            </div>
            <div style={styles.dialogFoot}>
              <span style={{ marginRight: 'auto', fontSize: 10.5, color: 'var(--dsw-alias-label-tertiary)' }}>{invalid}</span>
              <Button size="sm" variant="outline" onClick={onCancel}>{t('rulesCancel')}</Button>
              {create === true ? (
                <Button size="sm" variant="primary" disabled={busy || invalid.length > 0} onClick={() => submit('add')}>{t('rulesCreate')}</Button>
              ) : (
                <>
                  <Button size="sm" variant="outline" disabled={busy || invalid.length > 0} onClick={() => submit('edit')}>{t('rulesSave')}</Button>
                  {inUse ? null : <Button size="sm" variant="primary" disabled={busy || invalid.length > 0} onClick={() => submit('approve')}>{t('rulesSaveApprove')}</Button>}
                </>
              )}
            </div>
          </div>
        </div>
    </DialogFrame>
  )
}

/** One rule card with its actions, or its tick while a merge picks rules. */
function RuleCard({ rule, inUse, enabled, t, busy, onOpen, onToggle, onDismiss, select }: {
  rule: RuleView
  inUse: boolean
  enabled: boolean
  t: Translate
  busy: boolean
  onOpen: () => void
  onToggle: (next: boolean) => void
  onDismiss: () => void
  /** Merge mode: the card picks itself instead of opening its actions. */
  select?: { readonly selected: boolean; readonly disabled?: boolean; readonly onToggle: () => void } | undefined
}): JSX.Element {
  const picked = select !== undefined && select.selected
  const selectDisabled = select?.disabled === true
  const strength = ruleStrength(rule.timesSeen, rule.latestDaysAgo)
  const strengthLabel = strength === 'strong' ? t('rulesStrengthStrong') : strength === 'steady' ? t('rulesStrengthSteady') : t('rulesStrengthLight')
  const ago = rule.latestDaysAgo === 0 ? t('rulesAgoToday') : rule.latestDaysAgo === 1 ? t('rulesAgoYesterday') : t('rulesAgoDays', { count: Math.round(rule.latestDaysAgo) })
  return (
    <article
      style={{
        ...styles.card,
        // Both states name the same properties. A picked card used to override only
        // `borderColor`, and clearing that longhand afterwards does not bring back the
        // `border` shorthand's colour: the browser drops it to `currentColor`, so the
        // card kept a dark edge after it was deselected or merge mode ended.
        borderColor: picked ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-border-l2)',
        background: picked ? 'color-mix(in srgb, var(--dsw-alias-brand-primary) 6%, var(--dsw-alias-bg-layer-1))' : 'var(--dsw-alias-bg-layer-1)',
        cursor: selectDisabled ? 'not-allowed' : 'pointer',
        opacity: selectDisabled ? 0.55 : 1,
      }}
      onClick={select === undefined ? onOpen : selectDisabled ? undefined : select.onToggle}
    >
      <div style={styles.top}>
        {select === undefined ? null : (
          <span role="checkbox" aria-checked={select.selected} aria-disabled={selectDisabled || undefined} aria-label={rule.then}>
            <CheckMark checked={select.selected} />
          </span>
        )}
        <span
          style={{
            ...styles.lead,
            // The glyph reads as a column marker: it centres on the whole card, while
            // the scope tags stay pinned to the first line.
            alignSelf: inUse ? 'flex-start' : 'stretch',
            justifyContent: inUse ? 'flex-start' : 'center',
          }}
        >
          {inUse ? <Tags rule={rule} t={t} /> : <Bars level={strength} label={strengthLabel} />}
        </span>
        <div style={styles.body}>
          <div style={styles.text}>{rule.then}</div>
          {rule.when.length > 0 && !inUse ? <div style={styles.when}>{rule.when}</div> : null}
          <div style={styles.meta}>
            <span style={styles.requests}>{t('rulesRequests', { count: rule.timesSeen })}</span>
            <span>·</span>
            <span>{ago}</span>
            {rule.quotes.length > 0 ? <><span>·</span><span title={rule.quotes[0]?.quote}>{rule.quotes[0]?.at}</span></> : null}
          </div>
        </div>
        {select === undefined ? (
        <div style={styles.actions} onClick={event => event.stopPropagation()}>
          {inUse ? null : (
            <Tooltip label={t('rulesIgnore')} side="top" portal delayMs={90}>
              <Button size="sm" variant="ghost" aria-label={t('rulesIgnore')} disabled={busy} onClick={() => onDismiss()}>
                <IgnoreIcon />
              </Button>
            </Tooltip>
          )}
          <Tooltip label={t('rulesEdit')} side="top" portal delayMs={90}>
            <Button size="sm" variant="ghost" aria-label={t('rulesEdit')} disabled={busy} onClick={() => onOpen()}>
              <EditIcon />
            </Button>
          </Tooltip>
          <Switch checked={enabled} disabled={busy} label={enabled ? t('rulesOff') : inUse ? t('rulesOn') : t('rulesApproved')} onChange={next => onToggle(next)} />
        </div>
        ) : null}
      </div>
    </article>
  )
}

/** The word and tint for the state a rule being merged is in. */
function mergeStatusOf(rule: RuleView, t: Translate): { readonly label: string; readonly tone: { readonly background: string; readonly color: string } } {
  if (rule.status === 'suggested') return { label: t('rulesMergeSourceSuggested'), tone: { background: 'color-mix(in srgb, #b45309 14%, transparent)', color: '#b45309' } }
  if (rule.status === 'off') return { label: t('rulesMergeSourceOff'), tone: { background: 'var(--dsw-alias-interactive-bg-hover)', color: 'var(--dsw-alias-label-secondary)' } }
  return { label: t('rulesMergeSourceOn'), tone: { background: 'color-mix(in srgb, #16a34a 14%, transparent)', color: '#15803d' } }
}

/** How strongly a candidate group is matched: semantic wording or a percentage. */
function candidateDetail(group: SimilarMergeGroup, t: Translate): string {
  return group.semantic ? t('rulesMergeCandidateSemantic') : t('rulesMergeCandidateScore', { pct: Math.round(group.score * 100) })
}

/** Dragging over card text selects it; that release should not count as adopting the card. */
function hasTextSelection(): boolean {
  return typeof window !== 'undefined' && (window.getSelection?.()?.toString().trim().length ?? 0) > 0
}

/** The hover/focus summary of one similar-rule candidate group. */
function candidateTooltip(group: SimilarMergeGroup, rules: readonly RuleView[], t: Translate): string {
  const lines = group.ruleIds.map((id, index) => {
    const then = (rules.find(rule => rule.id === id)?.then ?? '').trim()
    return (index + 1) + '. ' + (then.length > 72 ? then.slice(0, 72) + '…' : then)
  })
  lines.push(t('rulesMergeCandidateKeep'))
  lines.push(candidateDetail(group, t))
  return lines.join('\n')
}

/**
 * Merge mode's dialog: the rules going in and the rule that comes out. The
 * evidence is read-only: each selected rule's own quotes are shown as they
 * arrived from the worker, with no selection or aggregation here.
 */
function MergeDialog({ all, sourceIds, keepId, candidate, projects, t, busy, onCancel, onConfirm }: {
  all: readonly RuleView[]
  sourceIds: readonly string[]
  /** Candidate anchor initially kept as the merged rule; omitted for a plain manual merge. */
  keepId?: string | undefined
  /** The candidate group this dialog came from, when it was opened from one. */
  candidate?: SimilarMergeGroup | undefined
  projects: readonly string[]
  t: Translate
  busy: boolean
  onCancel: () => void
  onConfirm: (rule: { scopeTier: RuleView['scopeTier']; scopeName: string; when: string; then: string }, keepId: string | undefined) => void
}): JSX.Element {
  const radioName = useId()
  const sources = sourceIds.map(id => all.find(rule => rule.id === id)).filter((rule): rule is RuleView => rule !== undefined)
  const quoteCount = sources.reduce((count, rule) => count + rule.quotes.length, 0)
  const initialDraft = initialMergeDraft(sources, keepId)
  const [draft, setDraft] = useState<MergeDraft>(() => initialDraft)
  const selectedKeepId = draft.keepId
  const kept = selectedKeepId !== undefined && sources.some(rule => rule.id === selectedKeepId)
  // Merge sources share one scope and trigger, so those fields are locked to the
  // first source; only the merged requirement is edited.
  const anchor = sources[0]
  const tier = anchor?.scopeTier ?? 'everywhere'
  const project = anchor !== undefined && anchor.scopeTier === 'project' && anchor.scopeName.length > 0 ? anchor.scopeName : (projects[0] ?? '')
  const situation = anchor !== undefined && anchor.scopeTier === 'situation' ? anchor.scopeName : ''
  const when = anchor?.when ?? ''
  const then = draft.then
  const area = useRef<HTMLTextAreaElement | null>(null)

  useLayoutEffect(() => {
    const element = area.current
    if (element === null) return
    // A font plugin styles every <textarea> as a code surface with `!important`,
    // which outranks a plain inline style; an inline `!important` wins.
    element.style.setProperty('font-family', 'inherit', 'important')
    element.style.setProperty('font-weight', 'inherit', 'important')
  }, [])
  const scopeName = tier === 'everywhere' ? '' : tier === 'project' ? project : situation.trim()
  const tooLong = then.trim().length > THEN_LIMIT
  const overWhen = when.trim().length > WHEN_LIMIT
  const invalid = then.trim().length === 0
    ? t('rulesValidationThen')
    : tooLong
      ? t('rulesValidationThenLength')
      : overWhen
        ? t('rulesValidationWhenLength')
        : tier === 'project' && project.trim().length === 0
          ? t('rulesValidationProject')
          : tier === 'situation' && situation.trim().length === 0
            ? t('rulesValidationSituation')
            : ''
  const submit = (): void => {
    if (invalid.length > 0) return
    onConfirm({ scopeTier: tier, scopeName, when: when.trim(), then: then.trim() }, kept ? selectedKeepId : undefined)
  }
  /** Make a rule the kept result and bring its requirement into the editor. */
  const adopt = (rule: RuleView, force = false): void => {
    if (busy) return
    setDraft(previous => adoptMergeSource(previous, rule, initialDraft.then, force))
  }

  return (
    <DialogFrame wide label={t('rulesMergeTitle')} onClose={onCancel}>
      <div style={styles.dialogHead}>
        <div style={{ minWidth: 0 }}>
          <h3 style={{ margin: 0, fontSize: 14, fontWeight: 600 }}>{t('rulesMergeTitle')}</h3>
          <p style={{ margin: '4px 0 0', fontSize: 11.5, color: 'var(--dsw-alias-label-tertiary)', lineHeight: '17px' }}>{kept ? t('rulesMergeSubKeep') : t('rulesMergeSub')}</p>
        </div>
        <div style={{ marginLeft: 'auto' }}>
          <Button size="sm" variant="ghost" aria-label={t('rulesCancel')} onClick={onCancel}><CloseIcon /></Button>
        </div>
      </div>
      <div style={styles.cols}>
        <div style={styles.pane}>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, margin: '14px 0 8px' }}>
            <h4 style={{ ...styles.mergeHead, margin: 0 }}>{t('rulesMergeSources')}</h4>
            {candidate !== undefined ? <span style={{ ...styles.tag, ...styles.mergeHintTag }}>{candidateDetail(candidate, t)}</span> : null}
            {kept ? (
              <button type="button" style={{ ...styles.mergeLinkButton, marginLeft: 'auto' }} onClick={() => setDraft(previous => resetMergeKeep(previous))}>
                {t('rulesMergeNewRule')}
              </button>
            ) : null}
          </div>
          <div role="radiogroup" aria-label={t('rulesMergeSources')} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {sources.map(rule => {
              const status = mergeStatusOf(rule, t)
              const isKept = kept && rule.id === selectedKeepId
              return (
                <div
                  key={rule.id}
                  style={{ ...styles.mergeSource, ...(isKept ? styles.mergeSourceKept : null) }}
                  onClick={() => {
                    if (busy || hasTextSelection()) return
                    adopt(rule)
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <input
                      type="radio"
                      name={radioName}
                      checked={isKept}
                      disabled={busy}
                      aria-label={rule.then}
                      style={{ margin: 0, flex: 'none', accentColor: 'var(--dsw-alias-brand-primary)', cursor: busy ? 'not-allowed' : 'pointer' }}
                      onClick={event => event.stopPropagation()}
                      onChange={() => adopt(rule)}
                    />
                    <span style={{ ...styles.tag, ...status.tone }}>{status.label}</span>
                    {isKept ? <span style={{ ...styles.tag, ...styles.mergeKeepTag }}>{t('rulesMergeKeepTarget')}</span> : null}
                    <span style={{ fontSize: 11, color: 'var(--dsw-alias-label-tertiary)' }}>{t('rulesRequests', { count: rule.timesSeen })}</span>
                    <span style={{ marginLeft: 'auto' }}>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={event => {
                          event.stopPropagation()
                          adopt(rule, true)
                        }}
                      >
                        {t('rulesMergeTake')}
                      </Button>
                    </span>
                  </div>
                  <p style={{ margin: '4px 0 0', fontSize: 12.5, lineHeight: '19px' }}>{rule.then}</p>
                  {rule.when.length > 0 ? <p style={{ margin: '2px 0 0', fontSize: 11.5, color: 'var(--dsw-alias-label-secondary)' }}>{rule.when}</p> : null}
                </div>
              )
            })}
          </div>
          <h4 style={styles.mergeHead}>{t('rulesMergeEvidence')}</h4>
          <p style={{ margin: '0 0 6px', fontSize: 11.5, color: 'var(--dsw-alias-label-tertiary)' }}>{t('rulesMergeEvidenceCount', { count: quoteCount })}</p>
          {quoteCount === 0 ? <p style={{ fontSize: 12, color: 'var(--dsw-alias-label-tertiary)' }}>{t('rulesDetailNone')}</p> : (
            <div>
              {sources.map(rule => rule.quotes.map((quote, index) => (
                <div key={`${rule.id}-${index}`} style={styles.quote}>
                  <span style={styles.quoteAt}>{quote.at}</span>
                  <p style={styles.quoteText}>“{quote.quote}”</p>
                </div>
              )))}
            </div>
          )}
        </div>
        <div style={styles.editPane}>
          <div style={styles.form}>
            <label style={styles.field}>
              <span style={styles.fieldLabel}>{t('rulesScopeLabel')}</span>
              <select disabled style={{ ...styles.fieldBox, fontFamily: 'inherit', height: 32, padding: '0 8px' }} value={tier} onChange={() => undefined}>
                <option value="everywhere">{t('rulesScopeEveryone')}</option>
                <option value="project">{t('rulesScopeProjectOption')}</option>
                <option value="situation">{t('rulesScopeSituationOption')}</option>
              </select>
            </label>
            {tier === 'project' ? (
              <label style={styles.field}>
                <span style={styles.fieldLabel}>{t('rulesProjectLabel')}<RequiredMark /></span>
                <select required disabled style={{ ...styles.fieldBox, fontFamily: 'inherit', height: 32, padding: '0 8px' }} value={project} onChange={() => undefined}>
                  {projects.map(name => <option key={name} value={name}>{name}</option>)}
                </select>
              </label>
            ) : null}
            {tier === 'situation' ? (
              <label style={styles.field}>
                <span style={styles.fieldLabel}>{t('rulesSituationLabel')}<RequiredMark /></span>
                <Input required disabled value={situation} placeholder={t('rulesSituationPlaceholder')} onChange={() => undefined} />
              </label>
            ) : null}
            <label style={styles.field}>
              <span style={styles.fieldLabel}>
                {t('rulesWhenLabel')}
                <span style={{ marginLeft: 8, fontWeight: 400, color: overWhen ? '#b45309' : 'var(--dsw-alias-label-tertiary)' }}>{when.trim().length}/{WHEN_LIMIT}</span>
              </span>
              <Input disabled value={when} placeholder={t('rulesWhenPlaceholder')} onChange={() => undefined} />
            </label>
            <label style={styles.field}>
              <span style={styles.fieldLabel}>
                {t('rulesThenLabel')}
                <RequiredMark />
                <span style={{ marginLeft: 8, fontWeight: 400, color: tooLong ? '#b45309' : 'var(--dsw-alias-label-tertiary)' }}>{then.trim().length}/{THEN_LIMIT}</span>
              </span>
              <textarea required ref={area} style={{ ...styles.fieldBox, padding: '6px 8px', resize: 'none', minHeight: 120 }} value={then} placeholder={t('rulesThenPlaceholder')} onChange={event => setDraft(previous => editMergeDraft(previous, event.target.value))} />
            </label>
            {draft.undo !== undefined ? (
              <div role="status" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, fontSize: 11.5, color: 'var(--dsw-alias-label-secondary)' }}>
                <span>{t('rulesMergeDraftReplaced')}</span>
                <button type="button" style={styles.mergeLinkButton} onClick={() => setDraft(previous => undoMergeDraft(previous))}>{t('rulesUndo')}</button>
              </div>
            ) : null}
            <div style={styles.field}>
              <span style={styles.fieldLabel}>{t('rulesReads')}</span>
              <span style={styles.reads}>{[tier === 'project' ? project : tier === 'situation' ? (situation.trim() || '…') : '', when.trim() ? when.trim() + '：' : '', then.trim() || '…'].filter(Boolean).join(' ')}</span>
            </div>
          </div>
          <div style={styles.dialogFoot}>
            {/* The footer's left side carries one line: what is wrong when something
                is, and the storage cap the rule has to fit in when nothing is. */}
            <span style={{ marginRight: 'auto', minWidth: 0, fontSize: 10.5, color: invalid.length > 0 ? '#dc2626' : 'var(--dsw-alias-label-tertiary)' }}>
              {invalid.length > 0 ? invalid : t('rulesMergeLimitNote')}
            </span>
            {/* The buttons never shrink: the message beside them may be long, and a
                squeezed "确认合并" reads as two stacked characters. */}
            <span style={{ display: 'flex', gap: 8, flex: 'none', marginLeft: 'auto' }}>
              <Button size="sm" variant="outline" onClick={onCancel}>{t('rulesCancel')}</Button>
              <Button size="sm" variant="primary" disabled={busy || invalid.length > 0} onClick={submit}>{t('rulesMergeConfirm')}</Button>
            </span>
          </div>
        </div>
      </div>
    </DialogFrame>
  )
}

/** The tab: header, counters, sections, the dialogs, and the toast. */
export function RulesTab({ t, form }: { t: Translate; form?: ConfigPageForm | undefined }): JSX.Element {
  const [load, setLoad] = useState<Load>({ kind: 'loading' })
  const [inUseOpen, setInUseOpen] = useState(false)
  const [suggestOpen, setSuggestOpen] = useState(false)
  const inUseList = useRef<HTMLDivElement | null>(null)
  const suggestList = useRef<HTMLDivElement | null>(null)
  const [inUseEdges, setInUseEdges] = useState<ListEdges>(AT_TOP)
  const [suggestEdges, setSuggestEdges] = useState<ListEdges>(AT_TOP)
  const [inUseSearch, setInUseSearch] = useState(false)
  const [suggestSearch, setSuggestSearch] = useState(false)
  const [inUseQuery, setInUseQuery] = useState('')
  const [suggestQuery, setSuggestQuery] = useState('')
  const [file, setFile] = useState<FileReading | undefined>(undefined)
  const [dismissedOpen, setDismissedOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [toast, setToast] = useState<{ text: string; undo?: () => void } | undefined>(undefined)
  const [editing, setEditing] = useState<RuleView | undefined>(undefined)
  const [creating, setCreating] = useState(false)
  /** A rule just created sits at the top until this mount ends; a reload re-sorts it. */
  const [pinned, setPinned] = useState<string | undefined>(undefined)
  /** Merge mode: the cards pick themselves, and the bar above the lists acts on them. */
  const [mergeMode, setMergeMode] = useState(false)
  const [picked, setPicked] = useState<readonly string[]>([])
  const [merging, setMerging] = useState(false)
  const [workspaces, setWorkspaces] = useState<readonly string[]>([])
  const injectOn = form?.state?.value?.injectRules === true
  const candidateGroups = load.kind === 'ready' ? similarMergeGroups(load.snapshot.rules) : []
  const activeGroup = activeSimilarGroup(candidateGroups, picked)

  /** Read one list's scroll position: which edge hides a gradient, and whether it scrolls. */
  const measure = useCallback((element: HTMLDivElement | null, apply: (next: ListEdges) => void): void => {
    if (element === null) {
      apply(AT_TOP)
      return
    }
    const overflow = element.scrollHeight > element.clientHeight + 1
    const top = element.scrollTop <= 1
    const bottom = element.scrollTop + element.clientHeight >= element.scrollHeight - 1
    apply({ top, bottom, overflow })
  }, [])

  const readInUse = useCallback((): void => {
    measure(inUseList.current, next => setInUseEdges(prev => (sameEdges(prev, next) ? prev : next)))
  }, [measure])

  const readSuggest = useCallback((): void => {
    measure(suggestList.current, next => setSuggestEdges(prev => (sameEdges(prev, next) ? prev : next)))
  }, [measure])

  // Cards change height with the data, so the edges are re-read after every render.
  useEffect(() => {
    readInUse()
    readSuggest()
  })

  /**
   * The read path, and the only one the list is allowed to trust: a mutation response
   * can come back before the worker's read view reflects the write, which emptied the
   * list until the tab was remounted.
   */
  const readSnapshot = useCallback(async (): Promise<RulesSnapshot | undefined> => {
    try {
      const response = await fetch(RULES_PATH, { headers: { accept: 'application/json' } })
      const payload = await response.json() as { ok?: boolean; snapshot?: RulesSnapshot }
      if (!response.ok || payload.ok !== true || payload.snapshot === undefined) return undefined
      return payload.snapshot
    } catch {
      return undefined
    }
  }, [])

  const reload = useCallback(async () => {
    setLoad({ kind: 'loading' })
    const snapshot = await readSnapshot()
    setLoad(snapshot === undefined ? { kind: 'error' } : { kind: 'ready', snapshot })
  }, [readSnapshot])

  useEffect(() => { void reload() }, [reload])

  useEffect(() => {
    void (async () => {
      try {
        const response = await fetch(WORKSPACES_PATH, { headers: { accept: 'application/json' } })
        const payload = await response.json() as { ok?: boolean; projects?: string[] }
        if (payload.ok === true && Array.isArray(payload.projects)) setWorkspaces(payload.projects)
      } catch {
        /* the editor keeps the current scope when the list is unavailable */
      }
    })()
  }, [])

  /** The one live toast timer, so a new toast replaces the old one instead of racing it. */
  const toastTimer = useRef<number | undefined>(undefined)

  const hideToast = useCallback((): void => {
    if (toastTimer.current !== undefined) {
      window.clearTimeout(toastTimer.current)
      toastTimer.current = undefined
    }
    setToast(undefined)
  }, [])

  /** Show one toast and arm its own timer; whatever was counting down stops first. */
  const showToast = useCallback((text: string, undo?: () => void): void => {
    if (toastTimer.current !== undefined) window.clearTimeout(toastTimer.current)
    setToast(undo === undefined ? { text } : { text, undo })
    toastTimer.current = window.setTimeout(() => {
      toastTimer.current = undefined
      setToast(undefined)
    }, undo === undefined ? TOAST_MS : TOAST_UNDO_MS)
  }, [])

  useEffect(() => () => {
    if (toastTimer.current !== undefined) window.clearTimeout(toastTimer.current)
  }, [])

  const apply = useCallback(async (change: Change, message: string, undo?: UndoStep): Promise<string | undefined> => {
    setBusy(true)
    try {
      const response = await fetch(RULES_PATH, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(change),
      })
      const payload = await response.json() as { ok?: boolean; snapshot?: RulesSnapshot; message?: string; savedRuleId?: string }
      if (payload.ok === true) {
        const fresh = await readSnapshot()
        const next = fresh ?? (payload.snapshot !== undefined && payload.snapshot.rules.length > 0 ? payload.snapshot : undefined)
        if (next === undefined) {
          showToast(t('rulesChangeFailed'))
        } else {
          setLoad({ kind: 'ready', snapshot: next })
          showToast(message, undo === undefined ? undefined : () => { void apply(undo.change, undo.message) })
        }
        return payload.savedRuleId
      }
      showToast(payload.message ?? t('rulesChangeFailed'))
    } catch {
      showToast(t('rulesChangeFailed'))
    } finally {
      setBusy(false)
    }
  }, [readSnapshot, showToast, t])

  /** Create a rule, then hold it at the top of the approved list for this mount. */
  const createRule = useCallback(async (action: 'edit' | 'approve' | 'add', rule: { scopeTier: string; scopeName: string; when: string; then: string }): Promise<void> => {
    setCreating(false)
    const savedId = await apply({ action, rule }, t('rulesCreated'))
    if (savedId !== undefined) setPinned(savedId)
    setInUseQuery('')
    setInUseSearch(false)
  }, [apply, t])

  /** Add or remove one rule from the merge selection. */
  const togglePicked = useCallback((id: string): void => {
    setPicked(previous => {
      if (previous.includes(id)) return previous.filter(item => item !== id)
      if (load.kind !== 'ready') return previous
      const current = load.snapshot.rules
      const rule = current.find(item => item.id === id)
      if (rule === undefined) return previous
      const anchor = previous.length > 0 ? current.find(item => item.id === previous[0]) : undefined
      return ruleSelectableForMerge(rule, anchor) ? [...previous, id] : previous
    })
  }, [load])

  /** Write one merge, then leave merge mode and hold the new rule at the top. */
  const mergeRules = useCallback(async (rule: { scopeTier: RuleView['scopeTier']; scopeName: string; when: string; then: string }, keepId?: string): Promise<void> => {
    if (load.kind !== 'ready') {
      showToast(t('rulesMergeFailed'))
      return
    }
    const sources = picked.map(id => load.snapshot.rules.find(item => item.id === id)).filter((source): source is RuleView => source !== undefined)
    const change = sources.length === picked.length ? mergeChangeFor(sources, rule, keepId === undefined ? undefined : { intoRuleId: keepId }) : undefined
    if (change === undefined) {
      showToast(t('rulesMergeFailed'))
      return
    }
    setBusy(true)
    try {
      const response = await fetch(RULES_PATH, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(change),
      })
      const payload = await response.json() as { ok?: boolean; savedRuleId?: string; snapshot?: RulesSnapshot; message?: string }
      if (payload.ok === true && typeof payload.savedRuleId === 'string') {
        const fresh = await readSnapshot()
        const next = fresh ?? payload.snapshot
        if (next !== undefined) setLoad({ kind: 'ready', snapshot: next })
        setMerging(false)
        setMergeMode(false)
        setPicked([])
        setInUseQuery('')
        setInUseSearch(false)
        setPinned(payload.savedRuleId)
        showToast(t('rulesMerged'))
      } else {
        if (payload.snapshot !== undefined) setLoad({ kind: 'ready', snapshot: payload.snapshot })
        if (response.status === 409) {
          setMerging(false)
          setMergeMode(false)
          setPicked([])
        }
        showToast(payload.message ?? t('rulesMergeFailed'))
      }
    } catch {
      showToast(t('rulesMergeFailed'))
    } finally {
      setBusy(false)
    }
  }, [load, picked, readSnapshot, showToast, t])

  // The pinned card only exists after the re-render, so scrolling here (rather than
  // inside createRule) follows the commit instead of racing it.
  useEffect(() => {
    if (pinned === undefined) return
    inUseList.current?.scrollTo({ top: 0 })
  }, [pinned])

  const openFile = useCallback(async () => {
    try {
      const response = await fetch(RULES_FILE_PATH, { headers: { accept: 'application/json' } })
      setFile(await response.json() as FileReading)
    } catch {
      setFile({ path: '', exists: false, text: '', bytes: 0 })
    }
  }, [])

  if (load.kind === 'loading') return <div style={styles.empty}>{t('rulesLoading')}</div>
  if (load.kind === 'error') {
    return (
      <div style={styles.empty}>
        <div>{t('rulesUnavailable')}</div>
        <div style={{ marginTop: 10 }}><Button size="sm" variant="outline" onClick={() => void reload()}>{t('rulesRetry')}</Button></div>
      </div>
    )
  }

  const rules = load.snapshot.rules
  const byRequests = (a: RuleView, b: RuleView): number => b.timesSeen - a.timesSeen || a.latestDaysAgo - b.latestDaysAgo
  // A rule turned off is still approved: it stays in the in-use list, and only the
  // switch says whether it is on. Ignoring is the one action that moves a rule away.
  const inUse = rules.filter(rule => rule.status === 'on' || rule.status === 'off').sort((a, b) => {
    if (a.id === pinned) return -1
    if (b.id === pinned) return 1
    return byRequests(a, b)
  })
  // The scopes the worker already knows come first, then every workspace it has seen, so
  // the editor offers names that actually resolve instead of free text.
  const projectNames = [...new Set([
    ...load.snapshot.ruleScopes.filter(scope => scope.tier === 'project' && scope.name.length > 0).map(scope => scope.name),
    ...workspaces,
  ])]
  const suggested = rules.filter(rule => rule.status === 'suggested').sort(byRequests)
  const dismissed = rules.filter(rule => rule.status === 'dismissed').sort(byRequests)
  /** Whether at least one compatible pair of mergeable rules exists. */
  const mergeable = hasMergePair(rules)
  const mergeLabel = candidateGroups.length > 0 && !mergeMode
    ? t('rulesMergeWithCandidates', { count: candidateGroups.length })
    : t('rulesMerge')
  const pickedReady = picked.length >= 2 && picked.every(id => rules.some(rule => rule.id === id && rule.mergeVersion !== undefined))

  const section = (key: 'inUse' | 'suggest', list: readonly RuleView[], open: boolean, setOpen: (next: boolean) => void, empty: string, inUseCard: boolean): JSX.Element => {
    const onCount = list.filter(rule => rule.status === 'on').length
    const offCount = list.length - onCount
    const listRef = key === 'inUse' ? inUseList : suggestList
    const edges = key === 'inUse' ? inUseEdges : suggestEdges
    const readEdges = key === 'inUse' ? readInUse : readSuggest
    const searchOpen = key === 'inUse' ? inUseSearch : suggestSearch
    const setSearchOpen = key === 'inUse' ? setInUseSearch : setSuggestSearch
    const query = key === 'inUse' ? inUseQuery : suggestQuery
    const setQuery = key === 'inUse' ? setInUseQuery : setSuggestQuery
    // The filter runs on the same list in both states: it never expands or collapses
    // the section by itself, it only narrows what that section shows.
    const needle = query.trim().toLowerCase()
    const pickedAnchor = picked.length > 0 ? rules.find(rule => rule.id === picked[0]) : undefined
    const visible = needle.length === 0
      ? list
      : list.filter(rule => (rule.then + ' ' + rule.when).toLowerCase().includes(needle))
    return (
    <>
      <div style={styles.sectionHead}>
        <h3 style={{ ...styles.sectionTitle, margin: 0 }}>
          {key === 'inUse' ? t('rulesStatApproved') : t('rulesSuggestions')}
          <span style={styles.count}>
            {key === 'inUse'
              ? '· ' + t('rulesCountOn', { count: onCount }) + (offCount > 0 ? ' · ' + t('rulesCountOff', { count: offCount }) : '')
              : '· ' + list.length}
          </span>
        </h3>
        <div style={styles.headActions}>
          {key === 'inUse' ? (
            <Tooltip label={mergeLabel} side="top" portal delayMs={90}>
              <Button
                size="sm"
                variant={mergeMode ? 'primary' : 'ghost'}
                aria-label={mergeLabel}
                style={{ position: 'relative' }}
                disabled={!mergeMode && !mergeable}
                onClick={() => {
                  if (mergeMode) {
                    setMergeMode(false)
                    setPicked([])
                    return
                  }
                  setMergeMode(true)
                }}
              >
                <MergeIcon />
                {candidateGroups.length > 0 && !mergeMode ? <span aria-hidden="true" style={styles.mergeBadge}>{candidateGroups.length}</span> : null}
              </Button>
            </Tooltip>
          ) : null}
          {searchOpen ? (
            <Input
              icon={<SearchIcon />}
              value={query}
              placeholder={t('rulesSearchPlaceholder')}
              aria-label={t('rulesSearch')}
              autoFocus
              style={{ width: 130 }}
              onChange={event => setQuery(event.target.value)}
              onBlur={event => {
                // An empty box carries no information, so it folds back into its icon;
                // a box with a filter in it stays put, even without focus.
                if (event.target.value.trim().length > 0) return
                setQuery('')
                setSearchOpen(false)
              }}
              onKeyDown={event => {
                if (event.key !== 'Escape') return
                setQuery('')
                setSearchOpen(false)
              }}
            />
          ) : (
            <Tooltip label={t('rulesSearch')} side="top" portal delayMs={90}>
              <Button size="sm" variant="ghost" aria-label={t('rulesSearch')} onClick={() => setSearchOpen(true)}>
                <SearchIcon />
              </Button>
            </Tooltip>
          )}
          {key === 'inUse' ? (
            <Tooltip label={t('rulesNew')} side="top" portal delayMs={90}>
              <Button size="sm" variant="ghost" aria-label={t('rulesNew')} onClick={() => setCreating(true)}>
                <PlusIcon />
              </Button>
            </Tooltip>
          ) : null}
          {open || edges.overflow ? (
            <Tooltip label={open ? t('rulesCollapse') : t('rulesExpand', { count: list.length })} side="top" portal delayMs={90}>
              <Button
                size="sm"
                variant="ghost"
                aria-label={open ? t('rulesCollapse') : t('rulesExpand', { count: list.length })}
                onClick={() => {
                  if (open) listRef.current?.scrollTo({ top: 0 })
                  setOpen(!open)
                }}
              >
                {open ? <ChevronUpIcon /> : <ChevronDownIcon />}
              </Button>
            </Tooltip>
          ) : null}
        </div>
      </div>
      {list.length === 0 ? (
        <div style={styles.empty}>{empty}</div>
      ) : visible.length === 0 ? (
        <div style={styles.empty}>{t('rulesNoMatch')}</div>
      ) : (
        <div style={styles.rulesWrap}>
          <div ref={listRef} onScroll={readEdges} style={open ? styles.listOpen : styles.listScroll}>
            <div style={styles.rules}>
              {visible.map(rule => (
                <RuleCard
                  key={rule.id}
                  rule={rule}
                  inUse={inUseCard}
                  enabled={rule.status === 'on'}
                  t={t}
                  busy={busy}
                  select={mergeMode ? {
                    selected: picked.includes(rule.id),
                    disabled: !picked.includes(rule.id) && !ruleSelectableForMerge(rule, pickedAnchor),
                    onToggle: () => togglePicked(rule.id),
                  } : undefined}
                  onOpen={() => setEditing(rule)}
                  onToggle={next => void apply(
                    { action: inUseCard ? (next ? 'turn-on' : 'turn-off') : 'approve', ruleId: rule.id },
                    inUseCard ? (next ? t('rulesOn') : t('rulesOff')) : t('rulesApproved'),
                    {
                      change: { action: inUseCard ? (next ? 'turn-off' : 'turn-on') : 'dismiss', ruleId: rule.id },
                      // The way back is its own action, so it says what was undone.
                      message: inUseCard ? (next ? t('rulesUndoneOn') : t('rulesUndoneOff')) : t('rulesUndoneApprove'),
                    },
                  )}
                  onDismiss={() => void apply(
                    { action: 'dismiss', ruleId: rule.id },
                    t('rulesIgnored'),
                    { change: { action: 'restore-suggestion', ruleId: rule.id }, message: t('rulesUndoneIgnore') },
                  )}
                />
              ))}
            </div>
          </div>
          {open || !edges.overflow || edges.top ? null : <div style={styles.fadeTop} aria-hidden="true" />}
          {open || !edges.overflow || edges.bottom ? null : <div style={styles.fadeBottom} aria-hidden="true" />}
        </div>
      )}
    </>
    )
  }

  return (
    <div style={styles.root}>
      <p style={styles.subtitle}>{t('rulesSubtitle')}</p>
      {/* Merge mode trades the counters for the action bar below: the counts say
          nothing about the merge itself, and the list gets the room instead. */}
      {mergeMode ? null : (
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
        <div style={styles.stat}>
          <div style={styles.statKey}>{t('rulesInject')}</div>
          <div style={styles.injectRow}>
            <Switch
              checked={injectOn}
              disabled={form === undefined}
              label={t('rulesInject')}
              onChange={next => { void form?.mutate([{ op: 'set', path: ['injectRules'], value: next }], form.state?.revision) }}
            />
            <span style={{ fontSize: 12, color: 'var(--dsw-alias-label-secondary)' }}>{injectOn ? t('on') : t('off')}</span>
          </div>
        </div>
      </div>
      )}
      {/* A sibling of the list, not its first row: a bar that scrolls away takes the
          only way out of merge mode with it. */}
      {mergeMode ? (
        <div style={styles.mergeBar}>
          <div style={styles.mergeBarLeft}>
            {candidateGroups.length > 0 ? (
              <>
                <span style={styles.mergeCandidatesLabel}>{t('rulesMergeCandidates')}</span>
                <div style={styles.mergeChipRow}>
                  {candidateGroups.map((group, index) => {
                    const active = activeGroup === group
                    const disabled = busy
                    return (
                      <Tooltip key={group.anchorId} label={candidateTooltip(group, rules, t)} side="bottom" portal delayMs={90} maxWidth={280}>
                        <button
                          type="button"
                          aria-label={[t('rulesMergeCandidateAria', { index: index + 1, count: group.ruleIds.length }), candidateDetail(group, t), t('rulesMergeCandidateKeep')].join(' · ')}
                          aria-pressed={active}
                          disabled={disabled}
                          style={{ ...styles.mergeChip, ...(active ? styles.mergeChipActive : null), ...(disabled ? styles.mergeChipDisabled : null) }}
                          onClick={() => {
                            setPicked([...group.ruleIds])
                            setMerging(true)
                          }}
                        >
                          {index + 1}
                        </button>
                      </Tooltip>
                    )
                  })}
                </div>
                {picked.length > 0 ? <span style={styles.mergeBarText}>{t('rulesMergePicked', { count: picked.length })}</span> : null}
              </>
            ) : (
              <span style={styles.mergeBarText}>{t('rulesMergePicked', { count: picked.length })}</span>
            )}
          </div>
          <Button size="sm" variant="primary" disabled={busy || !pickedReady} onClick={() => setMerging(true)}>{t('rulesMergeGo', { count: picked.length })}</Button>
          <Button size="sm" variant="outline" disabled={busy || picked.length === 0} onClick={() => setPicked([])}>{t('rulesMergeClear')}</Button>
          <Button size="sm" variant="ghost" onClick={() => { setMergeMode(false); setPicked([]) }}>{t('rulesMergeCancel')}</Button>
        </div>
      ) : null}
      <div style={styles.scroll}>
        {section('inUse', inUse, inUseOpen, setInUseOpen, t('rulesEmptyInUse'), true)}
        {section('suggest', suggested, suggestOpen, setSuggestOpen, t('rulesEmptySuggested'), false)}
      </div>

      {creating ? (
        <EditorDialog
          create
          inUse
          projects={projectNames}
          t={t}
          busy={busy}
          onCancel={() => setCreating(false)}
          onSave={(action, rule) => { void createRule(action, rule) }}
        />
      ) : null}

      {editing !== undefined ? (
        <EditorDialog
          rule={editing}
          inUse={editing.status === 'on'}
          projects={projectNames}
          t={t}
          busy={busy}
          onCancel={() => setEditing(undefined)}
          onSave={(action, rule) => {
            const message = action === 'approve' ? t('rulesApproved') : t('rulesSave')
            void apply({ action, ruleId: editing.id, rule }, message)
            setEditing(undefined)
          }}
        />
      ) : null}

      {merging ? (
        <MergeDialog
          all={rules}
          sourceIds={picked}
          keepId={activeGroup?.anchorId}
          candidate={activeGroup}
          projects={projectNames}
          t={t}
          busy={busy}
          onCancel={() => setMerging(false)}
          onConfirm={(rule, keepId) => { void mergeRules(rule, keepId) }}
        />
      ) : null}

      {file !== undefined ? (
        <DialogFrame onClose={() => setFile(undefined)}>
            <div style={styles.dialogHead}>
              <div style={{ minWidth: 0 }}>
                <h3 style={{ margin: 0, fontSize: 14, fontWeight: 600 }}>{t('rulesPreviewTitle')}</h3>
                <p style={{ margin: '4px 0 0', fontSize: 11.5, color: 'var(--dsw-alias-label-tertiary)', overflow: 'hidden', textOverflow: 'ellipsis' }}>{file.path}</p>
              </div>
              <div style={{ marginLeft: 'auto' }}>
                <Button size="sm" variant="ghost" aria-label={t('rulesClose')} onClick={() => setFile(undefined)}><CloseIcon /></Button>
              </div>
            </div>
            <div style={styles.dialogBody}>
              {file.exists ? <pre style={styles.pre}>{file.text}</pre> : <div style={styles.empty}>{t('rulesFileMissing')}</div>}
            </div>
            <div style={styles.dialogFoot}>
              <Button size="sm" variant="outline" disabled={!file.exists} onClick={() => { void navigator.clipboard?.writeText(file.path) }}>{t('rulesCopyPath')}</Button>
              <Button size="sm" variant="outline" onClick={() => setFile(undefined)}>{t('rulesClose')}</Button>
            </div>
        </DialogFrame>
      ) : null}

      {dismissedOpen ? (
        <DialogFrame onClose={() => setDismissedOpen(false)}>
            <div style={styles.dialogHead}>
              <div>
                <h3 style={{ margin: 0, fontSize: 14, fontWeight: 600 }}>{t('rulesStatDismissed')}</h3>
                <p style={{ margin: '4px 0 0', fontSize: 11.5, color: 'var(--dsw-alias-label-tertiary)' }}>{dismissed.length}</p>
              </div>
              <div style={{ marginLeft: 'auto' }}>
                <Button size="sm" variant="ghost" aria-label={t('rulesClose')} onClick={() => setDismissedOpen(false)}><CloseIcon /></Button>
              </div>
            </div>
            <div style={styles.dialogBody}>
              {dismissed.length === 0 ? <div style={styles.empty}>{t('rulesEmptyDismissed')}</div> : (
                <div style={styles.rules}>
                  {dismissed.map(rule => (
                    <div key={rule.id} style={styles.dcard}>
                      <span style={{ ...styles.text, flex: 1, minWidth: 0 }}>{rule.then}</span>
                      <Tooltip label={t('rulesRestore')} side="top" portal delayMs={90}>
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={t('rulesRestore')}
                          disabled={busy}
                          onClick={() => void apply({ action: 'restore-suggestion', ruleId: rule.id }, t('rulesRestored'))}
                        >
                          <RestoreIcon />
                        </Button>
                      </Tooltip>
                    </div>
                  ))}
                </div>
              )}
            </div>
        </DialogFrame>
      ) : null}

      {toast !== undefined ? (
        <div style={styles.toast}>
          <span>{toast.text}</span>
          {toast.undo !== undefined ? (
            // The toast is drawn in the inverted label colour, so a ghost button keeps its
            // own dark text and disappears into it; the action is painted back in.
            <Button
              size="sm"
              variant="ghost"
              style={{ color: 'var(--dsw-alias-bg-layer-1)', background: 'color-mix(in srgb, var(--dsw-alias-bg-layer-1) 18%, transparent)' }}
              onClick={() => { toast.undo?.(); hideToast() }}
            >
              {t('rulesUndo')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
