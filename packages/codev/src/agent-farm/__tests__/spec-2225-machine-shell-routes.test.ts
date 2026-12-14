/**
 * Spec 2225: the machine shells' routes, through Tower's real request handler behind a real HTTP
 * server and the real key and Host check (the local key mocked). The machine shells' module is the
 * real one, its session manager a fake: nothing here starts or signals a process.
 *
 * Covers the spec's request table, the two existing requests by id (rename, delete) for a machine
 * shell, a workspace shell and the Machine Manager, the terminal list, refusals compared with the
 * workspace shell route's, and the adjacent fix: a workspace shell is told its Tower's port.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { TOWER_KEY_HEADER } from '@cluesmith/codev-types';
import type { RouteContext } from '../servers/tower-routes.js';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { TerminalManager } from '../../terminal/pty-manager.js';
import { TOWER_PORT_ENV } from '../../lib/agent-env.js';
import { FakeSessionManager } from './helpers/spec-2225-fake-sessions.js';

const TEST_KEY = 'e'.repeat(64);

const holder = vi.hoisted(() => ({
  db: null as unknown as import('better-sqlite3').Database,
  manager: null as unknown as import('../../terminal/pty-manager.js').TerminalManager,
  settled: true,
  alive: new Set<number>(),
  /** The workspace-terminal stop the instances module does. */
  stopTerminal: null as unknown as ReturnType<typeof import('vitest').vi.fn>,
}));

vi.mock('@cluesmith/codev-core/auth', () => ({
  ensureLocalKey: vi.fn(() => TEST_KEY),
  readLocalKey: vi.fn(() => TEST_KEY),
}));

vi.mock('../db/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../db/index.js')>();
  return { ...actual, getGlobalDb: () => holder.db, getDb: () => holder.db, closeDb: () => {} };
});

vi.mock('../servers/tower-terminals.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../servers/tower-terminals.js')>();
  return {
    ...actual,
    getTerminalManager: () => holder.manager,
    isStartupReconcileSettled: () => holder.settled,
    processExists: (pid: number) => holder.alive.has(pid),
  };
});

// A recorded pid is never looked up on this machine: whether it was reused is the test's to say (never).
vi.mock('../../terminal/session-manager.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../terminal/session-manager.js')>();
  return { ...actual, isShellperPidReused: async () => false };
});

vi.mock('../servers/tower-instances.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../servers/tower-instances.js')>();
  return {
    ...actual,
    instancesReady: () => true,
    stopTerminal: (...args: unknown[]) => holder.stopTerminal(...args),
  };
});

const { handleRequest } = await import('../servers/tower-routes.js');
const { resetExpectedKeyCache } = await import('../utils/server-utils.js');
const { TUNNEL_PROXY_HEADER } = await import('../lib/tunnel-client.js');
const { encodeWorkspacePath } = await import('../lib/tower-client.js');
const { initMachineShells, shutdownMachineShells } = await import('../servers/machine-shells.js');

let shellper: FakeSessionManager;
let root: string;
let home: string;
let workspace: string;
/** Close's `stopTerminal`, as Tower wires it. */
let closeStop: ReturnType<typeof vi.fn>;
let savedEnv: Record<string, string | undefined>;

const ctx = {
  log: vi.fn(),
  port: 4567,
  version: '9.8.7',
  startedAt: '2026-12-11T00:00:00.000Z',
  templatePath: null,
  reactDashboardPath: '/nonexistent/dashboard/dist',
  hasReactDashboard: false,
  getShellperManager: () => shellper,
  broadcastNotification: vi.fn(),
  addSseClient: vi.fn(() => true),
  removeSseClient: vi.fn(),
} as unknown as RouteContext;

let server: http.Server;
let port: number;

interface Answer { status: number; headers: http.IncomingHttpHeaders; text: string; json: Record<string, unknown> | null }

function call(method: string, target: string, opts: { headers?: Record<string, string>; body?: unknown; keyed?: boolean } = {}): Promise<Answer> {
  const headers: Record<string, string> = { ...(opts.keyed === false ? {} : { [TOWER_KEY_HEADER]: TEST_KEY }), ...opts.headers };
  const payload = opts.body === undefined ? undefined : JSON.stringify(opts.body);
  if (payload) headers['content-type'] = 'application/json';
  return new Promise((resolve, reject) => {
    // A connection of its own each time (agent: false). Through Node's keep-alive pool, a test's first
    // request reused the last test's connection after the setup and teardown between them, several
    // seconds on Windows: near the server's 5-second idle close, and one sent as the server closed it
    // failed with ECONNRESET (Node's docs on request.reusedSocket describe the race).
    const req = http.request({ host: '127.0.0.1', port, method, path: target, headers, agent: false }, (res) => {
      let text = '';
      res.setEncoding('utf-8');
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => {
        let json: Record<string, unknown> | null = null;
        try { json = JSON.parse(text); } catch { json = null; }
        resolve({ status: res.statusCode ?? 0, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function shellRows(): Array<{ id: string; label: string; role_id: string }> {
  return holder.db.prepare("SELECT id, label, role_id FROM terminal_sessions WHERE workspace_path IS NULL AND type = 'shell' ORDER BY role_id").all() as never;
}

beforeAll(async () => {
  resetExpectedKeyCache();
  server = http.createServer((req, res) => void handleRequest(req, res, ctx));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  resetExpectedKeyCache();
});

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2225-routes-')));
  home = path.join(root, 'home');
  workspace = path.join(root, 'workspace');
  fs.mkdirSync(home);
  fs.mkdirSync(workspace);
  holder.db = new Database(path.join(root, 'global.db'));
  holder.db.exec(`BEGIN;\n${GLOBAL_SCHEMA}\nCOMMIT;`); // one commit, not one a statement: each waits for the disk, slow on Windows (#2277)
  holder.manager = new TerminalManager({ workspaceRoot: root, logDir: path.join(root, 'logs'), maxSessions: 100, diskLogEnabled: false });
  holder.settled = true;
  holder.alive.clear();
  holder.stopTerminal = vi.fn(async (_manager: unknown, terminalId: string) => {
    const found = await holder.manager.killSession(terminalId);
    return { found, notEndedPid: null };
  });
  shellper = new FakeSessionManager(holder.alive);
  closeStop = vi.fn(async (id: string) => {
    await shellper.killSession(id);
    await holder.manager.killSession(id);
    return { found: true, notEndedPid: null };
  });
  savedEnv = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, SHELL: process.env.SHELL };
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.SHELL = '/bin/sh';
  initMachineShells({ log: vi.fn(), towerPort: ctx.port, shellperManager: shellper as never, stopTerminal: closeStop });
});

afterEach(async () => {
  shutdownMachineShells();
  await holder.manager.shutdown();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  holder.db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// The request table
// ---------------------------------------------------------------------------

describe('Spec 2225 — GET and POST /api/machine-shells', () => {
  it('lists none, opens Shell 1 (201), then lists it', async () => {
    expect(await call('GET', '/api/machine-shells')).toMatchObject({ status: 200, json: { shells: [] } });

    const opened = await call('POST', '/api/machine-shells');

    expect(opened.status).toBe(201);
    const shell = (opened.json as { shell: { id: string } }).shell;
    expect(shell).toEqual({ id: expect.any(String), name: 'Shell 1', state: 'running' });
    expect(await call('GET', '/api/machine-shells')).toMatchObject({ status: 200, json: { shells: [shell] } });
  });

  it('at the terminal limit: 503 MAX_SESSIONS with the plain sentence', async () => {
    holder.manager = new TerminalManager({ workspaceRoot: root, logDir: path.join(root, 'logs'), maxSessions: 1, diskLogEnabled: false });
    holder.manager.createSessionRaw({ label: 'another terminal', cwd: root });

    const answer = await call('POST', '/api/machine-shells');

    expect(answer.status).toBe(503);
    expect(answer.json).toEqual({ error: 'MAX_SESSIONS', message: 'Tower has 1 terminals open, its limit. Close one and try again.' });
    expect(shellper.created).toEqual([]);
  });

  it('a shell that cannot be opened: 500 SHELL_FAILED with the reason', async () => {
    shellper.createError = new Error('spawn failed');

    const answer = await call('POST', '/api/machine-shells');

    expect(answer.status).toBe(500);
    expect(answer.json).toEqual({ error: 'SHELL_FAILED', message: 'Could not open a shell: spawn failed' });
  });

  it('Tower still reconnecting its terminals: 503 STARTING_UP for all three, with Retry-After', async () => {
    holder.settled = false;

    for (const [method, target] of [['GET', '/api/machine-shells'], ['POST', '/api/machine-shells'], ['DELETE', '/api/machine-shells/x']]) {
      const answer = await call(method, target);
      expect(answer.status).toBe(503);
      expect(answer.json).toMatchObject({ error: 'STARTING_UP' });
      expect(answer.headers['retry-after']).toBe('1');
    }
    expect(shellper.created).toEqual([]);
  });

  it('the module not wired yet: 503 STARTING_UP', async () => {
    shutdownMachineShells();

    expect(await call('GET', '/api/machine-shells')).toMatchObject({ status: 503, json: { error: 'STARTING_UP' } });
  });

  it('answers the same through Codev Cloud (the tunnel\'s marker and the key)', async () => {
    const opened = await call('POST', '/api/machine-shells', { headers: { [TUNNEL_PROXY_HEADER]: '1' } });
    expect(opened.status).toBe(201);
    const listed = await call('GET', '/api/machine-shells', { headers: { [TUNNEL_PROXY_HEADER]: '1' } });
    expect(listed).toMatchObject({ status: 200, json: { shells: [opened.json!.shell] } });
  });
});

describe('Spec 2225 — DELETE /api/machine-shells/<id>', () => {
  async function open(): Promise<string> {
    return ((await call('POST', '/api/machine-shells')).json as { shell: { id: string } }).shell.id;
  }

  it('closes it (204); again, or an unknown id or the Machine Manager\'s: 404 NOT_FOUND', async () => {
    const id = await open();
    holder.db.prepare("INSERT INTO terminal_sessions (id, workspace_path, type, label) VALUES ('mm', NULL, 'machine-manager', 'Machine Manager')").run();

    const closed = await call('DELETE', `/api/machine-shells/${id}`);
    expect(closed.status).toBe(204);
    expect(closed.text).toBe('');
    expect(closeStop).toHaveBeenCalledWith(id);
    expect(shellRows()).toEqual([]);

    for (const target of [id, 'nope', 'mm']) {
      const answer = await call('DELETE', `/api/machine-shells/${target}`);
      expect(answer.status).toBe(404);
      expect(answer.json).toMatchObject({ error: 'NOT_FOUND', message: expect.any(String) });
    }
  });

  it('one Tower cannot reach: 409 UNREACHABLE naming its process, and its record kept', async () => {
    holder.db.prepare(`INSERT INTO terminal_sessions (id, workspace_path, type, role_id, pid, shellper_socket, shellper_pid, shellper_start_time, label, cwd)
      VALUES ('far', NULL, 'shell', 'shell-1', 777, '/sock/x.sock', 777, 7, 'Shell 1', ?)`).run(home);
    holder.alive.add(777);
    shellper.reconnect = 'no-answer';

    const answer = await call('DELETE', '/api/machine-shells/far');

    expect(answer.status).toBe(409);
    expect(answer.json).toMatchObject({ error: 'UNREACHABLE' });
    expect(String(answer.json!.message)).toContain('pid 777');
    expect(shellRows()).toHaveLength(1);
    expect(closeStop).not.toHaveBeenCalled();
  });

  it('its process outlives the kill: 500 SHELL_FAILED, and it stays listed', async () => {
    const id = await open();
    closeStop.mockResolvedValueOnce({ found: true, notEndedPid: 4242 });

    const answer = await call('DELETE', `/api/machine-shells/${id}`);

    expect(answer.status).toBe(500);
    expect(answer.json).toEqual({ error: 'SHELL_FAILED', message: 'Could not close Shell 1: its session process (pid 4242) did not end' });
    expect(shellRows()).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// The two existing requests by id, and the terminal list
// ---------------------------------------------------------------------------

describe('Spec 2225 — the existing requests by id, and the terminal list', () => {
  /** A workspace shell, as the workspace shell route leaves one: a terminal and a row. */
  function workspaceShell(id: string, label: string): void {
    holder.manager.createSessionRaw({ label, cwd: workspace, id });
    holder.db.prepare("INSERT INTO terminal_sessions (id, workspace_path, type, role_id, label) VALUES (?, ?, 'shell', 'shell-1', ?)").run(id, workspace, label);
  }

  it('DELETE /api/terminals/<id> on a machine shell closes it as the machine shell route does', async () => {
    const id = ((await call('POST', '/api/machine-shells')).json as { shell: { id: string } }).shell.id;

    expect((await call('DELETE', `/api/terminals/${id}`)).status).toBe(204);

    expect(closeStop).toHaveBeenCalledWith(id);
    expect(holder.stopTerminal).not.toHaveBeenCalled();
    expect(shellRows()).toEqual([]);
  });

  it('DELETE /api/terminals/<id> keeps the record of a machine shell it cannot end', async () => {
    holder.db.prepare(`INSERT INTO terminal_sessions (id, workspace_path, type, role_id, pid, shellper_socket, shellper_pid, shellper_start_time, label, cwd)
      VALUES ('far', NULL, 'shell', 'shell-1', 777, '/sock/x.sock', 777, 7, 'Shell 1', ?)`).run(home);
    holder.alive.add(777);
    shellper.reconnect = 'no-answer';

    const unreachable = await call('DELETE', '/api/terminals/far');
    expect(unreachable).toMatchObject({ status: 409, json: { error: 'UNREACHABLE' } });
    expect(shellRows()).toHaveLength(1);

    shellper.reconnect = 'answer';
    closeStop.mockResolvedValueOnce({ found: true, notEndedPid: 4242 });
    const survived = await call('DELETE', '/api/terminals/far');
    expect(survived).toMatchObject({ status: 500, json: { error: 'SHELL_FAILED' } });
    expect(shellRows()).toHaveLength(1);
  });

  it('DELETE /api/terminals/<id> on a workspace shell is unchanged', async () => {
    workspaceShell('ws-1', 'Shell 1');

    expect((await call('DELETE', '/api/terminals/ws-1')).status).toBe(204);

    expect(holder.stopTerminal).toHaveBeenCalledWith(holder.manager, 'ws-1', 'Terminal stop');
    expect(closeStop).not.toHaveBeenCalled();
  });

  it('PATCH /api/terminals/<id>/rename renames a machine shell among machine shells, keeping its number', async () => {
    const one = ((await call('POST', '/api/machine-shells')).json as { shell: { id: string } }).shell.id;
    const two = ((await call('POST', '/api/machine-shells')).json as { shell: { id: string } }).shell.id;
    workspaceShell('ws-1', 'logs-1');

    expect(await call('PATCH', `/api/terminals/${one}/rename`, { body: { name: 'logs' } })).toMatchObject({ status: 200, json: { id: one, name: 'logs' } });
    expect(await call('PATCH', `/api/terminals/${two}/rename`, { body: { name: 'logs' } })).toMatchObject({ status: 200, json: { id: two, name: 'logs-1' } });

    expect(shellRows().map((row) => [row.role_id, row.label])).toEqual([['shell-1', 'logs'], ['shell-2', 'logs-1']]);
    expect(await call('GET', '/api/machine-shells')).toMatchObject({ json: { shells: [{ name: 'logs' }, { name: 'logs-1' }] } });
  });

  it('PATCH rename still refuses the Machine Manager (403) and still renames a workspace shell in its workspace', async () => {
    holder.manager.createSessionRaw({ label: 'Machine Manager', cwd: root, id: 'mm' });
    holder.db.prepare("INSERT INTO terminal_sessions (id, workspace_path, type, label) VALUES ('mm', NULL, 'machine-manager', 'Machine Manager')").run();
    workspaceShell('ws-1', 'Shell 1');
    await call('POST', '/api/machine-shells');
    await call('PATCH', `/api/terminals/${shellRows()[0].id}/rename`, { body: { name: 'build' } });

    expect((await call('PATCH', '/api/terminals/mm/rename', { body: { name: 'x' } })).status).toBe(403);
    // A machine shell's name does not count in a workspace.
    expect(await call('PATCH', '/api/terminals/ws-1/rename', { body: { name: 'build' } })).toMatchObject({ status: 200, json: { name: 'build' } });
  });

  it('GET /api/terminals leaves machine shells out', async () => {
    workspaceShell('ws-1', 'Shell 1');
    const id = ((await call('POST', '/api/machine-shells')).json as { shell: { id: string } }).shell.id;

    const ids = ((await call('GET', '/api/terminals')).json as { terminals: Array<{ id: string }> }).terminals.map((t) => t.id);

    expect(ids).toEqual(['ws-1']);
    expect(ids).not.toContain(id);
  });
});

// ---------------------------------------------------------------------------
// Refused exactly where the workspace shell route is refused
// ---------------------------------------------------------------------------

describe('Spec 2225 — the key and the Host, as for the workspace shell route', () => {
  const variants: Array<[string, { headers?: Record<string, string>; keyed?: boolean }]> = [
    ['no key', { keyed: false }],
    ['a wrong key', { keyed: false, headers: { [TOWER_KEY_HEADER]: 'f'.repeat(64) } }],
    ['a Host Tower does not accept', { headers: { host: 'rebound.example:4100' } }],
  ];

  for (const [what, opts] of variants) {
    it(`${what}: each new route answers as POST /workspace/<…>/api/tabs/shell does, and nothing is opened`, async () => {
      const reference = await call('POST', `/workspace/${encodeWorkspacePath(workspace)}/api/tabs/shell`, opts);
      expect(reference.status).toBe(401);

      for (const [method, target] of [['GET', '/api/machine-shells'], ['POST', '/api/machine-shells'], ['DELETE', '/api/machine-shells/x']]) {
        const answer = await call(method, target, opts);
        expect({ status: answer.status, text: answer.text }).toEqual({ status: reference.status, text: reference.text });
      }
      expect(shellper.created).toEqual([]);
    });
  }
});

// ---------------------------------------------------------------------------
// The adjacent fix
// ---------------------------------------------------------------------------

describe('Spec 2225 — a workspace shell is told its Tower\'s port', () => {
  it('in a session process', async () => {
    const answer = await call('POST', `/workspace/${encodeWorkspacePath(workspace)}/api/tabs/shell`);

    expect(answer.status).toBe(200);
    expect(shellper.created[0].env[TOWER_PORT_ENV]).toBe(String(ctx.port));
    expect(shellper.created[0].env.TOWER_PORT).toBe(String(ctx.port));
  });

  it('without one (a shell that dies with Tower)', async () => {
    const createSession = vi.spyOn(holder.manager, 'createSession').mockResolvedValue({ id: 'np-1', label: 'Shell 1', pid: 1 } as never);
    const noSessions = { ...ctx, getShellperManager: () => null } as RouteContext;
    const local = http.createServer((req, res) => void handleRequest(req, res, noSessions));
    await new Promise<void>((resolve) => local.listen(0, '127.0.0.1', resolve));
    try {
      const localPort = (local.address() as AddressInfo).port;
      const response = await fetch(`http://127.0.0.1:${localPort}/workspace/${encodeWorkspacePath(workspace)}/api/tabs/shell`, {
        method: 'POST', headers: { [TOWER_KEY_HEADER]: TEST_KEY },
      });
      expect(response.status).toBe(200);
      const env = (createSession.mock.calls[0][0] as { env: Record<string, string> }).env;
      expect(env[TOWER_PORT_ENV]).toBe(String(ctx.port));
      // It cannot keep `afx rename`, so it still has no id for it.
      expect(env).not.toHaveProperty('SHELLPER_SESSION_ID');
    } finally {
      await new Promise<void>((resolve) => local.close(() => resolve()));
    }
  });
});
