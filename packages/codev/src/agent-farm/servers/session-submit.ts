/**
 * Per-session submission lock (Spec 1273, verify phase).
 *
 * ## The bug this exists to make impossible
 *
 * `writeMessageToSession` writes text to the PTY and schedules the Enter that
 * submits it **50–80ms later** (`message-write.ts`). The write functions return
 * that completion offset but do not wait for it, and `/api/send` responded as
 * soon as the write was *scheduled*. So an awaited send resolved before its own
 * message had been submitted.
 *
 * In production (`afx refresh`, 2026-07-31) that gap swallowed a `/clear`
 * entirely. Reset awaited the raw write of `/clear`, then wrote the
 * re-orientation — landing inside the 50ms window, into the same composer,
 * ahead of the Enter. One Enter then submitted both as a single message
 * beginning `/clear### [ARCHITECT INSTRUCTION...`. The slash command was never
 * executed, the builder's context was never cleared, and every layer reported
 * success.
 *
 * ## Ordering is not atomicity
 *
 * The paced writer already threads a delay offset between consecutive writes, and the
 * mailbox delivery path serialises messages to one agent (`deliverAgentMailSerialized`
 * chains each delivery on the prior one's paced completion). Both fix the *order* in
 * which queued messages reach a session. Neither would have prevented this: the two
 * writes were correctly ordered and still coalesced, because being second is not the
 * same as being separate. What was missing is a guarantee that a submission completes —
 * Enter included — before the next write to that session begins.
 *
 * ## What this provides
 *
 * A promise chain per session key. Each submission waits for the previous one to
 * finish (including its Enter), so concurrent `/api/send` requests to the same
 * terminal cannot interleave in the composer. `await submitToSession(...)` means
 * *submitted*, not *scheduled* — which is what every caller already assumed it
 * meant. A paced message write holds the lock until its last write has really been
 * made (`PacedWrite.done`), not for its planned duration, which a held-up event loop
 * overruns (Issue #2424).
 *
 * Deliberately keyed by session id rather than holding a session object: Tower
 * re-fetches sessions by id, and a lock that outlived its session would pin a
 * dead reference.
 *
 * ## Exactly what it covers — this is NOT blanket per-session atomicity
 *
 * A lock only serialises writers that take it. As of Issue #1365 that is every writer
 * that puts a *message* on a terminal:
 *
 *   - `escape` and `interrupt` on `/api/send`, and the delayed `--interrupt` `^C`
 *     (`tower-routes.ts`) — the explicit human gate-bypasses.
 *   - The mailbox delivery path (`deliverAgentMailSerialized`, Spec 1313) — every normal
 *     `/api/send`, every cron notification, every backstop drain. It takes this lock as a
 *     LEAF inside its own per-agent serializer, via `submitMessagePaced`.
 *
 * Spec 2141 adds a third kind of holder, {@link holdSessionToRead}: a line typed in the conversation
 * view, and the view's own keys (Stop, Press Enter, Clear it). See "The line holder" below.
 *
 * These stay deliberately uncovered:
 *
 *   - `POST /api/terminals/:id/write` — a raw passthrough with no Enter semantics of its own.
 *   - `tower-websocket.ts` keystrokes and the shellper frame relay — a human typing into
 *     their own terminal. Serialising that behind an agent's message would make the UI feel
 *     stuck, and the human is the composer's owner.
 *
 * ### Why the mailbox path was converged (Issue #1365)
 *
 * Until #1365 the delivery path held only its per-AGENT serializer — a disjoint lock — and
 * the resulting cross-path race was accepted on the grounds that a gated delivery only ever
 * writes onto a render-verified empty prompt and `interrupt` is an explicit human action.
 * That reasoning covered one ordering (a delivery landing inside the interrupt's `^C`→settle
 * →text window) and missed two:
 *
 *   - a `^C` landing inside the DELIVERY's own text→Enter window (50–130 ms+) cleared the
 *     composer, so the delivery's Enter submitted nothing — yet every byte had reached the
 *     PTY, so the write reported success and the row was marked `delivered`. Silent loss with
 *     a false audit record, which is the one outcome Spec 1313 exists to exclude;
 *   - `--escape` (ESC, then Enter 50 ms later) produced the truncated variant, and is the
 *     MORE likely trigger for a multi-line body, because the delivery's exposed window is
 *     longest exactly when the body is long.
 *
 * The "a human is standing at this terminal" premise also does not hold for the DELAYED
 * `^C`, which fires unattended on a timer.
 *
 * ### Lock order, and why there is no cycle
 *
 * Always per-agent → per-terminal. The delivery path takes this lock as a leaf inside
 * `KeyedSerializer`; the operator paths take only this one and never enter the per-agent
 * serializer. Re-entrancy is impossible in the other direction too: `PtySession.write()`
 * emits no `'submit'` signal (only `handleUserInput` does, for human keystrokes), so no
 * write from inside a lock can schedule a delivery synchronously.
 *
 * The lock is a leaf around the WRITE only, never the gate classify. `--interrupt` is the
 * human's escape hatch for a wedged agent; making it queue behind a screen classification
 * would be a real regression for the one action that must always get through. Two exceptions,
 * both bounded: the line holder below, and an interrupt's own looks (`interrupt-enter.ts`, Issues
 * #2290 and #2300), at most 1 s before its key and 1 s after it.
 *
 * ### Asymmetric acquisition: deliveries decline, operators wait
 *
 * A delivery uses {@link trySubmitToSession} and abandons its turn on contention, because
 * `MailboxDrainer.tick` walks agents SEQUENTIALLY — one delivery parked on a terminal lock
 * would stall every other agent's mail, plus that tick's escalation and prune passes. It
 * costs nothing: a contended terminal means the delivery's in-lock precheck would have
 * aborted it anyway, and the row simply re-delivers on the next clean pass.
 *
 * Operators block — bounded by {@link OPERATOR_SUBMIT_WAIT_CEILING_MS}, because a paced
 * write holds the lock until its last write has really been made: planned at
 * `(pieces−1)×5+80` ms (about 0.6 s for a 48 KiB body), longer on a held-up event loop.
 *
 * The ceiling may only ever bypass a DELIVERY write, never another operator (codex review of
 * PR #1492). Operator-vs-operator was ALWAYS fully serialized before #1365 — `submitToSession`
 * had no ceiling — so a ceiling that could skip a queued or in-flight operator would make that
 * one pair strictly WORSE than the old behaviour, which is the opposite of the point. The
 * {@link SubmissionKind} tag plus the pending-operator count is what keeps the guarantee true
 * per pair:
 *
 *   - operator vs operator — fully serialized, unbounded wait, exactly as before #1365;
 *   - operator vs delivery — serialized under the ceiling, and above it degraded to the
 *     pre-#1365 behaviour (two disjoint locks, i.e. no serialization at all), so never worse;
 *   - delivery vs delivery — the per-agent serializer, unchanged, plus a declined contention.
 *
 * ### What is guaranteed, and what is not
 *
 * **Serialization is the structural guarantee**: no lock-taking writer can put bytes on a
 * terminal while another lock-taking writer's submission is in flight. That is a property of
 * the lock, not of any check.
 *
 * The delivery path ALSO re-validates its preconditions inside the lock (`writable`, the
 * gate's `ringToken`, and the row's own status). That re-check narrows a window; it does not
 * close one, and it should not be described as if it did:
 *
 *   - `ringToken` used to count OUTPUT bytes alone, so input written by an uncovered path (the
 *     raw passthrough, or a human's keystrokes) could sit un-echoed on the line and read as
 *     unchanged. Issue #1473 folded a monotone INPUT counter into that token and added an
 *     input-settle interval beside the output one, so a keystroke landing in the gate→write
 *     window now moves what the precheck compares. It is a NARROWING, not a closure: input
 *     older than the settle whose echo is still delayed, input in flight from the client at
 *     sample time, and an `afx attach` client (which never touches `PtySession`) all survive.
 *   - Its real structural value is that it makes the ACQUISITION POLICY a free choice: were
 *     the delivery ever switched from declining to waiting (e.g. to order an interrupt ahead
 *     of its own body, per #1481), the precheck is what would keep that safe.
 *
 * The one hole this lock opens is its own degraded path: an operator whose ceiling expires
 * writes unserialized. Rather than leave that as a second silent-loss route, degraded writes
 * are COUNTED per session ({@link unserializedWriteCount}); `submitMessagePaced` holds a
 * {@link watchBypasses} watch across its write and reports `preempted`, so the delivery holds
 * its row for redelivery instead of reporting a delivery that may have been clobbered.
 * Deliberately no screen re-classification — the question is only "did anyone bypass the lock
 * while I held it?", and a counter answers exactly that. The count is BYTES, not intent: a
 * degraded write whose callback declines to write anything (the delayed `^C` re-checks
 * liveness inside the lock) bumps nothing, because there is nothing for a delivery to have
 * been raced by.
 *
 * ### The line holder (Spec 2141, R8.6 and detail 7)
 *
 * A line from the conversation view is written only into Claude Code's input box seen EMPTY, and
 * the look and the write must be one step: a box read before the lock and written after it could
 * have filled in between (a delivery, a keystroke at the terminal). So {@link holdSessionToRead}
 * holds the lock while its caller reads the screen, and alone of the writers it reads the screen
 * under the lock. That is safe only because it is bounded: it waits at most `waitMs` (2 s) for what
 * is ahead and then answers `busy` without running, and its caller looks for a settled screen for at
 * most 1 s and writes a line in under 0.8 s, so it holds the lock under 2 s.
 *
 * Against the other writers:
 *
 *   - a delivery behind it declines, as behind any submission ({@link trySubmitToSession});
 *   - an operator behind a `'line'` holder waits under its own unchanged ceiling: a line is not
 *     counted in {@link pendingOperators}, so the ceiling may pass it as it may a delivery, and
 *     `--interrupt` always gets through. With the hold bounded under the ceiling that happens only
 *     if the bound breaks, and the line's own {@link watchBypasses} then says so;
 *   - a line or a key behind an `--interrupt` may wait out its `waitMs` and answer `busy`: the
 *     interrupt's two looks (Issue #2300) can hold the lock for 2 s beside its write;
 *   - the view's keys (Stop among them) hold as `'operator'`: counted, so another operator waits
 *     for them in full. They are holders, not ceiling writers: behind a `'line'` they wait at most
 *     `waitMs`, which the bounded hold fits under, and on expiry answer `busy` without passing it;
 *   - the holder itself never writes past anything: on expiry it runs nothing, and its link in the
 *     chain still waits for what it waited for, so nothing behind it is let past either.
 *
 * One `'operator'` holder keeps it longer: Tower's own answer to Claude Code's account dialog
 * (`account-dialog/answer.ts`, Spec 2320), up to 5 s and about one second as a rule, because it reads the
 * screen between four keys. Whoever waits behind it loses nothing: at that dialog a delivery is held and
 * every key is refused anyway.
 */

/**
 * Tail of the in-flight submission chain per session.
 *
 * A session's entry is deleted once its chain drains, so this cannot grow
 * without bound across a long-lived Tower. Its presence is also the contention
 * signal both {@link isSubmissionInFlight} and {@link trySubmitToSession} read.
 */
const chains = new Map<string, Promise<void>>();

/** Injectable for tests; real timers otherwise. */
export interface SubmitClock {
  sleep(ms: number): Promise<void>;
}

const realClock: SubmitClock = {
  sleep: (ms: number) => new Promise(resolve => setTimeout(resolve, ms)),
};

/**
 * What kind of writer a submission is (Issue #1365, codex review).
 *
 * Load-bearing for the wait ceiling: the ceiling may only ever let a writer bypass a
 * DELIVERY write or a LINE, never another operator. See {@link SubmitOptions.waitCeilingMs}.
 * `'line'` is a line typed in the conversation view ({@link holdSessionToRead}, Spec 2141).
 */
export type SubmissionKind = 'operator' | 'delivery-write' | 'line';

/** Options for an operator submission that must not wait unboundedly (Issue #1365). */
export interface SubmitOptions {
  /**
   * What this submission is. Defaults to `operator` — every pre-#1365 caller of this
   * function is one, and defaulting to the kind that is never bypassable is the safe way
   * round.
   */
  kind?: SubmissionKind;
  /**
   * Max ms to wait for an in-flight submission before proceeding UNSERIALIZED.
   * Omitted (the default) means wait as long as it takes.
   *
   * **Only armed when nothing ahead of us is an operator submission.** Two operator
   * submissions to one terminal were ALWAYS fully serialized before #1365, and a ceiling
   * that could bypass an operator would make this pair strictly worse than that — the one
   * corner where "never worse than the old status quo" would otherwise be false. The
   * ceiling exists to keep the escape hatch responsive against a long DELIVERY, which is
   * the only thing it may skip.
   */
  waitCeilingMs?: number;
  /** Called instead of the write's serialization when {@link waitCeilingMs} expires. */
  onCeilingExpired?: (waitedMs: number) => void;
  /**
   * Consulted immediately after the write callback returns, on the DEGRADED path only:
   * did the write actually put bytes on the terminal? Defaults to yes. Not consulted for a write
   * that returns a promise, which says so itself (`bytesGo`).
   *
   * A write that looks at the screen INSIDE the lock can legitimately write nothing. Counting that as a bypass would make a concurrent delivery
   * report `preempted` and re-deliver — a duplicate charged for a race that never happened.
   * {@link unserializedWriteCount} answers "did bytes bypass the lock while I held it?", so
   * only bytes may bump it.
   */
  wroteBytes?: () => boolean;
}

/** Marker resolved by the ceiling timer so the race can tell who won. */
const CEILING_EXPIRED = Symbol('ceiling-expired');

/**
 * How long an OPERATOR submission (`--interrupt`, `--escape`, the delayed `^C`) waits for an
 * in-flight submission before proceeding unserialized (Issue #1365).
 *
 * Needed because a paced write holds the lock until its last write has really been made: planned
 * at `(pieces−1)×5+80` ms (about 0.6 s for a 48 KiB body, 99 pieces), and on a held-up event loop
 * each 5 ms gap waits for the loop, so it ends later (Issue #2424: 2.1–2.3 s for 48 KiB with
 * Tower stopped 60 ms of every 80). Blocking `--interrupt` — the human's escape hatch for a
 * wedged agent — behind that without a bound would be a worse regression than the interleaving
 * this lock closes. Two seconds covers a message at `/api/send`'s 48 KiB cap (about 0.7 s
 * measured) on a loop that is on time, while keeping the escape hatch responsive.
 *
 * It applies ONLY against a delivery write; behind another operator the wait stays unbounded
 * (see {@link SubmitOptions.waitCeilingMs}). And when it does expire, the caller must SAY so —
 * `/api/send` reports `degraded: true` — because a degraded operator write may interleave with
 * the write it skipped, and the interrupt path marks its row `delivered` once its write is done.
 */
export const OPERATOR_SUBMIT_WAIT_CEILING_MS = 2000;

/**
 * Per-session count of submissions that gave up waiting and wrote UNSERIALIZED
 * (Issue #1365 — the {@link OPERATOR_SUBMIT_WAIT_CEILING_MS} degraded path).
 *
 * A monotone counter, not a flag, so a concurrent writer can sample it before and after
 * its own write and detect a race that started *and* finished in between. Entries are
 * per session id and only ever created on the degraded path, which is rare by
 * construction — it needs a write long enough to hold the line past the ceiling AND a
 * concurrent operator action.
 *
 * Evicted by {@link evictBypassCountIfIdle} once the session has no submission in flight and
 * no {@link watchBypasses} watch outstanding, so a long-lived Tower does not retain one entry
 * per session that ever degraded (claude review of PR #1492 — the leak class #1472 fixed).
 * Unlike {@link chains} it cannot simply self-delete on drain: it must outlive the submission
 * whose watcher is about to compare against it.
 */
const unserializedWrites = new Map<string, number>();

/**
 * Open {@link watchBypasses} watches per session — the interlock that makes eviction safe.
 *
 * A watcher compares the counter before and after its own write. Resetting the counter to 0
 * between those two reads would read as "nobody raced me", which is exactly the false
 * `delivered` this whole issue exists to eliminate. So eviction is refused while a watch is
 * open, and re-attempted when the last one closes.
 */
const bypassWatchers = new Map<string, number>();

/** A live comparison window over a session's degraded-write count. See {@link watchBypasses}. */
export interface BypassWatch {
  /** Did a degraded write put bytes on this terminal since the watch opened? */
  raced(): boolean;
  /** Close the watch. Idempotent; call it from a `finally` so no path leaks a watcher. */
  release(): void;
}

/**
 * Watch a session for degraded (ceiling-bypassing) writes across your own write.
 *
 * Open before the first byte, {@link BypassWatch.raced} after the last, and
 * {@link BypassWatch.release} in a `finally`. Holding the watch is what pins the underlying
 * count in place: without it the entry may be evicted the moment the session goes idle, and
 * a reset between the two reads would look like "no race".
 */
export function watchBypasses(sessionId: string): BypassWatch {
  const before = unserializedWrites.get(sessionId) ?? 0;
  bypassWatchers.set(sessionId, (bypassWatchers.get(sessionId) ?? 0) + 1);
  let released = false;
  return {
    raced: () => (unserializedWrites.get(sessionId) ?? 0) !== before,
    release: () => {
      if (released) return; // idempotent: a `finally` may run after an explicit release
      released = true;
      const remaining = (bypassWatchers.get(sessionId) ?? 1) - 1;
      if (remaining > 0) {
        bypassWatchers.set(sessionId, remaining);
      } else {
        bypassWatchers.delete(sessionId);
        evictBypassCountIfIdle(sessionId);
      }
    },
  };
}

/**
 * Drop a session's degraded-write count once nothing can still be comparing against it.
 *
 * Called from BOTH ends of the interlock — the chain's drain cleanup and the last watch's
 * release — so whichever happens second is the one that evicts, and neither ordering leaks.
 * Requires no session-teardown hook: a session with no chain and no watcher is quiescent by
 * definition, and the next degraded write simply re-creates the entry at 0.
 */
function evictBypassCountIfIdle(sessionId: string): void {
  if (bypassWatchers.has(sessionId)) return; // a comparison window is open — resetting would lie
  if (chains.has(sessionId)) return; // a submission is live and could still degrade
  unserializedWrites.delete(sessionId);
}

/**
 * Per-session count of OPERATOR submissions queued or in flight (Issue #1365, codex review).
 *
 * The ceiling consults this before arming: while any operator is ahead of us — running OR
 * merely queued — we wait as long as it takes, exactly as every submission did before the
 * ceiling existed. A queued operator counts because bypassing one that has not started yet
 * is the same violation as bypassing one mid-write.
 */
const pendingOperators = new Map<string, number>();

/**
 * How many unserialized (ceiling-expired) writes this session has seen.
 *
 * The point of comparison for a writer that wants to know whether its own submission was
 * raced: sample before the first byte, compare after the last. Cheaper and far more
 * direct than re-classifying the screen — it asks "did anyone bypass the lock while I
 * held it?", which is exactly the question, and needs no terminal rendering at all.
 */
export function unserializedWriteCount(sessionId: string): number {
  return unserializedWrites.get(sessionId) ?? 0;
}

/**
 * Whether a submission is queued or in flight for this session RIGHT NOW.
 *
 * Read by {@link trySubmitToSession} and exposed for telemetry. Safe to act on
 * without a lock of its own: the runtime is single-threaded and every mutation of
 * `chains` happens with no await in between, so a caller that observes `false`
 * cannot be beaten to the install by another caller in the same tick.
 */
export function isSubmissionInFlight(sessionId: string): boolean {
  return chains.has(sessionId);
}

/** What runs under the lock: see `write` of {@link submitToSession}. `bytesGo` is for one that returns a promise. */
export type LockedWrite = (bytesGo: () => void) => number | Promise<number>;

/**
 * Run a write against a session so that it completes before any other
 * submission to the same session begins.
 *
 * @param sessionId  terminal/session id — the lock's granularity
 * @param write      performs the write; returns ms from now until the final
 *                   keystroke has been written (`writeEscapeToSession`'s 0), or a
 *                   promise of that, and the lock is held until it settles. A paced
 *                   message write returns its `done` (then 0): its writes run in
 *                   order but later than planned on a held-up loop, so its planned
 *                   duration is no measure of when it ends (Issue #2424). A write
 *                   that looks at the screen around its keys returns a promise too
 *                   (Issue #2300). It may write nothing in the end, so it calls
 *                   `bytesGo` itself, in the step that writes its first byte.
 * @param clock      injectable sleeper; real timers by default
 * @param options    {@link SubmitOptions} — the operator paths pass a wait ceiling
 * @returns resolves once the submission is complete
 */
export function submitToSession(
  sessionId: string,
  write: LockedWrite,
  clock: SubmitClock = realClock,
  options: SubmitOptions = {},
): Promise<void> {
  const previous = chains.get(sessionId) ?? Promise.resolve();
  // A failed predecessor must not poison the chain — the next submission is a
  // separate message and is still entitled to run.
  const previousSettled = previous.then(
    () => undefined,
    () => undefined,
  );

  // Only a CONTENDED submission can wait, so an uncontended one must not arm a
  // ceiling timer it would then leave dangling for its whole duration.
  const contended = chains.has(sessionId);
  const ceilingMs = options.waitCeilingMs;
  // An operator ahead of us — in flight or merely queued — makes this an operator-vs-operator
  // wait, which was UNBOUNDED before #1365 and must stay unbounded (see waitCeilingMs).
  const behindOperator = (pendingOperators.get(sessionId) ?? 0) > 0;
  const bounded = contended && ceilingMs !== undefined && ceilingMs >= 0 && !behindOperator;

  const current = (async () => {
    let bypassed = false;
    if (bounded) {
      const winner = await Promise.race([
        previousSettled,
        clock.sleep(ceilingMs).then(() => CEILING_EXPIRED),
      ]);
      // Ceiling expired → proceed WITHOUT serialization. This is a deliberate,
      // announced degradation to exactly the pre-Issue-#1365 behaviour for the ONE pair it
      // can affect: an operator write against a delivery, which held a disjoint lock and so
      // was never serialized against an operator at all. (Operator-vs-operator never arms
      // the ceiling — see `bounded` above — so that pair keeps its unbounded wait.) Taken
      // only when the alternative is stalling `--interrupt`, the human's escape hatch,
      // behind a write that may run for minutes. See the boundary comment above.
      if (winner === CEILING_EXPIRED) {
        bypassed = true;
        options.onCeilingExpired?.(ceilingMs);
      }
    } else {
      await previousSettled;
    }
    const countBypass = (): void => {
      if (!bypassed) return;
      unserializedWrites.set(sessionId, unserializedWriteCount(sessionId) + 1);
    };
    const written = write(countBypass);
    // Count the bypass only once bytes actually went out: a degraded write that declined to
    // write anything raced nobody. Placed straight after `write()` with NO await in between,
    // so a delivery holding the line still cannot observe our bytes without also observing
    // the bump when it re-samples after its own write.
    if (typeof written === 'number' && (options.wroteBytes?.() ?? true)) countBypass();
    const completesInMs = typeof written === 'number' ? written : await written;
    // Wait out the scheduled Enter. Zero means the write was fully synchronous
    // (`noEnter`), so there is nothing pending to wait for.
    if (completesInMs > 0) await clock.sleep(completesInMs);
  })();

  // The stored tail settles only once BOTH this submission and its predecessor are
  // done. Identical to `current` on the normal path (current already awaited the
  // predecessor); it matters on the degraded path, where the predecessor is still
  // running — a third submission must not be released by our early finish.
  const tail = bounded
    ? Promise.all([previousSettled, current.then(() => undefined, () => undefined)]).then(() => undefined)
    : current.then(
        () => undefined,
        () => undefined,
      );

  // Count ourselves only AFTER the `behindOperator` check above, so we do not read our own presence
  // as a reason to block, and BEFORE any await, so a later operator sees us while we are queued
  // (the body above has not yet passed its first await).
  if ((options.kind ?? 'operator') === 'operator') claimOperator(sessionId, current);
  joinChain(sessionId, tail);

  return current;
}

/**
 * Count an operator submission in {@link pendingOperators} from now until `done` settles. Released
 * as soon as ITS write is done — a later operator may then be bypass-eligible again if only
 * deliveries (or lines) remain ahead of it.
 */
function claimOperator(sessionId: string, done: Promise<unknown>): void {
  pendingOperators.set(sessionId, (pendingOperators.get(sessionId) ?? 0) + 1);
  void done.then(
    () => undefined,
    () => undefined,
  ).then(() => {
    const remaining = (pendingOperators.get(sessionId) ?? 1) - 1;
    if (remaining > 0) pendingOperators.set(sessionId, remaining);
    else pendingOperators.delete(sessionId);
  });
}

/**
 * Make `tail` the session's chain: the next submission waits for it. The entry is dropped once this
 * is the last submission in flight, so the map does not accumulate one promise per session for the
 * life of the process.
 *
 * The tail must swallow both outcomes, so this bookkeeping branch can never raise an unhandled
 * rejection for a failed write — the rejection surfaces only through the caller's own promise.
 */
function joinChain(sessionId: string, tail: Promise<void>): void {
  chains.set(sessionId, tail);
  void tail.then(() => {
    if (chains.get(sessionId) === tail) chains.delete(sessionId);
    // The session may now be quiescent — try to drop its degraded-write count too. Refused
    // while a watch is open; that watch's release re-tries, so the second one wins.
    evictBypassCountIfIdle(sessionId);
  });
}

/**
 * How long the conversation view's line and keys wait for the terminal's lock before answering
 * `busy` (Spec 2141, R8.6, detail 7).
 */
export const LINE_LOCK_WAIT_MS = 2000;

/** The kinds of {@link holdSessionToRead}: a line from the view, or one of the view's keys. */
export type HoldKind = Extract<SubmissionKind, 'line' | 'operator'>;

/** Options for {@link holdSessionToRead}. */
export interface HoldOptions {
  /** The longest wait for what is ahead in the chain, operators included; then `busy`. */
  waitMs: number;
  /** Injectable sleeper; real timers by default. */
  clock?: SubmitClock;
}

/** What a {@link holdSessionToRead} came to: its hold ran, or it waited `waitMs` in vain and ran nothing. */
export type HoldOutcome<T> = { status: 'held'; value: T } | { status: 'busy' };

/**
 * Hold the session's submission lock while `hold` reads the screen and writes (Spec 2141, R8.6,
 * detail 7): "The line holder" in the header.
 *
 * Joins the chain at once, so a delivery arriving after this call declines and an operator waits.
 * Waits at most `options.waitMs` for what is ahead, operators included. On expiry it runs nothing
 * and answers `busy`, and its link still follows what it waited for, so no later writer is let past
 * either. Otherwise it runs `hold` and releases the lock when that settles; a `hold` that throws
 * rejects the returned promise and still releases.
 *
 * `kind` `'line'` is not counted as an operator (an operator's ceiling may pass it); `'operator'`
 * is (another operator waits for it in full). A caller writing under the hold opens
 * {@link watchBypasses} across its write, to learn whether an operator passed it.
 */
export function holdSessionToRead<T>(
  sessionId: string,
  kind: HoldKind,
  hold: () => T | Promise<T>,
  options: HoldOptions,
): Promise<HoldOutcome<T>> {
  const clock = options.clock ?? realClock;
  const contended = chains.has(sessionId);
  const previousSettled = (chains.get(sessionId) ?? Promise.resolve()).then(
    () => undefined,
    () => undefined,
  );

  const current = (async (): Promise<HoldOutcome<T>> => {
    if (contended) {
      const winner = await Promise.race([previousSettled, clock.sleep(options.waitMs).then(() => CEILING_EXPIRED)]);
      if (winner === CEILING_EXPIRED) return { status: 'busy' };
    } else {
      // Even uncontended, `hold` starts only after this call has joined the chain below, so
      // nothing it does can find the lock free.
      await previousSettled;
    }
    return { status: 'held', value: await hold() };
  })();

  if (kind === 'operator') claimOperator(sessionId, current);
  // Both what was ahead and this hold: on expiry, what this waited for is still running, and a third
  // writer must not be released by this one's early answer.
  joinChain(
    sessionId,
    Promise.all([previousSettled, current.then(() => undefined, () => undefined)]).then(() => undefined),
  );
  return current;
}

/**
 * {@link submitToSession} for a writer that would rather skip its turn than wait
 * for one — the gated mailbox delivery path (Issue #1365).
 *
 * Resolves `false` **without writing anything** when another submission already
 * holds the session. That is the right trade for a gated delivery and the wrong one
 * for an operator action, which is why the two differ:
 *
 *   - A contended terminal means some other writer is mid-submission, so the
 *     delivery's in-lock precheck would have aborted it anyway (the screen has
 *     moved, or is about to). Nothing is lost by declining now: the row stays held
 *     and the backstop re-delivers within one tick.
 *   - Blocking instead would be a genuine liveness regression, because
 *     `MailboxDrainer.tick` walks agents SEQUENTIALLY — one agent parked on a
 *     terminal lock would stall every other agent's delivery, plus that tick's
 *     escalation, owner-notice and prune passes.
 *
 * It arms no wait ceiling, so a delivery never bypasses the lock and its write is not
 * given `bytesGo`. A paced write returns a promise, which {@link submitToSession} never
 * counts as a bypass by itself (Issue #2424); arming a ceiling here would mean passing
 * `bytesGo` to the write, or its degraded writes would go uncounted.
 *
 * @returns `true` when the write ran (and completed), `false` when the session was
 *          contended and nothing was written.
 */
export async function trySubmitToSession(
  sessionId: string,
  write: () => number | Promise<number>,
  clock: SubmitClock = realClock,
): Promise<boolean> {
  if (isSubmissionInFlight(sessionId)) return false;
  await submitToSession(sessionId, write, clock, { kind: 'delivery-write' });
  return true;
}

/** Number of sessions with a submission in flight. Test/observability only. */
export function pendingSubmissionSessions(): number {
  return chains.size;
}

/** Drop all chains and degraded-write counters. Test-only; a live Tower should let them drain. */
export function resetSubmissionChains(): void {
  chains.clear();
  unserializedWrites.clear();
  pendingOperators.clear();
  bypassWatchers.clear();
}

/**
 * How many sessions still carry a degraded-write count. Test/observability only — the
 * assertion that {@link unserializedWrites} self-evicts rather than growing for the life of
 * a Tower.
 */
export function bypassCountedSessions(): number {
  return unserializedWrites.size;
}
