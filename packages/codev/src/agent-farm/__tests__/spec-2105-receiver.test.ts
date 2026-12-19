/**
 * Issue #2105, the receiving Tower: mail from another Tower to this Tower's Machine Manager, and
 * discovery saying whether it may be messaged.
 *
 * On an in-memory global database, an injected clock and the real mailbox delivery path (the
 * per-agent serializer, the per-terminal lock, the delivery-instant checks) over a fake composer,
 * as `peer-receiver.test.ts` runs the receiver. Step 13 for the Machine Manager is the Tower's own
 * resolver (`resolveRemoteRecipient`) over the presence its module registers; a workspace's agents
 * are a stand-in, as there.
 *
 * - delivered into machine scope, framed with the REMOTE header and the reply line, for an
 *   architect sender, a Machine Manager sender and a sender with no agent identity; an architect
 *   here receiving from another Tower's Machine Manager;
 * - held with the gate's reason, and while it is not running with its hold note; held for release
 *   under a hold grant; delivered once it is ready;
 * - refused `no-grant` under every scope but `manager`; the coordinator's `manager` grant counted
 *   only under its registration; `no-such-agent` for none or off, in the local send's words;
 * - never `malformed` or `not-addressable` to a message this version built, whatever its state
 *   (scenario 17);
 * - held mail re-checked: a revoke or a hold moves it to held for release;
 * - discovery's `manager`: each value, a peer holding only a `manager` grant, and `admittedBy`.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import type { MachineManagerState, MachineManagerStateName, PeerStatement, PeerWireAddress, PeerWireRecipient } from '@cluesmith/codev-types';

// The Tower's resolver reads the terminal map and the registry; the Machine Manager needs neither.
vi.mock('../servers/tower-terminals.js', () => ({
  getWorkspaceTerminals: () => new Map(),
  getTerminalManager: () => ({ getSession: () => null }),
}));
vi.mock('../state.js', () => ({
  getBuilders: () => [],
  getArchitects: () => [],
  getArchitectByName: () => null,
  lookupBuilderSpawningArchitect: () => undefined,
  getRegisteredWorkspaces: () => [],
}));

import { GLOBAL_SCHEMA } from '../db/schema.js';
import * as mailbox from '../db/mailbox.js';
import * as store from '../peer/store.js';
import { setSwitch } from '../peer/switch.js';
import { createReceiver, remoteMailAllowed, withdrawRemoteMail, type ReceiverDeps, type RecipientLookup } from '../peer/receiver.js';
import type { GrantWorld } from '../peer/grants.js';
import { deliverAgentMail, deliverAgentMailSerializedWithin, type DeliveryPorts, type DeliverySession } from '../servers/mailbox-delivery.js';
import { PASTE_BEGIN, PASTE_END, submitMessagePaced } from '../servers/message-write.js';
import { resetSubmissionChains } from '../servers/session-submit.js';
import type { GateProfile, GateVerdict } from '../servers/render-gate.js';
import { machineManagerHoldNote, setMachineManagerPresence, type MachineManagerPresence } from '../servers/machine-manager-presence.js';
import { MACHINE_MANAGER_NOT_REACHABLE_MESSAGE, machineManagerOffMessage, resolveRemoteRecipient } from '../servers/tower-messages.js';
import type { VerifiedPeerRequest } from '../lib/tunnel-client.js';
import { messagePayload, queryPayload } from './helpers/stand-in-relay.js';
import { NO_READS } from './helpers/peer-read-fixtures.js';

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.UTC(2026, 11, 18, 9, 0, 0, 0);
const SELF = '01JDEVVM0000000000000000AA';
const MBP = '01JMBP000000000000000000AA';
const CODEV = '/work/codev';
const MANAGER = 'manager';
const BODY = 'How loaded is this machine?';
const REGISTRATION = `https://cloud.example ${SELF}`;
const FRAME_TIME = String.raw`\d{4}-\d\d-\d\dT[\d:.]+Z`;

const PROFILE: GateProfile = { app: 'claude', markerPattern: /^❯/, regionEndPatterns: [], queuesInputMidTurn: true };
const CLEAN: GateVerdict = { clean: true, detail: 'empty' };
const DRAFT: GateVerdict = { clean: false, reason: 'busy', detail: 'user-text' };

const ARCHITECT_MAIN = { workspace: 'codev', kind: 'architect', name: 'main' };
const MACHINE_MANAGER = { kind: 'machine-manager' };

/** The Machine Manager's state, as its module reports it. */
function stateOf(state: MachineManagerStateName, reason: string | null = null): MachineManagerState {
  return { state, harness: 'claude', reason, readinessKnown: true, address: 'manager', since: new Date(T0).toISOString(), terminalId: null };
}

/** The states in which it is found but not running, each with whether it has a live terminal then. */
const NOT_RUNNING: ReadonlyArray<{ state: MachineManagerState; live: boolean }> = [
  { state: stateOf('starting'), live: true },
  { state: stateOf('not-ready', 'its terminal is showing the folder-trust prompt'), live: true },
  { state: stateOf('not-signed-in', 'claude is not signed in: run claude /login'), live: false },
  { state: stateOf('stopped', 'stopped with afx manager stop'), live: false },
  { state: stateOf('failed', 'its harness exited with code 1'), live: false },
];

/** A composer: a bracketed paste is literal text, and a `\r` outside one submits. */
function composer(id: string) {
  let pending = '';
  let inPaste = false;
  const submitted: string[] = [];
  const session: DeliverySession = {
    id,
    bytesWritten: 0,
    lastDataAt: 0,
    inputSeq: 0,
    lastInputAt: 0,
    info: { cols: 110, rows: 32 },
    command: 'claude',
    launchArgs: [],
    cwd: '/home/user/.agent-farm/manager',
    writable: true,
    write(data: string): boolean {
      if (inPaste || data.startsWith(PASTE_BEGIN)) {
        let text = data;
        if (text.startsWith(PASTE_BEGIN)) {
          inPaste = true;
          text = text.slice(PASTE_BEGIN.length);
        }
        let closes = false;
        if (text.endsWith(PASTE_END)) {
          closes = true;
          text = text.slice(0, -PASTE_END.length);
        }
        pending += text.replace(/\r/g, '\n');
        if (closes) inPaste = false;
      } else if (data === '\r') {
        submitted.push(pending);
        pending = '';
      } else {
        pending += data;
      }
      return true;
    },
  };
  return { session, submitted };
}

interface Answer {
  v: number;
  outcome: string;
  reason?: string;
  detail?: string;
  duplicate?: boolean;
  addresses?: unknown[];
  reads?: string[];
  manager?: unknown;
}

interface Arrival {
  to?: Record<string, string>;
  from?: Record<string, string> | null;
  statement?: Partial<PeerStatement>;
  payload?: Uint8Array;
}

class Fixture {
  readonly db = new Database(':memory:');
  readonly clock = { now: T0 };
  registration: string | null = REGISTRATION;
  readonly world: GrantWorld = {
    registered: [{ workspacePath: CODEV, explicitName: null }],
    running: [CODEV],
    architectsOf: (workspacePath) => (workspacePath === CODEV ? ['main', 'local'] : []),
  };
  verdict: GateVerdict = CLEAN;
  /** Whether the render gate has a screen profile for the Machine Manager's harness. */
  managerProfile = true;
  /** The Machine Manager as its module registers it: null when this Tower runs none. */
  manager: { state: MachineManagerState; live: boolean } | null = { state: stateOf('running'), live: true };
  readonly terminals = new Map(['main', 'local', MANAGER].map((agent) => [agent, composer(`term-${agent}`)]));
  readonly logs: string[] = [];
  readonly attempts: Array<{ scope: string | null; agent: string; ms: number }> = [];

  readonly ports: DeliveryPorts = {
    getSessionForAgent: (scope, agent) => {
      if (scope === null) return agent === MANAGER && this.manager?.live ? this.terminals.get(MANAGER)!.session : null;
      return this.terminals.get(agent)?.session ?? null;
    },
    resolveProfile: (_session, scope) => (scope === null && !this.managerProfile ? null : PROFILE),
    classify: () => Promise.resolve(this.verdict),
    composerFingerprint: () => 'composer',
    writeMessage: (session, msg, noEnter, precheck) => submitMessagePaced(session, msg, noEnter, precheck),
    broadcast: () => {},
    onHeldStateChange: () => {},
    onEscalation: () => {},
    onLiveness: () => {},
    watchEcho: () => Promise.resolve({ verify: () => Promise.resolve(true) }),
    remoteDeliveryAllowed: (row) => remoteMailAllowed(this.db, this.world, this.registration, row),
    log: (m) => this.logs.push(m),
    now: () => this.clock.now,
  };

  readonly deps: ReceiverDeps = {
    db: () => this.db,
    now: () => this.clock.now,
    world: () => this.world,
    registration: () => this.registration,
    limits: () => ({ acceptedPerPeerPerMinute: 30, undeliveredPerPeer: 50 }),
    resolveRecipient: (address) => this.lookup(address),
    reads: NO_READS,
    discoverable: () => [
      {
        workspacePath: CODEV,
        addressName: 'codev',
        seats: [
          { kind: 'architect', name: 'main', live: true },
          { kind: 'architect', name: 'local', live: true },
        ],
      },
    ],
    deliverWithin: async (scope, toAgent, ms) => {
      this.attempts.push({ scope, agent: toAgent, ms });
      const result = await deliverAgentMailSerializedWithin(this.ports, this.db, scope, toAgent, ms);
      return { started: result.started };
    },
    onHeldChanged: () => {},
    log: (level, message) => this.logs.push(`${level} ${message}`),
  };

  readonly receiver = createReceiver(this.deps);

  /** What the Machine Manager's module tells the mail path, from {@link manager}, read when asked. */
  readonly presence: MachineManagerPresence = {
    terminalId: () => (this.manager?.live ? 'term-manager' : null),
    state: () => {
      if (this.manager === null) throw new Error('fixture: no Machine Manager registers a presence');
      return this.manager.state;
    },
  };

  constructor() {
    this.db.exec(GLOBAL_SCHEMA);
    setSwitch(this.db, 'on', T0 - DAY);
    setMachineManagerPresence(this.presence);
  }

  /** Step 13: the Tower's own resolver for the Machine Manager; a stand-in for `codev`'s architects. */
  lookup(address: PeerWireRecipient): RecipientLookup {
    if (address.kind === 'machine-manager') {
      // A Tower that runs none never had its module register.
      setMachineManagerPresence(this.manager === null ? null : this.presence);
      return resolveRemoteRecipient(address);
    }
    return this.workspaceLookup(address);
  }

  workspaceLookup(address: PeerWireAddress): RecipientLookup {
    if (address.workspace !== 'codev' || address.kind !== 'architect') return { found: false, reason: 'no-such-agent' };
    const name = address.name ?? 'main';
    if (!this.world.architectsOf(CODEV).includes(name)) return { found: false, reason: 'no-such-agent' };
    return { found: true, recipient: { workspacePath: CODEV, kind: 'architect', name }, workspaceRunning: true };
  }

  grant(key: Omit<store.PeerGrantKeyInput, 'peerTowerId'>, mode: store.PeerGrantMode = 'deliver'): void {
    store.putGrant(this.db, { peerTowerId: MBP, ...key, mode }, this.clock.now);
  }

  grantManager(mode: store.PeerGrantMode = 'deliver'): void {
    this.grant({ scope: 'manager', workspacePath: null, architect: null }, mode);
  }

  arrival(a: Arrival = {}): VerifiedPeerRequest {
    const payload =
      a.payload ??
      messagePayload({ sentAt: this.clock.now, to: a.to ?? MACHINE_MANAGER, from: a.from === undefined ? ARCHITECT_MAIN : a.from, body: BODY });
    const statement: PeerStatement = {
      v: 1,
      kind: 'message',
      toTowerId: SELF,
      fromTowerId: MBP,
      fromTowerSlug: 'mbp',
      fromOwnerId: 'acct-ana',
      fromOwnerHandle: null,
      fromOwnerEmail: 'ana@example.com',
      sameOwner: true,
      requestId: randomUUID(),
      issuedAt: this.clock.now,
      statementId: randomBytes(16).toString('base64url'),
      payloadSha256: createHash('sha256').update(payload).digest('hex'),
      ...a.statement,
    };
    return { sessionId: 'tunnel-session-1', receivedAt: this.clock.now, answerBy: this.clock.now + 5_000, statement, payload };
  }

  query(statement: Partial<PeerStatement> = {}): VerifiedPeerRequest {
    return this.arrival({ statement: { kind: 'query', ...statement }, payload: queryPayload(this.clock.now) });
  }

  async receive(request: VerifiedPeerRequest): Promise<Answer> {
    const encoded = await this.receiver(request);
    expect(encoded.status).toBe(200);
    return JSON.parse(Buffer.from(encoded.body).toString('utf8')) as Answer;
  }

  rows(): Array<NonNullable<ReturnType<typeof mailbox.getById>>> {
    return this.db.prepare('SELECT * FROM mailbox ORDER BY created_at, id').all() as never;
  }

  records(): store.PeerRecordRow[] {
    return store.listRecords(this.db).reverse();
  }

  submittedTo(agent: string): string[] {
    return this.terminals.get(agent)!.submitted;
  }
}

let f: Fixture;
beforeEach(() => {
  resetSubmissionChains();
  f = new Fixture();
});
afterEach(() => {
  setMachineManagerPresence(null);
  f.db.close();
});

/** The frame the Machine Manager is given: the REMOTE header naming the sender, the body, the reply line. */
function frameFor(sender: string, footer: string): RegExp {
  const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  return new RegExp(
    `^### \\[REMOTE, your Tower · ${escape(sender)} → manager \\| ${FRAME_TIME}\\] ###\\n${escape(BODY)}\\n###############################  ${escape(footer)}$`,
  );
}

// ===========================================================================
// Step 13: the Tower's own resolver
// ===========================================================================

describe("step 13: the Tower's resolver finds its Machine Manager", () => {
  it('none on this Tower: no-such-agent, in the local send\'s words', () => {
    setMachineManagerPresence(null);
    expect(resolveRemoteRecipient({ kind: 'machine-manager' })).toEqual({
      found: false,
      reason: 'no-such-agent',
      detail: MACHINE_MANAGER_NOT_REACHABLE_MESSAGE,
    });
  });

  it("off: no-such-agent, in the local send's words with its reason", () => {
    f.manager = { state: stateOf('off', 'turned off in the machine settings'), live: false };
    const lookup = resolveRemoteRecipient({ kind: 'machine-manager' });
    expect(lookup).toEqual({ found: false, reason: 'no-such-agent', detail: machineManagerOffMessage('turned off in the machine settings') });
    expect(machineManagerOffMessage('turned off in the machine settings')).toContain('afx manager start');
  });

  it.each([{ state: stateOf('running'), live: true }, ...NOT_RUNNING])(
    'found when $state.state, with whether it is live and its hold note read when asked',
    (manager) => {
      f.manager = manager;
      const lookup = resolveRemoteRecipient({ kind: 'machine-manager' });
      expect(lookup).toMatchObject({ found: true, recipient: { kind: 'machine-manager' }, live: manager.live });
      if (!lookup.found || !('holdNote' in lookup)) throw new Error('not found');
      expect(lookup.holdNote()).toBe(machineManagerHoldNote(manager.state));
      // Read when asked: a state that changes after the lookup is the one the note says.
      f.manager = { state: stateOf('stopped', 'stopped with afx manager stop'), live: false };
      expect(lookup.holdNote()).toBe(machineManagerHoldNote(stateOf('stopped', 'stopped with afx manager stop')));
    },
  );
});

// ===========================================================================
// Delivered
// ===========================================================================

describe('a message to the Machine Manager, delivered', () => {
  it('is stored in machine scope, framed with the REMOTE header and the reply line, delivered through the gate, and recorded without its body', async () => {
    f.grantManager();
    const request = f.arrival();
    expect(await f.receive(request)).toEqual({ v: 1, outcome: 'delivered' });

    const [row] = f.rows();
    expect(row).toMatchObject({ workspace_path: null, to_agent: MANAGER, status: 'delivered', body: BODY, remote_tower_id: MBP, release_hold: 0 });
    expect(mailbox.readRemoteSender(row)).toEqual({ towerId: MBP, towerSlug: 'mbp', address: ARCHITECT_MAIN });
    expect(row.formatted_message).toMatch(frameFor('afx://mbp/codev:architect:main', '(reply: afx send afx://mbp/codev:architect:main "…")'));
    expect(f.submittedTo(MANAGER)).toEqual([row.formatted_message]);
    expect(f.attempts).toEqual([{ scope: null, agent: MANAGER, ms: 5_000 }]);

    expect(f.records()).toMatchObject([
      { direction: 'inbound', kind: 'message', fromAddress: 'afx://mbp/codev:architect:main', toAddress: 'manager', outcome: 'delivered', admittedBy: 'tower' },
    ]);
    expect(JSON.stringify(f.db.prepare('SELECT * FROM peer_records').all())).not.toContain(BODY);
    expect(f.logs.join('\n')).not.toContain(BODY);
  });

  it("from another Tower's Machine Manager: named afx://<tower>/manager, and replied to by that address", async () => {
    f.grantManager();
    expect(await f.receive(f.arrival({ from: MACHINE_MANAGER }))).toEqual({ v: 1, outcome: 'delivered' });
    const [row] = f.rows();
    expect(mailbox.readRemoteSender(row)).toEqual({ towerId: MBP, towerSlug: 'mbp', address: { kind: 'machine-manager' } });
    expect(row.formatted_message).toMatch(frameFor('afx://mbp/manager', '(reply: afx send afx://mbp/manager "…")'));
    expect(f.records()).toMatchObject([{ fromAddress: 'afx://mbp/manager', toAddress: 'manager' }]);
  });

  it('from a sender with no agent identity: delivered, and the frame says there is no reply address (scenario 18)', async () => {
    f.grantManager();
    expect(await f.receive(f.arrival({ from: null }))).toEqual({ v: 1, outcome: 'delivered' });
    const [row] = f.rows();
    expect(row.formatted_message).toMatch(frameFor('afx://mbp (no agent identity)', '(no reply address; the sender on mbp has no agent identity)'));
    expect(f.records()).toMatchObject([{ fromAddress: null, toAddress: 'manager' }]);
  });

  it("an architect here, from another Tower's Machine Manager: its header and reply line name afx://<tower>/manager", async () => {
    f.grant({ scope: 'architect', workspacePath: CODEV, architect: 'local' });
    expect(await f.receive(f.arrival({ to: { workspace: 'codev', kind: 'architect', name: 'local' }, from: MACHINE_MANAGER }))).toEqual({
      v: 1,
      outcome: 'delivered',
    });
    const [row] = f.rows();
    expect(row).toMatchObject({ workspace_path: CODEV, to_agent: 'local' });
    expect(row.formatted_message).toMatch(
      new RegExp(`^### \\[REMOTE, your Tower · afx://mbp/manager → local \\| ${FRAME_TIME}\\] ###\\n`),
    );
    expect(row.formatted_message.split('\n').at(-1)).toBe('###############################  (reply: afx send afx://mbp/manager "…")');
    expect(f.submittedTo('local')).toEqual([row.formatted_message]);
  });
});

// ===========================================================================
// Held, held for release, and delivered once ready
// ===========================================================================

describe('a message to the Machine Manager, held', () => {
  it("running with its prompt in use: held busy, with nothing beside the gate's reason", async () => {
    f.grantManager();
    f.verdict = DRAFT;
    expect(await f.receive(f.arrival())).toEqual({ v: 1, outcome: 'held', reason: 'busy' });
    expect(f.rows()).toMatchObject([{ workspace_path: null, to_agent: MANAGER, status: 'held', reason: 'busy' }]);
  });

  it('running with no screen profile for its harness: held no-profile', async () => {
    f.grantManager();
    f.managerProfile = false;
    expect(await f.receive(f.arrival())).toEqual({ v: 1, outcome: 'held', reason: 'no-profile' });
  });

  it.each(NOT_RUNNING)('$state.state: held with the gate\'s reason and the hold note as detail', async (manager) => {
    f.grantManager();
    f.manager = manager;
    // A live terminal that is not at its ready prompt shows the gate something other than a clear one.
    if (manager.live) f.verdict = DRAFT;
    const note = machineManagerHoldNote(manager.state);
    expect(note).not.toBeNull();
    expect(await f.receive(f.arrival())).toEqual({ v: 1, outcome: 'held', reason: manager.live ? 'busy' : 'no-live-pty', detail: note });
    expect(f.rows()).toMatchObject([{ workspace_path: null, to_agent: MANAGER, status: 'held' }]);
    expect(f.submittedTo(MANAGER)).toEqual([]);
  });

  it('stopped, then started: the backstop delivers it once it reaches its ready prompt', async () => {
    f.grantManager();
    f.manager = { state: stateOf('stopped', 'stopped with afx manager stop'), live: false };
    expect(await f.receive(f.arrival())).toMatchObject({ outcome: 'held', reason: 'no-live-pty' });
    f.manager = { state: stateOf('running'), live: true };
    await deliverAgentMail(f.ports, f.db, null, MANAGER);
    const [row] = f.rows();
    expect(row.status).toBe('delivered');
    expect(f.submittedTo(MANAGER)).toEqual([row.formatted_message]);
  });

  it('under a hold grant: held for release, with no gate attempt and no note', async () => {
    f.grantManager('hold');
    f.manager = { state: stateOf('stopped', 'stopped with afx manager stop'), live: false };
    expect(await f.receive(f.arrival())).toEqual({ v: 1, outcome: 'held', reason: 'held-for-release' });
    expect(f.rows()).toMatchObject([{ workspace_path: null, to_agent: MANAGER, status: 'held', release_hold: 1, reason: null }]);
    expect(f.attempts).toEqual([]);
  });

  it('held for release, then released by the owner: delivered through the gate', async () => {
    f.grantManager('hold');
    await f.receive(f.arrival());
    const [held] = f.rows();
    expect(mailbox.release(f.db, held.id, f.clock.now)).toBe(true);
    await deliverAgentMail(f.ports, f.db, null, MANAGER);
    expect(f.rows()[0].status).toBe('delivered');
    expect(f.submittedTo(MANAGER)).toEqual([held.formatted_message]);
  });
});

// ===========================================================================
// Refused
// ===========================================================================

describe('a message to the Machine Manager, refused', () => {
  const expectNothingStored = () => {
    expect(f.rows()).toEqual([]);
    expect(f.db.prepare('SELECT COUNT(*) AS n FROM peer_accepted').get()).toEqual({ n: 0 });
  };

  it.each([
    ['a front door', { scope: 'front-door', workspacePath: CODEV, architect: null }],
    ['an architect', { scope: 'architect', workspacePath: CODEV, architect: 'main' }],
    ["a workspace's architects", { scope: 'architects', workspacePath: CODEV, architect: null }],
    ['every architect', { scope: 'every-architect', workspacePath: null, architect: null }],
    ['everything (--all)', { scope: 'all', workspacePath: null, architect: null }],
  ] as const)('no-grant under %s: only a manager grant admits it (scenario 14)', async (_label, key) => {
    f.grant(key);
    expect(await f.receive(f.arrival())).toEqual({ v: 1, outcome: 'refused', reason: 'no-grant' });
    expectNothingStored();
  });

  it("no-grant under the coordinator's every-architect grant; delivered under its manager grant, counted only under its registration", async () => {
    const role = (scope: 'every-architect' | 'manager', registration: string) =>
      store.putGrant(
        f.db,
        { subject: 'coordinator', peerTowerId: null, capability: 'mail', scope, workspacePath: null, architect: null, mode: 'deliver', registration },
        f.clock.now,
      );
    const coordinator = { fromTowerRoles: ['coordinator'] };
    role('every-architect', REGISTRATION);
    expect(await f.receive(f.arrival({ statement: coordinator }))).toMatchObject({ outcome: 'refused', reason: 'no-grant' });

    role('manager', 'https://cloud.example 01JOTHERREGISTRATION00000A');
    expect(await f.receive(f.arrival({ statement: coordinator }))).toMatchObject({ outcome: 'refused', reason: 'no-grant' });

    role('manager', REGISTRATION);
    expect(await f.receive(f.arrival({ statement: coordinator }))).toEqual({ v: 1, outcome: 'delivered' });
    expect(f.records().at(-1)).toMatchObject({ outcome: 'delivered', admittedBy: 'coordinator' });
    // A Tower that is not the coordinator gets nothing from the role's grant.
    expect(await f.receive(f.arrival())).toMatchObject({ outcome: 'refused', reason: 'no-grant' });
  });

  it("this Tower runs none: no-such-agent in the local send's words, grant or not, and nothing is held", async () => {
    f.manager = null;
    expect(await f.receive(f.arrival())).toEqual({ v: 1, outcome: 'refused', reason: 'no-such-agent', detail: MACHINE_MANAGER_NOT_REACHABLE_MESSAGE });
    f.grantManager();
    expect(await f.receive(f.arrival())).toEqual({ v: 1, outcome: 'refused', reason: 'no-such-agent', detail: MACHINE_MANAGER_NOT_REACHABLE_MESSAGE });
    expectNothingStored();
  });

  it("off: no-such-agent in the local send's words, and nothing is held", async () => {
    f.grantManager();
    f.manager = { state: stateOf('off', 'turned off in the machine settings'), live: false };
    expect(await f.receive(f.arrival())).toEqual({
      v: 1,
      outcome: 'refused',
      reason: 'no-such-agent',
      detail: machineManagerOffMessage('turned off in the machine settings'),
    });
    expectNothingStored();
  });

  it("Codev 4.0.0's site-manager kind: not-addressable, saying the sending Tower is older", async () => {
    f.grantManager();
    expect(await f.receive(f.arrival({ to: { kind: 'site-manager' } }))).toMatchObject({ outcome: 'refused', reason: 'not-addressable' });
    expectNothingStored();
  });
});

describe('never malformed or not-addressable to a message this version built (scenario 17)', () => {
  const states: Array<[string, { state: MachineManagerState; live: boolean } | null]> = [
    ['absent', null],
    ['off', { state: stateOf('off', 'turned off in the machine settings'), live: false }],
    ['running', { state: stateOf('running'), live: true }],
    ...NOT_RUNNING.map((m): [string, { state: MachineManagerState; live: boolean }] => [m.state.state, m]),
  ];

  it.each(states)('%s: held with its reason, delivered, or no-such-agent', async (_label, manager) => {
    f.grantManager();
    f.manager = manager;
    if (manager?.live && manager.state.state !== 'running') f.verdict = DRAFT;
    for (const from of [ARCHITECT_MAIN, MACHINE_MANAGER, null]) {
      const answer = await f.receive(f.arrival({ from }));
      expect(['delivered', 'held', 'refused']).toContain(answer.outcome);
      if (answer.outcome === 'refused') expect(answer.reason).toBe('no-such-agent');
      expect(['malformed', 'not-addressable']).not.toContain(answer.reason);
    }
  });
});

// ===========================================================================
// Held mail re-checked
// ===========================================================================

describe("held mail to the Machine Manager is re-checked as all remote mail is", () => {
  async function heldRow() {
    f.grantManager();
    f.manager = { state: stateOf('stopped', 'stopped with afx manager stop'), live: false };
    await f.receive(f.arrival());
    const [row] = f.rows();
    expect(row).toMatchObject({ workspace_path: null, status: 'held', release_hold: 0 });
    return row;
  }

  it('may be delivered while the manager grant stands in deliver mode; not under every other scope alone', async () => {
    const row = await heldRow();
    expect(remoteMailAllowed(f.db, f.world, f.registration, row)).toBe(true);
    store.removeGrant(f.db, { peerTowerId: MBP, capability: 'mail', scope: 'manager', workspacePath: null, architect: null });
    f.grant({ scope: 'all', workspacePath: null, architect: null });
    f.grant({ scope: 'every-architect', workspacePath: null, architect: null });
    expect(remoteMailAllowed(f.db, f.world, f.registration, row)).toBe(false);
  });

  it('a revoke of the manager grant moves it to held for release, and it stays out of the prompt (scenario 12)', async () => {
    const row = await heldRow();
    store.removeGrant(f.db, { peerTowerId: MBP, capability: 'mail', scope: 'manager', workspacePath: null, architect: null });
    expect(withdrawRemoteMail(f.db, f.world, f.registration, f.clock.now, MBP)).toBe(1);
    expect(mailbox.getById(f.db, row.id)).toMatchObject({ status: 'held', release_hold: 1 });
    f.manager = { state: stateOf('running'), live: true };
    await deliverAgentMail(f.ports, f.db, null, MANAGER);
    expect(f.submittedTo(MANAGER)).toEqual([]);
  });

  it('the manager grant turned to hold, or the switch turned off, takes it out of delivery', async () => {
    const row = await heldRow();
    f.grantManager('hold');
    expect(remoteMailAllowed(f.db, f.world, f.registration, row)).toBe(false);
    f.grantManager('deliver');
    expect(remoteMailAllowed(f.db, f.world, f.registration, row)).toBe(true);
    setSwitch(f.db, 'off', f.clock.now);
    expect(remoteMailAllowed(f.db, f.world, f.registration, row)).toBe(false);
  });

  it('at the delivery instant: revoked after it was held, the drain holds it for release instead of writing it', async () => {
    const row = await heldRow();
    store.removeGrant(f.db, { peerTowerId: MBP, capability: 'mail', scope: 'manager', workspacePath: null, architect: null });
    f.manager = { state: stateOf('running'), live: true };
    await deliverAgentMail(f.ports, f.db, null, MANAGER);
    expect(mailbox.getById(f.db, row.id)).toMatchObject({ status: 'held', release_hold: 1 });
    expect(f.submittedTo(MANAGER)).toEqual([]);
  });
});

// ===========================================================================
// Discovery
// ===========================================================================

describe("discovery states the Machine Manager in manager", () => {
  it('yes, live or not, when a manager grant admits it and it is found', async () => {
    f.grantManager();
    expect(await f.receive(f.query())).toEqual({ v: 1, outcome: 'answered', truncated: false, addresses: [], reads: [], manager: { reach: 'yes', live: true } });
    f.manager = { state: stateOf('stopped', 'stopped with afx manager stop'), live: false };
    expect((await f.receive(f.query())).manager).toEqual({ reach: 'yes', live: false });
  });

  it('a hold grant counts: mail it admits is accepted and held for release', async () => {
    f.grantManager('hold');
    expect((await f.receive(f.query())).manager).toEqual({ reach: 'yes', live: true });
  });

  it('no, no-grant, beside the addresses another grant covers; the Machine Manager is never among the addresses', async () => {
    f.grant({ scope: 'all', workspacePath: null, architect: null });
    const answer = await f.receive(f.query());
    expect(answer.manager).toEqual({ reach: 'no', reason: 'no-grant' });
    expect(answer.addresses).toEqual([
      { address: { workspace: 'codev', kind: 'architect', name: 'main' }, live: true },
      { address: { workspace: 'codev', kind: 'architect', name: 'local' }, live: true },
    ]);
  });

  it('no, no-such-agent, when a grant admits it but this Tower runs none or it is off (scenario 16)', async () => {
    f.grantManager();
    f.manager = { state: stateOf('off', 'turned off in the machine settings'), live: false };
    expect((await f.receive(f.query())).manager).toEqual({ reach: 'no', reason: 'no-such-agent' });
    f.manager = null;
    expect((await f.receive(f.query())).manager).toEqual({ reach: 'no', reason: 'no-such-agent' });
  });

  it('answers a peer that holds only a manager grant, and records that grant as what admitted it', async () => {
    f.grantManager();
    expect(await f.receive(f.query())).toMatchObject({ outcome: 'answered', addresses: [] });
    expect(f.records()).toMatchObject([{ kind: 'query', outcome: 'answered', admittedBy: 'tower' }]);
  });

  it("names the coordinator as what admitted it when only the role's manager grant answered", async () => {
    store.putGrant(
      f.db,
      { subject: 'coordinator', peerTowerId: null, capability: 'mail', scope: 'manager', workspacePath: null, architect: null, mode: 'deliver', registration: REGISTRATION },
      f.clock.now,
    );
    expect((await f.receive(f.query({ fromTowerRoles: ['coordinator'] }))).manager).toEqual({ reach: 'yes', live: true });
    expect(f.records().at(-1)).toMatchObject({ kind: 'query', outcome: 'answered', admittedBy: 'coordinator' });
  });
});
