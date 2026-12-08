// Experiment 2122: copied unchanged from the typing experiment's branch (builder/experiment-2116,
// apps/web/src/experiments/typing/sendLine.ts) for the chat wrapper's input box (send framing).
/**
 * Experiment 2116, candidate A: how a line from the input box reaches the agent. EXPERIMENT CODE.
 *
 * On the TYPED-INPUT path: data frames on the terminal's own websocket, which Tower hands to
 * `PtySession.handleUserInput`, exactly as it does keystrokes. Never the message path
 * (`/api/send` → mailbox → render gate): the line is the person's own typing, composed on the
 * device and released by their own Enter.
 *
 * Framed the way Tower frames a submission (`packages/codev/src/agent-farm/servers/message-write.ts`,
 * Issue #1567), because a burst of text hits the same TUI paste heuristics a delivered message does:
 *   - short, single line: one write, then `\r` after SIMPLE_ENTER_DELAY_MS;
 *   - multi-line or long: one bracketed paste (`\n` → `\r` inside, pieces of at most
 *     PASTE_CHUNK_BYTES), then `\r` after PASTE_ENTER_DELAY_MS, outside the bracket.
 * Bracketed only when the program enabled bracketed paste; otherwise it is sent as a terminal
 * pastes text, lines ending in `\r`.
 */

export const SIMPLE_ENTER_DELAY_MS = 50;
export const PASTE_ENTER_DELAY_MS = 80;
export const PASTE_CHUNK_BYTES = 512;
export const PASTE_CHUNK_GAP_MS = 5;
export const BRACKET_MIN_BYTES = 256;
const PASTE_BEGIN = '\x1b[200~';
const PASTE_END = '\x1b[201~';

export type Send = (data: string) => boolean;

export interface LineFrames {
  /** Pieces written in order, PASTE_CHUNK_GAP_MS apart. */
  pieces: string[];
  /** Delay before the trailing `\r`, or null for no Enter. */
  enterDelayMs: number | null;
}

function chunk(text: string, max: number): string[] {
  const out: string[] = [];
  const enc = new TextEncoder();
  let current = '';
  let bytes = 0;
  for (const ch of text) {
    const n = enc.encode(ch).length;
    if (bytes + n > max && current) {
      out.push(current);
      current = '';
      bytes = 0;
    }
    current += ch;
    bytes += n;
  }
  if (current) out.push(current);
  return out;
}

export function frameLine(text: string, opts: { bracketed: boolean; submit: boolean }): LineFrames {
  const multiLine = text.includes('\n');
  const long = new TextEncoder().encode(text).length > BRACKET_MIN_BYTES;
  const body = text.replace(/\r?\n/g, '\r');
  const enter = (ms: number) => (opts.submit ? ms : null);
  if (!multiLine && !long) {
    return { pieces: body ? [body] : [], enterDelayMs: enter(SIMPLE_ENTER_DELAY_MS) };
  }
  if (opts.bracketed) {
    const stripped = body.split(PASTE_BEGIN).join('').split(PASTE_END).join('');
    return { pieces: chunk(PASTE_BEGIN + stripped + PASTE_END, PASTE_CHUNK_BYTES), enterDelayMs: enter(PASTE_ENTER_DELAY_MS) };
  }
  return { pieces: chunk(body, PASTE_CHUNK_BYTES), enterDelayMs: enter(PASTE_ENTER_DELAY_MS) };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Write the frames; false as soon as a write could not be sent (socket not open). */
export async function sendFrames(send: Send, frames: LineFrames): Promise<boolean> {
  for (let i = 0; i < frames.pieces.length; i++) {
    if (i > 0) await sleep(PASTE_CHUNK_GAP_MS);
    if (!send(frames.pieces[i])) return false;
  }
  if (frames.enterDelayMs !== null) {
    if (frames.pieces.length) await sleep(frames.enterDelayMs);
    if (!send('\r')) return false;
  }
  return true;
}
