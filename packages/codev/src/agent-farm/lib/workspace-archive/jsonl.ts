/**
 * Spec 2104 (X7): a `.jsonl` transcript being written when a running workspace is exported
 * travels up to its last complete line, so the copy never holds a half-written record.
 */

import { closeSync, fstatSync, openSync, readSync } from 'node:fs';

const SCAN_CHUNK = 64 * 1024;

/**
 * The length of the file's first `size` bytes up to and including its last newline, or 0
 * when they hold no newline. Reads from the open descriptor, so the caller copies the
 * same file it measured.
 */
export function lastCompleteLineLengthOfFd(fd: number, size: number): number {
  const buf = Buffer.allocUnsafe(SCAN_CHUNK);
  let end = size;
  while (end > 0) {
    const start = Math.max(0, end - SCAN_CHUNK);
    const read = readSync(fd, buf, 0, end - start, start);
    const newline = buf.subarray(0, read).lastIndexOf(0x0a);
    if (newline >= 0) return start + newline + 1;
    end = start;
  }
  return 0;
}

/** `lastCompleteLineLengthOfFd` for the file at `path`, over its whole current size. */
export function lastCompleteLineLength(path: string): number {
  const fd = openSync(path, 'r');
  try {
    return lastCompleteLineLengthOfFd(fd, fstatSync(fd).size);
  } finally {
    closeSync(fd);
  }
}
