/**
 * The quick-settings card's values, without the card.
 *
 * Drafts, the operation set a save submits, the gate in front of that save, and
 * the holder the row's configuration scope arrives through. Kept apart from the
 * view so it can be read and tested without React or the host's UI package.
 * @module dsh-claude-mem/client/quick-model
 */

import type { SettingsPathOpView } from '@deepseek-ai/dsh-api-remotes/client'
import type { FormScope } from './sidebar.js'

/** What the card edits: the three fields that decide whether the plugin works. */
export interface QuickDraft {
  baseUrl: string
  sidebarEntry: boolean
  autoStartWorker: boolean
}

/** Health probe as the card shows it. */
export type QuickProbe =
  | { kind: 'idle' }
  | { kind: 'ongoing' }
  | { kind: 'done'; version?: string; pid?: number; provider?: string }
  | { kind: 'warning'; text: string }
  | { kind: 'error'; text: string }

/** The address probed when the field is empty; the worker's shipped default. */
export const DEFAULT_BASE_URL = 'http://127.0.0.1:37777'

/** Narrow the accepted configuration into the card's draft. */
export function toQuickDraft(value: Record<string, unknown> | undefined): QuickDraft {
  const source = value ?? {}
  return {
    baseUrl: typeof source.baseUrl === 'string' ? source.baseUrl : '',
    sidebarEntry: source.sidebarEntry === true,
    autoStartWorker: source.autoStartWorker !== false,
  }
}

/**
 * The atomic operation set a save submits.
 *
 * An empty address unsets the field instead of storing an empty string, so the
 * plugin falls back to the address the worker publishes.
 */
export function quickOps(draft: QuickDraft): SettingsPathOpView[] {
  const trimmed = draft.baseUrl.trim()
  return [
    trimmed.length === 0
      ? { op: 'unset', path: ['baseUrl'] }
      : { op: 'set', path: ['baseUrl'], value: trimmed },
    { op: 'set', path: ['sidebarEntry'], value: draft.sidebarEntry },
    { op: 'set', path: ['autoStartWorker'], value: draft.autoStartWorker },
  ]
}

/**
 * Whether a save may run.
 *
 * A changed address needs a test that reached a worker first: this one field can
 * strand the whole plugin, and a typo is otherwise only discovered later, on a
 * page that no longer answers. The switches need no such proof.
 */
export function canSave(
  draft: QuickDraft,
  saved: QuickDraft,
  probe: QuickProbe,
  writable: boolean,
  saving: boolean,
): boolean {
  if (!writable || saving) return false
  const addressChanged = draft.baseUrl.trim() !== saved.baseUrl.trim()
  const dirty = addressChanged
    || draft.sidebarEntry !== saved.sidebarEntry
    || draft.autoStartWorker !== saved.autoStartWorker
  if (!dirty) return false
  if (!addressChanged) return true
  return probe.kind === 'done' || probe.kind === 'warning'
}

/** The configuration scope this bundle's row is served under, as seen by the card. */
export interface ScopeStore {
  read(): FormScope | undefined
  subscribe(listener: () => void): () => void
  attach(scope: FormScope | undefined): void
}

/**
 * Hold the row's configuration scope for the card.
 *
 * The host hands the scope to the client half once `configForms` serves the
 * row; the card may already be on screen by then, so the scope arrives through a
 * subscribable holder rather than a prop that never changes.
 */
export function createScopeStore(): ScopeStore {
  let scope: FormScope | undefined
  const listeners = new Set<() => void>()
  return {
    read: () => scope,
    subscribe(listener: () => void): () => void {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    attach(next: FormScope | undefined): void {
      if (next === scope) return
      scope = next
      for (const listener of [...listeners]) {
        try {
          listener()
        } catch {
          /* one listener's failure must not keep the others stale */
        }
      }
    },
  }
}
