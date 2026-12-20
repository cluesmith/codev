/**
 * Spec 2402, end to end: connecting a Tower to Codev Cloud is the account's coordinator's yes, with
 * no question, on two scratch Towers and the stand-in relay over loopback.
 *
 * Tower a (`alpha`) holds the account's coordinator role at the stand-in, whose designation is on.
 * Tower b (`beta`) is the other machine. `gamma`, `studio` and another owner's `omega` are Tower
 * records at the stand-in, not processes: the stand-in originates their requests to beta
 * (`forward`), with statements MACed under beta's session as the service issues them. Every
 * command is the CLI's own (`runAgentFarm`), run in this process against the Tower it names, which
 * is not a terminal: alpha's architect `main` sends and reads; a person or an agent at beta connects
 * and answers. Only the device sign-in is replaced, as an external service (its token comes from
 * the stand-in), and `allow`'s confirmation is a stream pair that says it is a terminal. Messages
 * are delivered through the real render gate: each architect runs an echo program named `claude`,
 * and a clean claude composer is drawn on the recipient before each delivery.
 *
 * 1. **Fresh connect, off a terminal.** beta starts with no registration and an empty database,
 *    connects, exits 0 and prints the one line. With no other step, alpha's message is delivered and
 *    its `machine`, `agents` and `decisions` reads are answered. Nothing is written for the role.
 * 2. **Connected before this version, untouched.** beta runs on a database as Codev 4.0.0 left it,
 *    with the switch turned on by a person, then never touched. After the upgrade, with no command,
 *    delivered and answered both times; nothing written; `afx tower status` shows the sentence.
 * 3. **The role moves**, beta at the default: gamma's message is delivered and alpha's refused, with
 *    nothing done or written on beta.
 * 4. **Never by the default**: an ordinary Tower of the account, and another owner's coordinator.
 * 5. **The turn-off through a real tunnel**, as the cloud's `/t/` proxy sends it: cross-site, a form
 *    body and `allow` refused, each leaving the default; a same-origin JSON `deny` accepted.
 * 6. **What a person chose survives the upgrade**: the no from 5, across a restart on the same
 *    database (this version adds no migration); and a switch turned off, across a 4.0.0 database. A
 *    new registration keeps the switch off with its time, and starts from the default again.
 * 7. **Deny, restart, `--reauth`, allow**: an agent's deny holds across a restart, a reauth, a move
 *    of the role and the role taken away and given again; a person's confirmed allow answers again;
 *    a yes then a revoke of everything gives nothing.
 * 8. **Narrowing holds**, on a new registration: `revoke --read-decisions` on the default stops that
 *    read only, across a restart; revoking the rest records a no.
 *
 * The paths run in this order and build on each other, so none runs alone: the default is there for
 * 1 to 5, 5's no is the no 6 upgrades, and 7 and 8 start from the registration the one before left.
 *
 * A fresh machine is made by stopping beta (its workspace deactivated first, which ends its
 * shellpers), removing its `cloud-config.json` and database, and starting it again. A registration
 * beta gives up keeps its row at the stand-in under another name, so the new one is `beta`.
 *
 * On demand, after `pnpm build`, never in porch's tests check:
 *
 *   pnpm exec vitest run --config vitest.e2e.config.ts \
 *     src/agent-farm/__tests__/peer-coordinator-walkthrough.e2e.test.ts
 */

import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { stripVTControlCharacters } from 'node:util';
import type { PeerCoordinatorResponse, PeerStatusResponse } from '@cluesmith/codev-types';
import { drawCleanClaude, listedWorkspaceDir, makeWorkspace, runCli, startTwoTowers, type CliAgent, type CliRun, type HarnessTower, type TwoTowers } from './helpers/two-towers.js';
import { messagePayload, type StandInTower } from './helpers/stand-in-relay.js';
import { encodeWorkspacePath, waitFor } from './helpers/tower-test-utils.js';
import { rewriteAsRelease } from './helpers/release-global-db.js';
import type { ConsentIO } from '../commands/coordinator-consent.js';

/** The registration token the mocked device sign-in hands back next. */
const signIn = vi.hoisted(() => ({ token: '' }));

// The CLI's Tower client and its `cloud-config.json` both follow the runner's target Tower: its
// port, and the agent-farm directory its database is in.
vi.mock('../lib/tower-client.js', async (importOriginal) => {
  const harness = await import('./helpers/two-towers.js');
  const { dirname } = await import('node:path');
  const module = harness.towerClientModuleFor(await importOriginal());
  return Object.defineProperty({ ...module }, 'AGENT_FARM_DIR', {
    get: () => dirname(harness.cliTarget.dbPath),
    enumerable: true,
  });
});
vi.mock('../db/index.js', async (importOriginal) =>
  (await import('./helpers/two-towers.js')).dbModuleFor(await importOriginal()),
);
// Device sign-in is an external service: the token comes from the stand-in, as its sign-in gives one.
vi.mock('../lib/device-sign-in.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/device-sign-in.js')>()),
  startDeviceSignIn: async () => ({
    deviceCode: 'device-code',
    userCode: 'ABCD-EFGH',
    verificationUri: 'http://127.0.0.1/device',
    verificationUriComplete: 'http://127.0.0.1/device?code=ABCD-EFGH',
    expiresIn: 600,
    interval: 1,
  }),
  pollDeviceToken: async () => signIn.token,
}));
// "Already registered: re-register?" is answered yes.
vi.mock('../../lib/cli-prompts.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/cli-prompts.js')>()),
  confirm: async () => true,
}));

const { runAgentFarm } = await import('../cli.js');
const { peerCoordinatorAllow } = await import('../commands/peer.js');
const { getTowerClient } = await import('../lib/tower-client.js');

const HUMAN = '--a-human-explicitly-approved-this';
const TO_FRONT_DOOR = 'afx://beta/codev:architect';
const BUNDLE_MAY = 'may message every architect and the Machine Manager here and read this Tower';
const NOTHING_MAY = 'may not message or read this Tower';
const TURN_OFF = 'To turn it off for this machine: afx peer coordinator deny';
const UNDO = 'A person at this machine turns it back on with: afx peer coordinator allow';
const SWITCH_NOTE =
  'Remote messaging is off on this Tower: nothing arrives until a person turns it on with: afx peer on --a-human-explicitly-approved-this';
/** Connect's line on a fresh connect: the why `by connecting to Codev Cloud` is the connect itself. */
const CONNECT_LINE = `The account's coordinator (alpha) ${BUNDLE_MAY}. ${TURN_OFF}`;
/** `afx tower status` after an upgrade. */
const STATUS_SENTENCE = `The account's coordinator (now alpha) ${BUNDLE_MAY}: by connecting to Codev Cloud. ${TURN_OFF}`;
const ALLOW_IS_A_PERSONS =
  "Turning the account's coordinator back on is a person's decision. A person runs it at a terminal: afx peer coordinator allow (off a terminal, with --a-human-explicitly-approved-this)";
const OFF_THERE = 'Refused by beta: remote messaging is off there.';
const NO_GRANT = 'Refused by beta: alpha has no grant there for codev:architect';
/** A time in the sentence, as a person reads it. */
const TIME = String.raw`\d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC`;

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** `<subject> may not message or read this Tower: turned off at this machine on <time>. <undo>` */
const deniedSentence = (subject: string) =>
  new RegExp(`${escaped(`${subject} ${NOTHING_MAY}`)}: turned off at this machine on ${TIME}\\. ${escaped(UNDO)}`);

type ReadName = 'machine' | 'agents' | 'decisions';
const READS: readonly ReadName[] = ['machine', 'agents', 'decisions'];
/** The command line of a read of beta. */
const readArgs = (read: ReadName, ...more: string[]) => (read === 'machine' ? ['machine', '--tower', 'beta', ...more] : ['machine', read, '--tower', 'beta', ...more]);

interface MailRow {
  to_agent: string;
  status: string;
  remote_tower_id: string | null;
  remote_message_id: string | null;
  remote_sender: string | null;
  body: string;
}

interface InboundRecord {
  id: number;
  kind: string;
  query_what: string | null;
  outcome: string;
  reason: string | null;
  admitted_by: string | null;
}

interface Settings {
  remote_messaging: number;
  remote_messaging_changed_at: number | null;
  coordinator_answer: string | null;
  coordinator_answered_at: number | null;
  coordinator_answer_scope: string | null;
}

/** A terminal with `typed` waiting at it; `unread()` says whether nothing read it. */
function terminal(typed: string): ConsentIO & { unread: () => boolean } {
  const input = new PassThrough();
  const output = new PassThrough();
  output.resume();
  input.write(typed);
  return { input, output, isInteractive: () => true, unread: () => input.readableLength > 0 };
}

describe("Spec 2402: connecting is the account's coordinator's yes, end to end", () => {
  let towers: TwoTowers;
  let a: HarnessTower;
  let b: HarnessTower;
  let gamma: StandInTower;
  let wsA: string;
  let wsB: string;
  /** Where wsB lives: not under a temp directory, which the machine reads leave out (on Linux the system's is /tmp). */
  let betaDir: string;
  /** How many registrations beta has given up, for the names their stand-in rows take. */
  let retired = 0;
  let sends = 0;

  const onAlpha = (): CliAgent => ({ cwd: wsA, architect: 'main' });
  /** A person at beta, in its workspace. */
  const personOnBeta = (): CliAgent => ({ cwd: wsB });
  /** beta's architect `main`, an agent. */
  const agentOnBeta = (): CliAgent => ({ cwd: wsB, architect: 'main' });

  const afx = async (tower: HarnessTower, agent: CliAgent, ...args: string[]): Promise<CliRun> => {
    const run = await runCli(tower, agent, () => runAgentFarm(args));
    if (run.exitCode !== null && run.stderr.at(-1) === `[error] exit ${run.exitCode}`) run.stderr.pop();
    return run;
  };
  const printed = (run: CliRun) => [...run.stdout, ...run.stderr].join('\n');

  const configPath = () => join(b.agentFarmDir, 'cloud-config.json');
  /** beta's registration as its `cloud-config.json` holds it now. */
  const registration = () => {
    const config = JSON.parse(readFileSync(configPath(), 'utf8')) as Record<string, string>;
    return { towerId: config.tower_id, serverUrl: config.server_url };
  };

  /** Until beta's tunnel is up as `towerId` (its harness record names its first id only). */
  const waitForTunnelAs = async (towerId: string) => {
    const up = await waitFor(
      async () => (await b.tunnelStatus().catch(() => ({ state: 'down' }))).state === 'connected' && towers.relay.session(towerId) !== null,
      30_000,
      100,
    );
    expect(up, `beta's tunnel as ${towerId}`).toBe(true);
  };

  /** Until alpha's peer list has beta's registration online: alpha addresses `beta` by that list. */
  const alphaSees = async (towerId: string) => {
    const seen = async () =>
      (await a.json<{ towers: Array<{ towerId: string; online: boolean }> }>('GET', '/api/peer/towers')).body.towers.some(
        (t) => t.towerId === towerId && t.online,
      );
    expect(await waitFor(seen, 30_000, 1_000), `alpha sees ${towerId} online`).toBe(true);
  };

  const coordinatorHere = async () => (await b.json<PeerCoordinatorResponse>('GET', '/api/peer/coordinator')).body;
  const roleGrants = () =>
    (b.readDb((db) => db.prepare(`SELECT capability FROM peer_grants WHERE subject = 'coordinator' ORDER BY capability`).all()) as Array<{
      capability: string;
    }>).map((g) => g.capability);
  /** beta's switch and recorded answer; `undefined` while it has no settings row. */
  const settings = (): Settings | undefined =>
    b.readDb((db) =>
      db
        .prepare(
          'SELECT remote_messaging, remote_messaging_changed_at, coordinator_answer, coordinator_answered_at, coordinator_answer_scope FROM peer_settings WHERE id = 1',
        )
        .get() as Settings | undefined,
    );
  /** No role grant, no recorded answer, and a switch nobody touched: what connect, upgrade and a role move leave. */
  const expectNothingWritten = (where: string) => {
    expect(roleGrants(), where).toEqual([]);
    const s = settings();
    expect(
      {
        answer: s?.coordinator_answer ?? null,
        answeredAt: s?.coordinator_answered_at ?? null,
        scope: s?.coordinator_answer_scope ?? null,
        switch: s?.remote_messaging ?? 0,
        switchChangedAt: s?.remote_messaging_changed_at ?? null,
      },
      where,
    ).toEqual({ answer: null, answeredAt: null, scope: null, switch: 0, switchChangedAt: null });
  };

  const remoteMail = (): MailRow[] =>
    b.readDb((db) => db.prepare('SELECT * FROM mailbox WHERE remote_tower_id IS NOT NULL ORDER BY rowid').all() as MailRow[]);
  const mailFor = (requestId: string) => remoteMail().filter((row) => row.remote_message_id === requestId);
  const rolesOn = (row: MailRow) => (JSON.parse(row.remote_sender ?? '{}') as { roles?: string[] }).roles;
  /** beta's latest record of an arriving request of `kind`. */
  const lastInbound = (kind: 'message' | 'query'): InboundRecord =>
    b.readDb((db) =>
      db
        .prepare("SELECT id, kind, query_what, outcome, reason, admitted_by FROM peer_records WHERE direction = 'inbound' AND kind = ? ORDER BY last_at DESC, id DESC LIMIT 1")
        .get(kind) as InboundRecord,
    );

  /** The terminal of beta's architect `main`, from its workspace's dashboard state. */
  const mainTerminal = async (): Promise<string> => {
    const state = await b.json<{ architects: Array<{ name: string; terminalId?: string }> }>('GET', `/workspace/${encodeWorkspacePath(wsB)}/api/state`);
    const terminalId = state.body.architects.find((architect) => architect.name === 'main')?.terminalId;
    if (!terminalId) throw new Error(`no main architect terminal on beta: ${JSON.stringify(state.body.architects)}`);
    return terminalId;
  };

  /** Draw a clean claude composer on beta's `main`, and wait until the gate would write onto it. */
  const cleanPrompt = async () => drawCleanClaude(b, await mainTerminal());

  /** What beta's `main` has shown, as lines of text. */
  const mainScreen = async (): Promise<string[]> => {
    const output = await b.json<{ lines: string[] }>('GET', `/api/terminals/${await mainTerminal()}/output?lines=10000`);
    expect(output.status).toBe(200);
    return stripVTControlCharacters(output.body.lines.join('\n')).split(/\r\n|\r|\n/).map((line) => line.trim());
  };

  /** alpha's architect `main` messages beta's front door; the body is new each time. */
  const send = async () => {
    const body = `the nightly run is green (${++sends})`;
    return { body, run: await afx(a, onAlpha(), 'send', TO_FRONT_DOOR, body) };
  };

  /** A message from alpha that beta delivers to `main` through the gate, as the coordinator's. */
  const expectDelivered = async () => {
    await cleanPrompt();
    const { body, run } = await send();
    expect(run.exitCode, printed(run)).toBeNull();
    expect(run.stdout.at(-1)).toBe(`[ok] Message delivered to ${TO_FRONT_DOOR} (${Buffer.byteLength(body)} bytes)`);
    const row = remoteMail().find((r) => r.body === body);
    expect(row, JSON.stringify(remoteMail())).toMatchObject({ to_agent: 'main', status: 'delivered', remote_tower_id: a.towerId });
    expect(rolesOn(row!)).toEqual(['coordinator']);
    expect(lastInbound('message')).toMatchObject({ outcome: 'delivered', admitted_by: 'coordinator' });
    expect(await mainScreen()).toContain(body);
  };

  /** A message from alpha that beta refuses for `reason`, storing nothing: what alpha printed. */
  const expectRefused = async (reason: 'no-grant' | 'remote-off'): Promise<string> => {
    const before = remoteMail().length;
    const { run } = await send();
    expect(run.exitCode, printed(run)).toBe(1);
    expect(remoteMail()).toHaveLength(before);
    expect(lastInbound('message')).toMatchObject({ outcome: 'refused', reason });
    return run.stderr.join('\n');
  };

  /** A read of beta refused for `reason`, exiting 1, printing nothing: what alpha printed. */
  const expectReadRefused = async (read: ReadName, reason: 'no-grant' | 'remote-off'): Promise<string> => {
    const run = await afx(a, onAlpha(), ...readArgs(read));
    expect(run.exitCode, `${read}: ${printed(run)}`).toBe(1);
    expect(run.stdout, read).toEqual([]);
    // The switch is checked first, before the payload is read: a remote-off refusal does not know the read.
    expect(lastInbound('query'), read).toMatchObject({ query_what: reason === 'remote-off' ? null : read, outcome: 'refused', reason });
    return run.stderr.join('\n');
  };

  /** A read of beta answered as the coordinator's, as JSON. */
  const readJson = async (read: ReadName): Promise<Record<string, unknown>> => {
    const run = await afx(a, onAlpha(), ...readArgs(read, '--json'));
    expect(run.exitCode, `${read}: ${printed(run)}`).toBeNull();
    expect(lastInbound('query'), read).toMatchObject({ query_what: read, outcome: 'answered', admitted_by: 'coordinator' });
    return JSON.parse(run.stdout.join('\n')) as Record<string, unknown>;
  };

  /** alpha's three reads of beta, each answered under the role. */
  const expectReadsAnswered = async () => {
    const machine = await afx(a, onAlpha(), ...readArgs('machine'));
    expect(machine.exitCode, printed(machine)).toBeNull();
    expect(machine.stdout[0]).toMatch(/^Read from beta at \d{4}-\d{2}-\d{2}T/);
    expect(machine.stdout.join('\n')).toContain(wsB);
    expect(lastInbound('query')).toMatchObject({ query_what: 'machine', outcome: 'answered', admitted_by: 'coordinator' });

    const agents = await readJson('agents');
    expect(agents.remote).toEqual({ tower: 'beta', readAt: expect.any(String), pages: 1, complete: true });
    const codev = (agents.workspaces as Array<{ path: string; architects: Array<{ name: string }> }>).find((w) => w.path === wsB);
    expect(codev?.architects.map((x) => x.name)).toEqual(['main']);

    const decisions = await readJson('decisions');
    const codevDecisions = (decisions.workspaces as Array<{ path: string; items: Array<Record<string, unknown>>; ownWords: unknown[] }>).find((w) => w.path === wsB)!;
    // Issue #2449: when Tower first saw it, from its own log (null until the log has stored the file).
    for (const item of codevDecisions.items) expect(item.firstSeenAt === null || typeof item.firstSeenAt === 'string').toBe(true);
    expect(codevDecisions.items.map(({ firstSeenAt: _seen, ...item }) => item)).toEqual([
      {
        id: 'main-1',
        question: 'Ship the coordinator walkthrough?',
        currentRuling: '',
        askedAt: '2026-12-09T09:45:00.000Z',
        kind: 'decision',
        recommended: 'approve',
        impact: null,
        // Spec 2496: not on ice.
        onIce: null,
      },
    ]);
    // The role reads the owner's own words by connecting, as it reads the decisions: none given yet.
    expect(codevDecisions.ownWords).toEqual([]);
  };

  /** A message to beta's `codev` front door that the stand-in originates as from `sender`. */
  const forwardFrom = async (sender: StandInTower) => {
    const body = `a message from ${sender.slug} (${++sends})`;
    const payload = messagePayload({
      sentAt: Date.now(),
      to: { workspace: 'codev', kind: 'architect' },
      from: { workspace: 'codev', kind: 'architect', name: 'main' },
      body,
    });
    const result = await towers.relay.forward(registration().towerId, { payload, fromTowerId: sender.towerId });
    expect(result.status).toBe(200);
    const statement = JSON.parse(result.statementBytes.toString('utf8')) as { requestId: string };
    return { answer: result.json as { outcome: string; reason?: string }, requestId: statement.requestId, body };
  };

  /** Stop beta, its workspace deactivated first: that is what ends its shellpers. */
  const stopB = async () => {
    if (!b.handle) return;
    for (const workspacePath of [...b.workspaces]) await b.deactivate(workspacePath);
    await b.stop();
  };

  /** beta started again on the registration and database it has, its workspace running. */
  const startB = async () => {
    await b.start();
    await waitForTunnelAs(registration().towerId);
    await b.activate(wsB);
  };

  const removeDatabase = () => {
    for (const suffix of ['', '-wal', '-shm']) rmSync(`${b.dbPath}${suffix}`, { force: true });
  };

  /** The registration beta holds keeps its stand-in row under another name, so `beta` is free. */
  const retireRegistration = () => {
    if (!existsSync(configPath())) return;
    towers.relay.renameTower(registration().towerId, `beta-was-${++retired}`);
  };

  /** beta as a machine never connected: no registration, an empty database, its workspace running. */
  const freshMachine = async () => {
    await stopB();
    retireRegistration();
    rmSync(configPath(), { force: true });
    removeDatabase();
    await b.start();
    await b.activate(wsB);
  };

  /** `afx tower connect --headless` at beta, off a terminal: a new Tower named beta, or with `--reauth` the same one. */
  const connect = async (reauth: boolean) => {
    if (!reauth) retireRegistration();
    signIn.token = towers.relay.issueRegistrationToken(towers.owner, reauth ? registration().towerId : null);
    const flags = reauth ? ['--reauth'] : ['--name', 'beta'];
    const run = await afx(b, personOnBeta(), 'tower', 'connect', '--headless', '--service', towers.relay.url, ...flags);
    expect(run.exitCode, printed(run)).toBe(0);
    // No question anywhere.
    expect(printed(run)).not.toMatch(/\[y\/N\]|Allow\?/);
    const { towerId } = registration();
    await waitForTunnelAs(towerId);
    await alphaSees(towerId);
    return run;
  };

  /**
   * beta as Codev 4.0.0 ran it, connected under the registration it holds and nothing granted to
   * the role (4.0.0 has no answer to keep), then the upgrade: today's Tower on that database. The
   * switch: turned on by a person (1 with its time), never touched (0 with none), or as it is.
   */
  const upgradeFromRelease = async (switchState: 'on' | 'untouched' | 'as-it-is') => {
    await stopB();
    rewriteAsRelease(b.dbPath, '4.0.0', { tables: { site_manager: 'machine_manager' } });
    if (switchState !== 'as-it-is') {
      const [value, changedAt] = switchState === 'on' ? [1, Date.now() - 86_400_000] : [0, null];
      b.writeDb((db) =>
        db
          .prepare(
            'INSERT INTO peer_settings (id, remote_messaging, remote_messaging_changed_at) VALUES (1, ?, ?) ' +
              'ON CONFLICT(id) DO UPDATE SET remote_messaging = excluded.remote_messaging, remote_messaging_changed_at = excluded.remote_messaging_changed_at',
          )
          .run(value, changedAt),
      );
    }
    await startB();
  };

  beforeAll(async () => {
    // Nothing here may be a terminal, or a command below would wait at one.
    expect(process.stdin.isTTY === true && process.stdout.isTTY === true).toBe(false);
    betaDir = listedWorkspaceDir('codev-peer-coord-');
    towers = await startTwoTowers({
      slugs: ['alpha', 'beta'],
      relay: {
        designation: true,
        limits: {
          messagesPerTowerPerMinute: 10_000,
          messagesPerPairPerMinute: 10_000,
          queriesPerPairPerMinute: 10_000,
          listingPerTowerPerMinute: 10_000,
          statePerTowerPerMinute: 10_000,
          peerRoutesPerTowerPerMinute: 100_000,
        },
      },
      coordinator: 'a',
    });
    ({ a, b } = towers);
    expect([a.slug, b.slug]).toEqual(['alpha', 'beta']);
    gamma = towers.relay.addTower({ account: towers.owner, slug: 'gamma' });

    // An architect command is split on whitespace and given further arguments by Tower:
    // one executable named claude that ignores them.
    const echoDir = join(towers.root, 'claude-echo');
    mkdirSync(echoDir, { recursive: true });
    const claudeEcho = join(echoDir, 'claude');
    writeFileSync(claudeEcho, '#!/bin/sh\nstty raw -echo 2>/dev/null; exec cat\n', { mode: 0o755 });
    wsA = makeWorkspace(join(towers.root, 'a', 'codev'), claudeEcho);
    wsB = makeWorkspace(join(betaDir, 'codev'), claudeEcho);
    // beta's decisions file: one open item.
    mkdirSync(join(wsB, 'codev', 'state'), { recursive: true });
    writeFileSync(
      join(wsB, 'codev', 'state', 'pending-decisions.md'),
      '# Decisions\n\n_Zone: UTC_\n\n## Open\n\n' +
        '### main-1 · 2026-12-09 9:45 am UTC · Ship the coordinator walkthrough?\n\n- **Context:** eight paths, two Towers.\n\n' +
        '**Your word:** `approve` / `hold`\n\n## Ruled\n',
    );
    await a.activate(wsA);
    // alpha sends with nothing done there: its switch, never touched, reads on.
    expect((await a.json<PeerStatusResponse>('GET', '/api/peer/status')).body.remoteMessaging).toBe('on');
  }, 240_000);

  afterEach(() => {
    towers.relay.clearFaults();
    process.exitCode = undefined;
  });

  afterAll(async () => {
    let report: Awaited<ReturnType<TwoTowers['stop']>> | undefined;
    try {
      report = await towers?.stop();
    } finally {
      if (betaDir) rmSync(betaDir, { recursive: true, force: true });
    }
    if (report) expect(report).toEqual({ processes: [], shellpers: [], paths: [], relayListening: false });
  }, 120_000);

  it("1. fresh connect, off a terminal: exit 0 and the one line; with no other step, the coordinator's message is delivered and its three reads answered; nothing written", async () => {
    await freshMachine();
    const run = await connect(false);
    expect(printed(run)).toContain(CONNECT_LINE);
    expect(printed(run)).not.toContain(SWITCH_NOTE);

    await expectDelivered();
    await expectReadsAnswered();
    expectNothingWritten('after a fresh connect and the coordinator answered');
  }, 240_000);

  it('2. connected before this version, untouched: after the upgrade, delivered and answered with no command, the switch turned on by a person or never touched; afx tower status shows the sentence', async () => {
    for (const switchState of ['on', 'untouched'] as const) {
      await upgradeFromRelease(switchState);
      expect(settings(), switchState).toMatchObject(
        switchState === 'on' ? { remote_messaging: 1, remote_messaging_changed_at: expect.any(Number) } : { remote_messaging: 0, remote_messaging_changed_at: null },
      );
      await expectDelivered();
      await expectReadsAnswered();
    }
    expectNothingWritten('after the upgrade, the switch untouched');

    // Tower lists its peers after auth_ok: that is how it names the coordinator.
    const named = async () => {
      const coordinator = (await b.json<PeerStatusResponse>('GET', '/api/peer/status')).body.coordinator.coordinator;
      return coordinator.state === 'named' && coordinator.name === 'alpha';
    };
    expect(await waitFor(named, 20_000, 200)).toBe(true);
    const status = await afx(b, personOnBeta(), 'tower', 'status');
    expect(printed(status)).toContain(STATUS_SENTENCE);
    expect(printed(status)).not.toMatch(/allows it with|said no|was not asked/);
  }, 300_000);

  it("3. the role moves, beta at the default: gamma's message is delivered and alpha's refused, with nothing done or written on beta", async () => {
    towers.relay.setCoordinator(towers.owner, gamma.towerId);
    try {
      expect(await expectRefused('no-grant')).toContain(NO_GRANT);

      await cleanPrompt();
      const fromGamma = await forwardFrom(gamma);
      expect(fromGamma.answer).toMatchObject({ outcome: 'delivered' });
      const [row] = mailFor(fromGamma.requestId);
      expect(row).toMatchObject({ to_agent: 'main', status: 'delivered', remote_tower_id: gamma.towerId });
      expect(rolesOn(row)).toEqual(['coordinator']);
      expect(await mainScreen()).toContain(fromGamma.body);
      expectNothingWritten('after the role moved');
    } finally {
      towers.relay.setCoordinator(towers.owner, a.towerId);
    }
    await expectDelivered();
  }, 180_000);

  it("4. never by the default: an ordinary Tower of the account, and another owner's coordinator, are refused no-grant", async () => {
    const studio = towers.relay.addTower({ account: towers.owner, slug: 'studio' });
    const other = towers.relay.addAccount({ ownerId: 'usr_other_owner' });
    const omega = towers.relay.addTower({ account: other, slug: 'omega' });
    towers.relay.setCoordinator(other, omega.towerId);
    expect(towers.relay.rolesOf(studio.towerId)).toEqual([]);
    expect(towers.relay.rolesOf(omega.towerId)).toEqual(['coordinator']);
    for (const sender of [studio, omega]) {
      const sent = await forwardFrom(sender);
      expect(sent.answer, sender.slug).toMatchObject({ outcome: 'refused', reason: 'no-grant' });
      expect(mailFor(sent.requestId), sender.slug).toEqual([]);
    }
    expectNothingWritten('after the refusals');
  }, 120_000);

  it('5. the turn-off through a real tunnel: cross-site, a form body and allow are refused, leaving the default; a same-origin JSON deny is accepted, and the coordinator is refused', async () => {
    const current = registration();
    /** `POST /api/peer/coordinator` down beta's live tunnel, as the cloud's `/t/` proxy sends it. */
    const throughTunnel = async (headers: Record<string, string>, body: string) => {
      const response = await towers.relay.tunnelRequest(current.towerId, { method: 'POST', path: '/api/peer/coordinator', headers, body });
      const text = response.body.toString('utf8');
      return { status: response.status, text, json: (text ? JSON.parse(text) : null) as { error?: string; coordinator?: PeerCoordinatorResponse } | null };
    };
    const JSON_SAME_ORIGIN = { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' };
    const deny = JSON.stringify({ answer: 'deny', registration: current });

    const crossSite = await throughTunnel({ 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' }, deny);
    expect(crossSite.status, crossSite.text).toBe(403);
    expect(crossSite.json?.error).toBe('CROSS_SITE');
    const form = await throughTunnel(
      { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin' },
      `answer=deny&registration=${encodeURIComponent(JSON.stringify(current))}`,
    );
    expect(form.status, form.text).toBe(415);
    const allow = await throughTunnel(JSON_SAME_ORIGIN, JSON.stringify({ answer: 'allow', registration: current, humanApproved: true }));
    expect(allow.status, allow.text).toBe(403);
    expect(allow.json?.error).toBe('NOT_OVER_TUNNEL');
    // Each left the role as it was.
    expect((await coordinatorHere()).access).toEqual({ why: 'connecting', since: null });
    expectNothingWritten('after the refused requests through the tunnel');

    const accepted = await throughTunnel(JSON_SAME_ORIGIN, deny);
    expect(accepted.status, accepted.text).toBe(200);
    expect(accepted.json?.coordinator?.access.why).toBe('denied');
    expect(settings()).toMatchObject({ coordinator_answer: 'deny', coordinator_answer_scope: `${current.serverUrl} ${current.towerId}` });
    expect(await expectRefused('no-grant')).toContain(NO_GRANT);
    await expectReadRefused('agents', 'no-grant');
  }, 120_000);

  it('6. what a person chose survives the upgrade: the no across a restart, a switch turned off across a 4.0.0 database; a new registration keeps the switch off and starts from the default', async () => {
    // The no from path 5, on a Tower restarted on the same database: this version adds no migration,
    // so a database a build with the no left is read as it is.
    await stopB();
    await startB();
    expect(settings()?.coordinator_answer).toBe('deny');
    expect(await expectRefused('no-grant')).toContain(NO_GRANT);
    await expectReadRefused('decisions', 'no-grant');

    // A person turns remote messaging off, then the upgrade from 4.0.0, whose database holds no
    // answer: only the switch refuses.
    const off = await afx(b, personOnBeta(), 'peer', 'off');
    expect(off.exitCode, printed(off)).toBeNull();
    const offAt = settings()?.remote_messaging_changed_at;
    expect(offAt).toEqual(expect.any(Number));
    await upgradeFromRelease('as-it-is');
    expect(settings()).toMatchObject({ remote_messaging: 0, remote_messaging_changed_at: offAt, coordinator_answer: null });
    expect(await expectRefused('remote-off')).toBe(`[error] ${OFF_THERE}`);
    expect(await expectReadRefused('machine', 'remote-off')).toContain(OFF_THERE);

    // A new registration: the switch stays off with its time, and the line says so.
    const connected = await connect(false);
    expect(printed(connected)).toContain(`${CONNECT_LINE}. ${SWITCH_NOTE}`);
    expect(settings()).toMatchObject({ remote_messaging: 0, remote_messaging_changed_at: offAt });
    expect(await expectRefused('remote-off')).toBe(`[error] ${OFF_THERE}`);

    // A person turns it on: the new registration has the default.
    const on = await afx(b, personOnBeta(), 'peer', 'on', HUMAN);
    expect(on.exitCode, printed(on)).toBeNull();
    expect(roleGrants()).toEqual([]);
    expect(settings()?.coordinator_answer).toBeNull();
    await expectDelivered();
  }, 300_000);

  it('7. deny, restart, --reauth, allow: an agent\'s no holds across them and across the role moving, taken away and given again; a confirmed allow answers again; a yes then a revoke of everything gives nothing', async () => {
    const current = registration();
    const deny = await afx(b, agentOnBeta(), 'peer', 'coordinator', 'deny');
    expect(deny.exitCode, printed(deny)).toBeNull();
    expect(printed(deny)).toMatch(deniedSentence("The account's coordinator (now alpha)"));
    expect(settings()?.coordinator_answer).toBe('deny');
    expect(await expectRefused('no-grant')).toContain(NO_GRANT);
    await expectReadRefused('agents', 'no-grant');

    // The no is to the role: the role moved, then taken away and given again.
    towers.relay.setCoordinator(towers.owner, gamma.towerId);
    try {
      const fromGamma = await forwardFrom(gamma);
      expect(fromGamma.answer).toMatchObject({ outcome: 'refused', reason: 'no-grant' });
      expect(mailFor(fromGamma.requestId)).toEqual([]);
      towers.relay.setCoordinator(towers.owner, null);
    } finally {
      towers.relay.setCoordinator(towers.owner, a.towerId);
    }
    expect(await expectRefused('no-grant')).toContain(NO_GRANT);

    await stopB();
    await startB();
    expect(await expectRefused('no-grant')).toContain(NO_GRANT);

    const reauth = await connect(true);
    expect(registration().towerId).toBe(current.towerId);
    expect(printed(reauth)).toMatch(deniedSentence("The account's coordinator (alpha)"));
    expect(await expectRefused('no-grant')).toContain(NO_GRANT);
    await expectReadRefused('machine', 'no-grant');

    // Off a terminal, allow needs the flag.
    const unconfirmed = await afx(b, personOnBeta(), 'peer', 'coordinator', 'allow');
    expect(unconfirmed.exitCode, printed(unconfirmed)).toBe(1);
    expect(printed(unconfirmed)).toContain(ALLOW_IS_A_PERSONS);
    expect(settings()?.coordinator_answer).toBe('deny');

    // A person at a terminal, confirmed.
    const io = terminal('y\n');
    const said: string[] = [];
    const out = {
      success: (m: string) => void said.push(`[ok] ${m}`),
      info: (m: string) => void said.push(`[info] ${m}`),
      warn: (m: string) => void said.push(`[warn] ${m}`),
      line: (m: string) => void said.push(m),
    };
    const allowed = await runCli(b, personOnBeta(), () => peerCoordinatorAllow({}, { client: getTowerClient(), out, io }));
    expect(allowed.exitCode, said.join('\n')).toBeNull();
    expect(io.unread()).toBe(false);
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(
      new RegExp(`^\\[ok\\] ${escaped(`The account's coordinator (now alpha) ${BUNDLE_MAY}`)}: as set at this machine on ${TIME}\\. ${escaped(TURN_OFF)}$`),
    );
    expect(settings()?.coordinator_answer).toBe('allow');
    // The bundle's two mail grants: every architect, and the Machine Manager (Issue #2105).
    expect(roleGrants()).toEqual(['mail', 'mail', 'read', 'read-decisions']);
    await expectDelivered();
    await expectReadsAnswered();

    // A yes, then a revoke of everything: nothing, and the bundle does not come back.
    const revoked = await afx(b, personOnBeta(), 'peer', 'revoke', '--coordinator');
    expect(revoked.exitCode, printed(revoked)).toBeNull();
    expect(roleGrants()).toEqual([]);
    expect(settings()?.coordinator_answer).toBe('deny');
    expect((await coordinatorHere()).may).toEqual({ message: null, read: false, readDecisions: false });
    expect(await expectRefused('no-grant')).toContain(NO_GRANT);
  }, 300_000);

  it('8. narrowing holds, on a new registration with the default: revoke --read-decisions stops that read only, across a restart; revoking the rest records a no', async () => {
    const previous = registration();
    const connected = await connect(false);
    expect(printed(connected)).toContain(CONNECT_LINE);
    expect(roleGrants()).toEqual([]);
    // Path 7's no stays stored under the registration it was given under, and binds nothing now.
    expect(settings()).toMatchObject({ coordinator_answer: 'deny', coordinator_answer_scope: `${previous.serverUrl} ${previous.towerId}` });
    expect((await coordinatorHere()).access).toEqual({ why: 'connecting', since: null });

    const narrowed = await afx(b, personOnBeta(), 'peer', 'revoke', '--coordinator', '--read-decisions');
    expect(narrowed.exitCode, printed(narrowed)).toBeNull();
    expect(roleGrants()).toEqual(['mail', 'mail', 'read']);
    expect(settings()?.coordinator_answer).toBe('grant');

    const narrowedHolds = async () => {
      await expectReadRefused('decisions', 'no-grant');
      await readJson('agents');
      await expectDelivered();
    };
    await narrowedHolds();
    await stopB();
    await startB();
    await narrowedHolds();

    const noRead = await afx(b, personOnBeta(), 'peer', 'revoke', '--coordinator', '--read');
    expect(noRead.exitCode, printed(noRead)).toBeNull();
    expect(roleGrants()).toEqual(['mail', 'mail']);
    expect(settings()?.coordinator_answer).toBe('grant');
    await expectReadRefused('machine', 'no-grant');
    await expectDelivered();

    const noArchitects = await afx(b, personOnBeta(), 'peer', 'revoke', '--coordinator', '--architects');
    expect(noArchitects.exitCode, printed(noArchitects)).toBeNull();
    // The Machine Manager is a grant of its own (Issue #2105): it stays, so this is no no yet.
    expect(roleGrants()).toEqual(['mail']);
    expect(settings()?.coordinator_answer).toBe('grant');
    expect(await expectRefused('no-grant')).toContain(NO_GRANT);

    const noMail = await afx(b, personOnBeta(), 'peer', 'revoke', '--coordinator', 'manager');
    expect(noMail.exitCode, printed(noMail)).toBeNull();
    expect(roleGrants()).toEqual([]);
    expect(settings()?.coordinator_answer).toBe('deny');
    expect(await expectRefused('no-grant')).toContain(NO_GRANT);
    for (const read of READS) await expectReadRefused(read, 'no-grant');
  }, 300_000);
});
