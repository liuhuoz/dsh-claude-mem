/**
 * Which tab the panel should open on, for callers outside it.
 *
 * The Plugins page's quick-settings card opens the full configuration by
 * selecting the rail panel, which trades on the panel mounting with whatever tab
 * was last requested. The request lives here rather than in the panel module so
 * the card does not import the whole panel tree to ask for a tab.
 * @module dsh-claude-mem/client/panel-focus
 */

/** The panel's tabs, in strip order. */
export type PanelTab = 'overview' | 'trend' | 'sessions' | 'rules' | 'settings'

/** A request waiting for a panel that is not mounted yet. */
let pending: PanelTab | undefined

/** Panels currently mounted, so a request can reach one that already is. */
const listeners = new Set<() => void>()

/**
 * Ask the panel to show this tab.
 *
 * A mounted panel switches at once; otherwise the request stays pending until
 * the panel reads it while initializing, so selecting the panel and asking for a
 * tab can happen in either order.
 * @param tab - the tab to show.
 */
export function requestPanelTab(tab: PanelTab): void {
  pending = tab
  for (const listener of [...listeners]) {
    try {
      listener()
    } catch {
      /* one listener's failure must not strand the request */
    }
  }
}

/**
 * Read the pending request and clear it.
 * @returns the tab that was requested, or undefined when nothing is pending.
 */
export function takePanelTab(): PanelTab | undefined {
  const tab = pending
  pending = undefined
  return tab
}

/**
 * Follow requests made while the panel is mounted.
 * @param listener - called after a request is recorded.
 * @returns a disposer releasing the subscription.
 */
export function subscribePanelTab(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
