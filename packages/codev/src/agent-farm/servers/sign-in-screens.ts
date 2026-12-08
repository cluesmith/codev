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

/** What the candidates are read from: Tower's terminal manager. */
export interface SignInTerminals {
  listSessions(): Array<{ id: string }>;
  getSession(id: string): PtySession | undefined;
}

/** SIGKILL: never a clean exit, so the shellper session relaunches the harness as a crash. */
const RESTART_SIGNAL = 9;

/**
 * Every terminal whose harness is running now (not exited, not waiting on a relaunch), as a
 * candidate for the gate's restart of sign-in screens. `manager` signals a shellper-backed one.
 */
export function signInScreenCandidates(terminals: SignInTerminals, manager: Pick<SessionManager, 'listSessions'> | null): SignInScreenCandidate[] {
  const candidates: SignInScreenCandidate[] = [];
  for (const info of terminals.listSessions()) {
    const session = terminals.getSession(info.id);
    if (!session || session.status !== 'running' || session.awaitingRestart) continue;
    const profile = resolveProfileForSession(session);
    candidates.push({
      label: `terminal ${session.id} (${session.label})`,
      app: profile?.app ?? null,
      relaunches: session.restartOnExit && session.shellperBacked,
      screen: async () => {
        if (!profile) return null;
        const verdict = await classifyAgentScreen(session, profile);
        return verdict.clean ? null : firstRunScreenOfDetail(verdict.detail);
      },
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
