/**
 * Spec 2294, Issue #2401: the live session of one stuck terminal, unfolded on the Attention tab under its
 * card, so the person answers what stops it without leaving the list. The card says whose it is and why it
 * is stuck, and its Open reads Close while the session is open; under it is the session alone.
 *
 * - The session is the one the workspace's own page shows, through the same component (`AgentPane`) and
 *   that workspace's own routes, so Tower allows here what it allows there. Its terminal shows first,
 *   whatever was last chosen for that agent: every cause is on the terminal's screen, and the
 *   conversation view, one press away for a Claude Code agent, cannot answer a dialog.
 * - Nothing closes or reopens by itself. A cause that ends, or a session that ends or is replaced, is said
 *   on the card (`sessionWords`), and the person folds it when they choose.
 * - Folding takes the terminal down, and with it this page's hold on the agent's terminal size.
 * - A pasted or attached image uploads to the workspace's own route (Issue #2401), the same handler as on
 *   the workspace's page, into the same folder.
 * - Its height is a share of what the person sees of the list (`sessionHeight`), so the list's edge shows
 *   under it and the page can be scrolled by touch beside the terminal. It follows the visible area as the
 *   on-screen keyboard comes and goes, and the terminal's grid keeps its size through that.
 * - The terminal's code loads at the first Open (`agentPaneLoader.ts`): a line stands in its place
 *   meanwhile, and says so if it cannot be loaded, with the one thing that helps then, Reload the page.
 *
 * Issue #2492: `LiveSession` renders that session from a live session's identity alone, for a host that
 * opens an ordinary agent's session (under its row in the Workspaces tree); `StuckSession` is it, given
 * the stuck item's session.
 */

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { StuckTerminal } from '@cluesmith/codev-types';
import { useConversationSettingFrom, type ConversationSettingStore } from '../conversation/useConversationSetting.js';
import { currentKeyboardInset, KEYBOARD_INSET, seenHeight } from '../lib/visibleArea.js';
import { paneSocketPath } from '../pane/paneSocketPath.js';
import { loadAgentPane, loadedAgentPane, reloadPage, type AgentPaneComponent } from './agentPaneLoader.js';
import type { MachineStuckRow } from './decisionsList.js';

/** The session being shown: its row as it was when the person opened it, and its terminal then. */
export interface OpenedSession {
  key: string;
  workspacePath: string;
  name: string;
  terminal: StuckTerminal;
  terminalId: string;
}

/** The row's session, or null for a row with none to open here: no running session, or the Machine Manager's. */
export function sessionOf(row: MachineStuckRow): OpenedSession | null {
  if (row.workspacePath === null || row.terminal.terminalId === null) return null;
  return { key: row.key, workspacePath: row.workspacePath, name: row.name, terminal: row.terminal, terminalId: row.terminal.terminalId };
}

export type SessionState = 'stuck' | 'cleared' | 'ended' | 'replaced';

/**
 * What the card says of an open session: why it is stuck, in the words the list has now; or that it no
 * longer is; or that the session is not the agent's any more. `row` is the agent's row in the latest
 * list, null when it has none; `gone`, that Tower told the terminal it knows its session no more.
 */
export function sessionWords(opened: Pick<OpenedSession, 'terminalId'>, row: MachineStuckRow | null, gone: boolean): { state: SessionState; text: string } {
  if (row !== null && row.terminal.terminalId !== null && row.terminal.terminalId !== opened.terminalId) {
    return { state: 'replaced', text: 'Another session has taken the place of this one. Close it to open the new one.' };
  }
  if (row !== null && row.terminal.terminalId === null) return { state: 'ended', text: 'This session has ended.' };
  if (gone) return { state: 'ended', text: 'This session has ended, or another has taken its place.' };
  if (row === null) return { state: 'cleared', text: 'It is no longer stuck.' };
  return { state: 'stuck', text: row.terminal.why };
}

/** Whether the pointer is fine (a mouse), against a finger. */
export function finePointer(): boolean {
  return window.matchMedia?.('(pointer: fine)').matches === true;
}

/** The share of what the person sees of the list that an open session takes. */
export const SESSION_SHARE = 0.5;

/** An open session's height, for `seen` px of the list in view. */
export function sessionHeight(seen: number): number {
  return Math.max(0, Math.round(seen * SESSION_SHARE));
}

/**
 * Keep `element` at its share of what is seen of the list, as the page and the keyboard change it. The
 * keyboard shortens it, and the terminal's grid is kept at the height it has with no keyboard: its box
 * stays as much taller than its window as the keyboard took (`--keyboard-inset`, which `terminal.css`
 * reads), so the agent is never resized by the keyboard. With the cursor in it, a session the visible area
 * changed under is brought back into view. Returns what stops it.
 */
function followSeenHeight(element: HTMLElement): () => void {
  let height = -1;
  const measure = () => {
    // Not laid out (its tab hidden): it keeps what it had.
    if (element.getClientRects().length === 0) return;
    const seen = seenHeight(element);
    const next = sessionHeight(seen);
    // What is seen with the keyboard down: what is seen now and what the keyboard covers. Exact when the
    // list's panel reaches the page's foot, as on Tower's page (the browser test holds the grid's height);
    // a panel ending above the keyboard sees less than that, and its grid is resized a little.
    element.style.setProperty(KEYBOARD_INSET, `${sessionHeight(seen + currentKeyboardInset()) - next}px`);
    if (next === height) return;
    const first = height === -1;
    height = next;
    element.style.height = `${next}px`;
    if (!first && element.contains(document.activeElement)) element.scrollIntoView({ block: 'nearest' });
  };
  measure();
  const observer = new ResizeObserver(measure);
  for (let around = element.parentElement; around !== null; around = around.parentElement) {
    if (/^(auto|scroll)$/.test(getComputedStyle(around).overflowY)) observer.observe(around);
  }
  const viewport = window.visualViewport;
  viewport?.addEventListener('resize', measure);
  window.addEventListener('resize', measure);
  return () => {
    observer.disconnect();
    viewport?.removeEventListener('resize', measure);
    window.removeEventListener('resize', measure);
  };
}

/** Issue #2492: a live session, as `LiveSession` needs it. */
export interface LiveSessionIdentity {
  terminalId: string;
  /** Its tab on the workspace's page (draft and typing history key); null: the terminal id is used. */
  tabId: string | null;
  harness: string | null;
  /** The display name, the section's accessible name. */
  name: string;
}

/** What `StuckSession` and `LiveSession` share. */
interface SessionPlace {
  /** Its element's id, which the control that opened it names as what it controls. */
  id: string;
  /** The workspace's address, relative to the page and ending in `/`. */
  base: string;
  /** The conversation view's setting for the workspace. */
  settingStore: ConversationSettingStore;
  /** Whether the tab is in view. */
  active: boolean;
  /** Tower told the terminal it knows its session no more. */
  onGone: () => void;
}

export interface StuckSessionProps extends SessionPlace {
  opened: OpenedSession;
}

export interface LiveSessionProps extends SessionPlace {
  session: LiveSessionIdentity;
}

/** The stuck item's session: its tab, or the stuck item's id when it has none. */
export function StuckSession({ opened, ...place }: StuckSessionProps) {
  const session: LiveSessionIdentity = {
    terminalId: opened.terminalId,
    tabId: opened.terminal.tabId ?? opened.terminal.id,
    harness: opened.terminal.harness,
    name: opened.name,
  };
  return <LiveSession session={session} {...place} />;
}

/** Issue #2492: a live session, from its identity alone, as the Attention tab shows a stuck one. */
export function LiveSession({ session, id, base, settingStore, active, onGone }: LiveSessionProps) {
  const setting = useConversationSettingFrom(settingStore);
  const element = useRef<HTMLElement>(null);
  // The terminal takes the cursor, ready to be answered. Without a fine pointer it does not, as that
  // would raise the on-screen keyboard over the screen the person is about to read: Close does.
  const [autoFocus] = useState(finePointer);
  const [pane, setPane] = useState<{ AgentPane: AgentPaneComponent } | 'loading' | 'failed'>(() => {
    const loaded = loadedAgentPane();
    return loaded === null ? 'loading' : { AgentPane: loaded };
  });
  useEffect(() => {
    if (pane !== 'loading') return;
    let mounted = true;
    loadAgentPane().then(
      (AgentPane) => { if (mounted) setPane({ AgentPane }); },
      () => { if (mounted) setPane('failed'); },
    );
    return () => { mounted = false; };
  }, [pane]);
  useLayoutEffect(() => followSeenHeight(element.current!), []);

  return (
    <section ref={element} id={id} className="codev-machine-session" aria-label={session.name}>
      {pane === 'loading' && <p className="codev-machine-session__line" role="status">Loading the terminal…</p>}
      {pane === 'failed' && (
        <div className="codev-machine-session__line" role="alert">
          <p>The terminal could not be loaded. Reloading the page loses what is typed in this list and not yet sent.</p>
          <button type="button" className="codev-machine-button" onClick={reloadPage}>Reload the page</button>
        </div>
      )}
      {typeof pane === 'object' && (
        <pane.AgentPane
          // Its tab on the workspace's page, whose draft and typing history on this device it shares.
          tabId={session.tabId ?? session.terminalId}
          terminalId={session.terminalId}
          harness={session.harness}
          // With ?pane=both the Machine Manager's pane holds the page's other conversation stream, as `left`.
          pane="right"
          active={active}
          setting={setting}
          workspaceBase={base}
          wsPath={paneSocketPath(new URL(base, window.location.href).pathname, session.terminalId)}
          autoFocus={autoFocus}
          onPermanentClose={onGone}
        />
      )}
    </section>
  );
}
