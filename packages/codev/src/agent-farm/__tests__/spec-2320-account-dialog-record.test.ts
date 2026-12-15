/**
 * Spec 2320 (R9): the record file of an answer to the account dialog.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AccountDialogRecord, accountDialogRecordPath } from '../servers/account-dialog/record.js';
import { sweepSessionLogs } from '../servers/session-log-sweep.js';

const posix = process.platform !== 'win32';
let root: string;
let logDir: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2320-record-'));
  logDir = path.join(root, 'logs');
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const file = (): string => accountDialogRecordPath(logDir, 'term-1');
const open = (): AccountDialogRecord => AccountDialogRecord.open(logDir, 'term-1', () => Date.UTC(2026, 0, 2, 3, 4, 5));

describe('Spec 2320 — the record', () => {
  it('is appended to, with the time on each line and the screen without its empty end', () => {
    const first = open();
    first.line('one');
    first.screen('The screen', ['a', '', 'b  ', '', '']);
    first.close();
    first.close();
    const second = open();
    second.line('two');
    second.close();
    expect(fs.readFileSync(file(), 'utf8')).toBe([
      '2026-01-02T03:04:05.000Z  one',
      '2026-01-02T03:04:05.000Z  The screen:',
      '    | a', '    | ', '    | b  ',
      '2026-01-02T03:04:05.000Z  two', '',
    ].join('\n'));
    expect(() => second.line('three')).toThrow(/closed/);
  });

  it.runIf(posix)('is the user\'s alone, also one that was not', () => {
    open().close();
    expect(fs.statSync(file()).mode & 0o777).toBe(0o600);
    fs.chmodSync(file(), 0o644);
    open().close();
    expect(fs.statSync(file()).mode & 0o777).toBe(0o600);
  });

  it('refuses a folder, a link and a pipe at its place, and does not wait on them', () => {
    fs.mkdirSync(file(), { recursive: true });
    expect(open).toThrow(/not an ordinary file/);
    fs.rmdirSync(file());
    if (!posix) return;
    fs.writeFileSync(path.join(root, 'target'), 'kept');
    fs.symlinkSync(path.join(root, 'target'), file());
    expect(open).toThrow(/not an ordinary file/);
    expect(fs.readFileSync(path.join(root, 'target'), 'utf8')).toBe('kept');
    fs.unlinkSync(file());
    execFileSync('mkfifo', [file()]);
    expect(open).toThrow(/not an ordinary file/);
  });

  it('goes with the folder\'s retention, counted from the last line added', () => {
    open().close();
    const day = 24 * 60 * 60 * 1000;
    const sweep = (now: number) => sweepSessionLogs({ logDir, retentionMs: 30 * day, activeSessionIds: ['term-1'], now }).deleted;
    expect(sweep(Date.now() + 29 * day)).toBe(0);
    expect(sweep(Date.now() + 31 * day)).toBe(1);
    expect(fs.existsSync(file())).toBe(false);
  });
});
