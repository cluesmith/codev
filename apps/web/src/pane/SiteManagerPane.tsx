/**
 * The Site Manager pane (Spec 2041, R5): the left pane of Tower's landing page. It shows the
 * Site Manager's state and its controls, and its terminal while it has one, so a folder-trust
 * or sign-in prompt is answered right there.
 *
 * It reads the state the page already polls (`update`), and opens no event stream of its own.
 * Start, Stop and Restart go to `/api/site-manager/<action>`, and their answer is the new state.
 * Every URL is relative to the page's directory, so the pane works from `/`, from `/index.html`
 * and under Codev Cloud's `/t/<tower>/` prefix.
 */

import { useEffect, useState, useSyncExternalStore } from 'react';
import type { SiteManagerAction, SiteManagerActionResponse, SiteManagerState } from '@cluesmith/codev-types';
import { Terminal } from '../components/Terminal.js';
import { getAuthHeaders } from '../lib/api.js';
import { getApiBase } from '../lib/constants.js';
import type { SiteManagerStore } from './siteManagerStore.js';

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

/** The one line that says what state the Site Manager is in; it is also what the live region announces. */
export function describeSiteManager(state: SiteManagerState | null): string {
  if (state === null) return "Reading the Site Manager's state…";
  const harness = state.harness ? ` (${state.harness})` : '';
  switch (state.state) {
    case 'starting':
      return `Starting${harness}.`;
    case 'running':
      return state.readinessKnown
        ? `Running${harness}.`
        : sentence(`Running${harness}; whether it is ready is not known: ${state.reason}`);
    case 'not-ready':
      // Tower's own reason points to `afx manager attach`; here the terminal is on screen. Tower
      // only knows no ready prompt appeared in time, so this says what that may mean, not which.
      return `Not ready${harness}: it has not reached its ready prompt in the time Tower allows. `
        + 'Its terminal, below, may be showing a folder-trust or sign-in prompt to answer there, '
        + 'or it may still be starting.';
    case 'stopped':
      return state.reason ? sentence(`Stopped: ${state.reason}`) : 'Stopped.';
    case 'off':
      return sentence(`Off: ${state.reason}`);
    case 'failed':
      return sentence(`Failed${harness}: ${state.reason}`);
  }
}

/** The controls each state offers. Off offers Start for this Tower session only. */
function controlsFor(state: SiteManagerState | null): { action: SiteManagerAction; label: string }[] {
  switch (state?.state) {
    case 'starting':
    case 'running':
    case 'not-ready':
      return [{ action: 'stop', label: 'Stop' }, { action: 'restart', label: 'Restart' }];
    case 'stopped':
    case 'failed':
      return [{ action: 'start', label: 'Start' }];
    case 'off':
      return [{ action: 'start', label: 'Start for this session' }];
    default:
      return [];
  }
}

/** What the body says when there is no terminal to show. */
function idleText(state: SiteManagerState | null): string {
  if (state === null) return '';
  if (controlsFor(state).some(({ action }) => action === 'stop')) return 'Waiting for its terminal…';
  return 'The Site Manager has no terminal while it is not running.';
}

const ACTION_NAMES: Record<SiteManagerAction, string> = { start: 'Start', stop: 'Stop', restart: 'Restart' };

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

export function SiteManagerPane({ store }: { store: SiteManagerStore }) {
  const state = useSyncExternalStore(store.subscribe, store.get);
  const [pending, setPending] = useState<SiteManagerAction | null>(null);
  const [error, setError] = useState<string | null>(null);

  // A failed action's message is about the state it was tried in: once the state changes, it goes.
  const stateName = state?.state;
  const stateSince = state?.since;
  useEffect(() => { setError(null); }, [stateName, stateSince]);

  const act = async (action: SiteManagerAction) => {
    setPending(action);
    setError(null);
    try {
      const response = await fetch(`${getApiBase()}api/site-manager/${action}`, { method: 'POST', headers: getAuthHeaders() });
      if (!response.ok) {
        setError(`${ACTION_NAMES[action]} failed: ${await refusal(response)}`);
        return;
      }
      store.set((await response.json() as SiteManagerActionResponse).siteManager);
    } catch (err) {
      setError(`${ACTION_NAMES[action]} failed: ${(err as Error).message}`);
    } finally {
      setPending(null);
    }
  };

  // The terminal's session is gone for good (a Tower restart gives it a new id): read the state
  // now rather than wait for the page's next poll, so the terminal reattaches within its grace window.
  const reread = async () => {
    try {
      const response = await fetch(`${getApiBase()}api/site-manager`, { headers: getAuthHeaders() });
      if (!response.ok) {
        setError(`Could not read the Site Manager's state: ${await refusal(response)}`);
        return;
      }
      store.set(await response.json() as SiteManagerState);
    } catch (err) {
      setError(`Could not read the Site Manager's state: ${(err as Error).message}`);
    }
  };

  const terminalId = state?.terminalId ?? null;
  const controls = controlsFor(state);

  return (
    <section className="codev-sm-pane" aria-label="Site Manager">
      <header className="codev-sm-pane__header">
        <h2 className="codev-sm-pane__title">Site Manager</h2>
        <p className="codev-sm-pane__status" role="status" data-state={state?.state ?? 'unknown'}>
          {describeSiteManager(state)}
        </p>
        {controls.length > 0 && (
          <div className="codev-sm-pane__controls">
            {controls.map(({ action, label }) => (
              <button
                key={action}
                type="button"
                className="codev-sm-pane__button"
                disabled={pending !== null}
                onClick={() => { void act(action); }}
              >
                {pending === action ? `${label}…` : label}
              </button>
            ))}
          </div>
        )}
        {error !== null && <p className="codev-sm-pane__error" role="alert">{error}</p>}
      </header>
      <div className="codev-sm-pane__body">
        {terminalId !== null ? (
          <Terminal
            key={terminalId}
            wsPath={paneSocketPath(window.location.pathname, terminalId)}
            allowImagePaste={false}
            onPermanentClose={() => { void reread(); }}
          />
        ) : (
          <p className="codev-sm-pane__idle">{idleText(state)}</p>
        )}
      </div>
    </section>
  );
}
