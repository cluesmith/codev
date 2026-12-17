/**
 * The Machine Manager pane (Spec 2041, R5): on Tower's landing page, its own page (`?pane=manager`,
 * which its row in Workspaces opens, Issue #2376), or the left pane beside the tabs (`?pane=both`). It
 * shows the Machine Manager's state, and its terminal while it has one, so a folder-trust or sign-in
 * prompt is answered right there.
 *
 * Its one control is Start, offered only while the Machine Manager is not running (Spec 2045 R16,
 * amending Spec 2041's Stop and Restart): there is then no agent to ask. Stopping or restarting a
 * running Machine Manager is `afx manager stop|restart`; the routes keep all three actions.
 *
 * It reads the state the page already polls (`update`), and opens no event stream of its own.
 * Start goes to `/api/machine-manager/start`, and its answer is the new state. Every URL is relative
 * to the page's directory, so the pane works from `/`, from `/index.html` and under Codev Cloud's
 * `/t/<tower>/` prefix.
 *
 * Spec 2245: its terminal renders through `AgentPane`, as an agent's tab does (the tab id
 * `machine-manager`), so a Machine Manager on Claude Code gets the same Conversation control, view and
 * box. The view reads the conversation from Tower's root routes, which serve only the Machine Manager's.
 * The conversation view's setting is the pane's own store (`settingStore`): read once when the pane
 * mounts, and kept current by the events the page hands it from its own stream (`towerEvent`). The
 * pane still opens no `api/events` of its own; the view's conversation stream is the view's.
 */

import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { MachineManagerActionResponse, MachineManagerState } from '@cluesmith/codev-types';
import { firstRunScreenWords, isFirstRunScreen } from '@cluesmith/codev-sdk/hold-verdict';
import { AgentPane } from '../components/AgentPane.js';
import { useConversationSettingFrom, type ConversationSettingStore } from '../conversation/useConversationSetting.js';
import { getAuthHeaders } from '../lib/api.js';
import { getApiBase } from '../lib/constants.js';
import type { MachineManagerStore } from './machineManagerStore.js';

/**
 * The terminal socket's path for a page at `pagePath`: built from the page's directory, never
 * appended to the page's path (from `/index.html` that would give `/index.html/ws/terminal/…`).
 */
export function paneSocketPath(pagePath: string, terminalId: string): string {
  const directory = pagePath.slice(0, pagePath.lastIndexOf('/') + 1) || '/';
  return `${directory}ws/terminal/${encodeURIComponent(terminalId)}`;
}

/** `text` as a sentence: with one closing full stop. */
function sentence(text: string): string {
  return text.endsWith('.') ? text : `${text}.`;
}

/** The one line that says what state the Machine Manager is in; it is also what the live region announces. */
export function describeMachineManager(state: MachineManagerState | null): string {
  if (state === null) return "Reading the Machine Manager's state…";
  const harness = state.harness ? ` (${state.harness})` : '';
  switch (state.state) {
    case 'starting':
      return `Starting${harness}.`;
    case 'running':
      return state.readinessKnown
        ? `Running${harness}.`
        : sentence(`Running${harness}; whether it is ready is not known: ${state.reason}`);
    case 'not-ready':
      // Spec 2104 (F1): a first-run screen the render gate named, in the sdk's words, and the way
      // to answer it here: its terminal, below.
      if (isFirstRunScreen(state.firstRunScreen)) {
        const answer = state.firstRunScreen === 'sign-in' ? 'Sign in' : 'Answer it';
        return `Not ready${harness}: ${firstRunScreenWords(state.firstRunScreen)}. ${answer} in its terminal, below.`;
      }
      // Tower's own reason points to `afx manager attach`; here the terminal is on screen. Tower
      // only knows no ready prompt appeared in time, so this says what that may mean, not which.
      return `Not ready${harness}: it has not reached its ready prompt in the time Tower allows. `
        + 'Its terminal, below, may be showing a folder-trust or sign-in prompt to answer there, '
        + 'or it may still be starting.';
    case 'not-signed-in':
      // Spec 2104 S1 (#2102): its reason names the sign-in command and that Tower starts it.
      return sentence(`Not started${harness}: ${state.reason}`);
    case 'stopped':
      return state.reason ? sentence(`Stopped: ${state.reason}`) : 'Stopped.';
    case 'off':
      return sentence(`Off: ${state.reason}`);
    case 'failed':
      return sentence(`Failed${harness}: ${state.reason}`);
  }
}

/**
 * The Start button's label in a state that offers it: stopped and failed offer Start, off offers
 * Start for this Tower session only. Starting, running and not ready offer nothing (R16).
 */
export function startLabel(state: MachineManagerState | null): string | null {
  switch (state?.state) {
    case 'stopped':
    case 'failed':
      return 'Start';
    case 'off':
      return 'Start for this session';
    default:
      return null;
  }
}

/**
 * The harness the pane's view is told of: one whose conversation Tower reads for the Machine Manager. Only
 * Claude Code's definition serves it; a Codex Machine Manager keeps its terminal and its pane is as it was
 * before Spec 2410 (R3.4), as is one of any harness the view does not read.
 */
const MACHINE_MANAGER_VIEW_HARNESSES: ReadonlySet<string> = new Set(['claude']);

export function machineManagerViewHarness(harness: string | null | undefined): string | null {
  return harness !== null && harness !== undefined && MACHINE_MANAGER_VIEW_HARNESSES.has(harness) ? harness : null;
}

/** What the body says when there is no terminal to show. */
function idleText(state: MachineManagerState | null): string {
  if (state === null) return '';
  if (state.state === 'starting' || state.state === 'running' || state.state === 'not-ready') return 'Waiting for its terminal…';
  return 'The Machine Manager has no terminal while it is not running.';
}

/** The error text of a refused request: its JSON `error`, else its HTTP status. */
async function refusal(response: Response): Promise<string> {
  try {
    const body = await response.json() as { error?: unknown };
    if (typeof body?.error === 'string') return body.error;
  } catch {
    // Not JSON: the status says it.
  }
  return `HTTP ${response.status}`;
}

export interface MachineManagerPaneProps {
  store: MachineManagerStore;
  /** Spec 2245: the conversation view's setting on this page, the pane bundle's own store. */
  settingStore: ConversationSettingStore;
  /** Spec 2225: the pane's **+ Shell**, in this line while there is no machine shell. */
  shellButton?: ReactNode;
  /** Spec 2225: the pane's own lines, under this one while there is no strip. */
  notes?: ReactNode;
  /**
   * Spec 2225: a shell is remembered and the list not read yet, so this line stands in for it: its
   * terminal is not connected (only the chosen terminal is), nor dropped as soon as the list comes.
   */
  holdTerminal?: boolean;
}

export function MachineManagerPane({ store, settingStore, shellButton, notes, holdTerminal = false }: MachineManagerPaneProps) {
  const state = useSyncExternalStore(store.subscribe, store.get);
  const setting = useConversationSettingFrom(settingStore);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A failed start's message is about the state it was tried in: once the state changes, it goes.
  const stateName = state?.state;
  const stateSince = state?.since;
  useEffect(() => { setError(null); }, [stateName, stateSince]);

  const start = async () => {
    setPending(true);
    setError(null);
    try {
      const response = await fetch(`${getApiBase()}api/machine-manager/start`, { method: 'POST', headers: getAuthHeaders() });
      if (!response.ok) {
        setError(`Start failed: ${await refusal(response)}`);
        return;
      }
      store.set((await response.json() as MachineManagerActionResponse).machineManager);
    } catch (err) {
      setError(`Start failed: ${(err as Error).message}`);
    } finally {
      setPending(false);
    }
  };

  // The terminal's session is gone for good (a Tower restart gives it a new id): read the state
  // now rather than wait for the page's next poll, so the terminal reattaches within its grace window.
  const reread = async () => {
    try {
      const response = await fetch(`${getApiBase()}api/machine-manager`, { headers: getAuthHeaders() });
      if (!response.ok) {
        setError(`Could not read the Machine Manager's state: ${await refusal(response)}`);
        return;
      }
      store.set(await response.json() as MachineManagerState);
    } catch (err) {
      setError(`Could not read the Machine Manager's state: ${(err as Error).message}`);
    }
  };

  const terminalId = state?.terminalId ?? null;
  const label = startLabel(state);

  return (
    <>
      <header className={shellButton ? 'codev-mm-pane__header codev-mm-pane__header--shell-button' : 'codev-mm-pane__header'}>
        <h2 className="codev-mm-pane__title">Machine Manager</h2>
        {shellButton}
        <p className="codev-mm-pane__status" role="status" data-state={state?.state ?? 'unknown'}>
          {describeMachineManager(state)}
        </p>
        {/* Spec 2104 S1: started without a sign-in check, its command naming no known harness. */}
        {state?.signInNotChecked && (
          <p className="codev-mm-pane__note">Sign-in not checked: {state.signInNotChecked.replace(/^sign-in not checked: /, '')}.</p>
        )}
        {label !== null && (
          <div className="codev-mm-pane__controls">
            <button
              type="button"
              className="codev-mm-pane__button"
              disabled={pending}
              onClick={() => { void start(); }}
            >
              {pending ? `${label}…` : label}
            </button>
          </div>
        )}
        {error !== null && <p className="codev-mm-pane__error" role="alert">{error}</p>}
        {notes}
      </header>
      <div className="codev-mm-pane__body">
        {terminalId !== null ? (holdTerminal ? null : (
          <AgentPane
            key={terminalId}
            tabId="machine-manager"
            terminalId={terminalId}
            harness={machineManagerViewHarness(state?.harness)}
            // The pane bundle holds this one feed: the pane id names a slot and nothing more.
            pane="left"
            active
            setting={setting}
            wsPath={paneSocketPath(window.location.pathname, terminalId)}
            onPermanentClose={() => { void reread(); }}
          />
        )) : (
          <p className="codev-mm-pane__idle">{idleText(state)}</p>
        )}
      </div>
    </>
  );
}
