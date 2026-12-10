/**
 * The spec's headline paths, end to end (Spec 2125, plan phase 8): what a person sees when their
 * account has a coordinator, on two scratch Towers and the stand-in relay over loopback.
 *
 * Tower a (`mbp`) holds the account's coordinator role at the stand-in, whose designation is on.
 * Tower b is the other machine, `devvm`. Every command is the CLI's own (`runAgentFarm`), run in
 * this process against the Tower it names, as the person or agent the path names: mbp's
 * architect `main` sends and reads; a person at devvm connects and answers. Only the device
 * sign-in is replaced, as an external service (its token comes from the stand-in), and the
 * question's terminal is a stream pair that says it is one. Messages are delivered through the
 * real render gate: each architect runs an echo program named `claude`, and a clean claude
 * composer is drawn on the recipient before each delivery, as `peer-walkthrough.e2e.test.ts` does.
 *
 * 1. **Fresh machine, yes.** devvm starts with no registration and an empty database, connects,
 *    and a person answers y. With no further command on devvm, mbp's message to
 *    `afx://devvm/codev:architect` is delivered and its `machine`, `agents` and `decisions` reads
 *    are answered.
 * 2. **Fresh machine, no.** The same, answered n: the switch stays off, and the message and the
 *    reads are refused `remote-off`.
 * 3. **Already connected.** devvm runs on a database as Codev 4.0.0 left it (connected, remote
 *    messaging on, nothing granted to mbp). After the upgrade it refuses as before, shows the
 *    reminder, and accepts once a person runs `afx peer coordinator allow`.
 * 4. **Revoke and off.** `afx peer off` refuses everything and keeps the grants; `revoke
 *    --coordinator --read` stops the machine and agents reads and keeps the rest; `--read-decisions`
 *    the decisions read; `revoke --coordinator` stops the messages too.
 * 5. **Mixed versions**, four of section 9's six rows: a cloud without the designation (the role's
 *    grants match nothing, saying why; connect asks nothing; no reminder); a receiving Tower older
 *    than reads (an unknown `what` refused `malformed`, and a discovery answer without `reads`, both
 *    forged by the stand-in as such a Tower answers); and the CLI newer than its running Tower (a
 *    server that answers as one: healthy, and its catch-all 404 for the new routes). The other two
 *    rows are how Towers released before this spec behave, which no code here runs: a receiving
 *    Tower older than role grants ignores `fromTowerRoles` (today's `no-grant`), and an asking Tower
 *    older than reads never asks one and ignores `reads` in a discovery answer.
 *
 * The paths run in this order and build on each other, so none runs alone: 3 upgrades devvm under
 * the registration 2 left it, 4 revokes the grants 3's yes added, and 5 starts from devvm as 4
 * left it (running, remote messaging on, nothing granted to the role).
 *
 * A fresh machine is made by stopping devvm (its workspace deactivated first, which ends its
 * shellpers), removing its `cloud-config.json` and database, and starting it again. Its earlier
 * registration keeps its row at the stand-in under another name, so the new one is `devvm`.
 *
 * On demand, after `pnpm build`, never in porch's tests check:
 *
 *   pnpm exec vitest run --config vitest.e2e.config.ts \
 *     src/agent-farm/__tests__/peer-coordinator-walkthrough.e2e.test.ts
 */

import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { stripVTControlCharacters } from 'node:util';
import { freeLoopbackPorts, makeWorkspace, runCli, startTwoTowers, type CliAgent, type CliRun, type HarnessTower, type TwoTowers } from './helpers/two-towers.js';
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
const { towerRegister } = await import('../commands/tower-cloud.js');

const HUMAN = '--a-human-explicitly-approved-this';
const TO_FRONT_DOOR = 'afx://devvm/codev:architect';
const REMINDER = [
  "The account's coordinator (mbp) may not message or read this Tower.",
  'A person at this machine allows it with: afx peer coordinator allow',
];
const MAY_ALL = "The account's coordinator (now mbp) may message every architect here and read this Tower.";
const OFF_THERE = 'Refused by devvm: remote messaging is off there.';
const NOT_NAMED = "Codev Cloud does not name mbp as the account's coordinator";
const ESC = '\x1b';
/** A clean claude composer: the marker and a dim placeholder only (send-integration.e2e). */
const CLAUDE_CLEAN = `${ESC}[2J${ESC}[H❯ ${ESC}[2mTry "fix the flaky test"${ESC}[0m\r\n${'─'.repeat(22)}\r\n`;

type ReadName = 'machine' | 'agents' | 'decisions';
const READS: readonly ReadName[] = ['machine', 'agents', 'decisions'];
/** The command line of a read of devvm. */
const readArgs = (read: ReadName, ...more: string[]) => (read === 'machine' ? ['machine', '--tower', 'devvm', ...more] : ['machine', read, '--tower', 'devvm', ...more]);

interface MailRow {
  to_agent: string;
  status: string;
  remote_tower_id: string | null;
  remote_sender: string | null;
  body: string;
}

interface QueryRecord {
  query_what: string | null;
  outcome: string;
  reason: string | null;
  admitted_by: string | null;
}

/** A terminal with `typed` waiting at it; `unread()` says whether nothing read it. */
function terminal(typed: string): ConsentIO & { unread: () => boolean } {
  const input = new PassThrough();
  const output = new PassThrough();
  output.resume();
  input.write(typed);
  return { input, output, isInteractive: () => true, unread: () => input.readableLength > 0 };
}

describe("Spec 2125 phase 8: the account's coordinator, end to end", () => {
  let towers: TwoTowers;
  let a: HarnessTower;
  let b: HarnessTower;
  let wsA: string;
  let wsB: string;
  /** devvm's own temp directory: the machine reads leave out workspaces in a temp directory, and wsB is in the system's. */
  let towerTmp: string;
  /** How many registrations devvm has given up, for the names their stand-in rows take. */
  let retired = 0;
  let sends = 0;

  const onMbp = (): CliAgent => ({ cwd: wsA, architect: 'main' });
  /** A person at devvm, in its workspace. */
  const personOnDevvm = (): CliAgent => ({ cwd: wsB });

  const afx = async (tower: HarnessTower, agent: CliAgent, ...args: string[]): Promise<CliRun> => {
    const run = await runCli(tower, agent, () => runAgentFarm(args));
    if (run.exitCode !== null && run.stderr.at(-1) === `[error] exit ${run.exitCode}`) run.stderr.pop();
    return run;
  };
  const printed = (run: CliRun) => [...run.stdout, ...run.stderr].join('\n');

  const configPath = () => join(b.agentFarmDir, 'cloud-config.json');
  /** devvm's registration as its `cloud-config.json` holds it now. */
  const registration = () => {
    const config = JSON.parse(readFileSync(configPath(), 'utf8')) as Record<string, string>;
    return { towerId: config.tower_id, serverUrl: config.server_url };
  };

  /** Until devvm's tunnel is up as `towerId` (its harness record names its first id only). */
  const waitForTunnelAs = async (towerId: string) => {
    const up = await waitFor(
      async () => (await b.tunnelStatus().catch(() => ({ state: 'down' }))).state === 'connected' && towers.relay.session(towerId) !== null,
      30_000,
      100,
    );
    expect(up, `devvm's tunnel as ${towerId}`).toBe(true);
  };

  /** Until mbp's peer list has devvm's registration online: mbp addresses `devvm` by that list. */
  const mbpSees = async (towerId: string) => {
    const seen = async () =>
      (await a.json<{ towers: Array<{ towerId: string; online: boolean }> }>('GET', '/api/peer/towers')).body.towers.some(
        (t) => t.towerId === towerId && t.online,
      );
    expect(await waitFor(seen, 30_000, 1_000), `mbp sees ${towerId} online`).toBe(true);
  };

  /** Until devvm has listed its peers at least `calls` times under `towerId`. */
  const listedAs = async (towerId: string, since: number, calls: number) => {
    const count = () => towers.relay.calls.filter((c) => c.seq > since && c.route === 'listing' && c.towerId === towerId).length;
    expect(await waitFor(async () => count() >= calls, 20_000, 100), `devvm's listings as ${towerId}`).toBe(true);
  };
  const lastSeq = () => towers.relay.calls.at(-1)?.seq ?? 0;

  const status = async () => (await b.json<{ remoteMessaging: string; coordinatorReminder: string | null }>('GET', '/api/peer/status')).body;
  const roleGrants = () =>
    b.readDb((db) => db.prepare(`SELECT capability FROM peer_grants WHERE subject = 'coordinator' ORDER BY capability`).all()) as Array<{
      capability: string;
    }>;
  const remoteMail = (): MailRow[] =>
    b.readDb((db) => db.prepare('SELECT * FROM mailbox WHERE remote_tower_id IS NOT NULL ORDER BY rowid').all() as MailRow[]);
  const inboundQueries = (): QueryRecord[] =>
    b.readDb((db) => db.prepare("SELECT * FROM peer_records WHERE direction = 'inbound' AND kind = 'query' ORDER BY id").all() as QueryRecord[]);

  /** The terminal of devvm's architect `main`, from its workspace's dashboard state. */
  const mainTerminal = async (): Promise<string> => {
    const state = await b.json<{ architects: Array<{ name: string; terminalId?: string }> }>('GET', `/workspace/${encodeWorkspacePath(wsB)}/api/state`);
    const terminalId = state.body.architects.find((architect) => architect.name === 'main')?.terminalId;
    if (!terminalId) throw new Error(`no main architect terminal on devvm: ${JSON.stringify(state.body.architects)}`);
    return terminalId;
  };

  /** Draw a clean claude composer on devvm's `main`, past the input settle (#1473). */
  const cleanPrompt = async () => {
    const res = await b.fetch(`/api/terminals/${await mainTerminal()}/write`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: CLAUDE_CLEAN }),
    });
    expect(res.ok).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 600));
  };

  /** What devvm's `main` has shown, as lines of text. */
  const mainScreen = async (): Promise<string[]> => {
    const output = await b.json<{ lines: string[] }>('GET', `/api/terminals/${await mainTerminal()}/output?lines=10000`);
    expect(output.status).toBe(200);
    return stripVTControlCharacters(output.body.lines.join('\n')).split(/\r\n|\r|\n/).map((line) => line.trim());
  };

  /** mbp's architect `main` messages devvm's front door; the body is new each time. */
  const send = async () => {
    const body = `the nightly run is green (${++sends})`;
    return { body, run: await afx(a, onMbp(), 'send', TO_FRONT_DOOR, body) };
  };

  /** A message from mbp that devvm delivers to `main` through the gate, as the coordinator's. */
  const expectDelivered = async () => {
    await cleanPrompt();
    const { body, run } = await send();
    expect(run.exitCode, printed(run)).toBeNull();
    expect(run.stdout.at(-1)).toBe(`[ok] Message delivered to ${TO_FRONT_DOOR} (${Buffer.byteLength(body)} bytes)`);
    const row = remoteMail().find((r) => r.body === body);
    expect(row, JSON.stringify(remoteMail())).toMatchObject({ to_agent: 'main', status: 'delivered', remote_tower_id: a.towerId });
    expect((JSON.parse(row!.remote_sender ?? '{}') as { roles?: string[] }).roles).toEqual(['coordinator']);
    expect(await mainScreen()).toContain(body);
  };

  /** A message from mbp that devvm refuses, storing nothing: what mbp printed. */
  const expectRefused = async (): Promise<string> => {
    const before = remoteMail().length;
    const { run } = await send();
    expect(run.exitCode, printed(run)).toBe(1);
    expect(remoteMail()).toHaveLength(before);
    return run.stderr.join('\n');
  };

  /** A read of devvm refused, exiting 1, printing nothing: what mbp printed. */
  const expectReadRefused = async (read: ReadName): Promise<string> => {
    const run = await afx(a, onMbp(), ...readArgs(read));
    expect(run.exitCode, `${read}: ${printed(run)}`).toBe(1);
    expect(run.stdout, read).toEqual([]);
    return run.stderr.join('\n');
  };

  /** A read of devvm answered, as JSON. */
  const readJson = async (read: ReadName): Promise<Record<string, unknown>> => {
    const run = await afx(a, onMbp(), ...readArgs(read, '--json'));
    expect(run.exitCode, `${read}: ${printed(run)}`).toBeNull();
    return JSON.parse(run.stdout.join('\n')) as Record<string, unknown>;
  };

  /** Stop devvm, its workspace deactivated first: that is what ends its shellpers. */
  const stopB = async () => {
    if (!b.handle) return;
    for (const workspacePath of [...b.workspaces]) await b.deactivate(workspacePath);
    await b.stop();
  };

  const removeDatabase = () => {
    for (const suffix of ['', '-wal', '-shm']) rmSync(`${b.dbPath}${suffix}`, { force: true });
  };

  /** The registration devvm holds keeps its stand-in row under another name, so `devvm` is free. */
  const retireRegistration = () => {
    if (!existsSync(configPath())) return;
    towers.relay.renameTower(registration().towerId, `devvm-was-${++retired}`);
  };

  /** devvm as a machine never connected: no registration, an empty database, its workspace running. */
  const freshMachine = async () => {
    await stopB();
    retireRegistration();
    rmSync(configPath(), { force: true });
    removeDatabase();
    await b.start();
    await b.activate(wsB);
  };

  /** `afx tower connect` by a person at devvm's terminal, registering a new Tower named devvm. */
  const connectAtTerminal = async (typed: string) => {
    signIn.token = towers.relay.issueRegistrationToken(towers.owner, null);
    const io = terminal(typed);
    const run = await runCli(b, personOnDevvm(), () => towerRegister({ headless: true, serviceUrl: towers.relay.url, name: 'devvm' }, { io }));
    return { run, io };
  };

  beforeAll(async () => {
    // The question is read only at a terminal: this process must not be one, or a connect below would wait on it.
    expect(process.stdin.isTTY === true && process.stdout.isTTY === true).toBe(false);
    towerTmp = realpathSync(mkdtempSync(join(tmpdir(), 'codev-peer-coord-tmp-')));
    towers = await startTwoTowers({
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
      env: { b: { TMPDIR: towerTmp } },
    });
    ({ a, b } = towers);
    expect([a.slug, b.slug]).toEqual(['mbp', 'devvm']);

    // An architect command is split on whitespace and given further arguments by Tower:
    // one executable named claude that ignores them.
    const echoDir = join(towers.root, 'claude-echo');
    mkdirSync(echoDir, { recursive: true });
    const claudeEcho = join(echoDir, 'claude');
    writeFileSync(claudeEcho, '#!/bin/sh\nstty raw -echo 2>/dev/null; exec cat\n', { mode: 0o755 });
    wsA = makeWorkspace(join(towers.root, 'a', 'codev'), claudeEcho);
    wsB = makeWorkspace(join(towers.root, 'b', 'codev'), claudeEcho);
    // devvm's decisions file: one open item.
    mkdirSync(join(wsB, 'codev', 'state'), { recursive: true });
    writeFileSync(
      join(wsB, 'codev', 'state', 'pending-decisions.md'),
      '# Decisions\n\n_Zone: UTC_\n\n## Open\n\n' +
        '### main-1 · 2026-12-09 9:45 am UTC · Ship the coordinator walkthrough?\n\n- **Context:** five paths, two Towers.\n\n' +
        '**Your word:** `approve` / `hold`\n\n## Ruled\n',
    );
    await a.activate(wsA);
    // mbp is where the coordinator works: a person turned remote messaging on there.
    const on = await afx(a, onMbp(), 'peer', 'on', HUMAN);
    expect(on.exitCode, printed(on)).toBeNull();
  }, 240_000);

  afterEach(() => {
    towers.relay.clearFaults();
    process.exitCode = undefined;
  });

  afterAll(async () => {
    const report = await towers?.stop();
    if (towerTmp) rmSync(towerTmp, { recursive: true, force: true });
    if (report) expect(report).toEqual({ processes: [], shellpers: [], paths: [], relayListening: false });
  }, 120_000);

  it("1. fresh machine, yes: with no further command on devvm, the coordinator's message is delivered and its three reads answered", async () => {
    await freshMachine();
    const { run } = await connectAtTerminal('y\n');
    expect(run.result, printed(run)).toBe(0);
    expect(printed(run)).toContain("Your Codev Cloud account has a coordinator: the Tower 'mbp'.");
    expect(printed(run)).toContain(`Remote messaging is on. ${MAY_ALL}`);
    const devvm = registration().towerId;
    await waitForTunnelAs(devvm);
    await mbpSees(devvm);

    await expectDelivered();

    const machine = await afx(a, onMbp(), ...readArgs('machine'));
    expect(machine.exitCode, printed(machine)).toBeNull();
    expect(machine.stdout[0]).toMatch(/^Read from devvm at \d{4}-\d{2}-\d{2}T/);
    expect(machine.stdout.join('\n')).toContain(wsB);

    const agents = await readJson('agents');
    expect(agents.remote).toEqual({ tower: 'devvm', readAt: expect.any(String), pages: 1, complete: true });
    const codev = (agents.workspaces as Array<{ path: string; architects: Array<{ name: string }> }>).find((w) => w.path === wsB);
    expect(codev?.architects.map((x) => x.name)).toEqual(['main']);

    const decisions = await readJson('decisions');
    expect((decisions.workspaces as Array<{ path: string; items: unknown }>).find((w) => w.path === wsB)?.items).toEqual([
      { id: 'main-1', question: 'Ship the coordinator walkthrough?', currentRuling: '', askedAt: '2026-12-09T09:45:00.000Z' },
    ]);

    // devvm admitted each read under the coordinator role, and recorded it so.
    expect(inboundQueries().map((r) => [r.query_what, r.outcome, r.admitted_by])).toEqual(
      READS.map((read) => [read, 'answered', 'coordinator']),
    );
  }, 180_000);

  it("2. fresh machine, no: the switch stays off, and the coordinator's message and reads are refused remote-off", async () => {
    await freshMachine();
    const { run } = await connectAtTerminal('n\n');
    expect(run.result, printed(run)).toBe(0);
    expect(printed(run)).toContain("Your Codev Cloud account has a coordinator: the Tower 'mbp'.");
    expect(printed(run)).toContain("Nothing is granted to the account's coordinator, and your no is recorded.");
    const devvm = registration().towerId;
    await waitForTunnelAs(devvm);
    await mbpSees(devvm);

    expect(roleGrants()).toEqual([]);
    expect(await status()).toMatchObject({ remoteMessaging: 'off', coordinatorReminder: null });

    expect(await expectRefused()).toBe(`[error] ${OFF_THERE}`);
    for (const read of READS) expect(await expectReadRefused(read), read).toContain(OFF_THERE);
    expect(inboundQueries().filter((r) => r.outcome === 'answered')).toEqual([]);
  }, 180_000);

  it('3. already connected: upgraded from a 4.0.0 database, devvm refuses as before, shows the reminder, and accepts after afx peer coordinator allow', async () => {
    const devvm = registration().towerId;
    // devvm as Codev 4.0.0 ran it: connected under the registration it holds, remote messaging on,
    // and nothing granted to mbp.
    await stopB();
    removeDatabase();
    await b.start();
    await waitForTunnelAs(devvm);
    const on = await b.json('PUT', '/api/peer/switch', { state: 'on', humanApproved: true });
    expect(on.status, JSON.stringify(on.body)).toBe(200);
    await stopB();
    rewriteAsRelease(b.dbPath, '4.0.0', { tables: { site_manager: 'machine_manager' } });

    // The upgrade: today's Tower on that database.
    await b.start();
    await waitForTunnelAs(devvm);
    await b.activate(wsB);
    // Tower lists its peers after auth_ok: that is how it learns of the role.
    expect(await waitFor(async () => (await status()).coordinatorReminder !== null, 20_000, 100)).toBe(true);
    expect(await status()).toEqual(expect.objectContaining({ remoteMessaging: 'on', coordinatorReminder: REMINDER.join('\n') }));
    const shown = printed(await afx(b, personOnDevvm(), 'peer', 'coordinator'));
    expect(REMINDER.every((line) => shown.includes(line)), shown).toBe(true);
    expect(roleGrants()).toEqual([]);

    // As before: no grant covers mbp.
    expect(await expectRefused()).toContain('Refused by devvm: mbp has no grant there for codev:architect');
    expect(await expectReadRefused('agents')).toContain(
      'Refused by devvm: mbp may not make the agents read there (it needs the read capability). On devvm: afx peer coordinator allow',
    );

    // A person at devvm.
    const allowed = await afx(b, personOnDevvm(), 'peer', 'coordinator', 'allow', HUMAN);
    expect(allowed.exitCode, printed(allowed)).toBeNull();
    expect(printed(allowed)).toContain(MAY_ALL);
    expect(roleGrants().map((g) => g.capability)).toEqual(['mail', 'read', 'read-decisions']);
    expect((await status()).coordinatorReminder).toBeNull();

    await expectDelivered();
    const agents = await readJson('agents');
    expect(agents.remote).toMatchObject({ tower: 'devvm', complete: true });
  }, 180_000);

  it('4. revoke and off: off refuses everything and keeps the grants; --read and --read-decisions stop their reads only; revoke --coordinator stops the messages too', async () => {
    const off = await afx(b, personOnDevvm(), 'peer', 'off');
    expect(off.exitCode, printed(off)).toBeNull();
    expect(await expectRefused()).toBe(`[error] ${OFF_THERE}`);
    expect(await expectReadRefused('machine')).toContain(OFF_THERE);
    expect(roleGrants().map((g) => g.capability)).toEqual(['mail', 'read', 'read-decisions']);
    expect(printed(await afx(b, personOnDevvm(), 'peer', 'grants'))).toContain("the account's coordinator, now mbp");

    const on = await afx(b, personOnDevvm(), 'peer', 'on', HUMAN);
    expect(on.exitCode, printed(on)).toBeNull();
    await expectDelivered();

    const noRead = await afx(b, personOnDevvm(), 'peer', 'revoke', '--coordinator', '--read');
    expect(noRead.exitCode, printed(noRead)).toBeNull();
    expect(roleGrants().map((g) => g.capability)).toEqual(['mail', 'read-decisions']);
    for (const read of ['machine', 'agents'] as const) {
      expect(await expectReadRefused(read), read).toContain(`mbp may not make the ${read} read there (it needs the read capability)`);
    }
    expect((await readJson('decisions')).remote).toMatchObject({ complete: true });
    await expectDelivered();

    const noDecisions = await afx(b, personOnDevvm(), 'peer', 'revoke', '--coordinator', '--read-decisions');
    expect(noDecisions.exitCode, printed(noDecisions)).toBeNull();
    expect(await expectReadRefused('decisions')).toContain('mbp may not make the decisions read there (it needs the read-decisions capability)');
    await expectDelivered();

    const none = await afx(b, personOnDevvm(), 'peer', 'revoke', '--coordinator');
    expect(none.exitCode, printed(none)).toBeNull();
    expect(roleGrants()).toEqual([]);
    expect(await expectRefused()).toContain('Refused by devvm: mbp has no grant there for codev:architect');
    expect(await expectReadRefused('machine')).toContain('it needs the read capability');
    // Revoking is not an answer: the person's yes stands, so no reminder.
    expect((await status()).coordinatorReminder).toBeNull();
  }, 180_000);

  describe('5. mixed versions (section 9)', () => {
    it("a cloud without the designation: the role's grants match nothing, saying why; connect asks nothing; no reminder", async () => {
      const allowed = await afx(b, personOnDevvm(), 'peer', 'coordinator', 'allow', HUMAN);
      expect(allowed.exitCode, printed(allowed)).toBeNull();
      expect(roleGrants()).toHaveLength(3);

      towers.relay.setDesignation(false);
      try {
        // devvm last saw mbp as the coordinator; the statement no longer says so.
        expect(await expectRefused()).toContain(`(devvm says: ${NOT_NAMED})`);
        expect(await expectReadRefused('agents')).toContain(NOT_NAMED);

        // A connect, off a terminal and with neither option, as a new registration: under a cloud
        // that names the coordinator it grants nothing and exits 1 (peer-connect.e2e); here it is
        // not asked about at all.
        retireRegistration();
        signIn.token = towers.relay.issueRegistrationToken(towers.owner, null);
        const mark = lastSeq();
        const connect = await afx(b, personOnDevvm(), 'tower', 'connect', '--headless', '--service', towers.relay.url, '--name', 'devvm');
        expect(connect.exitCode, printed(connect)).toBe(0);
        expect(printed(connect)).not.toMatch(/coordinator/i);
        const devvm = registration().towerId;
        await waitForTunnelAs(devvm);
        // One listing by the CLI with the new key, one by Tower after its auth_ok.
        await listedAs(devvm, mark, 2);
        expect(await status()).toMatchObject({ coordinatorReminder: null });
        const shown = printed(await afx(b, personOnDevvm(), 'peer', 'coordinator'));
        expect(shown).toContain('Codev Cloud does not say whether your account has a coordinator');
        expect(shown).not.toContain(REMINDER[1]);
      } finally {
        towers.relay.setDesignation(true);
      }
    }, 180_000);

    it('a receiving Tower older than reads: an unknown what is "probably older"; a discovery answer without reads says it does not know', async () => {
      const devvm = registration().towerId;
      await mbpSees(devvm);
      // What a Tower that knows only discovery answers to any other `what`.
      towers.relay.injectFault(
        {
          kind: 'rewrite-answer',
          to: devvm,
          rewrite: (answer, payload) =>
            (JSON.parse(payload.toString('utf8')) as { what?: string }).what === 'addresses' ? answer : { v: 1, outcome: 'refused', reason: 'malformed' },
        },
        1,
      );
      expect(await expectReadRefused('decisions')).toContain(
        'devvm could not read this request: its Codev is probably older than remote reads. Upgrade Codev on devvm.',
      );

      // Its discovery answer carries no `reads`. A person grants mbp a front door so it is answered.
      const granted = await afx(b, personOnDevvm(), 'peer', 'grant', 'mbp', 'codev:architect', HUMAN);
      expect(granted.exitCode, printed(granted)).toBeNull();
      towers.relay.injectFault(
        {
          kind: 'rewrite-answer',
          to: devvm,
          rewrite: (answer) => {
            const { reads: _reads, ...older } = answer;
            return older;
          },
        },
        1,
      );
      const show = await afx(a, onMbp(), 'peer', 'show', 'devvm');
      expect(show.exitCode, printed(show)).toBeNull();
      // The front door is listed as the architect it is now.
      expect(show.stdout, printed(show)).toContain(`${TO_FRONT_DOOR}:main  live`);
      expect(printed(show)).toContain('devvm does not say what this Tower may read there: its Codev is probably older than remote reads.');
    }, 120_000);

    it('the CLI newer than its running Tower: the new routes are missing, and each command says to restart Tower', async () => {
      // A Tower from before this spec: healthy, and its catch-all 404 for a route it does not have.
      const older = http.createServer((req, res) => {
        req.resume();
        if (req.url === '/health') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ status: 'healthy' }));
          return;
        }
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('Not found');
      });
      const [port] = await freeLoopbackPorts(1);
      await new Promise<void>((resolve) => older.listen(port, '127.0.0.1', resolve));
      // The CLI runner needs only a port, a database path and a running process to target.
      const olderTower = { label: 'older', handle: {}, port, dbPath: a.dbPath } as unknown as HarnessTower;
      try {
        for (const args of [['machine', 'agents'], ['machine', 'decisions', '--tower', 'devvm'], ['machine', '--workspace', 'codev']]) {
          const run = await afx(olderTower, onMbp(), ...args);
          expect(run.exitCode, args.join(' ')).toBe(1);
          expect(run.stderr.join('\n'), args.join(' ')).toContain('this Tower is older: its Codev has no /api/peer/read. Update it, then restart Tower');
        }
        for (const args of [['peer', 'coordinator'], ['peer', 'coordinator', 'allow', HUMAN]]) {
          const run = await afx(olderTower, { cwd: wsA }, ...args);
          expect(run.exitCode, args.join(' ')).toBe(1);
          const said = run.stderr.join('\n');
          expect(said, args.join(' ')).toContain('The running Tower is older than this CLI');
          expect(said, args.join(' ')).toContain('afx tower stop && afx tower start');
        }
      } finally {
        await new Promise<void>((resolve) => older.close(() => resolve()));
      }
    }, 60_000);
  });
});
