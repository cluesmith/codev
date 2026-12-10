/**
 * Spec 2041, test 6 (data half): with a machine-scope row present (the Machine Manager's terminal
 * and its mail), every reader that walks whole tables still sees only workspaces. Nothing creates
 * such rows until phase 3; this pins that, once one exists, no reader lists it as a workspace,
 * crashes on it, or kills it.
 *
 * Runs against a real global.db file (GLOBAL_SCHEMA), so the assertions are on rows Tower writes.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { normalizeWorkspacePath, workspaceKey } from '../utils/workspace-path.js';

const holder = vi.hoisted(() => ({ db: null as unknown as import('better-sqlite3').Database, path: '', workspace: '' }));

vi.mock('../db/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../db/index.js')>();
  return {
    ...actual,
    getGlobalDb: () => holder.db,
    getDb: () => holder.db,
    getGlobalDbPath: () => holder.path,
    closeDb: () => {},
  };
});

// The builder lookup reads its workspace from the config; this workspace is a bare test directory.
vi.mock('../utils/config.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/config.js')>();
  return { ...actual, getConfig: () => ({ workspaceRoot: holder.workspace }) };
});

// The instance list skips workspaces under the temp directory, where this test's workspace lives.
vi.mock('../servers/tower-utils.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../servers/tower-utils.js')>();
  return { ...actual, isTempDirectory: () => false };
});

const { initInstances, shutdownInstances, getAllKnownWorkspacePaths, getKnownWorkspacePaths, getRecordedWorkspacePaths, getInstances } =
  await import('../servers/tower-instances.js');
const { initTerminals, shutdownTerminals, getWorkspaceTerminals, reconcileTerminalSessions, getTerminalSessionsForWorkspace } =
  await import('../servers/tower-terminals.js');
const { resolveIdentity } = await import('../commands/whoami.js');
const { findBuilderById } = await import('../lib/builder-lookup.js');
const { canonicalizeWorkspacePathRows } = await import('../db/canonicalize-workspace-paths.js');
const mailbox = await import('../db/mailbox.js');
const { broadcastForRow } = await import('../servers/mailbox-delivery.js');
const { remoteMailAllowed } = await import('../peer/receiver.js');
const { computeRegisteredShellperPids } = await import('../servers/shellper-husk-sweep.js');

/** A pid that is certainly not running. */
const DEAD_PID = 2_147_483_000;
/** The Machine Manager's shellper stands in as this test process: alive, and never to be signaled. */
const MM_SHELLPER_PID = process.pid;
const MM_TERMINAL = 'mm-terminal';

let tmpRoot: string;
let workspace: string;
const origCwd = process.cwd();

function insertMachineScopeRows(): void {
  holder.db.prepare(
    `INSERT INTO terminal_sessions (id, workspace_path, type, role_id, pid, shellper_socket, shellper_pid, shellper_start_time, cwd)
     VALUES (?, NULL, 'machine-manager', 'manager', ?, ?, ?, 1, ?)`,
  ).run(MM_TERMINAL, MM_SHELLPER_PID, path.join(tmpRoot, 'shellper-mm.sock'), MM_SHELLPER_PID, path.join(tmpRoot, 'site-manager'));
  mailbox.enqueue(holder.db, {
    workspacePath: null as unknown as string, // machine scope: phase 5 gives enqueue a typed way in
    toAgent: 'manager',
    terminalId: MM_TERMINAL,
    fromAgent: 'main',
    fromWorkspace: workspace,
    body: 'hello',
    formattedMessage: 'hello',
    noEnter: false,
    reason: 'no-live-pty',
  }, 1_000);
}

function insertWorkspace(): void {
  holder.db.prepare("INSERT INTO known_workspaces (workspace_path, name, last_launched_at) VALUES (?, ?, datetime('now'))")
    .run(workspace, path.basename(workspace));
  holder.db.prepare("INSERT INTO terminal_sessions (id, workspace_path, type, role_id) VALUES ('ws-arch', ?, 'architect', 'main')")
    .run(workspace);
}

function instanceDeps() {
  return {
    log: vi.fn(),
    workspaceTerminals: getWorkspaceTerminals(),
    getTerminalManager: vi.fn().mockReturnValue({
      getSession: vi.fn(),
      killSession: vi.fn(),
      createSession: vi.fn(),
      createSessionRaw: vi.fn(),
      listSessions: vi.fn().mockReturnValue([]),
    }),
    shellperManager: null,
    getWorkspaceTerminalsEntry: vi.fn().mockReturnValue({ architects: new Map(), builders: new Map(), shells: new Map() }),
    saveTerminalSession: vi.fn(),
    deleteTerminalSession: vi.fn(),
    deleteWorkspaceTerminalSessions: vi.fn(),
    deleteFileTabsForWorkspace: vi.fn(),
    getTerminalsForWorkspace: vi.fn().mockResolvedValue({ terminals: [] }),
  };
}

beforeEach(() => {
  tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2041-readers-')));
  // Made before it is canonicalized: on Windows only an existing path's 8.3 temp name expands,
  // so the rows must carry the spelling the readers derive from the real directory.
  fs.mkdirSync(path.join(tmpRoot, 'workspace', '.git'), { recursive: true });
  workspace = normalizeWorkspacePath(path.join(tmpRoot, 'workspace'));
  holder.workspace = workspace;
  holder.path = path.join(tmpRoot, 'global.db');
  holder.db = new Database(holder.path);
  holder.db.exec(GLOBAL_SCHEMA);
  getWorkspaceTerminals().clear();
});

afterEach(() => {
  process.chdir(origCwd);
  shutdownInstances();
  shutdownTerminals();
  getWorkspaceTerminals().clear();
  vi.restoreAllMocks();
  holder.db.close();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

describe('Spec 2041 — whole-table readers with a machine-scope row present', () => {
  it('lists only real workspaces as known workspaces and as instances', async () => {
    insertWorkspace();
    insertMachineScopeRows();
    initInstances(instanceDeps());

    expect(getAllKnownWorkspacePaths()).toEqual([workspace]);
    expect(getKnownWorkspacePaths()).toEqual([workspace]);
    const instances = await getInstances();
    expect(instances.map((i) => i.workspacePath)).toEqual([workspace]);
  });

  it('counts for removal what Tower recorded or holds a terminal for, never a path a reader only asked about', () => {
    insertWorkspace();
    initInstances(instanceDeps());
    // Reading a path's terminals (`/api/overview?workspace=`, which `afx status` sends for the
    // directory it runs in) leaves an empty slot for a path that is no workspace.
    const askedAbout = tmpRoot;
    getWorkspaceTerminals().set(askedAbout, { architects: new Map(), builders: new Map(), shells: new Map(), fileTabs: new Map() });
    const withShell = path.join(tmpRoot, 'scratch');
    getWorkspaceTerminals().set(withShell, { architects: new Map(), builders: new Map(), shells: new Map([['shell-1', 'term-1']]), fileTabs: new Map() });

    // The map keys each path by workspaceKey(): on Windows, an existing directory's canonical
    // spelling (the temp directory's 8.3 short name expanded); on POSIX, the path as given.
    expect(getRecordedWorkspacePaths().sort()).toEqual([workspace, workspaceKey(withShell)].sort());
    // Stop and listing still see every slot, as before.
    expect(getAllKnownWorkspacePaths()).toContain(workspaceKey(askedAbout));
  });

  it("leaves whoami's own address as it was: the machine row is not a running workspace", () => {
    insertWorkspace();
    insertMachineScopeRows();
    process.chdir(workspace);

    const identity = resolveIdentity({ CODEV_ARCHITECT_NAME: 'main' });

    expect(identity.addressUnavailable).toBeUndefined();
    expect(identity.address).toBe(`${path.basename(workspace)}:architect:main`);
  });

  it('never resolves the Machine Manager as a builder', () => {
    insertWorkspace();
    insertMachineScopeRows();
    process.chdir(workspace);

    expect(findBuilderById('manager')).toBeNull();
    expect(findBuilderById(MM_TERMINAL)).toBeNull();
  });

  it("keeps the Machine Manager's shellper in the husk sweep's registered set, so it is never reaped", async () => {
    insertMachineScopeRows();

    const registered = await computeRegisteredShellperPids(holder.db, async () => 1);

    expect([...registered]).toContain(MM_SHELLPER_PID);
  });

  it('never hands a machine-scope row to a per-workspace session reader', () => {
    insertWorkspace();
    insertMachineScopeRows();

    expect(getTerminalSessionsForWorkspace(workspace).map((r) => r.id)).toEqual(['ws-arch']);
  });

  it('canonicalizes workspace paths without touching or choking on machine scope', () => {
    insertWorkspace();
    insertMachineScopeRows();

    const report = canonicalizeWorkspacePathRows(holder.db, {
      canonicalize: (p: string) => p.toUpperCase(),
      cronTaskId: (p: string, name: string) => `${p}:${name}`,
      isAlive: () => false,
    });

    expect(report.moved).toEqual([{ from: workspace, to: workspace.toUpperCase() }]);
    const mm = holder.db.prepare('SELECT workspace_path FROM terminal_sessions WHERE id = ?').get(MM_TERMINAL) as { workspace_path: string | null };
    expect(mm.workspace_path).toBeNull();
    const mail = holder.db.prepare("SELECT workspace_path FROM mailbox WHERE to_agent = 'manager'").get() as { workspace_path: string | null };
    expect(mail.workspace_path).toBeNull();
  });

  it('startup reconcile leaves the machine row in place, its shellper unsignaled, and registers no workspace for it', async () => {
    insertMachineScopeRows();
    // A workspace row whose directory is gone and whose shellper is dead: the reconcile still
    // judges real workspaces as before, so this one is swept.
    holder.db.prepare(
      `INSERT INTO terminal_sessions (id, workspace_path, type, role_id, shellper_socket, shellper_pid, shellper_start_time)
       VALUES ('gone', ?, 'architect', 'main', ?, ?, 1)`,
    ).run(path.join(workspace, 'no-such-dir'), path.join(tmpRoot, 'shellper-gone.sock'), DEAD_PID);

    const realKill = process.kill.bind(process);
    const signals: Array<[number, string | number | undefined]> = [];
    vi.spyOn(process, 'kill').mockImplementation(((pid: number, signal?: string | number) => {
      signals.push([pid, signal]);
      // Liveness probes pass through; no real signal is sent to the test process.
      if (signal === 0) return realKill(pid, 0);
      if (pid === MM_SHELLPER_PID) return true;
      return realKill(pid, signal);
    }) as typeof process.kill);
    const reconnectSession = vi.fn(async () => null);
    const registerKnownWorkspace = vi.fn();
    initTerminals({
      log: vi.fn(),
      shellperManager: { reconnectSession } as never,
      registerKnownWorkspace,
      getKnownWorkspacePaths: () => [],
    });

    await reconcileTerminalSessions();

    const left = holder.db.prepare('SELECT id, workspace_path FROM terminal_sessions ORDER BY id').all();
    expect(left).toEqual([{ id: MM_TERMINAL, workspace_path: null }]);
    expect(signals.filter(([pid, signal]) => pid === MM_SHELLPER_PID && signal !== 0)).toEqual([]);
    expect(reconnectSession.mock.calls.map((call) => (call as unknown[])[0])).not.toContain(MM_TERMINAL);
    expect(registerKnownWorkspace).not.toHaveBeenCalled();
    expect(holder.db.prepare('SELECT COUNT(*) AS n FROM known_workspaces').get()).toEqual({ n: 0 });
    expect([...getWorkspaceTerminals().keys()]).toEqual([]);
  });
});

describe('Spec 2041 — whole-table mailbox readers with machine-scope mail present', () => {
  it('lists held machine-scope mail with no workspace, beside workspace mail', () => {
    insertMachineScopeRows();
    mailbox.enqueue(holder.db, {
      workspacePath: workspace, toAgent: 'main', terminalId: 'ws-arch', fromAgent: 'spir-1', fromWorkspace: workspace,
      body: 'b', formattedMessage: 'b', noEnter: false, reason: 'busy',
    }, 2_000);

    const held = mailbox.listHeld(holder.db);

    expect(held.map((r) => [r.to_agent, r.workspace_path])).toEqual([['manager', null], ['main', workspace]]);
    expect(mailbox.listHeld(holder.db, workspace).map((r) => r.to_agent)).toEqual(['main']);
  });

  it('broadcasts a delivered machine-scope message with no project rather than throwing', () => {
    insertMachineScopeRows();
    const row = mailbox.listHeld(holder.db)[0];

    const frame = broadcastForRow(row, 5_000);

    expect(frame.to).toEqual({ project: undefined, agent: 'manager' });
  });

  it('gives remote mail no way into machine scope', () => {
    const row = {
      workspace_path: null,
      to_agent: 'manager',
      remote_tower_id: 'tower-x',
      remote_sender: null,
      released_at: null,
    };
    holder.db.prepare('INSERT INTO peer_settings (id, remote_messaging, remote_messaging_changed_at) VALUES (1, 1, 1)').run();

    expect(remoteMailAllowed(holder.db, { architectsOf: () => [] } as never, null, row)).toBe(false);
  });
});
