/**
 * Spec 2041 (test 9): `afx whoami` in the Machine Manager's terminal reports a third identity
 * type, `machine-manager`, with name and address `manager` and no workspace, in text and
 * `--json`. The two Tower-injected identity variables set together is an error, as is the
 * Machine Manager's set to a value Tower never writes; with neither, whoami behaves as before.
 *
 * Fixture pattern as spec-1134-whoami.test.ts: global.db redirected to a per-test temp file,
 * cwd controlled with process.chdir(), env passed explicitly to resolveIdentity.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { normalizeWorkspacePath } from '../utils/workspace-path.js';
import { MACHINE_MANAGER_ENV } from '../utils/machine-manager-identity.js';

const dbState = vi.hoisted(() => ({ globalDbPath: '' }));
vi.mock('../db/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../db/index.js')>();
  return { ...actual, getGlobalDbPath: () => dbState.globalDbPath };
});

const { resolveIdentity, formatIdentity, identityToJson, whoami, WhoamiError } = await import('../commands/whoami.js');

describe('Spec 2041 — afx whoami for the Machine Manager', () => {
  let tmpRoot: string;
  let workspacePath: string;
  let worktreePath: string;
  const origCwd = process.cwd();
  const saved = { architect: process.env.CODEV_ARCHITECT_NAME, machineManager: process.env[MACHINE_MANAGER_ENV] };

  function seedBuilder(id: string): void {
    const db = new Database(dbState.globalDbPath);
    db.exec(GLOBAL_SCHEMA);
    db.prepare(
      `INSERT INTO builders (workspace_path, id, name, worktree, branch, type, status, spawned_by_architect)
       VALUES (?, ?, ?, ?, ?, 'spec', 'implementing', 'main')`,
    ).run(normalizeWorkspacePath(workspacePath), id, id, worktreePath, `builder/${id}`);
    db.close();
  }

  beforeEach(() => {
    tmpRoot = mkdtempSync(join(tmpdir(), 'spec-2041-whoami-'));
    workspacePath = join(tmpRoot, 'workspace');
    worktreePath = join(workspacePath, '.builders', 'spir-42');
    mkdirSync(worktreePath, { recursive: true });
    mkdirSync(join(workspacePath, '.git'), { recursive: true });
    dbState.globalDbPath = join(tmpRoot, 'global.db');
    // Closed at once: Windows cannot delete a database a handle still holds (EBUSY at cleanup).
    const db = new Database(dbState.globalDbPath);
    db.exec(GLOBAL_SCHEMA);
    db.close();
    delete process.env.CODEV_ARCHITECT_NAME;
    delete process.env[MACHINE_MANAGER_ENV];
    process.chdir(tmpRoot);
  });

  afterEach(() => {
    process.chdir(origCwd);
    for (const [name, value] of [['CODEV_ARCHITECT_NAME', saved.architect], [MACHINE_MANAGER_ENV, saved.machineManager]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    process.exitCode = undefined;
    vi.restoreAllMocks();
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  describe('each combination of the two identity variables, outside any worktree', () => {
    const MACHINE_MANAGER = { type: 'machine-manager', name: 'manager', address: 'manager' };
    const cases: Array<[string, NodeJS.ProcessEnv, 'machine-manager' | 'architect' | RegExp]> = [
      ['neither: today\'s refusal', {}, /CODEV_ARCHITECT_NAME is not set/],
      ['the architect\'s only: the architect', { CODEV_ARCHITECT_NAME: 'review' }, 'architect'],
      ['the Machine Manager\'s only: the Machine Manager', { [MACHINE_MANAGER_ENV]: '1' }, 'machine-manager'],
      ['both: an error, never a guess', { [MACHINE_MANAGER_ENV]: '1', CODEV_ARCHITECT_NAME: 'review' }, /both CODEV_MACHINE_MANAGER and CODEV_ARCHITECT_NAME \('review'\)/],
      ['the Machine Manager\'s set to another value: an error naming it', { [MACHINE_MANAGER_ENV]: 'yes' }, /CODEV_MACHINE_MANAGER is 'yes'/],
      ['another value beside the architect\'s: still that error', { [MACHINE_MANAGER_ENV]: '0', CODEV_ARCHITECT_NAME: 'review' }, /CODEV_MACHINE_MANAGER is '0'/],
      ['the Machine Manager\'s empty: absent, so the architect', { [MACHINE_MANAGER_ENV]: '  ', CODEV_ARCHITECT_NAME: 'review' }, 'architect'],
    ];

    it.each(cases)('%s', (_note, env, expected) => {
      if (expected instanceof RegExp) {
        expect(() => resolveIdentity(env)).toThrow(WhoamiError);
        expect(() => resolveIdentity(env)).toThrow(expected);
        // Spec 1448: contradictory signals are `invalid`, never mistaken for "no signal".
        const kind = Object.keys(env).length === 0 ? 'none' : 'invalid';
        expect(() => resolveIdentity(env)).toThrow(expect.objectContaining({ kind }));
        return;
      }
      const identity = resolveIdentity(env);
      if (expected === 'machine-manager') {
        expect(identity).toEqual(MACHINE_MANAGER);
      } else {
        expect(identity).toMatchObject({ type: 'architect', name: 'review' });
      }
    });
  });

  it('is the Machine Manager inside a workspace too: it belongs to none, whatever the cwd', () => {
    process.chdir(workspacePath);
    const identity = resolveIdentity({ [MACHINE_MANAGER_ENV]: '1' });
    expect(identity).toEqual({ type: 'machine-manager', name: 'manager', address: 'manager' });
    expect(identity.workspace).toBeUndefined();
  });

  it('a builder worktree keeps its precedence over the Machine Manager variable', () => {
    seedBuilder('builder-spir-42');
    process.chdir(worktreePath);
    expect(resolveIdentity({ [MACHINE_MANAGER_ENV]: '1' })).toMatchObject({ type: 'builder', name: 'builder-spir-42' });
  });

  it('both variables set is refused before the worktree is asked', () => {
    seedBuilder('builder-spir-42');
    process.chdir(worktreePath);
    expect(() => resolveIdentity({ [MACHINE_MANAGER_ENV]: '1', CODEV_ARCHITECT_NAME: 'main' })).toThrow(/both CODEV_MACHINE_MANAGER/);
  });

  it('prints no workspace line, and type, name and address', () => {
    const identity = resolveIdentity({ [MACHINE_MANAGER_ENV]: '1' });
    expect(formatIdentity(identity)).toBe('type: machine-manager\nname: manager\naddress: manager');
    expect(identityToJson(identity)).toEqual({ type: 'machine-manager', name: 'manager', address: 'manager' });
  });

  describe('the command', () => {
    function captureStdout(): () => string {
      const chunks: string[] = [];
      vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
        chunks.push(String(chunk));
        return true;
      }) as typeof process.stdout.write);
      return () => chunks.join('');
    }

    it('names the Machine Manager and exits 0, in text and --json', async () => {
      process.env[MACHINE_MANAGER_ENV] = '1';
      let out = captureStdout();
      await whoami();
      expect(out()).toBe('type: machine-manager\nname: manager\naddress: manager\n');
      expect(process.exitCode).toBeUndefined();

      vi.restoreAllMocks();
      out = captureStdout();
      await whoami({ json: true });
      expect(JSON.parse(out())).toEqual({ type: 'machine-manager', name: 'manager', address: 'manager' });
      expect(process.exitCode).toBeUndefined();
    });

    it('exits 1 with both variables set, saying why', async () => {
      process.env[MACHINE_MANAGER_ENV] = '1';
      process.env.CODEV_ARCHITECT_NAME = 'main';
      const out = captureStdout();
      const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      await whoami({ json: true });
      expect(process.exitCode).toBe(1);
      expect(JSON.parse(out()).error).toMatch(/both CODEV_MACHINE_MANAGER and CODEV_ARCHITECT_NAME/);
      expect(err).toHaveBeenCalledWith(expect.stringMatching(/Refusing to guess/));
    });
  });
});
