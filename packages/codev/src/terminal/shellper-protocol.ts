/**
 * Shellper wire protocol: binary frame encoding/decoding for the socket (POSIX)
 * or named pipe (Windows) between Tower and shellper processes.
 *
 * Frame format: [1-byte type] [4-byte big-endian length] [payload]
 *
 * This module is imported by both the shellper process (standalone) and
 * Tower (within the main package). It has NO dependencies beyond Node.js
 * built-ins to keep the shellper process lightweight.
 */

import { Transform, type TransformCallback } from 'node:stream';

// --- Frame Types ---

export const FrameType = {
  DATA: 0x01,
  RESIZE: 0x02,
  SIGNAL: 0x03,
  EXIT: 0x04,
  REPLAY: 0x05,
  PING: 0x06,
  PONG: 0x07,
  HELLO: 0x08,
  WELCOME: 0x09,
  SPAWN: 0x0a,
  /**
   * Issue #2234: shellper → Tower, output to this connection was dropped before this frame, so a
   * screen built from the stream is missing part of what the app drew. An older Tower ignores it
   * (unknown types are skipped).
   */
  GAP: 0x0b,
} as const;

export type FrameTypeValue = (typeof FrameType)[keyof typeof FrameType];

// --- Protocol Constants ---

export const PROTOCOL_VERSION = 1;
export const MAX_FRAME_SIZE = 16 * 1024 * 1024; // 16MB
export const HEADER_SIZE = 5; // 1 byte type + 4 bytes length
// #1198: cap on the replay payload a shellper sends on (re)connection. Kept
// well under MAX_FRAME_SIZE so a REPLAY frame can never be one the peer's
// parser must drop. When a session's replay outgrows this, the most recent
// bytes are sent (see ShellperProcess.handleHello).
export const REPLAY_PAYLOAD_MAX = 8 * 1024 * 1024; // 8MB

// --- Allowed Signals ---

export const ALLOWED_SIGNALS = new Set([
  1, // SIGHUP
  2, // SIGINT
  9, // SIGKILL
  15, // SIGTERM
  28, // SIGWINCH
]);

// --- Typed Message Interfaces ---

export interface ResizeMessage {
  cols: number;
  rows: number;
}

export interface SignalMessage {
  signal: number;
}

export interface ExitMessage {
  code: number | null;
  signal: string | null;
}

/** Issue #2234: what a GAP frame says about the output dropped before it. */
export interface GapMessage {
  droppedBytes: number;
  droppedFrames: number;
}

export interface HelloMessage {
  version: number;
  clientType: 'tower' | 'terminal';
  /**
   * Per-session secret (Spec 1658), sent only to a Windows shellper. Other local
   * users can open a named pipe by name, so a Windows shellper writes nothing to
   * a connection and acts on none of its frames until a HELLO carries this. POSIX
   * HELLO frames never include it: the owner-only socket is the access control.
   */
  secret?: string;
}

export interface WelcomeMessage {
  version: number;
  pid: number;
  cols: number;
  rows: number;
  startTime: number;
  /**
   * Epoch (ms) of the most recent PTY byte the shellper has seen.
   *
   * Optional for backward compatibility: a Tower talking to an older
   * shellper that doesn't send the field treats it as missing and falls
   * back to construct-time `Date.now()`. The new shellper sends it on
   * every WELCOME, including reconnects — so Tower hydrates its own
   * `lastDataAt` to the genuine last-activity moment across Tower
   * restarts (which discard the in-memory value but leave the shellper
   * process running and still tracking).
   */
  lastDataAt?: number;
  /**
   * Whether this shellper guarantees sending a REPLAY frame immediately
   * after WELCOME, even when the replay buffer is empty (#1215).
   *
   * Optional for backward compatibility, same pattern as `lastDataAt`: an
   * older shellper doesn't know this field exists and simply omits it,
   * which Tower treats as `false` — it only sends REPLAY when it has
   * buffered data, so `waitForReplay()` can't assume an empty reply is
   * coming and must fall back to a short bounded wait instead of the full
   * timeout. The behavior itself (`#1198`, commit `7a2f8053`) predates this
   * flag; this just makes it discoverable by the client instead of PROTOCOL_VERSION.
   */
  alwaysSendsReplay?: boolean;
  /**
   * Issue #2234: this shellper queues output to Tower rather than dropping it, and sends a GAP
   * frame when it ever has to drop some. An older shellper omits it (Tower treats that as false):
   * it drops output under backpressure without saying so, so Tower cannot trust its copy of a
   * screen that has lost an input box the gate had read.
   */
  reportsGaps?: boolean;
  /**
   * The command this shellper actually spawned its PTY with — argv[0] in
   * `command`, argv[1..] in `args` (PIR #1475).
   *
   * This is the AUTHORITATIVE statement of a session's app identity, which
   * drives the render-gate's classifier-profile lookup (`resolveProfile`) and
   * therefore whether `afx send <agent>` can deliver. Tower previously had to
   * infer identity from the launch command it *asked for* and persisted
   * (`terminal_sessions.command`, Spec 1313 migration v16); this is what the
   * PTY-owning process actually *ran*. Sent on every WELCOME, including
   * reconnects, and re-read from the live PTY after a SPAWN replacement — so a
   * relaunched session reports its current argv, not its original one.
   *
   * Optional for backward compatibility, same pattern as `lastDataAt` and
   * `alwaysSendsReplay`, and for the same load-bearing reason: `PROTOCOL_VERSION`
   * is deliberately NOT bumped for this. `ShellperClient` rejects any shellper
   * whose version is LOWER than Tower's, so a bump would disconnect every live
   * pre-upgrade shellper on the first Tower restart after an upgrade — killing
   * running sessions. An older shellper simply omits these, and Tower falls back
   * to the persisted command (the Spec 1313 SSOT + its legacy self-heal).
   *
   * The two fields are one capability: a consumer must accept or reject them
   * TOGETHER (see `ShellperClient`'s hydration), never mixing a valid command
   * with a garbage args array.
   */
  command?: string;
  /** argv[1..] of the spawned PTY — paired with {@link WelcomeMessage.command}. */
  args?: string[];
  /**
   * The shellper's own PID and session id (Spec 1658), sent only by a Windows
   * shellper, and only after an authenticated HELLO. `pid` above is the PTY
   * child, not the shellper. On Windows these two fields are the reconnect
   * identity check: Tower compares them with its DB row instead of comparing
   * process start times. POSIX WELCOME frames never include them.
   */
  shellperPid?: number;
  /** The shellper session id, paired with {@link WelcomeMessage.shellperPid}. */
  sessionId?: string;
}

export interface SpawnMessage {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
}

// --- Exit Classification ---

/**
 * Issue #1241: whether an exit was the user's own choice (double Ctrl+C,
 * `/quit`, any clean shutdown) rather than a crash or a kill. Auto-restart
 * exists for unnatural exits only — respawning after a deliberate quit
 * overrides the user's decision, and a ~2s respawn can collide with the dying
 * predecessor's session lock (the #1224 family).
 *
 * The code alone is NOT sufficient: node-pty reports a signal death as exit
 * code 0 with the signal number attached (verified: SIGKILL →
 * `{exitCode: 0, signal: 9}`), and `ShellperProcess` stringifies that field
 * before it reaches the EXIT frame. So a deliberate exit is code 0 *and* no
 * signal, where "no signal" is null/absent, '' or '0'.
 */
export function isDeliberateExit(exit: { code: number | null; signal?: string | null }): boolean {
  if (exit.code !== 0) return false;
  const signal = exit.signal;
  return signal === null || signal === undefined || signal === '' || signal === '0';
}

// --- Frame Encoding ---

/**
 * Encode a frame with the given type and payload.
 */
export function encodeFrame(type: FrameTypeValue, payload: Buffer): Buffer {
  const frame = Buffer.allocUnsafe(HEADER_SIZE + payload.length);
  frame[0] = type;
  frame.writeUInt32BE(payload.length, 1);
  payload.copy(frame, HEADER_SIZE);
  return frame;
}

/** Encode a DATA frame (raw PTY bytes). */
export function encodeData(data: Buffer | string): Buffer {
  const buf = typeof data === 'string' ? Buffer.from(data, 'utf-8') : data;
  return encodeFrame(FrameType.DATA, buf);
}

/** Encode a RESIZE frame. */
export function encodeResize(msg: ResizeMessage): Buffer {
  return encodeFrame(FrameType.RESIZE, Buffer.from(JSON.stringify(msg)));
}

/** Encode a SIGNAL frame. */
export function encodeSignal(msg: SignalMessage): Buffer {
  return encodeFrame(FrameType.SIGNAL, Buffer.from(JSON.stringify(msg)));
}

/** Encode an EXIT frame. */
export function encodeExit(msg: ExitMessage): Buffer {
  return encodeFrame(FrameType.EXIT, Buffer.from(JSON.stringify(msg)));
}

/** Encode a REPLAY frame (raw bytes). */
export function encodeReplay(data: Buffer): Buffer {
  return encodeFrame(FrameType.REPLAY, data);
}

/** Encode a PING frame. */
export function encodePing(): Buffer {
  return encodeFrame(FrameType.PING, Buffer.alloc(0));
}

/** Encode a PONG frame. */
export function encodePong(): Buffer {
  return encodeFrame(FrameType.PONG, Buffer.alloc(0));
}

/** Encode a HELLO frame. */
export function encodeHello(msg: HelloMessage): Buffer {
  return encodeFrame(FrameType.HELLO, Buffer.from(JSON.stringify(msg)));
}

/** Encode a WELCOME frame. */
export function encodeWelcome(msg: WelcomeMessage): Buffer {
  return encodeFrame(FrameType.WELCOME, Buffer.from(JSON.stringify(msg)));
}

/** Encode a GAP frame (Issue #2234). */
export function encodeGap(msg: GapMessage): Buffer {
  return encodeFrame(FrameType.GAP, Buffer.from(JSON.stringify(msg)));
}

/** Encode a SPAWN frame. */
export function encodeSpawn(msg: SpawnMessage): Buffer {
  return encodeFrame(FrameType.SPAWN, Buffer.from(JSON.stringify(msg)));
}

// --- Parsed Frame ---

export interface ParsedFrame {
  type: FrameTypeValue | number; // number allows unknown types
  payload: Buffer;
}

// --- Streaming Frame Parser ---

/**
 * A Transform stream that parses the binary frame protocol.
 *
 * Input: raw socket data (may be fragmented across chunks)
 * Output: ParsedFrame objects (in objectMode)
 *
 * An oversized frame (declared payload > MAX_FRAME_SIZE) is NOT a stream
 * error: it is discarded incrementally and surfaced via a 'frame-skipped'
 * event ({ type, size }), and parsing continues with the next frame. #1198:
 * a long-lived shellper's replay buffer can legitimately outgrow the cap;
 * treating that as fatal killed the connection deterministically on every
 * reconnect and cascaded into orphaned/killed sessions.
 */
export class FrameParser extends Transform {
  private chunks: Buffer[] = [];
  private bufferedLength = 0;
  // Bytes of an oversized frame's payload still to be dropped (#1198).
  private discardRemaining = 0;

  constructor() {
    super({ readableObjectMode: true });
  }

  _transform(chunk: Buffer, _encoding: BufferEncoding, callback: TransformCallback): void {
    this.chunks.push(chunk);
    this.bufferedLength += chunk.length;

    try {
      this.drainFrames();
      callback();
    } catch (err) {
      callback(err as Error);
    }
  }

  _flush(callback: TransformCallback): void {
    if (this.bufferedLength > 0) {
      callback(
        new Error(`Incomplete frame: ${this.bufferedLength} bytes remaining at end of stream`),
      );
    } else {
      callback();
    }
  }

  private drainFrames(): void {
    while (true) {
      // Finish dropping an oversized frame's payload before parsing resumes.
      if (this.discardRemaining > 0) {
        const drop = Math.min(this.discardRemaining, this.bufferedLength);
        if (drop > 0) {
          this.discard(drop);
          this.discardRemaining -= drop;
        }
        if (this.discardRemaining > 0) {
          return; // wait for more data to drop
        }
      }

      if (this.bufferedLength < HEADER_SIZE) {
        return;
      }

      // Peek at the header without consuming
      const header = this.peek(HEADER_SIZE);
      const payloadLength = header.readUInt32BE(1);

      if (payloadLength > MAX_FRAME_SIZE) {
        // #1198: drop the frame, keep the stream. The consumer learns what
        // was lost via 'frame-skipped' and decides how to degrade (for a
        // REPLAY, the terminal repaints via the post-connect resize nudge).
        this.emit('frame-skipped', { type: header[0], size: payloadLength });
        this.discard(HEADER_SIZE);
        this.discardRemaining = payloadLength;
        continue;
      }

      const totalLength = HEADER_SIZE + payloadLength;
      if (this.bufferedLength < totalLength) {
        // Need more data
        return;
      }

      // Consume the full frame
      const frameData = this.consume(totalLength);
      const type = frameData[0] as FrameTypeValue | number;
      const payload = frameData.subarray(HEADER_SIZE);

      this.push({ type, payload } satisfies ParsedFrame);
    }
  }

  /** Drop n buffered bytes without materializing them (n <= bufferedLength). */
  private discard(n: number): void {
    let remaining = n;
    while (remaining > 0 && this.chunks.length > 0) {
      const head = this.chunks[0];
      if (head.length <= remaining) {
        remaining -= head.length;
        this.chunks.shift();
      } else {
        this.chunks[0] = head.subarray(remaining);
        remaining = 0;
      }
    }
    this.bufferedLength -= n;
  }

  private peek(n: number): Buffer {
    if (this.chunks.length === 1 && this.chunks[0].length >= n) {
      return this.chunks[0].subarray(0, n);
    }
    // Slow path: concat needed bytes
    const parts: Buffer[] = [];
    let remaining = n;
    for (const chunk of this.chunks) {
      if (remaining <= 0) break;
      const take = Math.min(chunk.length, remaining);
      parts.push(chunk.subarray(0, take));
      remaining -= take;
    }
    return Buffer.concat(parts);
  }

  private consume(n: number): Buffer {
    if (this.chunks.length === 1 && this.chunks[0].length === n) {
      const buf = this.chunks[0];
      this.chunks = [];
      this.bufferedLength = 0;
      return buf;
    }

    if (this.chunks.length === 1 && this.chunks[0].length > n) {
      const buf = this.chunks[0].subarray(0, n);
      this.chunks[0] = this.chunks[0].subarray(n);
      this.bufferedLength -= n;
      return Buffer.from(buf); // Copy so subarray doesn't pin original
    }

    // Slow path: gather from multiple chunks
    const result = Buffer.allocUnsafe(n);
    let offset = 0;
    let remaining = n;

    while (remaining > 0) {
      const chunk = this.chunks[0];
      const take = Math.min(chunk.length, remaining);
      chunk.copy(result, offset, 0, take);
      offset += take;
      remaining -= take;

      if (take === chunk.length) {
        this.chunks.shift();
      } else {
        this.chunks[0] = chunk.subarray(take);
      }
    }

    this.bufferedLength -= n;
    return result;
  }
}

/**
 * Create a streaming frame parser.
 * Convenience factory matching the plan's API.
 */
export function createFrameParser(): FrameParser {
  return new FrameParser();
}

// --- JSON Payload Helpers ---

const KNOWN_FRAME_TYPES = new Set(Object.values(FrameType));

/** Check if a frame type is a known type. */
export function isKnownFrameType(type: number): type is FrameTypeValue {
  return KNOWN_FRAME_TYPES.has(type as FrameTypeValue);
}

/**
 * Parse a JSON payload from a control frame.
 * Throws on invalid JSON.
 */
export function parseJsonPayload<T>(payload: Buffer): T {
  return JSON.parse(payload.toString('utf-8')) as T;
}
