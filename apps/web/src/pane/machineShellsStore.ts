/**
 * Spec 2225: the machine shells as the machine page's Machine Manager pane knows them, and the two actions on
 * them, open and close.
 *
 * The list is read (`GET api/machine-shells`) on starting, every 5 seconds while the page is visible,
 * at once when the page becomes visible again, after each action, and when a shell's terminal says its
 * session is gone (`read`). One read at a time: a read asked for while one runs becomes one more read
 * after it. An answer that started before a change made here (a shell opened or closed) is dropped and
 * the list read again, so a late answer never brings back a closed shell or hides an opened one.
 *
 * A failed read keeps the last list and says why. `STARTING_UP` (Tower has not reconnected its
 * terminals yet) is not a failure: the last list stays, nothing is said, and the list is read again
 * after a second, so a shell is never taken for ended while Tower starts.
 *
 * Every URL is relative to the page's directory (`baseUrl`), so the pane works under a path prefix.
 * Fetch, the key header and the page's visibility are injected, so this is tested without a browser.
 */

import type { MachineShell, MachineShellResponse, MachineShellsResponse } from '@cluesmith/codev-types';

/** The list's cadence while the page is visible: a second device shows a new shell within this long. */
export const SHELLS_POLL_MS = 5_000;
/** How soon the list is read again after `STARTING_UP` (the route's own `Retry-After`). */
export const STARTING_UP_RETRY_MS = 1_000;
/** A read with no complete answer by then has failed. */
export const READ_TIMEOUT_MS = 10_000;

export interface MachineShellsSnapshot {
  /** The last list read, by number; null before the first. */
  shells: MachineShell[] | null;
  /** Why the latest read failed, for a person; null when it succeeded or none has finished. */
  error: string | null;
}

export type ShellActionResult<T> = { ok: true; value: T } | { ok: false; message: string };

export interface MachineShellsDeps {
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  authHeaders: () => Record<string, string>;
  /** The page's directory, relative: `./`. */
  baseUrl: string;
  isVisible: () => boolean;
  /** Calls `listener` when the page's visibility changes; returns what stops it. */
  onVisibilityChange: (listener: () => void) => () => void;
}

export interface MachineShellsStore {
  get(): MachineShellsSnapshot;
  subscribe(listener: () => void): () => void;
  /** Read now and keep reading; the pane calls it on mounting. */
  start(): void;
  /** Stop reading; an answer still on its way is dropped. */
  stop(): void;
  /** Read now, or once more after the read that is running. */
  read(): void;
  /** Open a machine shell; on success it is listed at once. */
  open(): Promise<ShellActionResult<MachineShell>>;
  /**
   * Close a machine shell (`name` is for the message). On success, or when it had already gone, it
   * leaves the list; `onClosed` is called just before, so the pane can choose another entry first and
   * the shell's going is not taken for an end.
   */
  close(id: string, name: string, onClosed?: () => void): Promise<ShellActionResult<null>>;
}

type ReadOutcome =
  | { kind: 'list'; shells: MachineShell[] }
  | { kind: 'starting-up' }
  | { kind: 'failed'; reason: string };

function isMachineShell(value: unknown): value is MachineShell {
  if (value === null || typeof value !== 'object') return false;
  const shell = value as Record<string, unknown>;
  return typeof shell.id === 'string'
    && typeof shell.name === 'string'
    && (shell.state === 'running' || shell.state === 'unreachable')
    && (shell.reason === undefined || typeof shell.reason === 'string');
}

function isShellsResponse(value: unknown): value is MachineShellsResponse {
  return value !== null && typeof value === 'object'
    && Array.isArray((value as { shells?: unknown }).shells)
    && (value as { shells: unknown[] }).shells.every(isMachineShell);
}

function sameShells(a: readonly MachineShell[] | null, b: readonly MachineShell[] | null): boolean {
  if (a === null || b === null) return a === b;
  return a.length === b.length && a.every((shell, i) => {
    const other = b[i];
    return shell.id === other.id && shell.name === other.name && shell.state === other.state && shell.reason === other.reason;
  });
}

/** A refused request's body, read once: its `error` code and its `message` sentence, when it has them. */
async function refusalBody(response: Response): Promise<{ error: string | null; message: string | null }> {
  try {
    const body = await response.json() as { error?: unknown; message?: unknown };
    return {
      error: typeof body?.error === 'string' ? body.error : null,
      message: typeof body?.message === 'string' && body.message !== '' ? body.message : null,
    };
  } catch {
    return { error: null, message: null };
  }
}

export function createMachineShellsStore(deps: MachineShellsDeps): MachineShellsStore {
  const listUrl = `${deps.baseUrl}api/machine-shells`;
  let snapshot: MachineShellsSnapshot = { shells: null, error: null };
  const listeners = new Set<() => void>();

  let running = false;
  let inFlight = false;
  let again = false;
  // Bumped by every change made here and by stop: an answer read before it is dropped.
  let generation = 0;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let startingUpTimer: ReturnType<typeof setTimeout> | null = null;
  let stopVisibility: (() => void) | null = null;

  function publish(next: MachineShellsSnapshot): void {
    if (sameShells(next.shells, snapshot.shells) && next.error === snapshot.error) return;
    snapshot = next;
    for (const listener of listeners) listener();
  }

  async function readOnce(): Promise<ReadOutcome> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), READ_TIMEOUT_MS);
    try {
      const response = await deps.fetch(listUrl, { headers: deps.authHeaders(), signal: controller.signal });
      if (!response.ok) {
        const refusal = await refusalBody(response);
        if (response.status === 503 && refusal.error === 'STARTING_UP') return { kind: 'starting-up' };
        return { kind: 'failed', reason: refusal.message ?? `HTTP ${response.status}` };
      }
      const body: unknown = await response.json();
      if (!isShellsResponse(body)) return { kind: 'failed', reason: "Tower's answer was not a list of shells" };
      return { kind: 'list', shells: body.shells };
    } catch (err) {
      if (controller.signal.aborted) return { kind: 'failed', reason: `no answer in ${READ_TIMEOUT_MS / 1000} s` };
      return { kind: 'failed', reason: (err as Error).message };
    } finally {
      clearTimeout(timeout);
    }
  }

  function apply(outcome: ReadOutcome): void {
    switch (outcome.kind) {
      case 'list':
        publish({ shells: outcome.shells, error: null });
        return;
      case 'starting-up':
        if (startingUpTimer === null) {
          startingUpTimer = setTimeout(() => {
            startingUpTimer = null;
            read();
          }, STARTING_UP_RETRY_MS);
        }
        return;
      case 'failed':
        publish({ shells: snapshot.shells, error: outcome.reason });
        return;
    }
  }

  function read(): void {
    if (!running) return;
    if (inFlight) {
      again = true;
      return;
    }
    inFlight = true;
    again = false;
    const startedAt = generation;
    void readOnce().then((outcome) => {
      inFlight = false;
      if (!running) return;
      if (startedAt !== generation) {
        // Something changed here while this read was on its way: its answer may predate it.
        read();
        return;
      }
      apply(outcome);
      if (again) read();
    });
  }

  function change(shells: MachineShell[]): void {
    generation += 1;
    publish({ shells, error: snapshot.error });
  }

  return {
    get: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    start() {
      if (running) return;
      running = true;
      read();
      pollTimer = setInterval(() => {
        // The cadence's own read waits for none: one is running already.
        if (deps.isVisible() && !inFlight) read();
      }, SHELLS_POLL_MS);
      stopVisibility = deps.onVisibilityChange(() => {
        if (deps.isVisible()) read();
      });
    },
    stop() {
      running = false;
      generation += 1;
      if (pollTimer !== null) clearInterval(pollTimer);
      if (startingUpTimer !== null) clearTimeout(startingUpTimer);
      pollTimer = null;
      startingUpTimer = null;
      stopVisibility?.();
      stopVisibility = null;
    },
    read,
    async open() {
      try {
        const response = await deps.fetch(listUrl, { method: 'POST', headers: deps.authHeaders() });
        if (!response.ok) {
          const refusal = await refusalBody(response);
          return { ok: false, message: refusal.message ?? `Could not open a shell: HTTP ${response.status}` };
        }
        let body: unknown;
        try {
          body = await response.json();
        } catch (err) {
          return { ok: false, message: `Could not read Tower's answer to opening a shell: ${(err as Error).message}` };
        }
        const shell = (body as Partial<MachineShellResponse> | null)?.shell;
        if (!isMachineShell(shell)) return { ok: false, message: "Could not read Tower's answer to opening a shell: it named no shell" };
        change([...(snapshot.shells ?? []).filter((s) => s.id !== shell.id), shell]);
        return { ok: true, value: shell };
      } catch (err) {
        return { ok: false, message: `Could not open a shell: ${(err as Error).message}` };
      } finally {
        read();
      }
    },
    async close(id, name, onClosed) {
      const closed = (): ShellActionResult<null> => {
        onClosed?.();
        change((snapshot.shells ?? []).filter((s) => s.id !== id));
        return { ok: true, value: null };
      };
      try {
        const response = await deps.fetch(`${listUrl}/${encodeURIComponent(id)}`, { method: 'DELETE', headers: deps.authHeaders() });
        if (!response.ok) {
          const refusal = await refusalBody(response);
          // Closed on another device, or ended, since this page last read the list: it has gone.
          if (response.status === 404 && refusal.error === 'NOT_FOUND') return closed();
          return { ok: false, message: refusal.message ?? `Could not close ${name}: HTTP ${response.status}` };
        }
        return closed();
      } catch (err) {
        return { ok: false, message: `Could not close ${name}: ${(err as Error).message}` };
      } finally {
        read();
      }
    },
  };
}
