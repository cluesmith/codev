import * as vscode from 'vscode';
import WebSocket from 'ws';
import {
  FRAME_CONTROL,
  FRAME_DATA,
  isTerminalSizePayload,
  terminalWsProtocols,
  type ControlMessage,
  type TerminalSizePayload,
  type TerminalTakeReason,
} from '@cluesmith/codev-types';
import { EscapeBuffer } from '@cluesmith/codev-sdk/escape-buffer';
import { BackoffController, classifyUpgradeError } from '@cluesmith/codev-sdk/reconnect-policy';

const CHUNK_SIZE = 16384; // 16KB — chunk onDidWrite to avoid CPU spikes
const MAX_QUEUE = 1048576; // 1MB — drop live output if the unrendered queue exceeds this
const DROP_WARN_INTERVAL_MS = 5000; // throttle backpressure-drop warnings (#1047)
const REPAINT_NUDGE_DELAY_MS = 500; // settle delay before forcing a redraw-SIGWINCH (#1047), matching the web client's 500ms
// After the replay's `resume`, hold the buffered output until the terminal size
// has been quiet this long, then paint it once at the settled width (#1052). VS
// Code reports the pane size in two steps on open (e.g. 114→116 cols ~120ms
// apart); painting the replay during that window wraps it at the wrong width and
// strands a ghost frame in scrollback. Debounced so a still-moving size waits.
const REPLAY_SETTLE_MS = 150;

// Reconnect backoff. The exponential curve (1000 * 2^attempt, capped at 30s),
// the give-up threshold, and the session-unknown classifier all live in the
// shared BackoffController / classifyUpgradeError (#961). This adapter keeps the
// #936 tuning: give up after MAX_RECONNECT_ATTEMPTS retries (sequence 1s, 2s,
// 4s, 8s, 16s, 30s) and surface a terminal failure state.
const MAX_RECONNECT_ATTEMPTS = 6;

// Cap how long the exhausted-budget banner waits on the liveness probe (#1681).
// TowerClient.request uses a 10s request timeout, and a blackholed network — the
// still-suspended stack this fix targets, or a remote Tower behind a dropped VPN
// — hangs the probe for that full window while a stale "retrying (6/6)" notice
// lingers and the clickable give-up banner never appears. Race the probe against
// this shorter bound and fall back to the plain attempt-count wording.
const HEALTH_PROBE_TIMEOUT_MS = 2000;

/**
 * The clickable token emitted in the give-up message. Shared with the terminal
 * link provider (#939) so the message text and the matcher cannot drift —
 * `ReconnectTerminalLinkProvider` imports this exact constant.
 */
export const RECONNECT_LINK_TEXT = 'Click here to reconnect';

interface Size {
  cols: number;
  rows: number;
}

function sameSize(a: Size | null, b: Size | null): boolean {
  return Boolean(a && b && a.cols === b.cols && a.rows === b.rows);
}

/**
 * What the status bar says for a terminal this window does not size (Spec 2202): the real size,
 * and the label of the window that holds it (`by`), or null when no window does.
 */
export interface TerminalSizeLine {
  cols: number;
  rows: number;
  by: string | null;
}

/**
 * VS Code Pseudoterminal backed by a Tower WebSocket connection.
 *
 * Translates between Tower's binary protocol (0x00/0x01 framing)
 * and VS Code's string-based Pseudoterminal API.
 */
export class CodevPseudoterminal implements vscode.Pseudoterminal {
  private readonly writeEmitter = new vscode.EventEmitter<string>();
  private readonly closeEmitter = new vscode.EventEmitter<number | void>();
  private readonly overrideEmitter = new vscode.EventEmitter<vscode.TerminalDimensions | undefined>();
  private readonly sizeLineEmitter = new vscode.EventEmitter<void>();
  readonly onDidWrite = this.writeEmitter.event;
  readonly onDidClose = this.closeEmitter.event;
  /** Draws the terminal at a size other than the panel's (Spec 2202): the real size, when it fits. */
  readonly onDidOverrideDimensions = this.overrideEmitter.event;
  /** Fires when {@link sizeLine} may have changed. */
  readonly onDidChangeSizeLine = this.sizeLineEmitter.event;

  private ws: WebSocket | null = null;
  private decoder = new TextDecoder('utf-8', { fatal: false });
  private encoder = new TextEncoder();
  private escapeBuffer = new EscapeBuffer();
  private lastSeq = 0;
  private replaying = false;
  private pendingResize: { cols: number; rows: number } | null = null;
  // Replay buffer-and-flush (#1052). Non-null from the replay's `pause` until
  // the post-settle flush: while held, ALL incoming output (the bracketed replay
  // and any live output that arrives before the flush) accumulates here instead
  // of painting, preserving order. Flushed once, at the settled size. Mirrors
  // the web dashboard's flushInitialBuffer (Terminal.tsx).
  private replayHoldBuffer: string | null = null;
  private replayFlushTimer: ReturnType<typeof setTimeout> | null = null;
  // The panel's own size: what VS Code fits the terminal to. Seeded from open()'s
  // initialDimensions and refreshed on every setDimensions() except VS Code reporting back
  // the size this adapter told it to draw (Spec 2202). Re-sent after every WS auth so
  // Tower's PTY isn't stuck at node-pty's 80×24 default until the user happens to
  // manually resize the panel (Bugfix #737). It is the only size this window ever sends.
  private lastDimensions: Size | null = null;

  // Who sets the size (Spec 2202). One window holds a terminal's size, or none does; Tower
  // says which in a `size` frame before every replay and on every change. Null until this
  // connection's first `size` frame: a Tower that sends none predates holders, and this
  // adapter behaves as it always has.
  private size: TerminalSizePayload | null = null;
  // The size VS Code is told to draw instead of fitting the panel (onDidOverrideDimensions),
  // or null while it fits the panel. VS Code can draw a terminal smaller than its panel,
  // never larger.
  private override: Size | null = null;
  // True from the replay flush's start until its last chunk is written: the replay is drawn
  // at the size it was made at, so the override holds the real size meanwhile (rule 8).
  private writingReplay = false;
  // The status bar's last line, so a change is announced once.
  private lastSizeLineKey = '';
  private queuedBytes = 0;
  private lastDropWarnAt = 0;
  private disposed = false;
  // Set once VS Code has called open() (the first connect). A wake signal can
  // arrive between terminal-manager registering this pty and VS Code opening it;
  // re-arming then would connect() a socket that open()'s own connect() later
  // replaces without closing, leaking it. onWake no-ops until this is true.
  private opened = false;

  // Repaint-nudge state (#1047). A freshly-attached terminal can stay blank:
  // the app inside (e.g. Claude's full-screen TUI) only paints after a real
  // window-size change (SIGWINCH), but the resize we send on connect can be a
  // same-size no-op or land before the app reacts. The web dashboard client
  // avoids this by unconditionally sending a "redraw" resize ~500ms after
  // connect (Terminal.tsx flushInitialBuffer); the Pseudoterminal path here had
  // no equivalent. We mirror it: after a settle delay, if nothing has rendered,
  // nudge the size (a brief 1-row change, then back) to force the SIGWINCH.
  private renderedSinceConnect = false;
  private repaintNudgeTimer: ReturnType<typeof setTimeout> | null = null;


  // Reconnect-loop state. The adapter owns reconnection end-to-end (#936) —
  // backoff scheduling, give-up after MAX_RECONNECT_ATTEMPTS, and a terminal
  // failure state that stops the loop until the user manually reconnects. The
  // backoff curve and give-up threshold live in the shared controller (#961).
  private readonly backoff = new BackoffController({ maxAttempts: MAX_RECONNECT_ATTEMPTS });
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private gaveUp = false;
  // Why the adapter gave up, so a wake signal (onWake, #1681) can re-arm ONLY
  // the transient (budget-exhausted) class and never resurrect the #936
  // permanent give-up — a 4xx from Tower meaning the session is gone, where
  // retrying is hopeless and would revive the pre-June retry storm the budget
  // was added to stop. null while the adapter has not given up.
  private giveUpKind: 'transient' | 'permanent' | null = null;
  // Bumped on every give-up-state transition (enter or clear). The async
  // exhausted-budget banner (renderExhaustedGiveUp) captures this before it
  // awaits the liveness probe and renders only if it is unchanged — so a probe
  // that outlives its give-up (a wake reconnects, or the reconnect then hits a
  // permanent 4xx) can't paint a stale banner over the current state.
  private giveUpToken = 0;
  // Tracks whether a wipeable in-progress retry notice currently occupies the
  // terminal's current line (#1001). Set when scheduleReconnect writes a notice;
  // cleared when a successful reconnect wipes it or the give-up state replaces
  // it. Guards against emitting cursor-control sequences on the happy-path first
  // connect, where no notice was ever written.
  private hadReconnectNotice = false;

  constructor(
    private wsUrl: string,
    private authKey: string | null,
    private outputChannel: vscode.OutputChannel,
    // Optional one-shot Tower liveness probe (#1681, #1977). When present, the
    // exhausted-budget give-up words its banner honestly — "Tower unreachable"
    // vs "reconnect failed (Tower is up)" — instead of the ambiguous
    // attempt-count message. `null` means reachability is unknown (no client
    // yet), which falls back to the neutral wording. Injected by
    // terminal-manager; absent in the unit tests that don't exercise the split.
    private probeHealth?: () => Promise<boolean | null>,
  ) {}

  open(initialDimensions: vscode.TerminalDimensions | undefined): void {
    // Prime the renderer synchronously inside open() — VS Code drops or
    // mis-orders writes that arrive purely asynchronously after open()
    // when the terminal becomes the active editor (microsoft/vscode#108298),
    // which manifests as a blank pane when openTerminal calls show(false).
    this.writeEmitter.fire('');
    if (initialDimensions) {
      this.lastDimensions = { cols: initialDimensions.columns, rows: initialDimensions.rows };
    }
    this.opened = true;
    this.connect();
  }

  close(): void {
    this.disposed = true;
    this.clearRepaintNudge();
    this.clearReplayFlush();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.writeEmitter.dispose();
    this.closeEmitter.dispose();
    this.overrideEmitter.dispose();
    this.sizeLineEmitter.dispose();
  }

  handleInput(data: string): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) { return; }

    const encoded = this.encoder.encode(data);
    const frame = new Uint8Array(1 + encoded.length);
    frame[0] = FRAME_DATA;
    frame.set(encoded, 1);
    this.ws.send(frame);
  }

  /**
   * Write text straight to the VSCode terminal renderer (local only — this
   * goes through writeEmitter, NOT handleInput, so it is never sent to the
   * PTY / agent). Used for transient status notices like "[Uploading
   * image...]" during image paste (#736).
   */
  writeNotice(text: string): void {
    if (this.disposed) { return; }
    this.writeEmitter.fire(text);
  }

  setDimensions(dimensions: vscode.TerminalDimensions): void {
    const reported = { cols: dimensions.columns, rows: dimensions.rows };
    // While this adapter has VS Code draw another size (Spec 2202), VS Code reports that drawn
    // size back. It is not the panel's, so it is neither kept nor sent: what a window tells
    // Tower is always what its own space would fit, never the grid it is drawing.
    if (sameSize(reported, this.override)) { return; }
    this.lastDimensions = reported;
    // The panel changed: the real size may now fit it, or no longer.
    this.afterSizeChange();
    if (this.replayHoldBuffer !== null) {
      // Held window (#1052; supersedes #625's replay-only defer): keep the resize
      // pending so the PTY is sized at flush, and — if the settle flush is already
      // armed — reset its debounce, since the size is still moving.
      this.pendingResize = { cols: dimensions.columns, rows: dimensions.rows };
      if (this.replayFlushTimer) { this.armReplayFlush(); }
      return;
    }
    this.sendResize(dimensions.columns, dimensions.rows);
  }

  // ── WebSocket ────────────────────────────────────────────────

  /**
   * Build the effective WebSocket URL, requesting a delta replay via
   * `?resume=<lastSeq>` when we've already received data (#1047). This ships
   * only the bytes produced during the disconnect window instead of the whole
   * buffer on every reconnect — the dominant win when Tower is hosted remotely
   * and reconnects are frequent. A fresh connect (lastSeq 0) gets a full
   * (bounded) replay, as does a switch to a successor session whose lastSeq
   * was reset.
   */
  private connectUrl(): string {
    // `kind=vscode` says what this window is, so Tower can name it to the others ("VS Code";
    // Spec 2202). An older Tower ignores it.
    const params = ['kind=vscode'];
    if (this.lastSeq > 0) { params.push(`resume=${this.lastSeq}`); }
    const sep = this.wsUrl.includes('?') ? '&' : '?';
    return `${this.wsUrl}${sep}${params.join('&')}`;
  }

  private connect(): void {
    if (this.disposed) { return; }

    // What the last connection's Tower said about the size no longer holds; this connection's
    // first `size` frame (before its replay) says it again. The override stays until then, so
    // the screen is not re-wrapped for a moment.
    this.size = null;
    this.noteSizeLine();

    const url = this.connectUrl();
    this.log('INFO', `Connecting to ${url}`);
    // Request authentication (advisory GHSA-xvjp-7748-v88v): the shared key
    // travels as a Sec-WebSocket-Protocol subprotocol, validated at the upgrade.
    const socket = new WebSocket(url, terminalWsProtocols(this.authKey));
    this.ws = socket;
    this.ws.binaryType = 'arraybuffer';

    this.ws.on('open', () => {
      this.log('INFO', 'WebSocket connected');
      // A successful (re)connect clears the loop state so a later close starts
      // a fresh backoff chain from the 1s base delay rather than continuing
      // where the previous failure run left off.
      this.backoff.recordSuccess();
      this.gaveUp = false;
      this.giveUpKind = null;
      this.giveUpToken++;
      // Wipe any in-progress retry notice before replayed buffer / normal
      // output resumes, so it doesn't orphan in scrollback (#1001).
      this.clearReconnectNotice();
      // Auth is now carried by the Sec-WebSocket-Protocol subprotocol and
      // validated at the upgrade (advisory GHSA-xvjp-7748-v88v), so no in-band
      // auth frame is sent here.
      // Sync Tower's PTY to the dimensions VSCode reported. Without this,
      // the PTY stays at node-pty's 80×24 default until a manual resize,
      // which makes Claude Code's TUI render its input box mid-screen and
      // overlap streaming content. Pause/replay messages arrive *after*
      // this outbound resize, so the order is auth → resize → replay → resume.
      if (this.lastDimensions) {
        this.sendResize(this.lastDimensions.cols, this.lastDimensions.rows);
      }
      // Force a redraw-SIGWINCH after the connection settles if nothing has
      // rendered (#1047), mirroring the web dashboard's post-connect resize.
      this.renderedSinceConnect = false;
      this.scheduleRepaintNudge();
    });

    this.ws.on('message', (raw: ArrayBuffer) => {
      const data = Buffer.from(raw);
      if (data.length === 0) { return; }

      const prefix = data[0];
      if (prefix === FRAME_DATA) {
        this.handleData(data.subarray(1));
      } else if (prefix === FRAME_CONTROL) {
        const json = data.subarray(1).toString('utf-8');
        try {
          this.handleControlMessage(JSON.parse(json) as ControlMessage);
        } catch {
          this.log('WARN', `Invalid control frame: ${json}`);
        }
      }
    });

    this.ws.on('close', () => {
      // Identity guard: an intentional reconnect() (or the backpressure path)
      // closes this socket and opens a new one; this socket's `close` then
      // fires asynchronously. Ignore it if it isn't the active socket, or we'd
      // schedule a stray retry against the now-healthy connection.
      if (this.disposed || this.ws !== socket || this.gaveUp) { return; }
      this.log('WARN', 'WebSocket closed');
      this.scheduleReconnect();
    });

    this.ws.on('error', (err) => {
      this.log('ERROR', `WebSocket error: ${err.message}`);
      // A 4xx upgrade rejection means the session/resource is gone (Tower 404s
      // an unknown session ID). The matching `close` fires right after; give up
      // now so the close handler's scheduleReconnect() is a no-op.
      if (this.ws === socket && classifyUpgradeError(err.message) === 'permanent') {
        if (this.enterGiveUp('permanent')) {
          this.renderGiveUpBanner('this terminal session no longer exists on Tower');
        }
      }
    });
  }

  /**
   * Schedule one backed-off reconnect attempt. Emits at most one notice per
   * backoff interval (not per close-event), and transitions to the give-up
   * state once the attempt budget is exhausted (#936).
   */
  private scheduleReconnect(): void {
    if (this.disposed || this.gaveUp || this.reconnectTimer) { return; }
    if (this.backoff.recordFailure() === 'give-up') {
      if (this.enterGiveUp('transient')) {
        void this.renderExhaustedGiveUp();
      }
      return;
    }

    const delay = this.backoff.nextDelayMs();
    // Overwrite the previous notice in place: leading `\r\x1b[2K` (carriage
    // return + erase-entire-line) rewrites the same line each attempt rather
    // than stacking a new scrollback line, so only one notice is ever visible
    // and the attempt counter ticks 1/6 → 6/6 in place (#1001).
    this.hadReconnectNotice = true;
    this.writeEmitter.fire(
      `\r\x1b[2K\x1b[33m[Codev: Connection lost. retrying in ${delay / 1000}s ` +
      `(attempt ${this.backoff.attempt}/${MAX_RECONNECT_ATTEMPTS})]\x1b[0m`,
    );
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      // Reset stream state before re-opening so stale partial ANSI bytes from
      // the dead connection don't garble Tower's replayed buffer (#630).
      this.resetStreamState();
      this.connect();
    }, delay);
  }

  /**
   * Enter the terminal failure state: stop auto-retrying. `kind` records WHY —
   * `transient` (the #936 6-attempt budget was exhausted) can be re-armed by a
   * later wake signal (onWake, #1681); `permanent` (Tower 4xx'd the upgrade —
   * the session is gone) must never be, or it would revive the pre-June
   * retry-storm the budget was added to stop. Returns whether the state was
   * newly entered (false if already gave up), so the caller only renders a
   * banner once. Banner rendering is a separate step so the exhausted path can
   * word it after an async liveness probe.
   */
  private enterGiveUp(kind: 'transient' | 'permanent'): boolean {
    if (this.gaveUp) { return false; }
    this.gaveUp = true;
    this.giveUpKind = kind;
    this.giveUpToken++;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    return true;
  }

  /**
   * Surface the terminal-failure banner: a quiet red notice carrying the
   * clickable reconnect affordance (#936 give-up state; the affordance itself
   * is wired by ReconnectTerminalLinkProvider, #939).
   */
  private renderGiveUpBanner(reason: string): void {
    if (this.disposed) { return; }
    this.log('WARN', `Giving up reconnect: ${reason}`);
    // Overwrite the yellow retry notice in place when one is present (exhausted
    // path); leave the current line alone on the immediate-4xx path. The banner
    // then OWNS the current line — no trailing `\r\n` — and is tracked as a
    // wipeable notice (hadReconnectNotice = true). While the terminal stays dead
    // nothing else writes (retries have stopped), so it remains fully visible;
    // but a later successful reconnect erases it in place via clearReconnectNotice()
    // before the replay paints, instead of stranding a half-overwritten remnant
    // on the recovered composer line (#1681 recovery-render fix — supersedes
    // #1001's persistent-`\r\n` form, chosen before auto-recovery existed).
    const prefix = this.hadReconnectNotice ? '\r\x1b[2K' : '';
    this.writeEmitter.fire(
      `${prefix}\x1b[31m[Codev: Connection lost. ${reason}. ${RECONNECT_LINK_TEXT}]\x1b[0m`,
    );
    this.hadReconnectNotice = true;
  }

  /**
   * Word the exhausted-budget banner honestly (#1681). The common cause of
   * exhausting the budget is a slept laptop firing all six attempts against a
   * suspended network stack, not a dead Tower — so probe Tower's liveness once (when a
   * probe was injected) and distinguish "Tower unreachable" from "reconnect
   * failed (Tower is up)", the latter pointing the user at the click-to-retry
   * affordance. The give-up STATE is already set synchronously by enterGiveUp,
   * so no further retry can schedule while the probe is in flight; a manual
   * reconnect or wake during the probe clears `gaveUp`, and we then suppress the
   * now-stale banner rather than paint it over a recovering connection.
   */
  private async renderExhaustedGiveUp(): Promise<void> {
    const token = this.giveUpToken;
    let reason = `unable to reconnect after ${MAX_RECONNECT_ATTEMPTS} attempts`;
    if (this.probeHealth) {
      let towerUp: boolean | null = null;
      // Race the probe against a short timeout so a blackholed network can't
      // hold the banner for the SDK's full 10s request window (#1681). Clear the
      // timer when the probe wins so it doesn't outlive the resolved race.
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        towerUp = await Promise.race([
          this.probeHealth(),
          new Promise<null>((resolve) => { timer = setTimeout(resolve, HEALTH_PROBE_TIMEOUT_MS, null); }),
        ]);
      } catch {
        towerUp = null;
      } finally {
        if (timer) { clearTimeout(timer); }
      }
      // Any give-up transition since we launched (a wake reconnect, a fresh
      // give-up, or a permanent 4xx landing on the reconnect) bumps the token;
      // don't paint this now-stale exhausted-budget banner over it.
      if (this.disposed || this.giveUpToken !== token) { return; }
      if (towerUp === true) {
        reason = 'reconnect failed (Tower is up)';
      } else if (towerUp === false) {
        reason = 'Tower unreachable';
      }
    }
    this.renderGiveUpBanner(reason);
  }

  /**
   * Re-arm after a wake signal (VSCode window refocus, #1681). Laptop sleep
   * suspends the network stack, so the six-attempt budget burns instantly and
   * the tab enters the give-up state while Tower and the detached session are
   * healthy — a transient OS event wearing a permanent-failure banner. On wake,
   * reconnect a transiently gave-up adapter (or one still parked mid-backoff),
   * resetting the budget for a full fresh retry chain. Deliberately a no-op for
   * the #936 permanent class (session gone on Tower) and for an already-healthy
   * OPEN connection, so it neither resurrects the retry storm nor drops a live
   * terminal.
   */
  onWake(): void {
    if (this.disposed || !this.opened) { return; }
    if (this.giveUpKind === 'permanent') { return; }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) { return; }
    this.reconnect();
  }

  /**
   * Wipe the single in-progress retry notice line on a successful reconnect
   * (#1001). One `\r\x1b[2K` clears it because notices overwrite in place — only
   * one ever occupies the current line. No-ops (emits nothing) when no notice
   * was written, keeping the happy-path first connect silent.
   */
  private clearReconnectNotice(): void {
    if (this.hadReconnectNotice) {
      this.writeEmitter.fire('\r\x1b[2K');
      this.hadReconnectNotice = false;
    }
  }

  /** Fresh decoder + escape buffer. Shared by every (re)connect path so none
   *  leaks stale stream state into the next connection. */
  private resetStreamState(): void {
    this.decoder = new TextDecoder('utf-8', { fatal: false });
    this.escapeBuffer = new EscapeBuffer();
    // Clear replay/backpressure state so a connection that dropped mid-replay
    // (no `resume` control seen) doesn't leave `replaying` stuck true and
    // mis-route the next connection's live data (#1047).
    this.replaying = false;
    this.queuedBytes = 0;
    // Drop a held replay from a connection that dropped mid-hold (#1052) so its
    // buffer/timer don't leak into the next connection, which holds afresh.
    this.replayHoldBuffer = null;
    this.clearReplayFlush();
    this.writingReplay = false;
    // Drop any pending repaint nudge from a prior connection; the next WS open
    // reschedules it.
    this.clearRepaintNudge();
  }

  /**
   * Reconnect now, bypassing backoff. Called for the backpressure replay path
   * and by the user's manual recovery click (#939). Resets the attempt budget
   * and clears the give-up state so the user gets a full fresh retry chain.
   */
  reconnect(wsUrl?: string): void {
    if (this.disposed) { return; }
    if (wsUrl && wsUrl !== this.wsUrl) {
      // A successor session (#991) is a different terminal id, so our lastSeq
      // doesn't apply — reset it so connectUrl() requests a full (bounded)
      // replay against the new session rather than a stale delta (#1047).
      this.wsUrl = wsUrl;
      this.lastSeq = 0;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.backoff.reset();
    this.gaveUp = false;
    this.giveUpKind = null;
    this.giveUpToken++;
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.resetStreamState();
    this.connect();
  }

  // ── Data handling ────────────────────────────────────────────

  private handleData(payload: Buffer): void {
    // Held window (#1052): from the replay's `pause` until the post-settle flush,
    // accumulate ALL output — the bracketed replay AND any live output that
    // arrives before the flush — instead of painting. This keeps the replay off
    // the live backpressure budget (as the #1047 replay branch did) and, by
    // deferring the paint until the size settles, avoids wrapping the frame at a
    // transient width. Flushed once by flushReplay(), in arrival order.
    if (this.replayHoldBuffer !== null) {
      const text = this.decoder.decode(payload, { stream: true });
      const safe = this.escapeBuffer.write(text);
      if (safe.length > 0) { this.replayHoldBuffer += safe; }
      return;
    }
    this.renderedSinceConnect = true;

    // Live overload: if rendered output falls far enough behind that the queue
    // exceeds MAX_QUEUE, DROP this burst rather than reconnecting. Terminal
    // output is ephemeral — the app repaints — so dropping is safe, and unlike
    // a reconnect it does not re-download the whole buffer (costly remotely)
    // or risk an infinite replay storm (#1047). Mirrors Tower's own
    // bufferedAmount drop on the send side.
    this.queuedBytes += payload.length;
    if (this.queuedBytes > MAX_QUEUE) {
      this.warnDroppedThrottled();
      this.queuedBytes = 0;
      return;
    }

    const text = this.decoder.decode(payload, { stream: true });
    const safe = this.escapeBuffer.write(text);
    if (safe.length === 0) { return; }

    // Chunk large writes to avoid CPU spikes
    if (safe.length <= CHUNK_SIZE) {
      this.writeEmitter.fire(safe);
      this.queuedBytes = 0;
    } else {
      this.writeChunked(safe);
    }
  }

  /**
   * Warn (at most once per interval) that live output was dropped under
   * backpressure. Throttled so a sustained burst can't spam the log the way
   * the old reconnect-storm did (#1047 produced ~14k lines in under an hour).
   */
  private warnDroppedThrottled(): void {
    const now = Date.now();
    if (now - this.lastDropWarnAt >= DROP_WARN_INTERVAL_MS) {
      this.lastDropWarnAt = now;
      this.log('WARN', 'Backpressure exceeded 1MB — dropping output (terminal will repaint)');
    }
  }

  /**
   * Schedule the post-connect repaint nudge (#1047). Fires once after a settle
   * delay; if the pane is still blank (nothing rendered since connect), it
   * forces a SIGWINCH so the app redraws — the equivalent of the web client's
   * unconditional post-connect resize. Skipped when replay/live output has
   * already painted, so a reconnect that rendered from the buffer doesn't
   * reflow.
   */
  private scheduleRepaintNudge(): void {
    this.clearRepaintNudge();
    this.repaintNudgeTimer = setTimeout(() => {
      this.repaintNudgeTimer = null;
      // Skip while holding a replay (#1052): flushReplay() owns the resize then,
      // and nudging mid-hold would paint/redraw at a not-yet-settled width.
      if (this.disposed || this.renderedSinceConnect || this.replayHoldBuffer !== null) {
        return;
      }
      // Size nudges are the holder's (Spec 2202, rule 9): a window that does not hold the
      // size got Tower's snapshot drawn at the real size, and Tower itself asks the app to
      // redraw when it could not send one.
      if (!this.holdsSize()) { return; }
      this.sendRepaintNudge();
    }, REPAINT_NUDGE_DELAY_MS);
  }

  /**
   * Send a size delta that forces the running app to repaint. A 1-row change
   * then back guarantees a real terminal-size change (and thus a SIGWINCH) even
   * when the PTY is already at the target size, landing back at the correct
   * dimensions; the brief intermediate frame is overwritten at once. No-ops when
   * dimensions are unknown. Shared by the connect-time nudge and the refocus
   * repaint (#1052).
   */
  private sendRepaintNudge(): void {
    if (!this.lastDimensions) { return; }
    const { cols, rows } = this.lastDimensions;
    if (rows <= 1) { this.sendResize(cols, rows); return; }
    this.sendResize(cols, rows - 1);
    this.sendResize(cols, rows);
  }

  /**
   * Force an immediate redraw of the running app. Called when the VSCode window
   * regains focus (#1052): while the window is backgrounded Electron throttles
   * the renderer, so xterm.js's cursor/screen state can drift from the PTY and
   * the pane shows stacked frames with the cursor near the top on return. A
   * SIGWINCH makes a full-screen TUI clear and repaint a complete, correct frame
   * — the same lever as the manual window-resize workaround, performed
   * automatically. Ungated by `renderedSinceConnect` (the pane has already
   * rendered by definition on a refocus); no-ops while disposed, disconnected,
   * or mid-replay (the connect path owns the redraw then).
   */
  forceRepaint(): void {
    if (this.disposed) { return; }
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) { return; }
    if (this.replaying) { return; }
    // Only the window holding the size nudges it (Spec 2202, rule 9).
    if (!this.holdsSize()) { return; }
    this.sendRepaintNudge();
  }

  private clearRepaintNudge(): void {
    if (this.repaintNudgeTimer) {
      clearTimeout(this.repaintNudgeTimer);
      this.repaintNudgeTimer = null;
    }
  }

  private writeChunked(text: string, done?: () => void): void {
    let offset = 0;
    const writeNext = (): void => {
      if (this.disposed) {
        this.queuedBytes = 0;
        return;
      }
      if (offset >= text.length) {
        this.queuedBytes = 0;
        done?.();
        return;
      }
      const chunk = text.substring(offset, offset + CHUNK_SIZE);
      offset += CHUNK_SIZE;
      this.writeEmitter.fire(chunk);
      setImmediate(writeNext);
    };
    writeNext();
  }

  /**
   * (Re)arm the debounced replay flush (#1052). Each call pushes the flush out by
   * REPLAY_SETTLE_MS, so a still-changing terminal size (VS Code reports it in
   * steps on open) waits until it has been quiet before the held output paints.
   */
  private armReplayFlush(): void {
    this.clearReplayFlush();
    this.replayFlushTimer = setTimeout(() => {
      this.replayFlushTimer = null;
      this.flushReplay();
    }, REPLAY_SETTLE_MS);
  }

  private clearReplayFlush(): void {
    if (this.replayFlushTimer) {
      clearTimeout(this.replayFlushTimer);
      this.replayFlushTimer = null;
    }
  }

  /**
   * Paint the held replay once, at the now-settled size (#1052). Sends the
   * deferred resize first so the PTY/app are at the final width before the frame
   * lands, then writes the accumulated buffer and returns to live painting.
   */
  private flushReplay(): void {
    const buffered = this.replayHoldBuffer ?? '';
    this.replayHoldBuffer = null;
    if (this.size) {
      this.flushReplayAtRealSize(buffered);
      return;
    }
    // Size the PTY to the settled dimensions before painting so the app's live
    // frame (and its SIGWINCH redraw) match the width the replay is written at.
    if (this.pendingResize) {
      this.sendResize(this.pendingResize.cols, this.pendingResize.rows);
      this.pendingResize = null;
    } else if (this.lastDimensions) {
      this.sendResize(this.lastDimensions.cols, this.lastDimensions.rows);
    }
    if (buffered.length > 0) {
      this.renderedSinceConnect = true;
      this.writeChunked(buffered);
    }
  }

  /**
   * Paint the held replay with a Tower that says who holds the size (Spec 2202, rule 8): the
   * replay was drawn at the real size, so it is written while VS Code draws that size (when it
   * fits the panel), and only then does this window report its panel's size, which Tower applies
   * if this window holds the size or nobody does.
   */
  private flushReplayAtRealSize(buffered: string): void {
    this.pendingResize = null;
    const socket = this.ws;
    const report = (): void => {
      // A write that outlived its connection reports nothing: the next connection replays afresh.
      if (this.ws !== socket) { return; }
      this.writingReplay = false;
      this.afterSizeChange();
      if (this.lastDimensions) {
        this.sendResize(this.lastDimensions.cols, this.lastDimensions.rows);
      }
    };
    if (buffered.length === 0) {
      report();
      return;
    }
    this.renderedSinceConnect = true;
    this.writingReplay = true;
    this.writeChunked(buffered, report);
  }

  /** Whether this window may send size nudges: it holds the size, or its Tower predates holders. */
  private holdsSize(): boolean {
    return this.size === null || this.size.holder === 'you';
  }

  /**
   * The size VS Code should draw instead of fitting the panel (Spec 2202, rule 7): the real
   * size when this window does not hold it, or while a replay drawn at that size is written
   * (rule 8), provided it differs from the panel and fits inside it. A bigger real size cannot
   * be shown (VS Code's limit): VS Code then wraps it, until the person takes the size.
   */
  private overrideFor(): Size | null {
    const size = this.size;
    const panel = this.lastDimensions;
    if (!size || !panel) { return null; }
    const replay = this.replayHoldBuffer !== null || this.writingReplay;
    if (size.holder === 'you' && !replay) { return null; }
    if (size.cols === panel.cols && size.rows === panel.rows) { return null; }
    if (size.cols > panel.cols || size.rows > panel.rows) { return null; }
    return { cols: size.cols, rows: size.rows };
  }

  /** Bring VS Code's drawn size and the status bar in line with Tower's size and the panel. */
  private afterSizeChange(): void {
    const want = this.overrideFor();
    if (!sameSize(want, this.override) && (want !== null || this.override !== null)) {
      this.override = want;
      this.overrideEmitter.fire(want ? { columns: want.cols, rows: want.rows } : undefined);
    }
    this.noteSizeLine();
  }

  /** Announce a change of {@link sizeLine}, once. */
  private noteSizeLine(): void {
    const line = this.sizeLine();
    const key = line ? `${line.cols}x${line.rows}:${line.by ?? ''}` : '';
    if (key === this.lastSizeLineKey) { return; }
    this.lastSizeLineKey = key;
    this.sizeLineEmitter.fire();
  }

  /**
   * What the status bar says for this terminal (Spec 2202): who sets its size, when this window
   * does not and the real size differs from what its panel would fit; null otherwise.
   */
  sizeLine(): TerminalSizeLine | null {
    const size = this.size;
    const panel = this.lastDimensions;
    if (!size || size.holder === 'you' || !panel) { return null; }
    if (size.cols === panel.cols && size.rows === panel.rows) { return null; }
    return { cols: size.cols, rows: size.rows, by: size.holder === 'other' ? size.by ?? 'another window' : null };
  }

  /**
   * The person is using this window (Spec 2202, rule 2): take the terminal's size, at the
   * panel's size. `focused` when the terminal became the active one or VS Code regained focus
   * with it active; `asked` for the command. Typing needs nothing here: Tower sees it. A Tower
   * that predates holders knows no `take` but applies every resize, so there the command sends
   * the panel's size as a resize, and focus sends nothing, as before. A window already holding
   * the size at its panel's size sends nothing unless asked.
   */
  takeSize(reason: TerminalTakeReason): void {
    if (this.disposed || !this.ws || this.ws.readyState !== WebSocket.OPEN) { return; }
    const size = this.size;
    const panel = this.lastDimensions;
    if (!panel) { return; }
    if (!size) {
      if (reason === 'asked') { this.sendResize(panel.cols, panel.rows); }
      return;
    }
    if (reason !== 'asked' && size.holder === 'you' && sameSize(panel, size)) { return; }
    // The panel's size, never the override's: Tower's answer then makes VS Code fit the panel again.
    this.sendControl({ type: 'take', payload: { cols: panel.cols, rows: panel.rows, reason } });
  }

  private handleControlMessage(msg: ControlMessage): void {
    switch (msg.type) {
      case 'seq':
        this.lastSeq = (msg.payload.seq as number) ?? this.lastSeq;
        break;
      case 'pong':
        break;
      case 'pause':
        this.replaying = true;
        // Begin holding: subsequent data accumulates instead of painting (#1052).
        if (this.replayHoldBuffer === null) { this.replayHoldBuffer = ''; }
        // The replay is written at the size it was drawn at (Spec 2202, rule 8).
        this.afterSizeChange();
        break;
      case 'resume':
        this.replaying = false;
        // Replay fully received. Arm the debounced flush; setDimensions resets it
        // while the size is still moving, so the paint lands at the settled width.
        this.armReplayFlush();
        break;
      case 'size':
        if (!isTerminalSizePayload(msg.payload)) {
          this.log('WARN', `Ignored a size frame that is not a size: ${JSON.stringify(msg.payload)}`);
          break;
        }
        this.size = { cols: msg.payload.cols, rows: msg.payload.rows, holder: msg.payload.holder, by: msg.payload.by };
        this.afterSizeChange();
        break;
      case 'error':
        this.log('ERROR', `Server error: ${JSON.stringify(msg.payload)}`);
        break;
    }
  }

  // ── Helpers ──────────────────────────────────────────────────

  private sendControl(msg: ControlMessage): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) { return; }
    const json = JSON.stringify(msg);
    const jsonBuf = Buffer.from(json, 'utf-8');
    const frame = Buffer.allocUnsafe(1 + jsonBuf.length);
    frame[0] = FRAME_CONTROL;
    jsonBuf.copy(frame, 1);
    this.ws.send(frame);
  }

  private sendResize(cols: number, rows: number): void {
    this.sendControl({ type: 'resize', payload: { cols, rows } });
  }

  private log(level: string, message: string): void {
    const timestamp = new Date().toISOString();
    this.outputChannel.appendLine(`[${timestamp}] [Terminal] [${level}] ${message}`);
  }
}
