/**
 * Spec 2104 S2 (#2102): the live terminals the sign-in gate may restart once a harness signs in.
 *
 * Each candidate's screen is the render gate's own reading of its screen mirror: the first-run
 * screen it names on a not-clean verdict (F1), so the gate restarts exactly the agents every other
 * surface already says are `waiting for you to sign in`. A restart ends the harness with SIGKILL,
 * which is never a clean exit, so Tower relaunches it through the crash relaunch, resuming its
 * conversation where there is one; a clean exit would start a fresh conversation instead.
 */

import { firstRunScreenOfDetail } from '@cluesmith/codev-sdk/hold-verdict';
import type { PtySession } from '../../terminal/pty-session.js';
import type { SessionManager } from '../../terminal/session-manager.js';
import { classifyAgentScreen, resolveProfileForSession } from './mailbox-wiring.js';
import type { SignInScreenCandidate } from './sign-in-gate.js';
import { listProcessCensus } from './process-census.js';
import type { WorkspaceTerminals } from './tower-types.js';

/** What the candidates are read from: Tower's terminal manager. */
export interface SignInTerminals {
  listSessions(): Array<{ id: string }>;
  getSession(id: string): PtySession | undefined;
}

/** A builder's launch script, run by bash (Git Bash on Windows); its one child is the harness. */
const BUILDER_LAUNCH_SCRIPT = '.builder-start.sh';

/** SIGKILL: never a clean exit, so the shellper session relaunches the harness as a crash. */
const RESTART_SIGNAL = 9;

/**
 * Builders, whose harness their own launch script relaunches (#2153): which terminals are
 * builders', and how to find and end a builder's harness process.
 */
export interface BuilderHarnesses {
  isBuilderTerminal(terminalId: string): boolean;
  census(): Promise<ReadonlyArray<{ pid: number; ppid: number; cmdline: string }>>;
  kill(pid: number, signal: NodeJS.Signals): void;
}

/** Tower's builders: the terminals its workspace registry records for them, the live process table, a real signal. */
export function towerBuilderHarnesses(workspaces: () => Iterable<WorkspaceTerminals>): BuilderHarnesses {
  return {
    isBuilderTerminal: (terminalId) => {
      for (const entry of workspaces()) for (const id of entry.builders.values()) if (id === terminalId) return true;
      return false;
    },
    census: () => listProcessCensus({ fresh: true }),
    kill: (pid, signal) => process.kill(pid, signal),
  };
}

/**
 * End a builder's harness, the one child of its launch script; the script's loop sees a crash
 * and resumes the conversation, as `afx spawn <id> --resume` would. The launch script is the
 * shellper's one child (or the PTY's own process, without a shellper). Anything else is not
 * positively the harness, so nothing is signalled and the result is false.
 */
async function endBuilderHarness(sessionPid: number, shellperBacked: boolean, builders: BuilderHarnesses): Promise<boolean> {
  const table = await builders.census();
  const childrenOf = (pid: number) => table.filter((e) => e.ppid === pid && e.pid !== pid);
  let script = table.find((e) => e.pid === sessionPid);
  if (shellperBacked) {
    const below = childrenOf(sessionPid);
    if (below.length !== 1) return false;
    script = below[0];
  }
  // Only the launch script's child is the harness. Without the script in between, the process
  // found there would be the harness itself, and its one child a tool call: never signalled.
  if (!script || !script.cmdline.includes(BUILDER_LAUNCH_SCRIPT)) return false;
  const harness = childrenOf(script.pid);
  if (harness.length !== 1) return false;
  builders.kill(harness[0].pid, 'SIGKILL');
  return true;
}

/**
 * Every terminal whose harness is running now (not exited, not waiting on a relaunch), as a
 * candidate for the gate's restart of sign-in screens. `manager` signals a shellper-backed one;
 * `builders` ends a builder's harness under its launch script.
 */
export function signInScreenCandidates(
  terminals: SignInTerminals,
  manager: Pick<SessionManager, 'listSessions'> | null,
  builders: BuilderHarnesses | null = null,
): SignInScreenCandidate[] {
  const candidates: SignInScreenCandidate[] = [];
  for (const info of terminals.listSessions()) {
    const session = terminals.getSession(info.id);
    if (!session || session.status !== 'running' || session.awaitingRestart) continue;
    const profile = resolveProfileForSession(session);
    const relaunchedByTower = session.restartOnExit && session.shellperBacked;
    const screen = async () => {
      if (!profile) return null;
      const verdict = await classifyAgentScreen(session, profile);
      return verdict.clean ? null : firstRunScreenOfDetail(verdict.detail);
    };
    const label = `terminal ${session.id} (${session.label})`;
    // A builder's launch script relaunches its harness; Tower never does, so it never also restarts it.
    if (!relaunchedByTower && builders?.isBuilderTerminal(session.id)) {
      candidates.push({ label, app: profile?.app ?? null, relaunches: true, screen, restart: () => endBuilderHarness(session.pid, session.shellperBacked, builders) });
      continue;
    }
    candidates.push({
      label,
      app: profile?.app ?? null,
      relaunches: relaunchedByTower,
      screen,
      restart: () => {
        const key = session.shellperSessionId;
        const client = key ? manager?.listSessions().get(key) : undefined;
        if (!client) return false;
        client.signal(RESTART_SIGNAL);
        return true;
      },
    });
  }
  return candidates;
}
