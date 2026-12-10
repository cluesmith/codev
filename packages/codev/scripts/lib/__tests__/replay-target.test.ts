/**
 * Spec 2136: the replay script reaches only a scratch Tower (`replay-target.mts`). The person's home
 * here is a temporary folder (opaque: `os.tmpdir()`), never the real one.
 */

import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkReplayTarget } from '../replay-target.mjs';

describe('the replay target', () => {
  let root: string;
  let person: string;
  let state: string;
  let home: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'replay-target-'));
    person = join(root, 'person');
    mkdirSync(join(person, '.agent-farm'), { recursive: true });
    mkdirSync(join(person, '.claude'), { recursive: true });
    state = join(root, 'scratch', 'agent-farm');
    home = join(root, 'scratch', 'home');
    mkdirSync(state, { recursive: true });
    mkdirSync(home, { recursive: true });
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('accepts a scratch Tower: its own port, state directory and HOME', () => {
    const target = checkReplayTarget({ port: '4871', state, home }, person);
    expect(target.port).toBe(4871);
  });

  it('refuses port 4100, and anything that is not a port', () => {
    expect(() => checkReplayTarget({ port: '4100', state, home }, person)).toThrow(/4100/);
    for (const port of [undefined, '', '0', '65536', '48a1', '-1']) {
      expect(() => checkReplayTarget({ port, state, home }, person)).toThrow(/--port/);
    }
  });

  it('refuses the default state directory, a folder inside it, one holding it, and a link to it', () => {
    const inside = join(person, '.agent-farm', 'nested');
    mkdirSync(inside);
    const link = join(root, 'link-to-default');
    symlinkSync(join(person, '.agent-farm'), link);
    for (const refused of [join(person, '.agent-farm'), inside, person, link]) {
      expect(() => checkReplayTarget({ port: '4871', state: refused, home }, person)).toThrow(/default state directory/);
    }
  });

  it("refuses the person's home, a HOME holding it, a HOME whose .claude is the person's, and one inside it", () => {
    expect(() => checkReplayTarget({ port: '4871', state, home: person }, person)).toThrow(/own home/);
    // A HOME holding the person's home (as `/Users` holds theirs) is refused as their home is, up to
    // the root of its drive (`/`; on Windows `C:\`, as `/` there is the current drive's).
    expect(() => checkReplayTarget({ port: '4871', state, home: root }, person)).toThrow(/holds the person's own home/);
    expect(() => checkReplayTarget({ port: '4871', state, home: parse(person).root }, person)).toThrow(/holds the person's own home/);
    const linked = join(root, 'linked-home');
    mkdirSync(linked);
    symlinkSync(join(person, '.claude'), join(linked, '.claude'));
    expect(() => checkReplayTarget({ port: '4871', state, home: linked }, person)).toThrow(/\.claude/);
    const inside = join(person, '.claude', 'home');
    mkdirSync(inside);
    expect(() => checkReplayTarget({ port: '4871', state, home: inside }, person)).toThrow(/\.claude/);
  });

  it('refuses relative or missing directories', () => {
    expect(() => checkReplayTarget({ port: '4871', state: 'agent-farm', home }, person)).toThrow(/--state/);
    expect(() => checkReplayTarget({ port: '4871', state, home: undefined }, person)).toThrow(/--home/);
  });
});
