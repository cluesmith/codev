/**
 * The record of Tower answering Claude Code's account dialog (Spec 2320, R9).
 *
 * Little is known of what the dialog's "Continue, and don't ask again" does: its first real use showed a second,
 * confirming screen (Issue #2382). Each use is the proof, and this file is what it can be judged by: the screens
 * before and after, the confirming one included, each key and when it went, and where the terminal's own log
 * stood, so its exact bytes can be replayed. One file a terminal,
 * `account-dialog-<terminal id>.log` in the folder of the terminal logs, appended to. The name is one the
 * log sweep knows (`session-log-sweep.ts`), so it goes with the folder's retention.
 *
 * It names accounts beside a screen, so it is the user's alone (0600), which the terminal logs are not.
 * Every method throws when the file cannot be written: no key goes into the dialog without its record.
 */

import fs from 'node:fs';
import path from 'node:path';
import { isWindows } from '../../../lib/platform.js';

/** The record could not be opened or written: the one failure that leaves a dialog for want of its record. */
export class AccountDialogRecordError extends Error {}

const failed = (err: unknown): AccountDialogRecordError =>
  err instanceof AccountDialogRecordError ? err : new AccountDialogRecordError(err instanceof Error ? err.message : String(err));

/** The record file of a terminal. */
export function accountDialogRecordPath(logDir: string, terminalId: string): string {
  return path.join(logDir, `account-dialog-${terminalId}.log`);
}

export class AccountDialogRecord {
  private fd: number | null;

  private constructor(readonly file: string, fd: number, private readonly now: () => number) {
    this.fd = fd;
  }

  /** Open the terminal's record for appending, readable and writable by the user only. */
  static open(logDir: string, terminalId: string, now: () => number = Date.now): AccountDialogRecord {
    try {
      return AccountDialogRecord.opened(logDir, terminalId, now);
    } catch (err) {
      throw failed(err);
    }
  }

  private static opened(logDir: string, terminalId: string, now: () => number): AccountDialogRecord {
    const file = accountDialogRecordPath(logDir, terminalId);
    fs.mkdirSync(logDir, { recursive: true });
    // Looked at before it is opened: opening a pipe would wait for its reader, and a link could lead
    // anywhere.
    const there = fs.lstatSync(file, { throwIfNoEntry: false });
    if (there && !there.isFile()) throw new Error(`${file} is not an ordinary file`);
    const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT | (fs.constants.O_NOFOLLOW ?? 0), 0o600);
    try {
      // One that was there keeps its old access until this. Windows has no such bits: the folder's access holds.
      if (!isWindows()) fs.fchmodSync(fd, 0o600);
    } catch (err) {
      fs.closeSync(fd);
      throw err;
    }
    return new AccountDialogRecord(file, fd, now);
  }

  /** One line, with the time. */
  line(text: string): void {
    this.write(`${new Date(this.now()).toISOString()}  ${text}\n`);
  }

  /** The screen as text, its empty rows at the end left out. */
  screen(title: string, rows: readonly string[]): void {
    let end = rows.length;
    while (end > 0 && rows[end - 1].trim() === '') end--;
    this.line(`${title}:`);
    this.write(`${rows.slice(0, end).map((row) => `    | ${row}`).join('\n')}\n`);
  }

  close(): void {
    if (this.fd === null) return;
    fs.closeSync(this.fd);
    this.fd = null;
  }

  private write(text: string): void {
    if (this.fd === null) throw new AccountDialogRecordError(`${this.file} is closed`);
    try {
      fs.writeSync(this.fd, text);
    } catch (err) {
      throw failed(err);
    }
  }
}
