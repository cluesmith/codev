/**
 * The sign-in gate (Spec 2104 S1–S2, #2102).
 *
 * A machine whose harness is signed out used to start every agent into the harness's sign-in
 * screen, and the agent stayed there after the person signed in. Tower now asks this gate before it
 * starts the Machine Manager or an architect (`afx workspace start`, `afx workspace add-architect`, a
 * crash relaunch). Only a harness check that reports **signed out** holds a start back. Signed in
 * starts it; so does **unknown** (OpenCode, a check that failed or could not run), as before, with
 * the reason logged.
 *
 * Only an agent whose harness is configured or detected from its command is checked. One whose
 * command names no harness Codev knows (a `bash` architect, a wrapper script) is never held: Tower
 * cannot tell which sign-in it needs, and holding a codex wrapper for claude's sign-in would be
 * wrong. It starts as before, and the status surfaces say its sign-in was not checked, naming the
 * setting that tells Tower its harness ({@link SignInGate.noteNotChecked}). Should it land on a
 * sign-in screen, the first-run screen naming (F1) says so.
 *
 * A held start is kept in Tower's memory. While any is held, the gate re-checks its harness every
 * 30 s on a timer of its own (the refresher's 10-minute cycle is unchanged). When the check reports
 * signed in, the gate runs every start held for that harness, and restarts each live agent of that
 * harness whose screen the render gate identifies as the harness's sign-in screen: an agent started
 * while the check could not tell, now waiting there.
 *
 * Held starts are not persisted. After a Tower restart the Machine Manager goes through the gate again
 * at boot, and a workspace whose architects were held waits for `afx workspace start`. What an
 * architect was chosen to start on (Spec 2178, `--profile` or `--cmd`) is on its row, written when
 * the hold is accepted, so a start's closure carries no choice: whatever starts it reads the row.
 */

import type { HeldStart, MachineHarness, MachineHarnessName, SignInNotChecked } from '@cluesmith/codev-types';
import type { FirstRunScreen } from '@cluesmith/codev-sdk/hold-verdict';
import { notSignedInWords, signInCommand } from '../../lib/harness-checks.js';

/** How often a harness that holds starts back is checked again (S2: started within 60 s of the sign-in). */
export const SIGN_IN_RECHECK_MS = 30_000;

/**
 * Whether a start may go ahead: `yes` (signed in), `no` (signed out: hold it back) or `unknown`
 * (starts as before).
 */
export type StartAnswer = 'yes' | 'no' | 'unknown';

/** A harness's reading, as the gate answers from it. */
export interface SignInReading {
  answer: StartAnswer;
  /** Why the answer is `unknown`; null otherwise. */
  reason: string | null;
}

/** A start held back for sign-in. */
export interface HeldBackStart {
  /** One per held start: holding a second start under a key replaces the first. */
  key: string;
  harness: string;
  /** The agents the start starts, by the names the surfaces show: `main`, a sibling, `manager`. */
  agents: string[];
  /** The workspace the agents belong to (its key), or null for the Machine Manager. */
  workspacePath: string | null;
  /** Starts them. Run once, when the harness's check reports signed in. */
  start: () => unknown;
}

/** An agent's terminal, as the restart of sign-in screens sees it. */
export interface SignInScreenCandidate {
  /** For the log. */
  label: string;
  /** The render gate's app id for its screen (`GateProfile.app`); null when it has no profile. */
  app: string | null;
  /**
   * Whether its harness is relaunched when it exits: by Tower (architects and the Machine Manager)
   * or by its own launch script (a builder, #2153).
   */
  relaunches: boolean;
  /** The first-run screen the render gate identifies on it now, or null. */
  screen: () => Promise<FirstRunScreen | null>;
  /** End its harness, so whatever relaunches it does; false when it could not be signalled. */
  restart: () => boolean | Promise<boolean>;
}

export type GateLog = (level: 'INFO' | 'WARN' | 'ERROR', message: string) => void;

export interface SignInGateDeps {
  /** The harnesses as last checked (the refresher's snapshot). */
  snapshot: () => MachineHarness[];
  /** Re-check one harness now; never rejects. */
  refreshHarness: (name: MachineHarnessName) => Promise<void>;
  /** Restart every live agent of `harness` on its sign-in screen; resolves to how many were restarted. */
  restartSignInScreens: (harness: string) => Promise<number>;
  log: GateLog;
  intervalMs?: number;
}

const MACHINE_HARNESS_NAMES: ReadonlySet<string> = new Set<MachineHarnessName>(['claude', 'codex', 'gemini', 'opencode']);

function isMachineHarness(name: string): name is MachineHarnessName {
  return MACHINE_HARNESS_NAMES.has(name);
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** One line per agent of a held start, for the surfaces. */
function heldStartsOf(start: HeldBackStart): HeldStart[] {
  const command = signInCommand(start.harness);
  const words = notSignedInWords(start.harness);
  return start.agents.map((agent) => ({ agent, harness: start.harness, signInCommand: command, words }));
}

export class SignInGate {
  private readonly held = new Map<string, HeldBackStart>();
  /** Starts that went ahead without a sign-in check (their command names no known harness), by key. */
  private readonly notChecked = new Map<string, { workspacePath: string | null; agents: string[]; words: string }>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private pass: Promise<void> | null = null;

  constructor(private readonly deps: SignInGateDeps) {}

  /**
   * The harness's reading as last checked: `no` only when its last check reported signed out;
   * `unknown` for a harness Codev does not check, one not checked yet, one whose sign-in its check
   * could not read, and one whose last check failed.
   */
  reading(harness: string): SignInReading {
    const entry = isMachineHarness(harness) ? this.deps.snapshot().find((h) => h.name === harness) : undefined;
    if (!entry) return { answer: 'unknown', reason: `Codev does not check whether ${harness} is signed in` };
    if (entry.error !== null) return { answer: 'unknown', reason: `its last check failed: ${entry.error}` };
    if (entry.signedIn === true) return { answer: 'yes', reason: null };
    if (entry.signedIn === false) return { answer: 'no', reason: null };
    return { answer: 'unknown', reason: entry.reason ?? 'its check did not say' };
  }

  /**
   * Whether `who` (for the log) may start on `harness` now. A harness Tower has not checked yet is
   * checked first, and the answer awaits that check. An unknown answer is logged with its reason.
   */
  async mayStart(harness: string, who: string): Promise<StartAnswer> {
    if (isMachineHarness(harness) && this.deps.snapshot().find((h) => h.name === harness)?.checkedAt === null) {
      await this.deps.refreshHarness(harness);
    }
    return this.answer(harness, who);
  }

  /** As `mayStart`, from the last reading only, for a caller that cannot wait (a crash relaunch). */
  mayStartNow(harness: string, who: string): StartAnswer {
    return this.answer(harness, who);
  }

  private answer(harness: string, who: string): StartAnswer {
    const { answer, reason } = this.reading(harness);
    if (answer === 'unknown') this.deps.log('INFO', `Starting ${who}: whether ${harness} is signed in is not known (${reason})`);
    return answer;
  }

  /** Hold `start` back until its harness signs in; returns a line per agent for the surfaces. */
  holdBack(start: HeldBackStart): HeldStart[] {
    this.held.set(start.key, start);
    const command = signInCommand(start.harness);
    this.deps.log('WARN',
      `Not starting ${start.agents.join(', ')}${start.workspacePath ? ` of ${start.workspacePath}` : ''}: ${start.harness} reports signed out; `
      + `it starts within a minute of ${command ? `\`${command}\`` : 'its sign-in'} on this machine`);
    if (!this.timer) {
      this.timer = setInterval(() => { void this.recheck(); }, this.deps.intervalMs ?? SIGN_IN_RECHECK_MS);
      this.timer.unref?.();
    }
    return heldStartsOf(start);
  }

  /**
   * Forget a held start without running it (its agent was started, stopped or removed), and any
   * not-checked note under the key; whether a start was held.
   */
  release(key: string): boolean {
    this.notChecked.delete(key);
    const had = this.held.delete(key);
    if (this.held.size === 0) this.disarm();
    return had;
  }

  /** Forget every start held for `workspacePath` (`afx workspace stop`), and its notes; how many were held. */
  releaseWorkspace(workspacePath: string): number {
    for (const [key, note] of this.notChecked) {
      if (note.workspacePath === workspacePath) this.notChecked.delete(key);
    }
    let released = 0;
    for (const [key, start] of this.held) {
      if (start.workspacePath === workspacePath && this.held.delete(key)) released++;
    }
    if (this.held.size === 0) this.disarm();
    return released;
  }

  /**
   * A start that goes ahead without a sign-in check, because the agent's command names no harness
   * Codev knows: Tower cannot tell which sign-in it needs, so it does not hold it. Logged, and kept
   * for the status surfaces until the agent's workspace stops, it is removed, or a later start of
   * it identifies its harness (`release`). One note per agent.
   */
  noteNotChecked(note: { key: string; workspacePath: string | null; agents: string[]; who: string; words: string }): SignInNotChecked[] {
    this.held.delete(note.key);
    if (this.held.size === 0) this.disarm();
    this.notChecked.set(note.key, { workspacePath: note.workspacePath, agents: [...note.agents], words: note.words });
    this.deps.log('INFO', `Starting ${note.who}: ${note.words}`);
    return note.agents.map((agent) => ({ agent, words: note.words }));
  }

  /** The agents started without a sign-in check: of one workspace, of the Machine Manager (`null`), or all (omitted). */
  notCheckedStarts(workspacePath?: string | null): SignInNotChecked[] {
    return [...this.notChecked.values()]
      .filter((n) => workspacePath === undefined || n.workspacePath === workspacePath)
      .flatMap((n) => n.agents.map((agent) => ({ agent, words: n.words })));
  }

  isHeld(key: string): boolean {
    return this.held.has(key);
  }

  /** The held agents: of one workspace, of the Machine Manager (`null`), or all (omitted). */
  heldStarts(workspacePath?: string | null): HeldStart[] {
    const starts = [...this.held.values()].filter((s) => workspacePath === undefined || s.workspacePath === workspacePath);
    return starts.flatMap(heldStartsOf);
  }

  /** The agent names held for `workspacePath`. */
  heldAgents(workspacePath: string): Set<string> {
    return new Set(this.heldStarts(workspacePath).map((h) => h.agent));
  }

  /**
   * One re-check pass: each harness with held starts is checked again, and when it reports signed
   * in its held starts run (in the order they were held) and its agents on the sign-in screen are
   * restarted. A pass already running is shared. Runs on the gate's timer; exposed for tests.
   */
  recheck(): Promise<void> {
    if (!this.pass) {
      this.pass = this.runPass().finally(() => { this.pass = null; });
    }
    return this.pass;
  }

  private async runPass(): Promise<void> {
    const harnesses = [...new Set([...this.held.values()].map((s) => s.harness))];
    for (const harness of harnesses) {
      if (isMachineHarness(harness)) await this.deps.refreshHarness(harness);
      if (this.reading(harness).answer !== 'yes') continue;
      const due = [...this.held.values()].filter((s) => s.harness === harness);
      for (const start of due) this.held.delete(start.key);
      // The agents already running on the sign-in screen first: a held start about to run has no
      // screen of its own yet, and must not be read by an old one.
      try {
        const restarted = await this.deps.restartSignInScreens(harness);
        if (restarted > 0) this.deps.log('INFO', `${harness} is signed in: restarted ${restarted} agent(s) waiting on its sign-in screen`);
      } catch (err) {
        this.deps.log('WARN', `Could not restart the agents on ${harness}'s sign-in screen: ${message(err)}`);
      }
      const agents = due.flatMap((s) => s.agents.map((a) => (s.workspacePath ? `${a} (${s.workspacePath})` : a)));
      this.deps.log('INFO', `${harness} is signed in: starting ${agents.join(', ')}`);
      for (const start of due) {
        try {
          await start.start();
        } catch (err) {
          this.deps.log('ERROR', `Starting ${start.agents.join(', ')} after ${harness} signed in failed: ${message(err)}`);
        }
      }
    }
    if (this.held.size === 0) this.disarm();
  }

  private disarm(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Forget every held start and stop the timer (Tower's shutdown). */
  stop(): void {
    this.held.clear();
    this.disarm();
  }
}

/**
 * Restart each candidate that runs `harness`, is relaunched when its harness exits and shows the
 * harness's sign-in screen; resolves to how many were restarted. Only the harness is ended: an
 * architect's is relaunched by Tower, a builder's by its own launch script (#2153), so each is
 * started again exactly once, by one of them.
 */
export async function restartSignInScreens(harness: string, candidates: readonly SignInScreenCandidate[], log: GateLog): Promise<number> {
  let restarted = 0;
  for (const candidate of candidates) {
    if (candidate.app !== harness || !candidate.relaunches) continue;
    let screen: FirstRunScreen | null;
    try {
      screen = await candidate.screen();
    } catch (err) {
      log('WARN', `Could not read the screen of ${candidate.label}: ${message(err)}`);
      continue;
    }
    if (screen !== 'sign-in') continue;
    let ended: boolean;
    try {
      ended = await candidate.restart();
    } catch (err) {
      log('WARN', `Could not restart ${candidate.label} on ${harness}'s sign-in screen: ${message(err)}`);
      continue;
    }
    if (ended) {
      restarted++;
      log('INFO', `Restarting ${candidate.label}: it was on ${harness}'s sign-in screen, and ${harness} is now signed in`);
    } else {
      log('WARN', `Could not restart ${candidate.label} on ${harness}'s sign-in screen: its harness could not be signalled`);
    }
  }
  return restarted;
}

let towerGate: SignInGate | null = null;

/** Create Tower's gate (its start). */
export function initSignInGate(deps: SignInGateDeps): SignInGate {
  towerGate?.stop();
  towerGate = new SignInGate(deps);
  return towerGate;
}

/** Drop Tower's gate and its held starts (its shutdown). */
export function shutdownSignInGate(): void {
  towerGate?.stop();
  towerGate = null;
}

/** Tower's gate; null before Tower creates it (a start then goes ahead as before). */
export function signInGate(): SignInGate | null {
  return towerGate;
}

/** The held key of a workspace's architects, held together at `afx workspace start`. */
export function workspaceArchitectsKey(workspacePath: string): string {
  return `architects:${workspacePath}`;
}

/** The held key of one architect (an added one, or a crash relaunch). */
export function architectKey(workspacePath: string, name: string): string {
  return `architect:${workspacePath}:${name}`;
}

/** The held key of the Machine Manager. */
export const MACHINE_MANAGER_KEY = 'machine-manager';
