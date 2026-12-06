/**
 * Spec 2093 (R5): finding where a session record file's window begins without reading the file.
 *
 * The files are append-only, and the lines that are counted (Claude's assistant lines, Codex's
 * `token_count` lines) are in time order. Other lines need not be: Claude's user and attachment
 * lines can carry a time hours before the line above them. So the search looks only at counted
 * lines: the file's first counted line (when it is inside the window, the whole file is), then a
 * binary search on byte offsets, each probe reading forward from its offset to the next counted
 * line, then a short scan to the first counted line inside the window. Probes that are out of time
 * order with each other mark the file unordered, and it is read from its start instead.
 *
 * A probe reads at most {@link PROBE_LIMIT_BYTES}; one that finds no line start, or no counted line,
 * within it ends the search where it stands, which is still a line start before the window.
 */

/** A file opened for reading: its size when listed, and reads at a position. */
export interface ByteFile {
  size: number;
  /** Up to `length` bytes at `position`; fewer at the file's end. */
  read(position: number, length: number): Promise<Buffer>;
}

/** A probe reads forward in steps of this. */
export const PROBE_STEP_BYTES = 16 * 1024;
/** A probe reads no further than this. */
export const PROBE_LIMIT_BYTES = 1024 * 1024;
/** The search stops once its range is this narrow, and scans the rest. */
export const SEEK_SPAN_BYTES = 64 * 1024;
/** Reading back from a position goes no further than this. */
export const READ_BACK_LIMIT_BYTES = 1024 * 1024;

const NEWLINE = 0x0a;

/** A complete line: its text's bytes, and where it starts and ends (just past its newline). */
export interface FileLine {
  bytes: Buffer;
  start: number;
  end: number;
}

/**
 * Visit the complete lines starting at `from` (a line start), in order, until `visit` returns true
 * (`'stopped'`), a line would start at or past `until` (`'until'`), more than `limit` bytes have
 * been read (`'limit'`), or the file ends (`'eof'`; a last line without its newline is not visited).
 */
export async function scanLines(
  file: ByteFile,
  from: number,
  until: number,
  limit: number,
  visit: (line: FileLine) => boolean,
): Promise<'stopped' | 'until' | 'limit' | 'eof'> {
  let lineStart = from;
  let readAt = from;
  let carry: Buffer[] = [];
  while (true) {
    if (lineStart >= until) return 'until';
    if (readAt - from >= limit) return 'limit';
    if (readAt >= file.size) return 'eof';
    const chunk = await file.read(readAt, Math.min(PROBE_STEP_BYTES, file.size - readAt));
    if (chunk.length === 0) return 'eof';
    let at = 0;
    let newline = chunk.indexOf(NEWLINE);
    while (newline !== -1) {
      const bytes = carry.length > 0 ? Buffer.concat([...carry, chunk.subarray(at, newline)]) : chunk.subarray(at, newline);
      carry = [];
      const line = { bytes, start: lineStart, end: readAt + newline + 1 };
      if (visit(line)) return 'stopped';
      lineStart = line.end;
      if (lineStart >= until) return 'until';
      at = newline + 1;
      newline = chunk.indexOf(NEWLINE, at);
    }
    if (at < chunk.length) carry.push(chunk.subarray(at));
    readAt += chunk.length;
  }
}

/** The first line start at or after `position`; null when none is found within the limit or before the end. */
async function lineStartFrom(file: ByteFile, position: number): Promise<number | null> {
  if (position === 0) return 0;
  let readAt = position - 1;
  while (readAt < file.size && readAt - position < PROBE_LIMIT_BYTES) {
    const chunk = await file.read(readAt, Math.min(PROBE_STEP_BYTES, file.size - readAt));
    if (chunk.length === 0) return null;
    const newline = chunk.indexOf(NEWLINE);
    if (newline !== -1) return readAt + newline + 1;
    readAt += chunk.length;
  }
  return null;
}

/** A counted line a probe found. */
interface Probe {
  start: number;
  end: number;
  at: number;
}

export interface SeekResult {
  /** Where to start reading: a line start; the first counted line in the window when it was found. */
  offset: number;
  /** False when the probes found counted lines out of time order: read the file from its start. */
  ordered: boolean;
}

/**
 * Where the window starting at `windowStart` begins in `file`. `countedAt` gives a counted line's
 * time (epoch ms), or null for any other line.
 */
export async function seekWindowStart(
  file: ByteFile,
  windowStart: number,
  countedAt: (line: Buffer) => number | null,
): Promise<SeekResult> {
  const probes: Array<{ start: number; at: number }> = [];
  // The file's first counted line: when it is inside the window, so is every line after it.
  let head = null as Probe | null;
  const headEnded = await scanLines(file, 0, file.size, PROBE_LIMIT_BYTES, (line) => {
    const at = countedAt(line.bytes);
    if (at !== null) head = { start: line.start, end: line.end, at };
    return at !== null;
  });
  if (head !== null && head.at >= windowStart) return { offset: head.start, ordered: true };
  // No counted line in the whole (short) file: read it all, so its lines are seen for what they are.
  if (head === null && headEnded !== 'limit') return { offset: 0, ordered: true };

  // Invariant: every counted line before `lo` is older than the window, and every counted line
  // starting at or after `hi` is inside it. `lo` is always a line start.
  let lo = 0;
  let hi = file.size;
  if (head !== null) {
    probes.push({ start: head.start, at: head.at });
    lo = head.end;
  }
  while (hi - lo > SEEK_SPAN_BYTES) {
    const mid = lo + Math.floor((hi - lo) / 2);
    const start = await lineStartFrom(file, mid);
    if (start === null) {
      // No newline after `mid` within the limit: a very long line, or the file's last line.
      if (mid + PROBE_LIMIT_BYTES < file.size) break;
      hi = mid;
      continue;
    }
    if (start >= hi) {
      // No line starts between `mid` and `hi`.
      hi = mid;
      continue;
    }
    let probe = null as Probe | null;
    const ended = await scanLines(file, start, hi, PROBE_LIMIT_BYTES, (line) => {
      const at = countedAt(line.bytes);
      if (at === null) return false;
      probe = { start: line.start, end: line.end, at };
      return true;
    });
    if (probe === null) {
      if (ended === 'limit') break;
      // No counted line between `mid` and `hi`.
      hi = mid;
      continue;
    }
    probes.push({ start: probe.start, at: probe.at });
    if (probe.at < windowStart) lo = probe.end;
    else hi = mid;
  }
  probes.sort((a, b) => a.start - b.start);
  for (let i = 1; i < probes.length; i++) {
    if (probes[i].at < probes[i - 1].at) return { offset: 0, ordered: false };
  }

  // From `lo`, the first counted line inside the window; past the last complete line when none is.
  let offset = lo;
  let found = false as boolean;
  const ended = await scanLines(file, lo, file.size, PROBE_LIMIT_BYTES + SEEK_SPAN_BYTES, (line) => {
    const at = countedAt(line.bytes);
    if (at !== null && at >= windowStart) {
      offset = line.start;
      found = true;
      return true;
    }
    offset = line.end;
    return false;
  });
  // A scan that ran out before the window's first counted line starts reading where the search ended.
  if (!found && ended === 'limit') offset = lo;
  return { offset, ordered: true };
}

/**
 * The last line before `position` (a line start) that `pick` returns a value for, reading back in
 * steps of {@link PROBE_STEP_BYTES}. `{ found: null }` when the file's start is reached without
 * one; `'limit'` when {@link READ_BACK_LIMIT_BYTES} were read without reaching it.
 */
export async function lastLineBefore<T>(
  file: ByteFile,
  position: number,
  pick: (line: Buffer) => T | null,
): Promise<{ found: T | null } | 'limit'> {
  let end = position;
  let carry: Buffer = Buffer.alloc(0);
  while (end > 0) {
    if (position - end >= READ_BACK_LIMIT_BYTES) return 'limit';
    const step = Math.min(PROBE_STEP_BYTES, end);
    const start = end - step;
    const chunk = await file.read(start, step);
    const data = Buffer.concat([chunk, carry]);
    end = start;
    // The bytes up to the first newline may belong to a line that began before this step.
    let lines = data;
    if (start > 0) {
      const newline = data.indexOf(NEWLINE);
      if (newline === -1) {
        carry = data;
        continue;
      }
      carry = data.subarray(0, newline + 1);
      lines = data.subarray(newline + 1);
    } else {
      carry = Buffer.alloc(0);
    }
    // `lines` ends with a newline (or is empty): every piece but the last is a complete line.
    const pieces: Buffer[] = [];
    let at = 0;
    let newline = lines.indexOf(NEWLINE);
    while (newline !== -1) {
      pieces.push(lines.subarray(at, newline));
      at = newline + 1;
      newline = lines.indexOf(NEWLINE, at);
    }
    for (let i = pieces.length - 1; i >= 0; i--) {
      const value = pick(pieces[i]);
      if (value !== null) return { found: value };
    }
  }
  return { found: null };
}
