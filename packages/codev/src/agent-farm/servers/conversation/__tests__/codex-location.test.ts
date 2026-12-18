/**
 * Spec 2410, R5.2 (SC-REC-1): where a Codex record may be. A reported path is accepted only when, every
 * link resolved, it is a regular file named for the session directly inside
 * `<Codex home>/sessions/YYYY/MM/DD/`; everything else is refused by a reason that is counted.
 */

import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { acceptCodexRecord } from '../harnesses/codex/location.js';

const SESSION = '019b2410-0000-7000-8000-00000000c0de';
const OTHER = '019b2410-0000-7000-8000-0000000001e9';
const NAME = `rollout-2026-12-16T10-00-00-${SESSION}.jsonl`;

const links = process.platform === 'win32' ? it.skip : it;
const locked = process.platform === 'win32' || process.getuid?.() === 0 ? it.skip : it;

let root: string;
let home: string;
let day: string;

function place(dir: string, name: string): string {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  writeFileSync(path, '{}\n');
  return path;
}

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'spec-2410-codex-location-')));
  home = join(root, 'codex-home');
  day = join(home, 'sessions', '2026', '12', '16');
  mkdirSync(day, { recursive: true });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('a Codex record, accepted (R5.2)', () => {
  it('in sessions/YYYY/MM/DD, named for the session', () => {
    const path = place(day, NAME);
    expect(acceptCodexRecord(path, SESSION, home)).toEqual({ path });
  });

  it("in its second form, a new file of the same session after an edit of an earlier message", () => {
    const path = place(day, `rollout-2026-12-16T10-05-00-${SESSION}_019b2410-0000-7000-8000-0000000000e1.jsonl`);
    expect(acceptCodexRecord(path, SESSION, home)).toEqual({ path });
  });

  links('through a symlinked Codex home, and a link inside it leading to a record inside it', () => {
    const path = place(day, NAME);
    const linkedHome = join(root, 'linked-home');
    symlinkSync(home, linkedHome);
    expect(acceptCodexRecord(join(linkedHome, 'sessions', '2026', '12', '16', NAME), SESSION, home)).toEqual({ path });
    expect(acceptCodexRecord(path, SESSION, linkedHome)).toEqual({ path });
    const link = join(root, 'elsewhere.jsonl');
    symlinkSync(path, link);
    expect(acceptCodexRecord(link, SESSION, home)).toEqual({ path });
  });
});

describe('a Codex record, refused by reason (R5.2)', () => {
  it('a relative path', () => {
    expect(acceptCodexRecord(`sessions/2026/12/16/${NAME}`, SESSION, home)).toEqual({ rejected: 'not-absolute' });
  });

  it('nothing there', () => {
    expect(acceptCodexRecord(join(day, NAME), SESSION, home)).toEqual({ rejected: 'not-found' });
  });

  it('outside the sessions tree: in the home, in another folder, and in no day folder', () => {
    expect(acceptCodexRecord(place(home, NAME), SESSION, home)).toEqual({ rejected: 'outside-sessions' });
    expect(acceptCodexRecord(place(join(root, 'other'), NAME), SESSION, home)).toEqual({ rejected: 'outside-sessions' });
    expect(acceptCodexRecord(place(join(home, 'sessions', '2026', '12'), NAME), SESSION, home)).toEqual({ rejected: 'outside-sessions' });
    expect(acceptCodexRecord(place(join(day, 'deeper'), NAME), SESSION, home)).toEqual({ rejected: 'outside-sessions' });
    expect(acceptCodexRecord(place(join(home, 'sessions', '26', '12', '16'), NAME), SESSION, home)).toEqual({ rejected: 'outside-sessions' });
  });

  it('a Codex home with no sessions folder', () => {
    const bare = join(root, 'bare-home');
    mkdirSync(bare);
    expect(acceptCodexRecord(place(day, NAME), SESSION, bare)).toEqual({ rejected: 'outside-sessions' });
  });

  links('a link inside the sessions tree leading outside it', () => {
    const outside = place(join(root, 'outside'), NAME);
    const link = join(day, `rollout-2026-12-16T10-00-01-${SESSION}.jsonl`);
    symlinkSync(outside, link);
    expect(acceptCodexRecord(link, SESSION, home)).toEqual({ rejected: 'outside-sessions' });
  });

  it('an archived record', () => {
    const path = place(join(home, 'archived_sessions'), NAME);
    expect(acceptCodexRecord(path, SESSION, home)).toEqual({ rejected: 'archived' });
  });

  it('a compressed record', () => {
    const path = place(day, `${NAME}.zst`);
    expect(acceptCodexRecord(path, SESSION, home)).toEqual({ rejected: 'compressed' });
  });

  it("another session's record, and a file not named as a record", () => {
    expect(acceptCodexRecord(place(day, `rollout-2026-12-16T10-00-00-${OTHER}.jsonl`), SESSION, home)).toEqual({ rejected: 'wrong-name' });
    expect(acceptCodexRecord(place(day, `${SESSION}.jsonl`), SESSION, home)).toEqual({ rejected: 'wrong-name' });
    expect(acceptCodexRecord(place(day, `rollout-${SESSION}.jsonl`), SESSION, home)).toEqual({ rejected: 'wrong-name' });
  });

  it('a directory named as a record', () => {
    const path = join(day, NAME);
    mkdirSync(path);
    expect(acceptCodexRecord(path, SESSION, home)).toEqual({ rejected: 'not-a-file' });
  });

  locked('a path that cannot be resolved for another reason than absence', () => {
    const shut = join(day, 'shut');
    mkdirSync(shut);
    chmodSync(shut, 0o000);
    try {
      expect(acceptCodexRecord(join(shut, NAME), SESSION, home)).toEqual({ rejected: 'unreadable' });
    } finally {
      chmodSync(shut, 0o755);
    }
  });
});
