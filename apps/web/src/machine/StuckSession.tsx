/**
 * Spec 2294: the live session of one stuck terminal, shown in the Attention tab in place of its list,
 * so the person answers what stops it without leaving the page. A header, with the way back, whose
 * session it is and why it is stuck, stands above the session, which fills the rest of the tab.
 *
 * - The session is the one the workspace's own page shows, through the same component (`AgentPane`) and
 *   that workspace's own routes, so Tower allows here what it allows there. Its terminal shows first,
 *   whatever was last chosen for that agent: every cause is on the terminal's screen, and the
 *   conversation view, one press away for a Claude Code agent, cannot answer a dialog.
 * - Nothing closes or reopens by itself. A cause that ends, or a session that ends or is replaced, is
 *   said in the header, and the person goes back when they choose.
 * - Going back takes the terminal down, and with it this page's hold on the agent's terminal size.
 * - A pasted or attached image uploads to the page's own route (Tower's, at the root: Issue #2395), the
 *   same handler as the workspace's, into the same folder.
 */

import { useEffect, useId, useRef, useState } from 'react';
import ArrowLeft from 'lucide-react/icons/arrow-left';
import type { StuckTerminal } from '@cluesmith/codev-types';
import { AgentPane } from '../components/AgentPane.js';
import { useConversationSettingFrom, type ConversationSettingStore } from '../conversation/useConversationSetting.js';
import { paneSocketPath } from '../pane/MachineManagerPane.js';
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
 * What the header says of the session: why it is stuck, in the words the list has now; or that it no
 * longer is; or that the session is not the agent's any more. `row` is the agent's row in the latest
 * list, null when it has none; `gone`, that Tower told the terminal it knows its session no more.
 */
export function sessionWords(opened: Pick<OpenedSession, 'terminalId'>, row: MachineStuckRow | null, gone: boolean): { state: SessionState; text: string } {
  if (row !== null && row.terminal.terminalId !== null && row.terminal.terminalId !== opened.terminalId) {
    return { state: 'replaced', text: 'Another session has taken the place of this one. Go back to open it.' };
  }
  if (row !== null && row.terminal.terminalId === null) return { state: 'ended', text: 'This session has ended.' };
  if (gone) return { state: 'ended', text: 'This session has ended, or another has taken its place.' };
  if (row === null) return { state: 'cleared', text: 'It is no longer stuck.' };
  return { state: 'stuck', text: row.terminal.why };
}

export interface StuckSessionProps {
  opened: OpenedSession;
  /** The agent's row in the latest list, or null. */
  row: MachineStuckRow | null;
  /** The workspace's address, relative to the page and ending in `/`. */
  base: string;
  /** The conversation view's setting, the page's one store. */
  settingStore: ConversationSettingStore;
  /** Whether the tab is in view. */
  active: boolean;
  onBack: () => void;
}

export function StuckSession({ opened, row, base, settingStore, active, onBack }: StuckSessionProps) {
  const nameId = useId();
  const setting = useConversationSettingFrom(settingStore);
  const [gone, setGone] = useState(false);
  const back = useRef<HTMLButtonElement>(null);
  // The terminal takes the cursor, ready to be answered. Without a fine pointer it does not, as that
  // would raise the on-screen keyboard over the screen the person is about to read: the way back does.
  const [finePointer] = useState(() => window.matchMedia?.('(pointer: fine)').matches === true);
  useEffect(() => {
    if (!finePointer) back.current?.focus({ preventScroll: true });
  }, [finePointer]);

  const { state, text } = sessionWords(opened, row, gone);
  return (
    <section className="codev-machine-session" aria-labelledby={nameId}>
      <header className="codev-machine-session__header">
        <button ref={back} type="button" className="codev-machine-session__back" aria-label="Back to the list" onClick={onBack}>
          <ArrowLeft aria-hidden="true" focusable="false" size={16} />
          Back
        </button>
        <h2 id={nameId} className="codev-machine-session__name">{opened.name}</h2>
        <p className="codev-machine-session__why" role="status" data-state={state} title={text}>{text}</p>
      </header>
      <div className="codev-machine-session__body">
        <AgentPane
          // Its tab on the workspace's page, whose draft and typing history on this device it shares.
          tabId={opened.terminal.tabId ?? opened.terminal.id}
          terminalId={opened.terminalId}
          harness={opened.terminal.harness}
          // With ?pane=both the Machine Manager's pane holds the page's other conversation stream, as `left`.
          pane="right"
          active={active}
          setting={setting}
          workspaceBase={base}
          wsPath={paneSocketPath(new URL(base, window.location.href).pathname, opened.terminalId)}
          autoFocus={finePointer}
          onPermanentClose={() => setGone(true)}
        />
      </div>
    </section>
  );
}
