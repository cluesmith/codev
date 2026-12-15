/**
 * Issue #2343: adding a workspace refuses the places `afx workspace remove` refuses to delete: a
 * filesystem root, the home directory or a directory holding it, the agent-farm directory, the
 * Machine Manager's home or anything inside one, and a directory inside or holding a workspace
 * Tower knows. Refused before anything is adopted, registered or started, the same for every
 * caller of the route.
 *
 * Through Tower's real route handler and the real `launchInstance`, over an in-memory global.db.
 * No Tower is started and no port opened. Every directory is a throwaway; the home, agent-farm
 * directory and Machine Manager home checked against are throwaways handed to Tower, never this
 * machine's. Adopt is a stand-in that records where it ran: `npx` never runs.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type http from 'node:http';
import { Readable } from 'node:stream';
import Database from 'better-sqlite3';
import { ensureLocalKey } from '@cluesmith/codev-core/auth';
import { TOWER_KEY_HEADER } from '@cluesmith/codev-types';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { workspaceKey } from '../utils/workspace-path.js';

const { dbHolder } = vi.hoisted(() => ({
  dbHolder: { db: null as unknown as import('better-sqlite3').Database },
}));

vi.mock('../db/index.js', () => ({
  getGlobalDb: () => dbHolder.db,
  getDb: () => dbHolder.db,
  closeDb: () => {},
}));

import { handleRequest, type RouteContext } from '../servers/tower-routes.js';
import { initInstances, shutdownInstances, type InstanceDeps } from '../servers/tower-instances.js';
import { getWorkspaceTerminals } from '../servers/tower-terminals.js';

let tmpRoot: string;
let home: string;
let agentFarmDir: string;
let machineManagerHome: string;
let adoptedIn: string[];
let createSession: ReturnType<typeof vi.fn>;
let savedArchitectCmd: string | undefined;

function makeDeps(): InstanceDeps {
  createSession = vi.fn().mockResolvedValue({ id: 'arch-1', pid: 1234 });
  const entries = new Map<string, { architects: Map<string, unknown>; builders: Map<string, unknown>; shells: Map<string, unknown> }>();
  return {
    log: vi.fn(),
    workspaceTerminals: new Map(),
    getTerminalManager: vi.fn().mockReturnValue({
      getSession: vi.fn(),
      killSession: vi.fn(),
      createSession,
      createSessionRaw: vi.fn(),
      listSessions: vi.fn().mockReturnValue([]),
    }),
    shellperManager: null,
    getWorkspaceTerminalsEntry: vi.fn((p: string) => {
      if (!entries.has(p)) entries.set(p, { architects: new Map(), builders: new Map(), shells: new Map() });
      return entries.get(p)!;
    }),
    saveTerminalSession: vi.fn(),
    deleteTerminalSession: vi.fn(),
    deleteWorkspaceTerminalSessions: vi.fn(),
    deleteFileTabsForWorkspace: vi.fn(),
    getTerminalsForWorkspace: vi.fn().mockResolvedValue({ terminals: [] }),
    protectedPlaces: { homeDir: home, agentFarmDir, machineManagerHome },
    // Records where it ran and writes nothing: without the refusal it would be handed a root.
    adopt: async (workspacePath: string) => {
      adoptedIn.push(workspacePath);
    },
  } as unknown as InstanceDeps;
}

// The port only names the request's origin: no server listens on it.
const ctx = { log: vi.fn(), port: 4100 } as unknown as RouteContext;

/** One request through Tower's route handler, keyed as any client of Tower is. */
async function request(method: string, url: string, body?: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
  const req = Readable.from(body === undefined ? [] : [JSON.stringify(body)]) as unknown as http.IncomingMessage;
  Object.assign(req, {
    method,
    url,
    headers: { host: 'localhost:4100', 'content-type': 'application/json', [TOWER_KEY_HEADER]: ensureLocalKey() },
    socket: { remoteAddress: '127.0.0.1' },
  });
  let status = 200;
  let text = '';
  const res = {
    headersSent: false,
    setHeader: () => {},
    writeHead(code: number) { status = code; this.headersSent = true; return this; },
    write(chunk: string) { text += chunk; return true; },
    end(chunk?: string) { if (chunk) text += chunk; },
  } as unknown as http.ServerResponse;
  await handleRequest(req, res, ctx);
  return { status, json: JSON.parse(text) as Record<string, unknown> };
}

/** `POST /api/launch`: the Workspaces tab's Add. */
const launch = (workspacePath: string) => request('POST', '/api/launch', { workspacePath });

/** `POST /api/workspaces/:path/activate`: `afx workspace start`. */
const activate = (workspacePath: string) =>
  request('POST', `/api/workspaces/${Buffer.from(workspacePath).toString('base64url')}/activate`, {});

function registered(): string[] {
  return (dbHolder.db.prepare('SELECT workspace_path FROM known_workspaces').all() as Array<{ workspace_path: string }>)
    .map((row) => row.workspace_path);
}

function dir(...parts: string[]): string {
  const p = path.join(tmpRoot, ...parts);
  fs.mkdirSync(p, { recursive: true });
  return p;
}

/** Answered with the refusal, and nothing adopted, registered or started. */
async function expectRefused(answer: Promise<{ status: number; json: Record<string, unknown> }>, error: string, before: string[] = []): Promise<void> {
  const { status, json } = await answer;
  expect(json).toEqual({ success: false, error });
  expect(status).toBe(400);
  expect(adoptedIn).toEqual([]);
  expect(registered()).toEqual(before);
  expect(createSession).not.toHaveBeenCalled();
}

beforeEach(() => {
  dbHolder.db = new Database(':memory:');
  dbHolder.db.exec(GLOBAL_SCHEMA);
  tmpRoot = workspaceKey(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bugfix-2343-'))));
  home = dir('users', 'me');
  agentFarmDir = dir('agent-farm');
  machineManagerHome = dir('agent-farm', 'site-manager');
  adoptedIn = [];
  getWorkspaceTerminals().clear();
  // A stand-in architect command: nothing is spawned (createSession is a double), and no harness is looked up.
  savedArchitectCmd = process.env.TOWER_ARCHITECT_CMD;
  process.env.TOWER_ARCHITECT_CMD = 'architect-stand-in';
  initInstances(makeDeps());
});

afterEach(() => {
  shutdownInstances();
  getWorkspaceTerminals().clear();
  dbHolder.db.close();
  if (savedArchitectCmd === undefined) delete process.env.TOWER_ARCHITECT_CMD;
  else process.env.TOWER_ARCHITECT_CMD = savedArchitectCmd;
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

describe('Issue #2343: adding a workspace refuses the places removal refuses', () => {
  it('the home directory', async () => {
    await expectRefused(launch(home), `Refusing to add a workspace: ${home} is the home directory.`);
  });

  it('a directory holding the home directory', async () => {
    const users = path.dirname(home);
    await expectRefused(launch(users), `Refusing to add a workspace: ${users} holds the home directory.`);
  });

  it('a filesystem root', async () => {
    const root = path.parse(tmpRoot).root;
    const { status, json } = await launch(root);
    expect(status).toBe(400);
    expect(json.success).toBe(false);
    expect(json.error).toMatch(/^Refusing to add a workspace: /);
    expect(json.error).toContain(`${root} is a filesystem root`);
    expect(adoptedIn).toEqual([]);
    expect(registered()).toEqual([]);
    expect(createSession).not.toHaveBeenCalled();
  });

  it('the agent-farm directory, and a directory inside it', async () => {
    // It holds the Machine Manager's home too, and removal names both.
    await expectRefused(
      launch(agentFarmDir),
      `Refusing to add a workspace: ${agentFarmDir} holds the Machine Manager's home (${machineManagerHome}); `
        + `${agentFarmDir} is the agent-farm directory.`,
    );
    const inside = dir('agent-farm', 'logs');
    await expectRefused(
      launch(inside),
      `Refusing to add a workspace: ${inside} lies inside the agent-farm directory (${agentFarmDir}).`,
    );
  });

  it("the Machine Manager's home", async () => {
    // It lies inside the agent-farm directory too, and removal names both.
    await expectRefused(
      launch(machineManagerHome),
      `Refusing to add a workspace: ${machineManagerHome} is the Machine Manager's home; `
        + `${machineManagerHome} lies inside the agent-farm directory (${agentFarmDir}).`,
    );
  });

  it('a directory inside a workspace Tower knows, and one holding it', async () => {
    const ws = dir('work', 'ws');
    expect((await launch(ws)).json.success).toBe(true);
    createSession.mockClear();
    adoptedIn.length = 0;

    const inside = dir('work', 'ws', 'sub');
    await expectRefused(launch(inside), `Refusing to add a workspace: ${inside} lies inside another workspace, ${ws}.`, [ws]);
    const holder = path.dirname(ws);
    await expectRefused(launch(holder), `Refusing to add a workspace: ${holder} holds another workspace, ${ws}.`, [ws]);
  });

  it('`afx workspace start` (the activate route) is refused the same way', async () => {
    await expectRefused(activate(home), `Refusing to add a workspace: ${home} is the home directory.`);
  });

  it('an ordinary directory is still adopted, registered and started', async () => {
    const plain = dir('projects', 'plain');
    const { status, json } = await launch(plain);
    expect(status).toBe(200);
    expect(json).toMatchObject({ success: true, adopted: true, workspacePath: plain });
    expect(adoptedIn).toEqual([plain]);
    expect(registered()).toEqual([plain]);
    expect(createSession).toHaveBeenCalledTimes(1);
  });

  it('a home Tower recorded as a workspace before this check is refused a start, by either route', async () => {
    dbHolder.db.prepare("INSERT INTO known_workspaces (workspace_path, name, last_launched_at) VALUES (?, ?, datetime('now'))")
      .run(home, path.basename(home));
    const refusal = `Refusing to start a workspace: ${home} is the home directory.`;
    await expectRefused(launch(home), refusal, [home]);
    await expectRefused(activate(home), refusal, [home]);
  });

  it('a home Tower recorded as a workspace before this check does not refuse a directory under it', async () => {
    // Added through this bug: removal refuses the home, so it can never be taken off the list.
    dbHolder.db.prepare("INSERT INTO known_workspaces (workspace_path, name, last_launched_at) VALUES (?, ?, datetime('now'))")
      .run(home, path.basename(home));
    const project = dir('users', 'me', 'projects', 'thing');
    const { status, json } = await launch(project);
    expect(status).toBe(200);
    expect(json).toMatchObject({ success: true, adopted: true, workspacePath: project });
    expect(adoptedIn).toEqual([project]);
    expect(registered().sort()).toEqual([home, project].sort());
    expect(createSession).toHaveBeenCalledTimes(1);
  });

  it('a workspace Tower already knows starts as before, even one nested in another', async () => {
    // Recorded before this check existed: starting it adds nothing.
    const outer = dir('old', 'outer');
    const inner = dir('old', 'outer', 'inner');
    for (const p of [outer, inner]) fs.mkdirSync(path.join(p, 'codev'));
    for (const p of [outer, inner]) {
      dbHolder.db.prepare("INSERT INTO known_workspaces (workspace_path, name, last_launched_at) VALUES (?, ?, datetime('now'))")
        .run(p, path.basename(p));
    }
    const { status, json } = await launch(inner);
    expect(status).toBe(200);
    expect(json.success).toBe(true);
    expect(createSession).toHaveBeenCalledTimes(1);
  });
});
