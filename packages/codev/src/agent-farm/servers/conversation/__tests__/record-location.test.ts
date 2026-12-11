/**
 * Spec 2136, phase 2: where a session record may be read from (R3.1). Real files and symbolic
 * links in a temporary directory; nothing under the real Claude home is touched.
 */

import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { encodeClaudeProjectDir, findSessionFile } from '../../../utils/claude-session-discovery.js';
import { acceptReportedRecord, claudeHome, discoverRecord } from '../record-location.js';

const SESSION = '7c1d0e2f-2136-4b3a-9d8c-0000000000a1';
const RECORD = `${SESSION}.jsonl`;
/** Symbolic links need a privilege on Windows; those cases run on POSIX. */
const links = process.platform === 'win32' ? it.skip : it;

let root: string;
let home: string;
let projects: string;

function file(path: string): string {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, '{}\n');
  return path;
}

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'spec-2136-location-')));
  home = join(root, 'claude-home');
  projects = join(home, 'projects');
  mkdirSync(projects, { recursive: true });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('claudeHome', () => {
  it('is CLAUDE_CONFIG_DIR when set, else ~/.claude', () => {
    expect(claudeHome({ CLAUDE_CONFIG_DIR: '/opt/claude-config' }, '/home/someone')).toBe(resolve('/opt/claude-config'));
    expect(claudeHome({}, '/home/someone')).toBe(join('/home/someone', '.claude'));
    expect(claudeHome({ CLAUDE_CONFIG_DIR: '' }, '/home/someone')).toBe(join('/home/someone', '.claude'));
  });
});

describe('acceptReportedRecord', () => {
  it('accepts a record directly inside a project directory, as its resolved path', () => {
    const path = file(join(projects, '-work-project', RECORD));
    expect(acceptReportedRecord(path, SESSION, home)).toEqual({ path });
  });

  it('refuses a relative path, a missing file and the wrong name', () => {
    file(join(projects, '-work-project', RECORD));
    expect(acceptReportedRecord(join('projects', '-work-project', RECORD), SESSION, home)).toEqual({ rejected: 'not-absolute' });
    expect(acceptReportedRecord(join(projects, '-work-project', 'f0000000-0000-4000-8000-000000000000.jsonl'), SESSION, home)).toEqual({ rejected: 'not-found' });
    const other = file(join(projects, '-work-project', 'other.jsonl'));
    expect(acceptReportedRecord(other, SESSION, home)).toEqual({ rejected: 'wrong-name' });
    expect(acceptReportedRecord(join(projects, '-work-project', RECORD), 'another-session', home)).toEqual({ rejected: 'wrong-name' });
  });

  /** A folder without search permission: POSIX only, and not as root, who passes every permission. */
  const locked = process.platform === 'win32' || process.getuid?.() === 0 ? it.skip : it;
  locked('refuses a path it cannot resolve as unreadable, not as absent', () => {
    const path = file(join(projects, '-locked', RECORD));
    chmodSync(join(projects, '-locked'), 0o000);
    try {
      expect(acceptReportedRecord(path, SESSION, home)).toEqual({ rejected: 'unreadable' });
    } finally {
      chmodSync(join(projects, '-locked'), 0o755);
    }
  });

  it('refuses a directory named like a record', () => {
    const path = join(projects, '-work-project', RECORD);
    mkdirSync(path, { recursive: true });
    expect(acceptReportedRecord(path, SESSION, home)).toEqual({ rejected: 'not-a-file' });
  });

  it('refuses a record one level too deep, or directly in projects, or outside it', () => {
    expect(acceptReportedRecord(file(join(projects, '-work', 'nested', RECORD)), SESSION, home)).toEqual({ rejected: 'outside-projects' });
    expect(acceptReportedRecord(file(join(projects, RECORD)), SESSION, home)).toEqual({ rejected: 'outside-projects' });
    expect(acceptReportedRecord(file(join(root, 'elsewhere', RECORD)), SESSION, home)).toEqual({ rejected: 'outside-projects' });
  });

  it('refuses every record when the Claude home has no projects directory', () => {
    const path = file(join(projects, '-work-project', RECORD));
    expect(acceptReportedRecord(path, SESSION, join(root, 'no-such-home'))).toEqual({ rejected: 'outside-projects' });
  });

  links('accepts a link inside projects that leads to a record inside projects', () => {
    const target = file(join(projects, '-work-b', RECORD));
    const link = join(projects, '-work-a', RECORD);
    mkdirSync(join(projects, '-work-a'));
    symlinkSync(target, link);
    expect(acceptReportedRecord(link, SESSION, home)).toEqual({ path: target });
  });

  links('refuses a link inside projects that leads outside', () => {
    const target = file(join(root, 'outside', '-work', RECORD));
    mkdirSync(join(projects, '-work-a'));
    const link = join(projects, '-work-a', RECORD);
    symlinkSync(target, link);
    expect(acceptReportedRecord(link, SESSION, home)).toEqual({ rejected: 'outside-projects' });
  });

  links('refuses a project directory that is a link leading outside', () => {
    file(join(root, 'outside', '-work', RECORD));
    symlinkSync(join(root, 'outside', '-work'), join(projects, '-work-linked'));
    expect(acceptReportedRecord(join(projects, '-work-linked', RECORD), SESSION, home)).toEqual({ rejected: 'outside-projects' });
  });

  links('refuses a link named like the record that leads to another name', () => {
    const target = file(join(projects, '-work-b', 'other.jsonl'));
    mkdirSync(join(projects, '-work-a'));
    const link = join(projects, '-work-a', RECORD);
    symlinkSync(target, link);
    expect(acceptReportedRecord(link, SESSION, home)).toEqual({ rejected: 'wrong-name' });
  });

  links('accepts a record reported through a symlinked Claude home', () => {
    const path = file(join(projects, '-work-project', RECORD));
    const linkedHome = join(root, 'linked-home');
    symlinkSync(home, linkedHome);
    expect(acceptReportedRecord(join(linkedHome, 'projects', '-work-project', RECORD), SESSION, linkedHome)).toEqual({ path });
    expect(acceptReportedRecord(path, SESSION, linkedHome)).toEqual({ path });
  });
});

describe('discoverRecord', () => {
  it('finds the record where resume looks, under the given Claude home', () => {
    const cwd = join(root, 'work', 'project');
    mkdirSync(cwd, { recursive: true });
    const path = file(join(projects, encodeClaudeProjectDir(cwd), RECORD));
    expect(discoverRecord(cwd, SESSION, home)).toEqual({ path });
  });

  it('reports a record not found', () => {
    expect(discoverRecord(join(root, 'work', 'none'), SESSION, home)).toEqual({ rejected: 'not-found' });
  });

  links('applies the same check to what it finds', () => {
    const cwd = join(root, 'work', 'project');
    mkdirSync(cwd, { recursive: true });
    const target = file(join(root, 'outside', RECORD));
    mkdirSync(join(projects, encodeClaudeProjectDir(cwd)));
    symlinkSync(target, join(projects, encodeClaudeProjectDir(cwd), RECORD));
    expect(discoverRecord(cwd, SESSION, home)).toEqual({ rejected: 'outside-projects' });
  });
});

describe('findSessionFile', () => {
  it('looks under claudeDir when given, and under <homeDir>/.claude otherwise', () => {
    const cwd = join(root, 'work', 'project');
    mkdirSync(cwd, { recursive: true });
    const underConfig = file(join(projects, encodeClaudeProjectDir(cwd), RECORD));
    const underHome = file(join(root, 'user', '.claude', 'projects', encodeClaudeProjectDir(cwd), RECORD));
    expect(findSessionFile(cwd, SESSION, { claudeDir: home })).toBe(underConfig);
    expect(findSessionFile(cwd, SESSION, { homeDir: join(root, 'user') })).toBe(underHome);
    expect(findSessionFile(cwd, SESSION, { homeDir: join(root, 'user'), claudeDir: home })).toBe(underConfig);
  });
});
