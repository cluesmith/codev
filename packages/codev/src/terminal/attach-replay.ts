/**
 * Viewer-attach replay routing (PIR #1354).
 *
 * One decision, shared by every WS attach site (Tower's handler and the standalone
 * TerminalManager server), so snapshot-vs-raw routing and its fallback semantics can
 * never diverge between clients:
 *
 * - Delta resume on a normal-buffer session → raw ring lines since `sinceSeq`
 *   (unchanged: it is correct and minimal for scrolling shells, and a snapshot there
 *   would duplicate history the client already renders).
 * - Everything else (fresh attach; resume of an alternate-buffer session, the case
 *   `RingBuffer.getSince` cannot serve) → the serialized O(screen) snapshot.
 * - Any snapshot failure → the raw-ring replay exactly as before this feature, with
 *   the client-side repaint nudge recovering correctness; the reason is logged so
 *   emulation desync is detectable in the field.
 */

import type { PtySession } from './pty-session.js';
import { REPLAY_FLUSH_ATTEMPTS } from './pty-session.js';

export type ReplayClient = { send: (data: Buffer | string) => void };

/** Matches the Tower log signature; WARN is the desync detection signal. */
export type ReplayLog = (level: 'INFO' | 'WARN', msg: string) => void;

/**
 * `repaint`: the replay paints the whole terminal from nothing (a snapshot, or every ring
 * line of a fresh attach), not a continuation of what the client already shows. A client
 * holding an earlier screen clears it first, or the replay lands on top of it (#2123).
 */
export type AttachReplay =
  | { kind: 'snapshot'; data: string; repaint: true }
  | { kind: 'lines'; lines: string[]; repaint: boolean; fallback?: true };

/*
 * `fallback`: the snapshot failed for a session that has drawn something, and raw ring lines
 * were sent instead (not the normal-buffer delta resume, which is the right payload). Those lines
 * were drawn at whatever sizes the terminal had then, so the window cannot show the app's current
 * screen from them; Tower asks the app to draw it again (Spec 2202, rule 9).
 */

/**
 * Attach `client` to `session` and compute its replay payload. `sinceSeq` is the
 * client's resume sequence number, or null for a fresh attach.
 *
 * The client is always attached by the time this resolves — on the snapshot path
 * inside the same microtask as the token re-check (no output byte can land between
 * snapshot and live stream; see `PtySession.replaySnapshot`).
 */
export async function attachWithReplay(
  session: PtySession,
  client: ReplayClient,
  sinceSeq: number | null,
  log?: ReplayLog,
): Promise<AttachReplay> {
  if (sinceSeq !== null) {
    // Flush the mirror's parser before routing on buffer type: right after an
    // alt-screen enter the bytes are fed but not yet parsed, and the unflushed
    // type still reads 'normal' — which would misroute this resume onto the
    // delta path and re-create the nudge dependence (Codex consultation
    // finding, iter 1). After the await the check-and-attach is synchronous,
    // so the routing cannot go stale before the client is registered.
    await session.gateScreen?.read();
    if (session.screenBufferType !== 'alternate') {
      return { kind: 'lines', lines: session.attachResume(client, sinceSeq), repaint: false };
    }
  }

  const snap = await session.replaySnapshot();
  // From here to addClient there must be no await: the byte-partition guarantee.
  if (snap.ok && session.bytesWritten === snap.token) {
    session.addClient(client);
    log?.('INFO', `replay-snapshot session=${session.id} bytes=${snap.data.length}`);
    return { kind: 'snapshot', data: snap.data, repaint: true };
  }

  let reason: string;
  let detail = '';
  if (!snap.ok) {
    reason = snap.reason;
    if (snap.reason === 'serialize-error') {
      detail = ` err=${String((snap.error as Error)?.message ?? snap.error)}`;
    }
    if (snap.reason === 'flush-timeout') {
      detail = ` attempts=${REPLAY_FLUSH_ATTEMPTS}`;
    }
  } else {
    // Token drifted between resolution and this continuation — theoretically
    // unreachable (PTY data arrives via macrotasks), kept as a cheap invariant net.
    reason = 'flush-timeout';
  }
  // `no-mirror` is a session that has never produced output — routine, not a desync.
  let level: 'INFO' | 'WARN';
  if (reason === 'no-mirror') {
    level = 'INFO';
  } else {
    level = 'WARN';
  }
  log?.(
    level,
    `replay-snapshot-fallback session=${session.id} reason=${reason} bytesWritten=${session.bytesWritten}${detail}`,
  );

  // Spec 2202: a window given raw lines needs Tower to redraw the app, unless nothing was ever
  // drawn. `no-mirror` alone does not say that: a mirror torn down (a shellper disconnect, or
  // mid-flush) also reports it, for a session whose ring holds a screen's worth of history.
  const neverDrew = reason === 'no-mirror' && session.bytesWritten === 0;
  const fallback = neverDrew ? {} : { fallback: true as const };
  if (sinceSeq !== null) {
    return { kind: 'lines', lines: session.attachResume(client, sinceSeq), repaint: false, ...fallback };
  }
  return { kind: 'lines', lines: session.attach(client), repaint: true, ...fallback };
}
