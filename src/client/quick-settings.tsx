/**
 * The quick settings the bundle's own Plugins page carries.
 *
 * Four items and nothing else: the sidebar switch, the service card (state, the
 * worker address, and a test), the worker auto-start switch, and the door to the
 * full configuration page. The whole block folds, because the Plugins page reads
 * it on every visit and the full page holds everything else.
 *
 * The values are the same ones the full page edits, and they are written through
 * the same seat: `configForms.get(ROW_ID).mutate` is what the host form uses
 * underneath, so the card works on a page the host hands no form to.
 * @module dsh-claude-mem/client/quick-settings
 */

import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { CSSProperties } from 'react'
import { Button, Input, StateDot, Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ConfigPageForm } from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import { HEALTH_BRIDGE_PATH, parseHealth, readHealth, type McpClientReading } from '../probe.js'
import { ChevronDownIcon, ChevronUpIcon } from './icon.js'
import type { Translate } from './messages.js'
import { useConfigForm, type FormSnapshot } from './sidebar.js'
import {
  DEFAULT_BASE_URL,
  canSave,
  quickOps,
  toQuickDraft,
  type QuickDraft,
  type QuickProbe,
  type ScopeStore,
} from './quick-model.js'

/** A save's outcome, as the card reports it. */
type Notice = 'saved' | 'conflict' | undefined

export { canSave, createScopeStore, quickOps, toQuickDraft } from './quick-model.js'
export type { QuickDraft, QuickProbe, ScopeStore } from './quick-model.js'

const style = {
  /** The card frame the configuration page uses, so the block reads as one surface. */
  root: {
    display: 'flex',
    flexDirection: 'column',
    gap: 0,
    boxSizing: 'border-box',
    padding: '11px 12px',
    background: 'var(--dsw-alias-bg-layer-1)',
    border: '1px solid var(--dsw-alias-border-l2)',
    borderRadius: 10,
  } as const,
  header: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    width: '100%',
    boxSizing: 'border-box',
    margin: 0,
    padding: '2px 0',
    border: 'none',
    background: 'transparent',
    color: 'inherit',
    font: 'inherit',
    cursor: 'pointer',
    textAlign: 'left',
  } as const,
  headerLeft: { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 } as const,
  title: {
    margin: 0,
    fontSize: 12.5,
    lineHeight: '18px',
    fontWeight: 600,
    color: 'var(--dsw-alias-label-primary)',
  } as const,
  chevron: { display: 'inline-flex', alignItems: 'center', color: 'var(--dsw-alias-label-tertiary)' } as const,
  body: { display: 'flex', flexDirection: 'column', gap: 14, paddingTop: 12 } as const,
  block: { display: 'flex', flexDirection: 'column', gap: 6, boxSizing: 'border-box' } as const,
  field: { display: 'flex', flexDirection: 'column', gap: 3 } as const,
  label: { display: 'block', marginBottom: 1, fontSize: 12.5, fontWeight: 600, color: 'var(--dsw-alias-label-primary)' } as const,
  hint: { fontSize: 11, lineHeight: '16px', color: 'var(--dsw-alias-label-tertiary)' } as const,
  status: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--dsw-alias-label-secondary)' } as const,
  actions: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--dsw-alias-label-tertiary)' } as const,
  toggle: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 } as const,
  toggleText: { display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 } as const,
  toggleTitle: { fontSize: 12.5, lineHeight: '18px', fontWeight: 600, color: 'var(--dsw-alias-label-primary)' } as const,
  footer: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' } as const,
  footerHint: { fontSize: 12, lineHeight: '18px', color: 'var(--dsw-alias-label-tertiary)' } as const,
  linkButton: {
    all: 'unset',
    cursor: 'pointer',
    fontSize: 12.5,
    lineHeight: '18px',
    color: 'var(--dsw-alias-label-secondary)',
  } as const,
  divider: { height: 1, background: 'var(--dsw-alias-border-l2)' } as const,
} satisfies Record<string, CSSProperties>

/** The dot and words the card shows for a probe result. */
function dotState(probe: QuickProbe): 'done' | 'warning' | 'ongoing' | 'error' | 'idle' {
  if (probe.kind === 'done') return 'done'
  if (probe.kind === 'warning') return 'warning'
  if (probe.kind === 'ongoing') return 'ongoing'
  if (probe.kind === 'error') return 'error'
  return 'idle'
}

/** One sentence for a passed or warning-level probe. */
function healthText(t: Translate, probe: Extract<QuickProbe, { kind: 'done' | 'warning' }>): string {
  if (probe.kind === 'warning') return probe.text
  if (probe.version === undefined && probe.pid === undefined && probe.provider === undefined) {
    return t('probeConnectedPlain')
  }
  return t('probeConnected', {
    version: probe.version ?? '?',
    pid: probe.pid ?? '?',
    provider: probe.provider ?? '?',
  })
}

/** Props the bundle-configuration seat composes. */
export interface QuickSettingsProps {
  readonly t: Translate
  readonly view?: 'summary' | 'page' | undefined
  readonly store: ScopeStore
  readonly onOpenSettings?: (() => void) | undefined
}

/**
 * The card, as the slot renders it.
 * @param props - translator, the page's view, the scope holder and the door.
 * @returns the card, or null for the summary view a bundle page never asks for.
 */
export function QuickSettings(props: QuickSettingsProps): JSX.Element | null {
  const { t, view = 'page', store, onOpenSettings } = props
  const scope = useSyncExternalStore(store.subscribe, store.read, store.read)
  const form = useConfigForm(scope)
  if (view !== 'page') return null
  return <QuickBody t={t} form={form} onOpenSettings={onOpenSettings} />
}

/** The card's stateful body. */
function QuickBody(props: {
  readonly t: Translate
  readonly form: ConfigPageForm | undefined
  readonly onOpenSettings: (() => void) | undefined
}): JSX.Element {
  const { t, form, onOpenSettings } = props
  const snapshot = form?.state as FormSnapshot | undefined
  const revision = snapshot?.revision
  const writable = snapshot?.writable !== false
  const saved = useMemo(() => toQuickDraft(snapshot?.value), [snapshot])

  const [draft, setDraft] = useState<QuickDraft>(saved)
  const [probe, setProbe] = useState<QuickProbe>({ kind: 'idle' })
  const [notice, setNotice] = useState<Notice>(undefined)
  const [saving, setSaving] = useState(false)
  // Folded on arrival: the Plugins page is a directory first, and the card is a
  // detour from the row list underneath it.
  const [open, setOpen] = useState(false)
  const panelId = useId()

  // A new accepted revision means the host replaced the values underneath the
  // card, so the draft re-seeds and the stale probe result no longer applies.
  useEffect(() => {
    setDraft(saved)
    setProbe({ kind: 'idle' })
    setNotice(undefined)
    // Only the revision gates the re-seed; the value rides along with it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revision])

  const update = useCallback(<K extends keyof QuickDraft>(field: K, value: QuickDraft[K]) => {
    setDraft(current => ({ ...current, [field]: value }))
    setNotice(undefined)
    if (field === 'baseUrl') setProbe({ kind: 'idle' })
  }, [])

  const runProbe = useCallback(async () => {
    const base = draft.baseUrl.trim().length > 0 ? draft.baseUrl.trim() : DEFAULT_BASE_URL
    setProbe({ kind: 'ongoing' })
    try {
      // The worker refuses this page's origin, so the probe goes through the
      // plugin's host route and answers on the page's own origin.
      const response = await fetch(`${HEALTH_BRIDGE_PATH}?baseUrl=${encodeURIComponent(base)}`, {
        headers: { accept: 'application/json' },
      })
      if (!response.ok) {
        setProbe({ kind: 'error', text: t('probeHttp', { status: String(response.status) }) })
        return
      }
      const payload = await response.json() as {
        ok?: boolean
        body?: unknown
        code?: string
        status?: number
        mcpClient?: McpClientReading
      }
      if (payload.ok !== true) {
        setProbe({
          kind: 'error',
          text: payload.code === 'http'
            ? t('probeHttp', { status: String(payload.status ?? '?') })
            : t('probeUnreachable'),
        })
        return
      }
      const health = parseHealth(payload.body)
      if (health === undefined) {
        setProbe({ kind: 'error', text: t('probeNotWorker') })
        return
      }
      const reading = readHealth(health, payload.mcpClient)
      if (reading.state === 'done') {
        setProbe({ kind: 'done', version: health.version, pid: health.pid, provider: health.provider })
        return
      }
      const text = reading.key === 'notInitialized'
        ? t('probeNotInitialized')
        : reading.key === 'mcpUnavailable'
          ? t('probeMcpUnavailable')
          : t('probeUnhealthy', { status: health.status })
      setProbe({ kind: 'warning', text })
    } catch {
      setProbe({ kind: 'error', text: t('probeUnreachable') })
    }
  }, [draft.baseUrl, t])

  // One probe when the card first gets the values, so the header reports the
  // real state instead of an idle dot that means nothing.
  const probed = useRef(false)
  useEffect(() => {
    if (probed.current || form === undefined) return
    probed.current = true
    void runProbe()
  }, [form, runProbe])

  const save = useCallback(async () => {
    if (form === undefined) return
    setSaving(true)
    try {
      const accepted = await form.mutate(quickOps(draft), revision)
      setNotice(accepted ? 'saved' : 'conflict')
      if (!accepted) return
      setDraft(current => ({ ...current, baseUrl: current.baseUrl.trim() }))
    } catch {
      setNotice('conflict')
    } finally {
      setSaving(false)
    }
  }, [draft, form, revision])

  const addressChanged = draft.baseUrl.trim() !== saved.baseUrl.trim()
  const savable = canSave(draft, saved, probe, writable, saving)
  const testFirst = addressChanged && probe.kind !== 'done' && probe.kind !== 'warning'

  const probeText = probe.kind === 'done' || probe.kind === 'warning'
    ? healthText(t, probe)
    : probe.kind === 'error' ? probe.text : probe.kind === 'ongoing' ? t('testing') : ''

  const noticeText = notice === 'saved'
    ? t('quickSaved')
    : notice === 'conflict'
      ? t('quickConflict')
      : testFirst
        ? t('quickTestFirst')
        : ''

  return (
    <div style={style.root}>
      <button
        type="button"
        style={style.header}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen(value => !value)}
      >
        <span style={style.headerLeft}>
          <span style={style.title}>{t('quickTitle')}</span>
        </span>
        <span style={style.chevron} aria-hidden>{open ? <ChevronUpIcon /> : <ChevronDownIcon />}</span>
      </button>
      <div id={panelId} hidden={!open}>
        {open ? (
          <div style={style.body}>
            <div style={style.block}>
              <label style={style.field}>
                <span style={style.label}>{t('workerUrl')}</span>
                <Input
                  value={draft.baseUrl}
                  placeholder={DEFAULT_BASE_URL}
                  disabled={!writable || form === undefined}
                  onChange={event => update('baseUrl', event.target.value)}
                />
                <span style={style.hint}>
                  {draft.baseUrl.trim().length === 0 ? t('workerUrlHint') : t('quickEffective', { url: draft.baseUrl.trim() })}
                </span>
              </label>
              <div style={style.actions}>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={form === undefined || probe.kind === 'ongoing'}
                  onClick={() => { void runProbe() }}
                >
                  {probe.kind === 'ongoing' ? t('testing') : t('test')}
                </Button>
                {probeText.length > 0 ? (
                  <span style={style.status}>
                    <StateDot state={dotState(probe)} />
                    <span>{probeText}</span>
                  </span>
                ) : null}
              </div>
            </div>

            <div style={style.divider} />

            <div style={style.toggle}>
              <div style={style.toggleText}>
                <span style={style.toggleTitle}>{t('sidebarEntry')}</span>
                <span style={style.hint}>{t('sidebarEntryHint')}</span>
              </div>
              <Switch
                checked={draft.sidebarEntry}
                disabled={!writable || form === undefined}
                label={t('sidebarEntry')}
                onChange={next => update('sidebarEntry', next)}
              />
            </div>

            <div style={style.toggle}>
              <div style={style.toggleText}>
                <span style={style.toggleTitle}>{t('autoStartWorker')}</span>
              </div>
              <Switch
                checked={draft.autoStartWorker}
                disabled={!writable || form === undefined}
                label={t('autoStartWorker')}
                onChange={next => update('autoStartWorker', next)}
              />
            </div>

            <div style={style.footer}>
              <span style={style.footerHint}>
                {form === undefined ? t('quickUnavailable') : noticeText}
              </span>
              <span style={style.actions}>
                <Button size="sm" variant="primary" disabled={!savable} onClick={() => { void save() }}>
                  {t('quickSave')}
                </Button>
                {onOpenSettings === undefined ? null : (
                  <button type="button" style={style.linkButton} onClick={onOpenSettings}>
                    {t('quickOpenFull')} →
                  </button>
                )}
              </span>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  )
}

/** The slot services the registration touches, kept loose for older shells. */
interface SlotSeat {
  inject(slot: string, factory: () => () => void): (() => void) | undefined
  register(options: Record<string, unknown>, component: unknown): (() => void) | undefined
}

/**
 * Register the card on the bundle's own page.
 * @param seat - the client seat that owns the slot table.
 * @param options - dictionary namespace, the scope holder and the door.
 * @returns a disposer releasing the registration.
 */
export function registerQuickSettings(
  seat: SlotSeat,
  options: {
    /** The bundle's package name, which is the key the page looks the entry up by. */
    readonly packageName: string
    /** Dictionary namespace the entries translate with. */
    readonly locale: string
    readonly store: ScopeStore
    readonly onOpenSettings?: (() => void) | undefined
  },
): () => void {
  const stop = seat.inject('plugins.bundle.config', () => {
    const release = seat.register({
      name: 'plugins.bundle.config',
      key: options.packageName,
      locale: options.locale,
    }, (slotProps: QuickSettingsProps) => (
      <QuickSettings
        t={slotProps.t}
        view={slotProps.view}
        store={options.store}
        onOpenSettings={options.onOpenSettings}
      />
    ))
    return typeof release === 'function' ? release : () => {}
  })
  return typeof stop === 'function' ? stop : () => {}
}
