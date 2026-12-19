/**
 * The interrupt watch (Spec 2141 R7.5, issue #2128): the agent's served state leaves `working` when an
 * interrupt ends Claude Code's turn, and leaves `needs-input` when the interrupt declined the turn's ask.
 *
 * Claude Code fires no hook when a turn is interrupted (Spec 1595's measurement; again on 2.1.345 in
 * this step's phase 1), so the lifecycle reporter never hears that turn end, and Tower served `working`
 * until Claude Code's own idle notice about a minute later. An ask declined with Esc ends its turn with
 * no hook and no idle notice at all (Spec 1595), so Tower served `needs-input` until the next prompt.
 * The watch reads the end off Tower's screen mirror instead, and only after an interrupt Tower knows of:
 *
 * - **Armed** (`arm`) when an Esc or Ctrl+C reaches a Claude Code terminal through Tower while its agent
 *   is in a turn (`working` or `needs-input`, `inTurnAtInterrupt`): the page's Stop (the line channel),
 *   `afx interrupt` and `afx send --interrupt`
 *   (`tower-routes.ts`), and a lone Esc or Ctrl+C from any terminal connection (the dashboard, VS Code:
 *   `tower-websocket.ts`). Each tells the watch after its own write, which is unchanged. The live
 *   card's tracker arms it too, on the interrupt marker Claude Code records, while a page streams the
 *   agent: that covers an Esc Tower never saw (`afx attach` writes to the shellper directly). Arming
 *   reads the turn's prompt as Claude Code echoes it above its box (`readAboveBox`).
 * - **Reads** the mirror every {@link INTERRUPT_READ_MS}: a settled reading of the box (`readBox`, the
 *   one the view's keys decide on) that shows the box, Claude Code not working on screen, **and** a
 *   positive sign: Claude Code's interrupt row under the turn's prompt (an interrupt after output
 *   began), or that prompt back in the box (one before any output). {@link INTERRUPT_READINGS} such
 *   readings in a row end the turn at once (`AgentStateStore.interrupted`), at the interrupt's time. A
 *   reading that is not settled is skipped; a settled one without the sign starts the count again. The
 *   sign matters: with text in its box mid-reply Claude Code draws no sign of working (measured), so a
 *   screen that merely looks idle is no proof the turn ended.
 * - **Gives up** after {@link INTERRUPT_WATCH_MS} (a loaded machine draws late): with no sign nothing
 *   changes, and time alone never ends a turn. It stops at once when the state is no longer that
 *   turn's: a report ended it, or a newer turn began. While an ask's dialog is on screen there is no
 *   box, so no reading qualifies until Claude Code has taken the dialog down.
 *
 * One watch per terminal. An interrupt while one runs gives it its time again, or starts it afresh when
 * a newer turn began since its interrupt.
 *
 * Logged: the terminal, the sign and how long after the interrupt, never anything of the screen.
 */

import { boxSession, readAboveBox, readBox, realBoxClock, type BoxClock, type BoxScreen, type SettledBox } from '../conversation/input/composer.js';
import { CLAUDE_INPUT } from '../conversation/input/profiles.js';
import { holdsLine } from '../conversation/input/keys.js';
import { inTurnAtInterrupt, type AgentStateStore } from './store.js';

/** How often a watch reads the mirror. */
export const INTERRUPT_READ_MS = 250;

/** How long a watch reads before it gives up. */
export const INTERRUPT_WATCH_MS = 5_000;

/** Settled readings in a row, each with the sign, that end the turn. */
export const INTERRUPT_READINGS = 2;

/** A terminal the watch acts on: its Claude Code agent's state key, and its live session. */
export interface InterruptTarget {
  workspacePath: string;
  agentId: string;
  session: BoxScreen;
}

export type InterruptLog = (level: 'INFO' | 'WARN' | 'ERROR', message: string) => void;

export interface InterruptWatchDeps {
  store: AgentStateStore;
  /** The terminal's agent when Tower identifies it as Claude Code, with the live session; null otherwise. */
  targetOf(terminalId: string): InterruptTarget | null;
  log: InterruptLog;
  /** Time and sleep for the readings; real ones by default. */
  clock?: BoxClock;
}

/** What ended a turn: Claude Code's interrupt row, or the turn's prompt back in its box. */
export type InterruptSign = 'interrupt-row' | 'prompt-back';

interface Watch {
  target: InterruptTarget;
  /** The interrupt's time (epoch ms): when Tower wrote it, or when Claude Code recorded it. */
  at: number;
  /** The session whose turn it interrupted. */
  sessionId: string;
  /** The turn's prompt echoed above the box when armed; null when none was found, undefined until read. */
  prompt: string | null | undefined;
  /** When it was armed, and when it gives up (later when another interrupt of the turn comes). */
  armedAt: number;
  until: number;
  /** Settled readings in a row with the sign. */
  inARow: number;
  stopped: boolean;
}

export class InterruptWatch {
  private readonly watches = new Map<string, Watch>();
  private readonly running = new Set<Promise<void>>();
  private readonly clock: BoxClock;
  private stopped = false;

  constructor(private readonly deps: InterruptWatchDeps) {
    this.clock = deps.clock ?? realBoxClock;
  }

  /**
   * An interrupt reached `terminalId` at `at` (now by default): watch for its turn's end, when the
   * terminal is Claude Code's and its agent is in a turn begun no later than `at`. Never throws.
   */
  arm(terminalId: string, at: number = this.clock.now()): void {
    try {
      this.start(terminalId, at);
    } catch (err) {
      this.deps.log('WARN', `interrupt watch on ${terminalId}: not armed: ${describe(err)}`);
    }
  }

  /** End every watch (Tower shutting down). */
  stop(): void {
    this.stopped = true;
    for (const watch of this.watches.values()) watch.stopped = true;
    this.watches.clear();
  }

  /** Every watch has ended (tests). */
  async settled(): Promise<void> {
    while (this.running.size > 0) await Promise.all([...this.running]);
  }

  private start(terminalId: string, at: number): void {
    if (this.stopped) return;
    const target = this.deps.targetOf(terminalId);
    if (target === null) return;
    const stored = this.deps.store.get(target.workspacePath, target.agentId);
    // In no turn, or an interrupt older than the turn (a marker read late, after a new prompt).
    if (stored === undefined || !inTurnAtInterrupt(stored, stored.sessionId, at)) return;
    const armedAt = this.clock.now();
    const until = armedAt + INTERRUPT_WATCH_MS;
    const running = this.watches.get(terminalId);
    // The same turn as the running watch's: it is given its time again.
    if (running !== undefined && inTurnAtInterrupt(stored, running.sessionId, running.at)) {
      running.until = Math.max(running.until, until);
      return;
    }
    if (running !== undefined) running.stopped = true;
    const watch: Watch = { target, at, sessionId: stored.sessionId, prompt: undefined, armedAt, until, inARow: 0, stopped: false };
    // At once, before anything Claude Code draws for the interrupt can reach the mirror.
    const view = target.session.gateScreen?.peek() ?? null;
    if (view !== null) watch.prompt = readAboveBox(view)?.prompt ?? null;
    this.watches.set(terminalId, watch);
    const run: Promise<void> = this.run(terminalId, watch)
      .catch(err => this.deps.log('ERROR', `interrupt watch on ${terminalId} failed: ${describe(err)}`))
      .finally(() => {
        if (this.watches.get(terminalId) === watch) this.watches.delete(terminalId);
        this.running.delete(run);
      });
    this.running.add(run);
  }

  private async run(terminalId: string, watch: Watch): Promise<void> {
    if (watch.prompt === undefined) {
      // Output was still being parsed when armed: the first whole parse, very likely still the turn's.
      const screen = watch.target.session.gateScreen;
      const view = screen ? await screen.read() : null;
      watch.prompt = view === null ? null : readAboveBox(view)?.prompt ?? null;
    }
    for (;;) {
      await this.clock.sleep(INTERRUPT_READ_MS);
      if (watch.stopped) return;
      const { workspacePath, agentId } = watch.target;
      if (!inTurnAtInterrupt(this.deps.store.get(workspacePath, agentId), watch.sessionId, watch.at)) return;
      const sign = this.look(watch);
      if (sign !== null) {
        // The same synchronous step as the check above: nothing can have reported in between.
        const outcome = this.deps.store.interrupted(workspacePath, agentId, watch.sessionId, watch.at);
        const ms = this.clock.now() - watch.at;
        this.deps.log('INFO', outcome === 'changed'
          ? `interrupt watch on ${terminalId}: the turn ended (${sign}, seen ${ms} ms after the interrupt)`
          : `interrupt watch on ${terminalId}: the turn ended (${sign}), but the state had already moved on`);
        return;
      }
      if (this.clock.now() >= watch.until) {
        this.deps.log('INFO', `interrupt watch on ${terminalId}: no sign the turn ended in ${this.clock.now() - watch.armedAt} ms; the state is left as reported`);
        return;
      }
    }
  }

  /** One reading: the sign once {@link INTERRUPT_READINGS} settled readings in a row have shown it, else null. */
  private look(watch: Watch): InterruptSign | null {
    const session = watch.target.session;
    const reading = readBox(boxSession(session, CLAUDE_INPUT), this.clock.now());
    if (!reading.settled) return null;
    // Settled, so the mirror was parsed and nothing has been fed since: this view is the one read.
    const view = session.gateScreen?.peek() ?? null;
    const sign = view === null ? null : signOf(reading, readAboveBox(view)?.interrupted === true, watch.prompt ?? null);
    watch.inARow = sign === null ? 0 : watch.inARow + 1;
    return watch.inARow >= INTERRUPT_READINGS ? sign : null;
  }
}

/** The sign a settled reading shows that the turn ended: the box shown, not working, and a positive sign. */
export function signOf(reading: SettledBox, interruptRow: boolean, prompt: string | null): InterruptSign | null {
  if (reading.box === 'none' || reading.working) return null;
  if (interruptRow) return 'interrupt-row';
  if (reading.box === 'text' && prompt !== null && holdsLine(reading.text, { text: prompt, pasted: false }, CLAUDE_INPUT)) return 'prompt-back';
  return null;
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
