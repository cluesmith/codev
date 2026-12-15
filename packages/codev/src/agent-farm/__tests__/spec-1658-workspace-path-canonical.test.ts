/**
 * Spec 1658, finding M6: one directory must map to one workspace key on Windows.
 *
 * VS Code hands Tower `c:\repo` (its `uri.fsPath` lower-cases the drive letter)
 * while Git Bash hands Node `C:\repo`; before the fix each spelling became its own
 * workspace, the architect in one and its builders in the other. These tests pin:
 * the Windows canonical form and its fallback chain, the POSIX path staying
 * exactly what it was, the registry map, and the boot canonicalization of stored
 * rows (including what happens when two spellings collide).
 */

import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync, realpathSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, win32 } from 'node:path';
import {
  normalizeWorkspacePath,
  normalizeWorkspacePathWith,
  resetWorkspacePathCacheForTests,
  workspaceKey,
  type WorkspacePathOps,
} from '../utils/workspace-path.js';
import { WorkspaceKeyedMap } from '../servers/tower-terminals.js';
import { readThreads, recordAnswer, recordQuestion } from '../db/attention-thread.js';
import { canonicalizeWorkspacePathRows } from '../db/canonicalize-workspace-paths.js';
import { livenessFromStartTimes } from '../servers/shellper-husk-sweep.js';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { forceHostPlatform } from '../../__tests__/helpers/host-platform.js';

/** Ops that record which calls were made and answer from the given functions. */
function recordingOps(realpath: (p: string) => string, realpathNative: (p: string) => string) {
  const calls: string[] = [];
  const ops: WorkspacePathOps = {
    realpath: (p) => {
      calls.push(`realpath:${p}`);
      return realpath(p);
    },
    realpathNative: (p) => {
      calls.push(`native:${p}`);
      return realpathNative(p);
    },
  };
  return { ops, calls };
}

function throwing(): never {
  throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
}

afterEach(() => {
  resetWorkspacePathCacheForTests();
});

describe('normalizeWorkspacePath on POSIX (unchanged behaviour)', () => {
  beforeEach(() => {
    forceHostPlatform('linux');
  });

  it('uses only the JS realpath, never the native one, and returns its answer as is', () => {
    const { ops, calls } = recordingOps((p) => `/real${p}`, () => '/native-should-not-be-used');
    expect(normalizeWorkspacePathWith('/Some/Repo', ops)).toBe('/real/Some/Repo');
    expect(calls).toEqual(['realpath:/Some/Repo']);
  });

  it('falls back to path.resolve, keeping the input case, when realpath throws', () => {
    const { ops, calls } = recordingOps(throwing, () => '/native-should-not-be-used');
    expect(normalizeWorkspacePathWith('/Some/Missing/../Repo', ops)).toBe(resolve('/Some/Missing/../Repo'));
    expect(calls).toEqual(['realpath:/Some/Missing/../Repo']);
  });

  it('matches fs.realpathSync for an existing directory and path.resolve for a missing one', () => {
    const dir = mkdtempSync(join(tmpdir(), 'm6-posix-'));
    try {
      expect(normalizeWorkspacePath(dir)).toBe(realpathSync(dir));
      const missing = join(dir, 'Not', 'There');
      expect(normalizeWorkspacePath(missing)).toBe(resolve(missing));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('workspaceKey is the identity, so map keys stay exactly as given', () => {
    expect(workspaceKey('c:\\Repo')).toBe('c:\\Repo');
    expect(workspaceKey('/Users/x/Repo')).toBe('/Users/x/Repo');
  });
});

describe('normalizeWorkspacePath on Windows', () => {
  beforeEach(() => {
    forceHostPlatform('win32');
  });

  it('returns the native (on-disk) spelling first', () => {
    const { ops, calls } = recordingOps(() => 'c:\\js', () => 'C:\\Repos\\BB\\App');
    expect(normalizeWorkspacePathWith('c:\\repos\\bb\\app', ops)).toBe('C:\\Repos\\BB\\App');
    expect(calls).toEqual(['native:c:\\repos\\bb\\app']);
  });

  it('upper-cases the drive letter when native fails and the JS realpath answers', () => {
    const { ops, calls } = recordingOps((p) => p, throwing);
    expect(normalizeWorkspacePathWith('c:\\repos\\app', ops)).toBe('C:\\repos\\app');
    expect(calls).toEqual(['native:c:\\repos\\app', 'realpath:c:\\repos\\app']);
  });

  it('upper-cases the drive letter when both realpaths fail (missing directory)', () => {
    const { ops } = recordingOps(throwing, throwing);
    expect(normalizeWorkspacePathWith('c:\\repos\\gone\\..\\app', ops)).toBe('C:\\repos\\app');
  });

  it('gives every drive-letter spelling the same key on every branch of the chain', () => {
    const branches: Array<[string, WorkspacePathOps]> = [
      ['native', recordingOps((p) => p, (p) => p).ops],
      ['js', recordingOps((p) => p, throwing).ops],
      ['resolve', recordingOps(throwing, throwing).ops],
    ];
    for (const [, ops] of branches) {
      expect(normalizeWorkspacePathWith('c:\\repo', ops)).toBe(normalizeWorkspacePathWith('C:\\repo', ops));
    }
  });

  it('strips the \\\\?\\ prefixes the native call can return', () => {
    expect(normalizeWorkspacePathWith('c:\\repo', recordingOps(throwing, () => '\\\\?\\C:\\Repo').ops)).toBe('C:\\Repo');
    expect(normalizeWorkspacePathWith('c:\\repo', recordingOps(throwing, () => '\\\\?\\c:\\Repo').ops)).toBe('C:\\Repo');
    expect(
      normalizeWorkspacePathWith('\\\\srv\\share\\repo', recordingOps(throwing, () => '\\\\?\\UNC\\srv\\share\\Repo').ops),
    ).toBe('\\\\srv\\share\\Repo');
  });

  it('keeps an earlier native answer when a later native call fails transiently', () => {
    let nativeUp = true;
    const ops = recordingOps(
      (p) => p,
      () => {
        if (!nativeUp) throwing();
        return 'C:\\Repos\\App';
      },
    ).ops;
    expect(normalizeWorkspacePathWith('c:\\repos\\app', ops)).toBe('C:\\Repos\\App');
    nativeUp = false;
    // Any spelling of the same directory still gets the first answer, not the JS realpath's input case.
    expect(normalizeWorkspacePathWith('C:\\REPOS\\APP', ops)).toBe('C:\\Repos\\App');
    expect(normalizeWorkspacePathWith('c:\\repos\\app', ops)).toBe('C:\\Repos\\App');
  });

  it('leaves a UNC path (no drive letter) as the chain returned it', () => {
    const { ops } = recordingOps(throwing, throwing);
    expect(normalizeWorkspacePathWith('\\\\server\\share\\repo', ops)).toBe(win32.resolve('\\\\server\\share\\repo'));
  });

  it('workspaceKey keeps a path that is not drive-letter or UNC as given (no key invented from the current drive)', () => {
    expect(workspaceKey('/home/user/project')).toBe('/home/user/project');
    expect(workspaceKey('relative\\dir')).toBe('relative\\dir');
    expect(workspaceKey('c:\\nonexistent-m6\\x')).toBe('C:\\nonexistent-m6\\x');
    expect(workspaceKey('c:/nonexistent-m6/x')).toMatch(/^C:/);
  });

  it('workspaceKey canonicalizes, so the registry map treats both spellings as one key', () => {
    const map = new WorkspaceKeyedMap<string>();
    map.set('c:\\nonexistent-m6\\repo', 'entry');
    expect(map.get('C:\\nonexistent-m6\\repo')).toBe('entry');
    expect(map.has('c:\\NONEXISTENT-M6\\repo')).toBe(false); // missing dir: only the drive letter canonicalizes
    expect([...map.keys()]).toEqual(['C:\\nonexistent-m6\\repo']);
    expect(map.delete('c:\\nonexistent-m6\\repo')).toBe(true);
    expect(map.size).toBe(0);
  });
});

describe('WorkspaceKeyedMap on POSIX', () => {
  it('behaves like a plain Map (keys exactly as given)', () => {
    forceHostPlatform('darwin');
    const map = new WorkspaceKeyedMap<string>();
    map.set('/Users/x/Repo', 'a');
    expect(map.get('/Users/x/Repo')).toBe('a');
    expect(map.get('/users/x/repo')).toBeUndefined();
  });
});

describe('canonicalizeWorkspacePathRows (boot, Windows)', () => {
  let dir: string;
  let db: Database.Database;
  const LOWER = 'c:\\repos\\app';
  const UPPER = 'C:\\repos\\app';
  let alivePids: Set<number>;
  const opts = {
    canonicalize: (p: string) => p.replace(/^c:/i, 'C:').replace(/\\repos\\app$/i, '\\repos\\app'),
    cronTaskId: (ws: string, name: string) => `id(${ws}|${name})`,
    isAlive: (pid: number) => alivePids.has(pid),
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'm6-db-'));
    mkdirSync(dir, { recursive: true });
    db = new Database(join(dir, 'global.db'));
    db.exec(`BEGIN;\n${GLOBAL_SCHEMA}\nCOMMIT;`); // one commit, not one a statement: each waits for the disk, slow on Windows (#2277)
    alivePids = new Set();
  });

  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  function addArchitect(ws: string, id: string, terminalId: string, startedAt = '2026-11-01 00:00:00') {
    db.prepare("INSERT INTO architect (workspace_path, id, pid, port, cmd, terminal_id, started_at) VALUES (?, ?, 1, 0, 'claude', ?, ?)").run(ws, id, terminalId, startedAt);
  }
  function addBuilder(ws: string, id: string, worktree: string) {
    db.prepare(
      "INSERT INTO builders (workspace_path, id, name, status, phase, worktree, branch, type) VALUES (?, ?, ?, 'implementing', '', ?, 'b', 'bugfix')",
    ).run(ws, id, id, worktree);
  }
  function addTerminal(ws: string, id: string, type: string, roleId: string, shellperPid: number | null = null) {
    db.prepare('INSERT INTO terminal_sessions (id, workspace_path, type, role_id, shellper_pid) VALUES (?, ?, ?, ?, ?)').run(id, ws, type, roleId, shellperPid);
  }
  function rows(sql: string, ...args: unknown[]) {
    return db.prepare(sql).all(...args);
  }

  it('joins the owner-run split: an architect under c:\\ and its builders under C:\\ end up in one workspace', () => {
    db.prepare("INSERT INTO known_workspaces (workspace_path, name, last_launched_at) VALUES (?, 'app', '2026-11-02 09:00:00')").run(LOWER);
    db.prepare("INSERT INTO known_workspaces (workspace_path, name, last_launched_at) VALUES (?, 'app', '2026-11-01 08:00:00')").run(UPPER);
    addArchitect(LOWER, 'main', 't-arch');
    addTerminal(LOWER, 't-arch', 'architect', 'main');
    addBuilder(UPPER, 'builder-air-142', 'C:\\repos\\app\\.builders\\air-142');
    addTerminal(UPPER, 't-b142', 'builder', 'builder-air-142');
    db.prepare("INSERT INTO mailbox (id, workspace_path, from_workspace, to_agent, body, formatted_message, status, created_at, updated_at) VALUES ('m1', ?, ?, 'architect', 'x', 'x', 'held', 1, 1)").run(LOWER, LOWER);

    const report = canonicalizeWorkspacePathRows(db, opts);

    expect(report.moved).toEqual([{ from: LOWER, to: UPPER }]);
    expect(rows('SELECT workspace_path, last_launched_at FROM known_workspaces')).toEqual([
      { workspace_path: UPPER, last_launched_at: '2026-11-02 09:00:00' },
    ]);
    expect(rows('SELECT DISTINCT workspace_path FROM architect')).toEqual([{ workspace_path: UPPER }]);
    expect(rows('SELECT DISTINCT workspace_path FROM builders')).toEqual([{ workspace_path: UPPER }]);
    expect(rows('SELECT id FROM terminal_sessions WHERE workspace_path = ? ORDER BY id', UPPER)).toEqual([{ id: 't-arch' }, { id: 't-b142' }]);
    expect(rows('SELECT workspace_path, from_workspace FROM mailbox')).toEqual([{ workspace_path: UPPER, from_workspace: UPPER }]);
    expect(report.droppedTerminalIds).toEqual([]);
  });

  // Spec 1940: a workspace's explicit address name lives on its known_workspaces row.
  describe('the explicit address name survives the merge of two spellings', () => {
    function known(ws: string, launched: string, addressName: string | null) {
      db.prepare("INSERT INTO known_workspaces (workspace_path, name, last_launched_at, address_name) VALUES (?, 'app', ?, ?)").run(ws, launched, addressName);
    }
    const survivors = () => rows('SELECT workspace_path, address_name FROM known_workspaces');

    it('the surviving row takes the name the dropped row held', () => {
      known(LOWER, '2026-11-01 08:00:00', 'core');
      known(UPPER, '2026-11-02 09:00:00', null);

      canonicalizeWorkspacePathRows(db, opts);

      expect(survivors()).toEqual([{ workspace_path: UPPER, address_name: 'core' }]);
    });

    it('the surviving row keeps its own name when it has one', () => {
      known(LOWER, '2026-11-02 09:00:00', 'old');
      known(UPPER, '2026-11-01 08:00:00', 'core');

      canonicalizeWorkspacePathRows(db, opts);

      expect(survivors()).toEqual([{ workspace_path: UPPER, address_name: 'core' }]);
    });

    it('a single row carries its name to the canonical spelling', () => {
      known(LOWER, '2026-11-01 08:00:00', 'core');

      canonicalizeWorkspacePathRows(db, opts);

      expect(survivors()).toEqual([{ workspace_path: UPPER, address_name: 'core' }]);
    });

    it('two unnamed spellings merge into one unnamed row', () => {
      known(LOWER, '2026-11-01 08:00:00', null);
      known(UPPER, '2026-11-02 09:00:00', null);

      canonicalizeWorkspacePathRows(db, opts);

      expect(survivors()).toEqual([{ workspace_path: UPPER, address_name: null }]);
    });

    it('a database that has not reached v20 (no address_name column) still merges', () => {
      db.exec('DROP INDEX idx_known_workspaces_address_name; ALTER TABLE known_workspaces DROP COLUMN address_name;');
      db.prepare("INSERT INTO known_workspaces (workspace_path, name, last_launched_at) VALUES (?, 'app', '2026-11-02 09:00:00')").run(LOWER);
      db.prepare("INSERT INTO known_workspaces (workspace_path, name, last_launched_at) VALUES (?, 'app', '2026-11-01 08:00:00')").run(UPPER);

      canonicalizeWorkspacePathRows(db, opts);

      expect(rows('SELECT workspace_path, last_launched_at FROM known_workspaces')).toEqual([
        { workspace_path: UPPER, last_launched_at: '2026-11-02 09:00:00' },
      ]);
    });
  });

  it('collision, neither live: the later started_at wins and keeps its own terminal row (no dangling id)', () => {
    addArchitect(UPPER, 'main', 't-canonical', '2026-11-01 00:00:00');
    addTerminal(UPPER, 't-canonical', 'architect', 'main', 101);
    addArchitect(LOWER, 'main', 't-other', '2026-11-02 00:00:00');
    addTerminal(LOWER, 't-other', 'architect', 'main', 102);

    const report = canonicalizeWorkspacePathRows(db, opts);

    expect(rows('SELECT workspace_path, terminal_id FROM architect')).toEqual([{ workspace_path: UPPER, terminal_id: 't-other' }]);
    expect(rows('SELECT id FROM terminal_sessions')).toEqual([{ id: 't-other' }]);
    expect(report.droppedTerminalIds).toEqual(['t-canonical']);
    expect(report.liveDuplicates).toEqual([]);
  });

  it('collision: a LIVE non-canonical session beats a dead canonical one, agent row and terminal together', () => {
    addArchitect(UPPER, 'main', 't-dead', '2026-11-02 00:00:00');
    addTerminal(UPPER, 't-dead', 'architect', 'main', 201);
    addArchitect(LOWER, 'main', 't-live', '2026-11-01 00:00:00');
    addTerminal(LOWER, 't-live', 'architect', 'main', 202);
    alivePids.add(202);

    const report = canonicalizeWorkspacePathRows(db, opts);

    expect(rows('SELECT workspace_path, terminal_id FROM architect')).toEqual([{ workspace_path: UPPER, terminal_id: 't-live' }]);
    expect(rows('SELECT id, workspace_path FROM terminal_sessions')).toEqual([{ id: 't-live', workspace_path: UPPER }]);
    expect(report.droppedTerminalIds).toEqual(['t-dead']);
    expect(report.liveDuplicates).toEqual([]);
  });

  it('collision, BOTH live: no row is deleted and the pair is reported for a human', () => {
    addArchitect(UPPER, 'main', 't-a');
    addTerminal(UPPER, 't-a', 'architect', 'main', 301);
    addArchitect(LOWER, 'main', 't-b');
    addTerminal(LOWER, 't-b', 'architect', 'main', 302);
    alivePids.add(301);
    alivePids.add(302);

    const report = canonicalizeWorkspacePathRows(db, opts);

    expect(rows('SELECT id, workspace_path FROM terminal_sessions ORDER BY id')).toEqual([
      { id: 't-a', workspace_path: UPPER },
      { id: 't-b', workspace_path: UPPER },
    ]);
    expect(report.droppedTerminalIds).toEqual([]);
    expect(report.liveDuplicates).toEqual([{ workspace: UPPER, type: 'architect', roleId: 'main', terminalIds: ['t-a', 't-b'] }]);
  });

  it('collision: a recorded shellper pid now owned by an UNRELATED process (pid reuse) counts as dead', () => {
    // The husk sweep's identity rule, through the same factory Tower uses at boot.
    const startTimes = new Map<number, number>([[401, 50_000]]); // pid 401 now started at t=50s
    const reuseAware = { ...opts, isAlive: livenessFromStartTimes(startTimes, (pid) => pid === 401) };
    // The canonical row is OLDER and its pid looks alive; a bare existence probe would let it win.
    addArchitect(UPPER, 'main', 't-reused', '2026-11-01 00:00:00');
    addTerminal(UPPER, 't-reused', 'architect', 'main', 401);
    db.prepare('UPDATE terminal_sessions SET shellper_start_time = 1000 WHERE id = ?').run('t-reused'); // recorded t=1s
    addArchitect(LOWER, 'main', 't-real', '2026-11-03 00:00:00');
    addTerminal(LOWER, 't-real', 'architect', 'main', 402);
    db.prepare('UPDATE terminal_sessions SET shellper_start_time = 2000 WHERE id = ?').run('t-real');

    const report = canonicalizeWorkspacePathRows(db, reuseAware);

    // 401 was reused, so neither session is genuinely alive: freshness picks the newer agent row,
    // which keeps its own terminal row; the reused one is dropped (its process is NOT ours).
    expect(rows('SELECT terminal_id FROM architect')).toEqual([{ terminal_id: 't-real' }]);
    expect(rows('SELECT id FROM terminal_sessions')).toEqual([{ id: 't-real' }]);
    expect(report.droppedTerminalIds).toEqual(['t-reused']);
    expect(report.liveDuplicates).toEqual([]);
  });

  it('collision: a recorded pid of a terminal with no shellper, now owned by another process, counts as dead (#2221)', () => {
    const startTimes = new Map<number, number>([[401, 50_000], [402, 2_000]]);
    const reuseAware = { ...opts, isAlive: livenessFromStartTimes(startTimes, (pid) => startTimes.has(pid)) };
    const addPlainTerminal = (ws: string, id: string, pid: number, start: number) => {
      addTerminal(ws, id, 'architect', 'main');
      db.prepare('UPDATE terminal_sessions SET pid = ?, shellper_start_time = ? WHERE id = ?').run(pid, start, id);
    };
    // The canonical row is the NEWER, and a process has its pid: judged on that alone, both would
    // be alive and it would win.
    addArchitect(UPPER, 'main', 't-reused', '2026-11-03 00:00:00');
    addPlainTerminal(UPPER, 't-reused', 401, 1_000); // pid 401 now started at t=50s
    addArchitect(LOWER, 'main', 't-real', '2026-11-01 00:00:00');
    addPlainTerminal(LOWER, 't-real', 402, 2_000);

    const report = canonicalizeWorkspacePathRows(db, reuseAware);

    expect(rows('SELECT terminal_id FROM architect')).toEqual([{ terminal_id: 't-real' }]);
    expect(rows('SELECT id FROM terminal_sessions')).toEqual([{ id: 't-real' }]);
    expect(report.droppedTerminalIds).toEqual(['t-reused']);
    expect(report.liveDuplicates).toEqual([]);
  });

  it('livenessFromStartTimes: missing pid dead, matching start alive, mismatched start dead, no record existence-only', () => {
    const live = livenessFromStartTimes(new Map([[7, 10_000]]), (pid) => pid === 7 || pid === 8);
    expect(live(6, null)).toBe(false);
    expect(live(7, 10_500)).toBe(true);
    expect(live(7, 99_000)).toBe(false);
    expect(live(8, null)).toBe(true);
    expect(live(8, 10_000)).toBe(false); // exists, but its start time cannot be confirmed
  });

  it('two non-canonical spellings collapse onto a third key deterministically (freshness, not row order)', () => {
    const lowerAll = 'c:\\REPOS\\APP';
    addArchitect(LOWER, 'main', 't-old', '2026-11-01 00:00:00');
    addArchitect(lowerAll, 'main', 't-new', '2026-11-03 00:00:00');
    canonicalizeWorkspacePathRows(db, opts);
    expect(rows('SELECT workspace_path, terminal_id FROM architect')).toEqual([{ workspace_path: UPPER, terminal_id: 't-new' }]);
  });

  it('moves a sender spelling that appears only in mailbox.from_workspace', () => {
    db.prepare("INSERT INTO mailbox (id, workspace_path, from_workspace, to_agent, body, formatted_message, status, created_at, updated_at) VALUES ('m2', 'D:\\\\other', ?, 'architect', 'x', 'x', 'held', 1, 1)").run(LOWER);
    canonicalizeWorkspacePathRows(db, opts);
    expect(rows('SELECT from_workspace FROM mailbox')).toEqual([{ from_workspace: UPPER }]);
  });

  it('recomputes a moved cron task id and drops a cron row whose task already exists canonically', () => {
    db.prepare("INSERT INTO cron_tasks (id, workspace_path, task_name) VALUES ('old-a', ?, 'nightly')").run(LOWER);
    db.prepare("INSERT INTO cron_tasks (id, workspace_path, task_name) VALUES ('old-b', ?, 'hourly')").run(LOWER);
    db.prepare("INSERT INTO cron_tasks (id, workspace_path, task_name) VALUES ('keep', ?, 'hourly')").run(UPPER);

    canonicalizeWorkspacePathRows(db, opts);

    expect(rows('SELECT id, workspace_path, task_name FROM cron_tasks ORDER BY task_name')).toEqual([
      { id: 'keep', workspace_path: UPPER, task_name: 'hourly' },
      { id: `id(${UPPER}|nightly)`, workspace_path: UPPER, task_name: 'nightly' },
    ]);
  });

  it('numbers the moving questions of an item after those already there, each keeping its own answers (Spec 2209)', () => {
    const ask = (ws: string, itemId: string, text: string, requestId: string) => {
      const asked = recordQuestion(db, { workspacePath: ws, itemId, to: 'main', text, requestId }, () => {}, 1);
      if (!asked.recorded) throw new Error('not recorded');
      recordAnswer(db, { workspacePath: ws, itemId, number: asked.number, from: 'main', text: `answer to ${text}` }, 2);
    };
    ask(UPPER, 'main-1', 'kept', 'p1');
    ask(LOWER, 'main-1', 'moved', 'p2');
    ask(LOWER, 'main-1', 'moved too', 'p3');
    ask(LOWER, 'main-2', 'elsewhere', 'p4');

    const report = canonicalizeWorkspacePathRows(db, opts);

    expect(report.dropped).toEqual([]);
    expect(rows('SELECT DISTINCT workspace_path FROM attention_thread')).toEqual([{ workspace_path: UPPER }]);
    const thread = (itemId: string) => readThreads(db, UPPER, [itemId]).get(itemId)!.map((e) => [e.number, e.text]);
    expect(thread('main-1')).toEqual([
      [1, 'kept'], [1, 'answer to kept'],
      [2, 'moved'], [2, 'answer to moved'],
      [3, 'moved too'], [3, 'answer to moved too'],
    ]);
    expect(thread('main-2')).toEqual([[1, 'elsewhere'], [1, 'answer to elsewhere']]);
    // Nothing is left under the old spelling, so a second run has nothing to do.
    expect(canonicalizeWorkspacePathRows(db, opts).moved).toEqual([]);
  });

  it('keeps the canonical one of a press of Ask recorded under both spellings, and reports the other (Spec 2209)', () => {
    for (const ws of [UPPER, LOWER]) {
      recordQuestion(db, { workspacePath: ws, itemId: 'main-1', to: 'main', text: 'why?', requestId: 'p1' }, () => {}, 1);
    }
    const report = canonicalizeWorkspacePathRows(db, opts);
    expect(report.dropped).toEqual([{ table: 'attention_thread', key: `${LOWER} main-1 #1` }]);
    expect(rows('SELECT workspace_path, number, text FROM attention_thread')).toEqual([{ workspace_path: UPPER, number: 1, text: 'why?' }]);
  });

  describe('a press of Ask recorded under both spellings, answered (Spec 2209)', () => {
    const ask = (ws: string, itemId: string, text: string, requestId: string): number => {
      const asked = recordQuestion(db, { workspacePath: ws, itemId, to: 'main', text, requestId }, () => {}, 1);
      if (!asked.recorded) throw new Error('not recorded');
      return asked.number;
    };
    const answer = (ws: string, itemId: string, number: number, text: string, from = 'main') =>
      recordAnswer(db, { workspacePath: ws, itemId, number, from, text }, 2);
    const thread = (itemId: string) => readThreads(db, UPPER, [itemId]).get(itemId)?.map((e) => [e.number, e.kind, e.text]) ?? [];

    it('puts the moving copy\'s answers under the canonical copy, and reports the copy', () => {
      ask(UPPER, 'main-1', 'first', 'p0');
      answer(UPPER, 'main-1', ask(UPPER, 'main-1', 'why?', 'p1'), 'from the canonical copy');
      answer(LOWER, 'main-1', ask(LOWER, 'main-1', 'why?', 'p1'), 'from the moving copy');

      const report = canonicalizeWorkspacePathRows(db, opts);

      expect(report.dropped).toEqual([{ table: 'attention_thread', key: `${LOWER} main-1 #1` }]);
      expect(thread('main-1')).toEqual([
        [1, 'question', 'first'],
        [2, 'question', 'why?'], [2, 'answer', 'from the canonical copy'], [2, 'answer', 'from the moving copy'],
      ]);
      expect(rows('SELECT COUNT(*) AS n FROM attention_thread WHERE workspace_path = ?', LOWER)).toEqual([{ n: 0 }]);
    });

    it('keeps one of the same answer given to both copies, and reports the other', () => {
      answer(UPPER, 'main-1', ask(UPPER, 'main-1', 'why?', 'p1'), 'because');
      answer(LOWER, 'main-1', ask(LOWER, 'main-1', 'why?', 'p1'), 'because');

      const report = canonicalizeWorkspacePathRows(db, opts);

      expect(report.dropped).toEqual(expect.arrayContaining([
        { table: 'attention_thread', key: `${LOWER} main-1 #1` },
        { table: 'attention_thread', key: `${LOWER} main-1 #1 answer` },
      ]));
      expect(report.dropped).toHaveLength(2);
      expect(thread('main-1')).toEqual([[1, 'question', 'why?'], [1, 'answer', 'because']]);
    });

    it('numbers the other moving questions after those already there, each with its own answers', () => {
      answer(UPPER, 'main-1', ask(UPPER, 'main-1', 'why?', 'p1'), 'canonical answer');
      ask(UPPER, 'main-1', 'and then?', 'p2');
      answer(LOWER, 'main-1', ask(LOWER, 'main-1', 'why?', 'p1'), 'moving answer');
      answer(LOWER, 'main-1', ask(LOWER, 'main-1', 'how long?', 'p3'), 'a day');

      canonicalizeWorkspacePathRows(db, opts);

      expect(thread('main-1')).toEqual([
        [1, 'question', 'why?'], [1, 'answer', 'canonical answer'], [1, 'answer', 'moving answer'],
        [2, 'question', 'and then?'],
        [3, 'question', 'how long?'], [3, 'answer', 'a day'],
      ]);
    });

    it('drops and reports a question, and its answers, whose request id the canonical spelling has on another item', () => {
      ask(UPPER, 'main-2', 'elsewhere', 'p1');
      answer(LOWER, 'main-1', ask(LOWER, 'main-1', 'why?', 'p1'), 'because');

      const report = canonicalizeWorkspacePathRows(db, opts);

      expect(report.dropped).toEqual(expect.arrayContaining([
        { table: 'attention_thread', key: `${LOWER} main-1 #1` },
        { table: 'attention_thread', key: `${LOWER} main-1 #1 answer` },
      ]));
      expect(report.dropped).toHaveLength(2);
      expect(thread('main-1')).toEqual([]);
      expect(thread('main-2')).toEqual([[1, 'question', 'elsewhere']]);
    });
  });

  it('moves the requests the owner ended, and drops one ended under both spellings (Spec 2269)', () => {
    const done = db.prepare('INSERT INTO attention_request_done (workspace_path, item_id, at) VALUES (?, ?, ?)');
    done.run(UPPER, 'request.0000000a', 1);
    done.run(LOWER, 'request.0000000a', 2);
    done.run(LOWER, 'request.0000000b', 3);

    const report = canonicalizeWorkspacePathRows(db, opts);

    expect(report.dropped).toEqual([{ table: 'attention_request_done', key: `${LOWER} request.0000000a` }]);
    expect(rows('SELECT workspace_path, item_id, at FROM attention_request_done ORDER BY item_id')).toEqual([
      { workspace_path: UPPER, item_id: 'request.0000000a', at: 1 },
      { workspace_path: UPPER, item_id: 'request.0000000b', at: 3 },
    ]);
  });

  it('moves the kept log of Attention items, and leaves a removed workspace\'s rows under their key (Spec 2303)', () => {
    const entry = db.prepare('INSERT INTO attention_item (workspace_path, item_id, first_seen_at) VALUES (?, ?, ?)');
    entry.run(UPPER, 'main-1', 1);
    entry.run(LOWER, 'main-1', 2);
    entry.run('removed:0c1d', 'main-1', 3);
    db.prepare("INSERT INTO attention_request_done (workspace_path, item_id, at) VALUES ('removed:0c1d', 'request.0000000a', 4)").run();

    const report = canonicalizeWorkspacePathRows(db, { ...opts, canonicalize: (p) => (p.startsWith('removed:') ? `C:\\cwd\\${p}` : opts.canonicalize(p)) });

    expect(report.moved).toEqual([{ from: LOWER, to: UPPER }]);
    expect(report.dropped).toEqual([]);
    expect(rows('SELECT workspace_path, first_seen_at FROM attention_item ORDER BY id')).toEqual([
      { workspace_path: UPPER, first_seen_at: 1 },
      { workspace_path: UPPER, first_seen_at: 2 },
      { workspace_path: 'removed:0c1d', first_seen_at: 3 },
    ]);
    expect(rows('SELECT workspace_path FROM attention_request_done')).toEqual([{ workspace_path: 'removed:0c1d' }]);
  });

  it('moves the presses of Track on requests, and keeps once one both spellings hold (Spec 2299)', () => {
    const track = db.prepare('INSERT INTO attention_request_tracked (workspace_path, item_id, answers, at) VALUES (?, ?, ?, ?)');
    track.run(UPPER, 'request.0000000a', 1, 10);
    track.run(LOWER, 'request.0000000a', 1, 20);
    track.run(LOWER, 'request.0000000a', 2, 30);
    track.run(LOWER, 'request.0000000b', 0, 40);

    const report = canonicalizeWorkspacePathRows(db, opts);

    expect(report.dropped).toEqual([{ table: 'attention_request_tracked', key: `${LOWER} request.0000000a` }]);
    expect(rows('SELECT workspace_path, item_id, answers, at FROM attention_request_tracked ORDER BY item_id, answers')).toEqual([
      { workspace_path: UPPER, item_id: 'request.0000000a', answers: 1, at: 10 },
      { workspace_path: UPPER, item_id: 'request.0000000a', answers: 2, at: 30 },
      { workspace_path: UPPER, item_id: 'request.0000000b', answers: 0, at: 40 },
    ]);
  });

  describe("what Tower compared of a workspace's Attention list (Spec 2296)", () => {
    const seen = (workspace: string, kind: string, id: string, title = id) =>
      db.prepare("INSERT INTO attention_seen (workspace_path, kind, item_id, title, state) VALUES (?, ?, ?, ?, '{}')").run(workspace, kind, id, title);

    it('moves when only the moving spelling has it', () => {
      seen(LOWER, 'workspace', '');
      seen(LOWER, 'item', 'main-1');
      const report = canonicalizeWorkspacePathRows(db, opts);
      expect(report.dropped).toEqual([]);
      expect(rows('SELECT workspace_path, kind, item_id FROM attention_seen ORDER BY kind')).toEqual([
        { workspace_path: UPPER, kind: 'item', item_id: 'main-1' },
        { workspace_path: UPPER, kind: 'workspace', item_id: '' },
      ]);
    });

    it("keeps the canonical spelling's whole, never a mixture, when both have one", () => {
      seen(UPPER, 'workspace', '');
      seen(UPPER, 'item', 'main-1', 'canonical');
      seen(LOWER, 'workspace', '');
      seen(LOWER, 'item', 'main-1', 'moving');
      seen(LOWER, 'item', 'main-2');
      const report = canonicalizeWorkspacePathRows(db, opts);
      expect(report.dropped).toEqual([{ table: 'attention_seen', key: LOWER }]);
      expect(rows('SELECT workspace_path, item_id, title FROM attention_seen ORDER BY kind')).toEqual([
        { workspace_path: UPPER, item_id: 'main-1', title: 'canonical' },
        { workspace_path: UPPER, item_id: '', title: '' },
      ]);
    });

    it('every change and notification moves, and a notification about no item stays', () => {
      const change = db.prepare("INSERT INTO attention_changes (at, workspace_path, kind, item_id, what, title) VALUES (1, ?, 'item', 'main-1', 'filed', 't')");
      change.run(UPPER);
      change.run(LOWER);
      const notification = db.prepare("INSERT INTO notifications (id, at, sender, workspace_path, item_id, title, text) VALUES (?, 1, 'manager', ?, ?, 't', 'x')");
      notification.run('n1', LOWER, 'main-1');
      notification.run('n2', null, null);
      const report = canonicalizeWorkspacePathRows(db, opts);
      expect(report.dropped).toEqual([]);
      expect(rows('SELECT workspace_path FROM attention_changes')).toEqual([{ workspace_path: UPPER }, { workspace_path: UPPER }]);
      expect(rows('SELECT id, workspace_path FROM notifications ORDER BY id')).toEqual([
        { id: 'n1', workspace_path: UPPER },
        { id: 'n2', workspace_path: null },
      ]);
    });
  });

  it('rewrites builder worktree paths to their canonical spelling', () => {
    addBuilder(UPPER, 'builder-air-142', 'c:\\repos\\app\\.builders\\air-142');
    const report = canonicalizeWorkspacePathRows(db, opts);
    expect(rows('SELECT worktree FROM builders')).toEqual([{ worktree: 'C:\\repos\\app\\.builders\\air-142' }]);
    expect(report.worktreesRewritten).toBe(1);
  });

  it('is idempotent: a second run changes nothing', () => {
    addArchitect(LOWER, 'main', 't-arch');
    addBuilder(UPPER, 'b1', 'c:\\repos\\app\\.builders\\b1');
    canonicalizeWorkspacePathRows(db, opts);
    const before = JSON.stringify([rows('SELECT * FROM architect'), rows('SELECT workspace_path, id, worktree FROM builders')]);
    const second = canonicalizeWorkspacePathRows(db, opts);
    expect(second).toEqual({ moved: [], dropped: [], droppedTerminalIds: [], liveDuplicates: [], worktreesRewritten: 0 });
    expect(JSON.stringify([rows('SELECT * FROM architect'), rows('SELECT workspace_path, id, worktree FROM builders')])).toBe(before);
  });

  it('leaves already-canonical rows untouched', () => {
    addArchitect(UPPER, 'main', 't-arch');
    const report = canonicalizeWorkspacePathRows(db, opts);
    expect(report.moved).toEqual([]);
    expect(rows('SELECT workspace_path FROM architect')).toEqual([{ workspace_path: UPPER }]);
  });
});
