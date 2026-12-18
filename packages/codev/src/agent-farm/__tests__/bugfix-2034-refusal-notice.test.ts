/**
 * Issue #2034, sending Tower: who is told that a held message was refused.
 *
 * `noticeToSender` with the real registry and mailbox, over an in-memory database: the notice
 * is one ordinary held row for the agent that sent the message, or for its workspace's front
 * door when that agent is no longer on record; for the Machine Manager (Issue #2105), its own, in
 * machine scope. What the notice says, and when it is raised, is in `peer-cloud-wiring.test.ts`,
 * `peer-outbox.test.ts` and `spec-2105-sender.test.ts`.
 */

import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import type { Builder } from '../types.js';

let db: Database.Database | null = null;
vi.mock('../db/index.js', () => {
  const ensure = () => {
    if (!db) {
      db = new Database(':memory:');
      db.exec(GLOBAL_SCHEMA);
    }
    return db;
  };
  return { getDb: ensure, getGlobalDb: ensure, closeDb: () => {}, closeGlobalDb: () => {} };
});

const { getGlobalDb } = await import('../db/index.js');
const { setArchitectByName, upsertBuilder } = await import('../state.js');
const { noticeToSender, setMailboxBroadcaster } = await import('../servers/mailbox-wiring.js');
const { listHeld } = await import('../db/mailbox.js');
import { normalizeWorkspacePath } from '../utils/workspace-path.js';
import type { MachineManagerState } from '@cluesmith/codev-types';
const { setMachineManagerPresence } = await import('../servers/machine-manager-presence.js');
type MachineManagerPresence = import('../servers/machine-manager-presence.js').MachineManagerPresence;

const WS = normalizeWorkspacePath(mkdtempSync(join(tmpdir(), 'bugfix-2034-notice-')));
const NOTICE = 'Not delivered: the message from architect:local to afx://devvm/codev:architect:main (id x, sent y).\nRefused by devvm: it has no agent codev:architect:main.';

const logs: string[] = [];
const tell = (agent: string | null, workspacePath: string | null = WS) =>
  noticeToSender((level, message) => logs.push(`${level} ${message}`), { workspacePath, agent }, NOTICE);
const held = () => listHeld(getGlobalDb(), WS);

beforeEach(() => {
  db?.close();
  db = null;
  logs.length = 0;
  for (const [i, name] of ['main', 'local'].entries()) {
    setArchitectByName(WS, name, { name, cmd: 'claude', startedAt: `2026-01-0${i + 1}T00:00:00.000Z` });
  }
  const worktree = join(WS, '.builders', 'spir-7');
  mkdirSync(worktree, { recursive: true });
  upsertBuilder({
    id: 'builder-spir-7',
    name: 'builder-spir-7',
    status: 'implementing',
    phase: 'implement',
    worktree,
    branch: 'builder/spir-7',
    type: 'spec',
    spawnedByArchitect: 'local',
  } as Builder);
});
afterEach(() => vi.restoreAllMocks());
afterAll(() => {
  db?.close();
  db = null;
  rmSync(WS, { recursive: true, force: true });
});

describe('the notice goes to the agent that sent the message', () => {
  it.each([
    ['a named architect', 'architect:local', 'local'],
    ['an architect whose name its send did not carry: the front door', 'architect', 'main'],
    ['a builder', 'builder-spir-7', 'builder-spir-7'],
  ])('%s', (_who, agent, toAgent) => {
    tell(agent);
    const rows = held();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ workspace_path: WS, to_agent: toAgent, body: NOTICE, from_agent: 'af-mailbox', status: 'held', supersede_key: null, remote_tower_id: null });
    const lines = rows[0].formatted_message.split('\n');
    expect(lines[0]).toMatch(new RegExp(`^### \\[BUILDER af-mailbox MESSAGE → ${toAgent} \\| .*\\] ###$`));
    expect(lines.slice(1, -1).join('\n')).toBe(NOTICE);
    // Not an instruction: a builder must not read it as its architect's word.
    expect(rows[0].formatted_message).not.toContain('INSTRUCTION');
  });
});

describe('the front door is told when that agent is not on record', () => {
  it.each([
    ['an architect since removed', 'architect:gone'],
    ['a builder since cleaned up', 'builder-spir-9'],
    ['a sender that is no agent', 'vscode-user'],
    ['an id that only looks like an architect', 'architect-3'],
    ['an id that names another workspace', 'notes:architect:main'],
    ['a sender with no identity', null],
  ])('%s', (_who, agent) => {
    tell(agent);
    expect(held().map((row) => row.to_agent)).toEqual(['main']);
  });
});

it('with no architect on record there is no one to tell, and the log says so', () => {
  tell('architect:main', 'unknown');
  expect((getGlobalDb().prepare('SELECT COUNT(*) AS n FROM mailbox').get() as { n: number }).n).toBe(0);
  expect(logs).toEqual([expect.stringMatching(/^WARN .*architect:main.*no one to go to/)]);
});

it('two refusals are two notices, and what shows held mail is refreshed', () => {
  const events: string[] = [];
  setMailboxBroadcaster((event) => events.push(event.type));
  tell('architect:local');
  tell('architect:local');
  expect(held()).toHaveLength(2);
  expect(events.filter((type) => type === 'overview-changed').length).toBeGreaterThanOrEqual(2);
  setMailboxBroadcaster(() => {});
});

describe("Issue #2105: the Machine Manager's notice is its own, in machine scope", () => {
  const presence = (state: 'running' | 'stopped' | 'off'): MachineManagerPresence => ({
    terminalId: () => (state === 'running' ? 'term-manager' : null),
    state: () => ({ state, harness: 'claude', reason: state === 'running' ? null : `it is ${state}` }) as MachineManagerState,
  });
  const machineScope = () => listHeld(getGlobalDb(), null);
  afterEach(() => setMachineManagerPresence(null));

  it.each([['running'], ['stopped']] as const)('to a Machine Manager on record (%s): held for it, in no workspace', (state) => {
    setMachineManagerPresence(presence(state));
    tell('manager', null);
    const rows = machineScope();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ workspace_path: null, to_agent: 'manager', body: NOTICE, from_agent: 'af-mailbox', from_workspace: null, status: 'held' });
    expect(rows[0].formatted_message.split('\n')[0]).toMatch(/^### \[BUILDER af-mailbox MESSAGE → manager \| .*\] ###$/);
    // No workspace holds it.
    expect(held()).toEqual([]);
  });

  it.each([
    ['off', () => setMachineManagerPresence(presence('off'))],
    ['run by no Machine Manager', () => setMachineManagerPresence(null)],
  ])('on a Tower whose Machine Manager is %s there is no one to tell, and the log says so', (_name, arrange) => {
    arrange();
    tell('manager', null);
    expect((getGlobalDb().prepare('SELECT COUNT(*) AS n FROM mailbox').get() as { n: number }).n).toBe(0);
    expect(logs).toEqual([expect.stringMatching(/^WARN \[inbox\] a notice for the Machine Manager has no one to go to/)]);
  });
});
