/**
 * Spec 2041, phase 5 (test 12's mailbox half, and R4's "every mailbox path matches the machine
 * scope explicitly"): the Machine Manager's mail is addressed in machine scope (a NULL
 * `workspace_path`, agent `manager`), and every path that selects or updates rows by scope finds
 * it: drain, hold-reason update, supersede, dismiss, escalation, held counts, held-mail notices
 * and the inbox listing. One test per path, each with a workspace row beside it addressed to an
 * agent of the same name, so a query that matched by agent alone, or by `workspace_path = ?`
 * (which never matches NULL), fails here.
 *
 * Runs on a real GLOBAL_SCHEMA database, so the rows are the ones Tower writes.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { GLOBAL_SCHEMA } from '../db/schema.js';
import { ATTENTION_CHANGES_SENDER, DECISIONS_TAB_SENDER, type MachineManagerState } from '@cluesmith/codev-types';

const holder = vi.hoisted(() => ({
  db: null as unknown as import('better-sqlite3').Database,
  sessions: new Map<string, unknown>(),
}));

vi.mock('../db/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../db/index.js')>()),
  getGlobalDb: () => holder.db,
}));

// The wiring finds live terminals on the terminal map (no workspace's holds the Machine Manager)
// and through the terminal manager; both are this test's.
vi.mock('../servers/tower-terminals.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../servers/tower-terminals.js')>()),
  getWorkspaceTerminals: () => new Map(),
  getTerminalManager: () => ({ getSession: (id: string) => holder.sessions.get(id) }),
}));

// Who a held-mail notice goes to is the registry's answer for the sender; here every agent a
// sender names is on record in the sender's own workspace.
vi.mock('../servers/tower-messages.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../servers/tower-messages.js')>();
  return {
    ...actual,
    resolveAgentInRegistry: (address: { kind: string; name?: string }, from: { workspace?: string }) =>
      from.workspace === undefined
        ? { code: 'NO_CONTEXT', message: 'no workspace' }
        : {
            workspacePath: from.workspace,
            agent: address.kind === 'architect' ? (address.name ?? 'main') : address.name,
            kind: address.kind === 'architect' ? 'architect' : 'builder',
          },
  };
});

const mailbox = await import('../db/mailbox.js');
const { deliverAgentMail, MailboxDrainer, agentKey, splitAgentKey, scopeLabel } = await import('../servers/mailbox-delivery.js');
type DeliveryPorts = import('../servers/mailbox-delivery.js').DeliveryPorts;
type DeliverySession = import('../servers/mailbox-delivery.js').DeliverySession;
type HeldOwnerNoticeInfo = import('../servers/mailbox-delivery.js').HeldOwnerNoticeInfo;
const { resolveLiveSessionForAgent, resolveAgentForSession, makeDeliveryPorts, machineScopeNoticeKeyPrefix, formatMachineManagerNoticeBody } =
  await import('../servers/mailbox-wiring.js');
const { setMachineManagerPresence, machineManagerHoldNote } = await import('../servers/machine-manager-presence.js');
const { resetSubmissionChains } = await import('../servers/session-submit.js');

const WS_A = '/ws/codev';
const WS_B = '/ws/codev-cloud';
const MANAGER = 'manager';
const MM_TERMINAL = 'mm-terminal';
const NOW = 1_000_000;

const RUNNING: MachineManagerState = { state: 'running', reason: null } as MachineManagerState;
const NOT_READY: MachineManagerState = {
  state: 'not-ready',
  reason: 'its terminal is showing a prompt',
} as MachineManagerState;

let db: Database.Database;

beforeEach(() => {
  resetSubmissionChains();
  db = new Database(':memory:');
  db.exec(GLOBAL_SCHEMA);
  holder.db = db;
  holder.sessions.clear();
  setMachineManagerPresence(null);
});

afterEach(() => {
  setMachineManagerPresence(null);
  db.close();
});

/** A held row for the Machine Manager: machine scope. */
function toManager(over: Partial<import('../db/mailbox.js').EnqueueInput> = {}, now = NOW) {
  return mailbox.enqueue(
    db,
    {
      workspacePath: null,
      toAgent: MANAGER,
      body: 'to the machine manager',
      formattedMessage: '[to the machine manager]',
      fromAgent: 'architect:main',
      fromWorkspace: WS_A,
      reason: 'busy',
      ...over,
    },
    now,
  );
}

/** A held row for a legacy shell named `manager` in a workspace: the row a scope-blind query would take. */
function toWorkspaceManager(over: Partial<import('../db/mailbox.js').EnqueueInput> = {}, now = NOW) {
  return mailbox.enqueue(
    db,
    {
      workspacePath: WS_A,
      toAgent: MANAGER,
      body: 'to a shell in a workspace',
      formattedMessage: '[to a shell]',
      fromAgent: 'architect:main',
      fromWorkspace: WS_A,
      reason: 'busy',
      ...over,
    },
    now,
  );
}

const statusOf = (id: string) => mailbox.getById(db, id)!.status;

describe('Spec 2041 — every mailbox path matches the machine scope explicitly', () => {
  it('enqueue: a machine-scope row is stored with no workspace', () => {
    const row = toManager();
    expect(row.workspace_path).toBeNull();
    expect(mailbox.getById(db, row.id)).toMatchObject({ workspace_path: null, to_agent: MANAGER, status: 'held' });
  });

  it('the machine scope is only ever the Machine Manager\'s (the schema refuses any other agent there)', () => {
    expect(() => toManager({ toAgent: 'architect' })).toThrow();
  });

  it('listHeld (the inbox listing): machine scope lists only its rows, a workspace none of them, no scope both', () => {
    const machine = toManager();
    const ws = toWorkspaceManager();
    expect(mailbox.listHeld(db, null).map((r) => r.id)).toEqual([machine.id]);
    expect(mailbox.listHeld(db, WS_A).map((r) => r.id)).toEqual([ws.id]);
    expect(mailbox.listHeld(db).map((r) => r.id).sort()).toEqual([machine.id, ws.id].sort());
  });

  it('findHeldForAgent (the drain): the Machine Manager\'s queue is its own', () => {
    const machine = toManager();
    toWorkspaceManager();
    expect(mailbox.findHeldForAgent(db, null, MANAGER, NOW).map((r) => r.id)).toEqual([machine.id]);
  });

  it('setHeldVerdict (the hold-reason update) records a machine-scope row\'s reason and detail', () => {
    const machine = toManager();
    expect(mailbox.setHeldVerdict(db, machine.id, 'busy', 'no-composer-marker', NOW + 1)).toBe(true);
    expect(mailbox.getById(db, machine.id)).toMatchObject({ reason: 'busy', detail: 'no-composer-marker' });
  });

  it('heldSummaryForWorkspace and countHeldForRelease (the held counts) count by scope', () => {
    toManager();
    toManager({ fromAgent: 'spir-1', fromWorkspace: WS_B });
    toWorkspaceManager();
    expect(mailbox.heldSummaryForWorkspace(db, null, NOW).total).toBe(2);
    expect(mailbox.heldSummaryForWorkspace(db, WS_A, NOW).total).toBe(1);
    expect(mailbox.countHeldForRelease(db, null)).toBe(0);
  });

  it('supersede and countHeldWithKey: a machine-scope key is not a workspace\'s key of the same text', () => {
    const ws = toWorkspaceManager({ supersedeKey: 'k' });
    const first = mailbox.supersede(db, null, 'k', { workspacePath: null, toAgent: MANAGER, body: 'one', formattedMessage: 'one' }, NOW);
    expect(mailbox.countHeldWithKey(db, null, 'k')).toBe(1);
    const second = mailbox.supersede(db, null, 'k', { workspacePath: null, toAgent: MANAGER, body: 'two', formattedMessage: 'two' }, NOW + 1);
    expect(statusOf(first.id)).toBe('superseded');
    expect(statusOf(second.id)).toBe('held');
    expect(statusOf(ws.id)).toBe('held');
    expect(mailbox.countHeldWithKey(db, null, 'k')).toBe(1);
    expect(mailbox.countHeldWithKey(db, WS_A, 'k')).toBe(1);
  });

  it('dismissHeldWithKey and dismissHeldForAgent dismiss in machine scope only', () => {
    const keyed = toManager({ supersedeKey: 'k' });
    const wsKeyed = toWorkspaceManager({ supersedeKey: 'k' });
    expect(mailbox.dismissHeldWithKey(db, null, 'k', NOW)).toBe(1);
    expect(statusOf(keyed.id)).toBe('dismissed');
    expect(statusOf(wsKeyed.id)).toBe('held');

    const plain = toManager();
    expect(mailbox.dismissHeldForAgent(db, null, MANAGER, NOW)).toBe(1);
    expect(statusOf(plain.id)).toBe('dismissed');
    expect(statusOf(wsKeyed.id)).toBe('held');
  });

  it('dismiss and markDelivered by id work on a machine-scope row', () => {
    const a = toManager();
    const b = toManager();
    expect(mailbox.dismiss(db, a.id, NOW)).toBe(true);
    expect(mailbox.markDelivered(db, b.id, NOW)).toBe(true);
    expect(statusOf(a.id)).toBe('dismissed');
    expect(statusOf(b.id)).toBe('delivered');
  });

  it('findEscalatable and markEscalated (the escalation pass) take machine-scope rows', () => {
    const machine = toManager({}, NOW - 120_000);
    expect(mailbox.findEscalatable(db, 60_000, NOW).map((r) => r.id)).toContain(machine.id);
    expect(mailbox.markEscalated(db, machine.id, NOW)).toBe(true);
    expect(mailbox.findEscalatable(db, 60_000, NOW).map((r) => r.id)).not.toContain(machine.id);
  });

  it('findStarvingAgents (the held-mail notice pass) names the Machine Manager in machine scope', () => {
    toManager({}, NOW - 300_000);
    const starving = mailbox.findStarvingAgents(db, NOW);
    expect(starving).toContainEqual(expect.objectContaining({ workspacePath: null, toAgent: MANAGER }));
  });

  it('findHeldSenders groups the Machine Manager\'s held mail by who sent it, oldest first', () => {
    toManager({ fromAgent: 'spir-1', fromWorkspace: WS_B }, NOW - 50);
    toManager({ fromAgent: 'architect:main', fromWorkspace: WS_A }, NOW - 40);
    toManager({ fromAgent: 'spir-1', fromWorkspace: WS_B }, NOW - 30);
    toWorkspaceManager({ fromAgent: 'architect:main', fromWorkspace: WS_A });
    expect(mailbox.findHeldSenders(db, null, MANAGER, NOW)).toEqual([
      { fromAgent: 'spir-1', fromWorkspace: WS_B, count: 2, stuckSince: NOW - 50 },
      { fromAgent: 'architect:main', fromWorkspace: WS_A, count: 1, stuckSince: NOW - 40 },
    ]);
  });

  it("leaves mail from another Tower out of the senders told (Issue #2105): its sender is on that Tower", () => {
    const remote = mailbox.enqueueRemote(
      db,
      {
        workspacePath: null,
        toAgent: MANAGER,
        body: 'from another Tower',
        formattedMessage: '[from another Tower]',
        reason: 'no-live-pty',
        releaseHold: false,
        remote: {
          sender: { towerId: '01JDEVVM0000000000000000AA', towerSlug: 'devvm', address: { kind: 'machine-manager' } },
          messageId: 'b6f1c2de-0000-4000-8000-000000000001',
          ownerEmail: null,
          payloadSha256: 'e'.repeat(64),
          sentAt: NOW - 60,
        },
      },
      NOW - 60,
    );
    if (!remote.accepted) throw new Error('expected a new remote row');
    // Alone, it is stuck mail all the same, with no sender here to tell.
    expect(mailbox.findStarvingAgents(db, NOW)).toEqual([expect.objectContaining({ workspacePath: null, toAgent: MANAGER, count: 1 })]);
    expect(mailbox.findHeldSenders(db, null, MANAGER, NOW)).toEqual([]);
    toManager({ fromAgent: 'architect:main', fromWorkspace: WS_A }, NOW - 40);
    expect(mailbox.findHeldSenders(db, null, MANAGER, NOW)).toEqual([{ fromAgent: 'architect:main', fromWorkspace: WS_A, count: 1, stuckSince: NOW - 40 }]);
  });

  it("leaves the owner's lines from the Attention tab out of both: an agent's own mail is judged by its own age (Spec 2299)", () => {
    toManager({ fromAgent: DECISIONS_TAB_SENDER, fromWorkspace: WS_A }, NOW - 900_000);
    expect(mailbox.findStarvingAgents(db, NOW)).toEqual([]);
    expect(mailbox.findHeldSenders(db, null, MANAGER, NOW)).toEqual([]);
    toManager({ fromAgent: 'architect:main', fromWorkspace: WS_A }, NOW - 40);
    toManager({ fromAgent: null, fromWorkspace: null }, NOW - 30);
    expect(mailbox.findStarvingAgents(db, NOW)).toEqual([expect.objectContaining({ workspacePath: null, toAgent: MANAGER, count: 2, stuckSince: NOW - 40 })]);
    expect(mailbox.findHeldSenders(db, null, MANAGER, NOW).map((s) => s.fromAgent)).toEqual(['architect:main', null]);
    // The owner's words to an architect are its mail like any other, as before.
    mailbox.enqueue(db, { workspacePath: WS_A, toAgent: 'main', body: 'b', formattedMessage: 'b', fromAgent: DECISIONS_TAB_SENDER, fromWorkspace: WS_A }, NOW - 50);
    expect(mailbox.findStarvingAgents(db, NOW)).toContainEqual(expect.objectContaining({ workspacePath: WS_A, toAgent: 'main', count: 1 }));
  });

  // Spec 2296: Tower's message of Attention changes has no sender who could be told, and must not have an
  // agent told at once that its own new message is stuck.
  it('the message of Attention changes raises no held-mail notice, alone or beside an agent\'s message', () => {
    const changes = { fromAgent: ATTENTION_CHANGES_SENDER, fromWorkspace: null };
    const key = 'af-attention:changes';
    mailbox.supersede(db, null, key, { workspacePath: null, toAgent: MANAGER, body: 'c', formattedMessage: 'c', ...changes }, NOW - 600_000);
    expect(mailbox.findStarvingAgents(db, NOW)).toEqual([]);
    expect(mailbox.findHeldSenders(db, null, MANAGER, NOW)).toEqual([]);

    toManager({ fromAgent: 'architect:main', fromWorkspace: WS_A }, NOW - 40);
    expect(mailbox.findStarvingAgents(db, NOW)).toEqual([expect.objectContaining({ toAgent: MANAGER, stuckSince: NOW - 40 })]);
    expect(mailbox.findHeldSenders(db, null, MANAGER, NOW)).toEqual([expect.objectContaining({ fromAgent: 'architect:main', count: 1, stuckSince: NOW - 40 })]);
    expect(mailbox.countHeld(db, null)).toBe(2); // it is held mail all the same
  });

  it('findHeldWithKey and lastDeliveredWithKey find the machine-scope row, not a workspace\'s under the same key', () => {
    const row = { toAgent: MANAGER, body: 'n', formattedMessage: 'n' };
    const machine = mailbox.supersede(db, null, 'k', { workspacePath: null, ...row }, NOW);
    const other = mailbox.supersede(db, WS_A, 'k', { workspacePath: WS_A, ...row }, NOW);
    expect(mailbox.findHeldWithKey(db, null, 'k')?.id).toBe(machine.id);
    expect(mailbox.findHeldWithKey(db, null, 'other')).toBeNull();
    mailbox.markDelivered(db, other.id, NOW + 5);
    expect(mailbox.lastDeliveredWithKey(db, null, 'k')).toBeNull();
    mailbox.markDelivered(db, machine.id, NOW + 9);
    expect(mailbox.lastDeliveredWithKey(db, null, 'k')).toBe(NOW + 9);
    expect(mailbox.findHeldWithKey(db, null, 'k')).toBeNull();
  });

  it('dismissHeldWithKeyPrefix clears every held local row under a prefix, and nothing else', () => {
    const a = mailbox.supersede(db, WS_A, 'mailbox-notice:manager@machine:main', {
      workspacePath: WS_A, toAgent: 'main', body: 'n', formattedMessage: 'n',
    }, NOW);
    const b = mailbox.supersede(db, WS_B, 'mailbox-notice:manager@machine:spir-1', {
      workspacePath: WS_B, toAgent: 'spir-1', body: 'n', formattedMessage: 'n',
    }, NOW);
    const other = mailbox.supersede(db, WS_A, 'mailbox-notice:manager', {
      workspacePath: WS_A, toAgent: 'main', body: 'n', formattedMessage: 'n',
    }, NOW);
    expect(mailbox.dismissHeldWithKeyPrefix(db, 'mailbox-notice:manager@machine:', NOW)).toBe(2);
    expect([statusOf(a.id), statusOf(b.id), statusOf(other.id)]).toEqual(['dismissed', 'dismissed', 'held']);
  });

  it('structurally: no query in the mailbox store matches scope by `workspace_path = ?`', () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const source = fs.readFileSync(path.join(here, '..', 'db', 'mailbox.ts'), 'utf8');
    // Comments may name the trap; code may not use it.
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    expect(code).not.toMatch(/workspace_path\s*=\s*\?/);
    expect(code).not.toMatch(/workspace_path\s*==\s*\?/);
    // And every query that does select by scope says so the null-safe way.
    expect(code).toMatch(/const SCOPE_MATCH = 'workspace_path IS \?'/);
  });
});

// ============================================================================
// The delivery path: drain, the drainer's passes, its agent keys
// ============================================================================

function cleanSession(id = MM_TERMINAL): DeliverySession & { writes: string[] } {
  const writes: string[] = [];
  return {
    id,
    bytesWritten: 0,
    lastDataAt: 0,
    inputSeq: 0,
    lastInputAt: 0,
    info: { cols: 100, rows: 30 },
    command: 'claude',
    launchArgs: [],
    cwd: '/home/u/.agent-farm/site-manager',
    writable: true,
    write: (data: string) => {
      writes.push(data);
      return true;
    },
    writes,
  };
}

interface FakePorts {
  ports: DeliveryPorts;
  asked: Array<[string | null, string]>;
  written: string[];
  escalations: Array<{ workspacePath: string | null; toAgent: string }>;
  notices: HeldOwnerNoticeInfo[];
  cleared: Array<[string | null, string]>;
  now: number;
}

function fakePorts(session: DeliverySession | null, clean = true): FakePorts {
  const f: FakePorts = { asked: [], written: [], escalations: [], notices: [], cleared: [], now: NOW, ports: undefined as never };
  f.ports = {
    getSessionForAgent: (scope, agent) => {
      f.asked.push([scope, agent]);
      return scope === null && agent === MANAGER ? session : null;
    },
    resolveProfile: () => ({ app: 'claude', markerPattern: /^❯/, regionEndPatterns: [], queuesInputMidTurn: true }),
    classify: async () => (clean ? { clean: true, detail: 'empty' } : { clean: false, reason: 'busy', detail: 'user-text' }),
    composerFingerprint: () => 'composer',
    writeMessage: (_s, msg, _noEnter, precheck) => {
      const abort = precheck();
      if (abort) return { status: 'aborted', abort };
      f.written.push(msg);
      return { status: 'written' };
    },
    watchEcho: async () => ({ verify: () => Promise.resolve(true) }),
    broadcast: () => {},
    onHeldStateChange: () => {},
    onEscalation: (info) => f.escalations.push({ workspacePath: info.workspacePath, toAgent: info.toAgent }),
    onLiveness: () => {},
    escalateHeldToOwner: (info) => {
      f.notices.push(info);
      return true;
    },
    clearHeldOwnerNotice: (scope, agent) => f.cleared.push([scope, agent]),
    remoteDeliveryAllowed: () => true,
    log: () => {},
    now: () => f.now,
  };
  return f;
}

describe('Spec 2041 — the delivery path serves the machine scope', () => {
  it('agentKey round-trips the machine scope, apart from any workspace', () => {
    expect(splitAgentKey(agentKey(null, MANAGER))).toEqual({ scope: null, toAgent: MANAGER });
    expect(splitAgentKey(agentKey(WS_A, MANAGER))).toEqual({ scope: WS_A, toAgent: MANAGER });
    expect(agentKey(null, MANAGER)).not.toBe(agentKey(WS_A, MANAGER));
    expect(scopeLabel(null)).toBe('(machine)');
    expect(scopeLabel(WS_A)).toBe('codev');
  });

  it('a delivery pass for the Machine Manager asks for its session in machine scope and delivers its row only', async () => {
    const machine = toManager();
    const ws = toWorkspaceManager();
    const f = fakePorts(cleanSession());
    const outcome = await deliverAgentMail(f.ports, db, null, MANAGER);
    expect(f.asked).toContainEqual([null, MANAGER]);
    expect(outcome.delivered).toEqual([machine.id]);
    expect(f.written).toEqual(['[to the machine manager]']);
    expect(statusOf(machine.id)).toBe('delivered');
    expect(statusOf(ws.id)).toBe('held');
  });

  it('with no live session the row stays held `no-live-pty`, with its reason', async () => {
    const machine = toManager();
    const f = fakePorts(null);
    const outcome = await deliverAgentMail(f.ports, db, null, MANAGER);
    expect(outcome.reason).toBe('no-live-pty');
    expect(mailbox.getById(db, machine.id)).toMatchObject({ status: 'held', reason: 'no-live-pty' });
  });

  it('the drainer\'s backstop tick drains machine-scope mail (no skip)', async () => {
    const machine = toManager();
    const f = fakePorts(cleanSession());
    const drainer = new MailboxDrainer({ intervalMs: 3_600_000 });
    drainer.start(f.ports, db);
    try {
      await drainer.tick();
    } finally {
      drainer.stop();
    }
    expect(statusOf(machine.id)).toBe('delivered');
  });

  it('the escalation pass flags an overdue machine-scope row and reports it in machine scope', async () => {
    const machine = toManager({}, NOW - 120_000);
    const f = fakePorts(cleanSession(), false);
    const drainer = new MailboxDrainer({ intervalMs: 3_600_000, escalationMs: 60_000, ownerNoticeMs: 3_600_000 });
    drainer.start(f.ports, db);
    try {
      await drainer.tick();
    } finally {
      drainer.stop();
    }
    expect(mailbox.getById(db, machine.id)!.escalated).toBeTruthy();
    expect(f.escalations).toContainEqual({ workspacePath: null, toAgent: MANAGER });
  });

  it('the held-mail notice pass raises the Machine Manager\'s notice in machine scope, once, and clears it once drained', async () => {
    toManager({}, NOW - 300_000);
    const session = cleanSession();
    let clean = false;
    const f = fakePorts(session, false);
    f.ports.classify = async () => (clean ? { clean: true, detail: 'empty' } : { clean: false, reason: 'busy', detail: 'user-text' });
    const drainer = new MailboxDrainer({ intervalMs: 3_600_000, escalationMs: 60_000, ownerNoticeMs: 180_000 });
    drainer.start(f.ports, db);
    try {
      await drainer.tick();
      await drainer.tick();
      expect(f.notices).toHaveLength(1);
      expect(f.notices[0]).toMatchObject({ workspacePath: null, toAgent: MANAGER, heldCount: 1 });

      // The prompt clears: the screen changes (the drainer reuses a verdict for an unchanged
      // screen), and the gate now reads it clean.
      clean = true;
      (session as { bytesWritten: number }).bytesWritten += 64;
      await drainer.tick();
      expect(f.cleared).toContainEqual([null, MANAGER]);
    } finally {
      drainer.stop();
    }
  });
});

describe("Spec 2299 — the owner's line from the Attention tab, delivered or held", () => {
  const ownersLine = (now = NOW) => toManager({ fromAgent: DECISIONS_TAB_SENDER, fromWorkspace: WS_A, formattedMessage: '[TRACK]', reason: undefined }, now);

  it('is given to a Machine Manager at an empty prompt, in the order the lines were sent', async () => {
    ownersLine(NOW - 2);
    toManager({ fromAgent: DECISIONS_TAB_SENDER, fromWorkspace: WS_B, formattedMessage: '[DONE]' }, NOW - 1);
    const f = fakePorts(cleanSession());
    await deliverAgentMail(f.ports, db, null, MANAGER);
    await deliverAgentMail(f.ports, db, null, MANAGER);
    expect(f.written).toEqual(['[TRACK]', '[DONE]']);
  });

  it.each([
    ['something typed at its prompt', 'busy', 'user-text'],
    ['working, its prompt not shown', 'busy', 'no-composer-marker'],
    ['a first-run or sign-in screen Tower has no profile for', 'no-profile', null],
  ] as const)('is held with the reason while there is %s, and given once the prompt is empty', async (_what, reason, detail) => {
    const line = ownersLine();
    const f = fakePorts(cleanSession());
    let clean = false;
    f.ports.classify = async () => (clean ? { clean: true, detail: 'empty' } : ({ clean: false, reason, detail } as never));
    await deliverAgentMail(f.ports, db, null, MANAGER);
    expect(mailbox.getById(db, line.id)).toMatchObject({ status: 'held', reason, detail });
    clean = true;
    await deliverAgentMail(f.ports, db, null, MANAGER);
    expect(statusOf(line.id)).toBe('delivered');
    expect(f.written).toEqual(['[TRACK]']);
  });

  it('is held `no-live-pty` while none runs, and given when one starts', async () => {
    const line = ownersLine();
    await deliverAgentMail(fakePorts(null).ports, db, null, MANAGER);
    expect(mailbox.getById(db, line.id)).toMatchObject({ status: 'held', reason: 'no-live-pty' });
    const f = fakePorts(cleanSession());
    await deliverAgentMail(f.ports, db, null, MANAGER);
    expect(statusOf(line.id)).toBe('delivered');
  });

  it('raises no held-mail notice however long it waits; mail an agent sent beside it does, at its own age', async () => {
    ownersLine(NOW - 900_000);
    const f = fakePorts(cleanSession(), false);
    const drainer = new MailboxDrainer({ intervalMs: 3_600_000, escalationMs: 60_000, ownerNoticeMs: 180_000 });
    drainer.start(f.ports, db);
    try {
      await drainer.tick();
      toManager({}, NOW - 1_000);
      await drainer.tick();
      expect(f.notices).toEqual([]);
      f.now = NOW + 180_000;
      await drainer.tick();
      expect(f.notices).toEqual([expect.objectContaining({ workspacePath: null, toAgent: MANAGER, heldCount: 1 })]);
    } finally {
      drainer.stop();
    }
  });
});

// ============================================================================
// The wiring: the Machine Manager's session, and notices to its senders
// ============================================================================

describe('Spec 2041 — the wiring finds the Machine Manager and tells its senders', () => {
  function present(state: MachineManagerState, terminalId: string | null = MM_TERMINAL): void {
    setMachineManagerPresence({ terminalId: () => terminalId, state: () => state });
  }

  it('resolveLiveSessionForAgent: machine scope is the Machine Manager\'s live terminal, and nothing else', () => {
    const session = cleanSession();
    holder.sessions.set(MM_TERMINAL, session);
    expect(resolveLiveSessionForAgent(null, MANAGER)).toBeNull(); // no Machine Manager on this Tower
    present(RUNNING);
    expect(resolveLiveSessionForAgent(null, MANAGER)).toBe(session);
    expect(resolveLiveSessionForAgent(null, 'architect')).toBeNull();
    expect(resolveLiveSessionForAgent(WS_A, MANAGER)).toBeNull(); // not a workspace's agent
    present(RUNNING, null);
    expect(resolveLiveSessionForAgent(null, MANAGER)).toBeNull();
  });

  it('resolveAgentForSession maps the Machine Manager\'s terminal back to machine scope (the fast drain trigger)', () => {
    present(RUNNING);
    expect(resolveAgentForSession(MM_TERMINAL)).toEqual({ workspacePath: null, toAgent: MANAGER });
    expect(resolveAgentForSession('some-other-terminal')).toBeNull();
  });

  it('the held-mail notice goes to each sender in its own workspace, says the Machine Manager is not ready, and clears by prefix', () => {
    present(NOT_READY);
    toManager({ fromAgent: 'architect:main', fromWorkspace: WS_A }, NOW - 300_000);
    toManager({ fromAgent: 'spir-1', fromWorkspace: WS_B }, NOW - 200_000);
    toManager({ fromAgent: 'spir-1', fromWorkspace: WS_B }, NOW - 100_000);
    toManager({ fromAgent: null, fromWorkspace: null }, NOW - 100_000); // a shell in no workspace: nobody to tell
    // A workspace agent named `manager` with its own owner notice: the machine clear never touches it.
    const unrelated = mailbox.supersede(db, WS_A, 'mailbox-notice:manager', {
      workspacePath: WS_A, toAgent: 'main', body: 'n', formattedMessage: 'n',
    }, NOW);

    const ports = makeDeliveryPorts(() => {});
    const info: HeldOwnerNoticeInfo = {
      workspacePath: null, toAgent: MANAGER, reason: 'busy', detail: 'no-composer-marker', ageMs: 300_000, heldCount: 4, streak: 3,
    };
    expect(ports.escalateHeldToOwner!(info)).toBe(true);

    const notices = mailbox.listHeld(db).filter((r) => r.supersede_key?.startsWith(machineScopeNoticeKeyPrefix(MANAGER)));
    expect(notices.map((r) => [r.workspace_path, r.to_agent]).sort()).toEqual([[WS_A, 'main'], [WS_B, 'spir-1']]);
    for (const row of notices) {
      expect(row.body).toContain('you sent to the Machine Manager (manager)');
      expect(row.body).toContain('The Machine Manager is not ready: its terminal is showing a prompt.');
      expect(row.from_agent).toBe('af-mailbox');
    }
    expect(notices.find((r) => r.to_agent === 'spir-1')!.body).toMatch(/^2 messages you sent to the Machine Manager \(manager\) are held ~/);
    expect(notices.find((r) => r.to_agent === 'main')!.body).toMatch(/^1 message you sent to the Machine Manager \(manager\) is held ~/);

    // Raised again in a LATER episode while those notices are still held (the first episode's mail
    // was delivered while Tower was down, so nothing cleared them): superseded in place, still one
    // notice per sender. The same episode is never told twice (Issue #2182), so it ends first.
    const sentAt = Math.max(...notices.map((r) => r.created_at));
    for (const row of mailbox.listHeld(db).filter((r) => r.workspace_path === null && r.to_agent === MANAGER)) {
      mailbox.markDelivered(db, row.id, sentAt + 1);
    }
    toManager({ fromAgent: 'architect:main', fromWorkspace: WS_A }, sentAt + 2);
    toManager({ fromAgent: 'spir-1', fromWorkspace: WS_B }, sentAt + 2);
    expect(ports.escalateHeldToOwner!(info)).toBe(true);
    const raised = mailbox.listHeld(db).filter((r) => r.supersede_key?.startsWith(machineScopeNoticeKeyPrefix(MANAGER)));
    expect(raised).toHaveLength(2);
    expect(raised.map((r) => r.id).filter((id) => notices.some((n) => n.id === id))).toEqual([]); // new rows
    for (const row of raised) expect(row.body).toMatch(/^1 message you sent to the Machine Manager \(manager\) is held ~/);

    ports.clearHeldOwnerNotice!(null, MANAGER);
    expect(mailbox.listHeld(db).filter((r) => r.supersede_key?.startsWith(machineScopeNoticeKeyPrefix(MANAGER)))).toHaveLength(0);
    expect(statusOf(unrelated.id)).toBe('held');
  });

  it('a sender already told this episode is not told again after a Tower restart, and is once the episode ends (Issue #2182)', () => {
    present(NOT_READY);
    const first = toManager({ fromAgent: 'spir-1', fromWorkspace: WS_B }, NOW - 300_000);
    const info: HeldOwnerNoticeInfo = {
      workspacePath: null, toAgent: MANAGER, reason: 'no-live-pty', detail: null, ageMs: 300_000, heldCount: 1, streak: 1,
    };
    const notices = () =>
      db.prepare('SELECT * FROM mailbox WHERE supersede_key LIKE ?').all(`${machineScopeNoticeKeyPrefix(MANAGER)}%`) as Array<{ id: string; created_at: number }>;

    expect(makeDeliveryPorts(() => {}).escalateHeldToOwner!(info)).toBe(true);
    expect(notices()).toHaveLength(1);
    // Times after the notice, which takes the real clock where this file's mail uses NOW.
    const sentAt = notices()[0].created_at;
    mailbox.markDelivered(db, notices()[0].id, sentAt + 1); // the sender read it

    // A restarted Tower's first notice pass: told already, so true (the guard arms) and no new row.
    expect(makeDeliveryPorts(() => {}).escalateHeldToOwner!(info)).toBe(true);
    expect(notices()).toHaveLength(1);

    // The episode ends (its mail delivered, nothing else held) and a new one starts: told again.
    mailbox.markDelivered(db, first.id, sentAt + 2);
    toManager({ fromAgent: 'spir-1', fromWorkspace: WS_B }, sentAt + 3);
    expect(makeDeliveryPorts(() => {}).escalateHeldToOwner!(info)).toBe(true);
    expect(notices()).toHaveLength(2);
  });

  it("no architect is told of the owner's lines from the Attention tab, and an agent whose own mail waits still is (Spec 2299)", () => {
    present(NOT_READY);
    toManager({ fromAgent: DECISIONS_TAB_SENDER, fromWorkspace: WS_A }, NOW - 900_000);
    const log = vi.fn();
    const ports = makeDeliveryPorts(log);
    const info: HeldOwnerNoticeInfo = {
      workspacePath: null, toAgent: MANAGER, reason: 'no-live-pty', detail: null, ageMs: 900_000, heldCount: 1, streak: 1,
    };
    const notices = () => mailbox.listHeld(db).filter((r) => r.supersede_key?.startsWith(machineScopeNoticeKeyPrefix(MANAGER)));
    expect(ports.escalateHeldToOwner!(info)).toBe(false);
    expect(notices()).toEqual([]);
    expect(log).not.toHaveBeenCalled();

    toManager({ fromAgent: 'spir-1', fromWorkspace: WS_A }, NOW - 300_000);
    expect(ports.escalateHeldToOwner!(info)).toBe(true);
    expect(notices()).toEqual([expect.objectContaining({ workspace_path: WS_A, to_agent: 'spir-1', body: expect.stringMatching(/^1 message you sent/) })]);
  });

  it('with nobody to tell, no notice is raised', () => {
    present(RUNNING);
    toManager({ fromAgent: null, fromWorkspace: null }, NOW - 300_000);
    const ports = makeDeliveryPorts(() => {});
    expect(ports.escalateHeldToOwner!({
      workspacePath: null, toAgent: MANAGER, reason: 'busy', detail: 'user-text', ageMs: 300_000, heldCount: 1, streak: 1,
    })).toBe(false);
  });

  it('the notice and the hold note say why the Machine Manager cannot take mail, and a running one adds nothing', () => {
    expect(machineManagerHoldNote(RUNNING)).toBeNull();
    expect(machineManagerHoldNote(NOT_READY)).toBe(
      'The Machine Manager is not ready: its terminal is showing a prompt. Messages to it are delivered once it reaches its ready prompt.',
    );
    expect(machineManagerHoldNote({ state: 'stopped', reason: 'stopped by afx manager stop' } as MachineManagerState)).toContain('afx manager start');
    const body = formatMachineManagerNoticeBody(
      { reason: 'busy', detail: 'user-text', streak: 1, heldCount: 1, ageMs: 240_000 },
      null,
    );
    expect(body).toContain('Its prompt is in use; delivery resumes by itself');
    expect(body.toLowerCase()).not.toContain('interrupt');
  });
});
