/**
 * What one `consult` process leaves in the temp folder: nothing (Issue #2293).
 *
 * A run keeps every file it writes for its reviewer (a PR's full diff, a prompt too long for the
 * command line, the role) in one private folder, and the folder goes when the process does. Each
 * lane reads it for as long as its reviewer runs, the gemini lane across a retry, so the end of the
 * process is the one moment that is after all of them.
 *
 * - Success and failure end in Node's `exit` event, which removes the folder.
 * - SIGINT, SIGTERM and SIGHUP would end the process without that event, and could leave the
 *   reviewer running on its own. While a run is held here, they stop the reviewer, wait for it to
 *   exit, and then exit the process, so the folder is never taken from a reviewer that is reading it.
 * - SIGKILL, and a kill on Windows, run nothing in any process: those can still leave the folder.
 */

import type { ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let folder: string | null = null;

/**
 * This process's private folder for what its reviewer reads, made on first use. `mkdtempSync` makes
 * it readable by this user alone, and it is the only temp path a sandboxed reviewer is granted.
 * Callers still write with mode 0o600 and flag 'wx', against symlink and clobber races.
 */
export function consultSandboxDir(): string {
  if (folder === null) {
    const made = mkdtempSync(join(tmpdir(), 'codev-consult-'));
    folder = made;
    process.once('exit', () => {
      try {
        // Retried: a reviewer told to stop may still be closing its files.
        rmSync(made, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      } catch (err) {
        console.error(`[warning] could not remove ${made}, which holds what this review read: ${err instanceof Error ? err.message : String(err)}`);
      }
    });
  }
  return folder;
}

const SIGNAL_EXIT_CODES = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 } as const;
type EndingSignal = keyof typeof SIGNAL_EXIT_CODES;

/** Stops a reviewer and calls `gone` once it has exited, or at once if it already has. */
export type StopReviewer = (gone: () => void) => void;

/** How long a reviewer gets to exit after SIGTERM before it is sent SIGKILL. */
const KILL_GRACE_MS = 5000;

const reviewers = new Map<StopReviewer, string>();
let holders = 0;
let interrupted = false;

function onSignal(signal: EndingSignal): void {
  const exit = () => process.exit(SIGNAL_EXIT_CODES[signal]);
  // A second signal does not wait for the reviewer.
  if (interrupted || reviewers.size === 0) {
    exit();
    return;
  }
  interrupted = true;
  let waiting = reviewers.size;
  for (const [stop, lane] of [...reviewers]) {
    console.error(`\n[${lane}] ${signal} received: stopping the review`);
    // Exits inside the reviewer's own exit event, before its lane reads the end of the stream as a
    // failed review and retries it or writes a result.
    stop(() => { if (--waiting === 0) exit(); });
  }
  // Past the SIGKILL a stopped child gets, nothing is left to wait for.
  setTimeout(exit, KILL_GRACE_MS + 1000).unref();
}

/** Handle the ending signals until the returned function is called. Holds nest. */
export function holdSignals(): () => void {
  if (holders++ === 0) {
    for (const signal of Object.keys(SIGNAL_EXIT_CODES)) process.on(signal, onSignal);
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--holders === 0) {
      for (const signal of Object.keys(SIGNAL_EXIT_CODES)) process.off(signal, onSignal);
    }
  };
}

/** Have an ending signal stop this reviewer first, until the returned function is called. */
export function reviewing(lane: string, stop: StopReviewer): () => void {
  const release = holdSignals();
  reviewers.set(stop, lane);
  return () => {
    reviewers.delete(stop);
    release();
  };
}

/** SIGTERM now, SIGKILL if the child is still alive after `KILL_GRACE_MS`. */
export function terminateChild(child: ChildProcess): void {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill('SIGTERM');
  const escalate = setTimeout(() => child.kill('SIGKILL'), KILL_GRACE_MS);
  escalate.unref();
  child.once('exit', () => clearTimeout(escalate));
}

/** The {@link StopReviewer} for a reviewer that is a child of this process. */
export function stopChild(child: ChildProcess | undefined, gone: () => void): void {
  // No pid: it never started, so no exit event will come.
  if (!child || child.pid === undefined || child.exitCode !== null || child.signalCode !== null) {
    gone();
    return;
  }
  child.once('exit', gone);
  terminateChild(child);
}
