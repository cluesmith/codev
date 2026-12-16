/**
 * The coordinator question at `afx tower connect`, end to end (Spec 2125 sections 4 and 5, plan
 * phase 4).
 *
 * Two built Towers on the stand-in relay over loopback, the stand-in's designation on: Tower a
 * (`mbp`) holds the account's coordinator role, Tower b (`devvm`) is the one that connects. Connect
 * runs in this process through the harness's CLI runner: it redeems a real registration token at
 * the stand-in (`POST /api/towers/register/redeem`), writes `cloud-config.json` into b's own
 * agent-farm directory, signals b, reads the real listing with the new key, and answers through
 * b's `/api/peer/coordinator`. Only the device sign-in is replaced, as an external service, and
 * the re-registration prompt is answered yes.
 *
 * - b starts on a database a 4.0.0 install made (the upgrade case), and shows the reminder on all
 *   five surfaces once its tunnel is up;
 * - off a terminal with no option: connected, nothing granted or recorded, exit 1, and exactly two
 *   listing calls (one in the CLI process, one by Tower after `auth_ok`);
 * - at a terminal, Enter is a no, recorded; `--reauth` keeps the registration, so it is not asked
 *   again; `--allow-coordinator` with the human's flag allows, and coordinator messages are accepted;
 * - re-registration with a new Tower id asks again, and an answer naming the old registration is
 *   refused;
 * - Tower not running: nothing asked or recorded; the reminder appears once Tower runs, and
 *   `afx peer coordinator allow` by a person lets coordinator messages in.
 *
 * Every connect goes to the stand-in at `http://127.0.0.1:<port>`, unchanged (a loopback URL is not
 * rewritten to https).
 *
 * On demand, after `pnpm build`, never in porch's tests check:
 *
 *   pnpm exec vitest run --config vitest.e2e.config.ts \
 *     src/agent-farm/__tests__/peer-connect.e2e.test.ts
 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { cliTarget, makeWorkspace, runCli, startTwoTowers, writeInertAgent, type CliRun, type HarnessTower, type TwoTowers } from './helpers/two-towers.js';
import { messagePayload } from './helpers/stand-in-relay.js';
import { waitFor } from './helpers/tower-test-utils.js';
import { rewriteAsRelease } from './helpers/release-global-db.js';
import type { ConsentIO } from '../commands/coordinator-consent.js';

/** The registration token the mocked device sign-in hands back next. */
const signIn = vi.hoisted(() => ({ token: '' }));

// The CLI's Tower client and its `cloud-config.json` both follow the runner's target Tower: its
// port, and the agent-farm directory its database is in (b's own, which b reads its config from).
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
const { checkCoordinatorReminder } = await import('../../commands/doctor.js');
const { getTowerClient } = await import('../lib/tower-client.js');

const HUMAN = '--a-human-explicitly-approved-this';
const REMINDER = [
  "The account's coordinator (mbp) may not message or read this Tower.",
  "A person allows it on the Attention tab of this Tower's page, or with: afx peer coordinator allow",
];
const MAY_ALL = "The account's coordinator (now mbp) may message every architect here and read this Tower.";

interface Registration {
  towerId: string;
  apiKey: string;
  serverUrl: string;
}

/** A terminal with `typed` waiting at it; `read()` says whether anything read it. */
function terminal(typed: string): ConsentIO & { unread: () => boolean } {
  const input = new PassThrough();
  const output = new PassThrough();
  output.resume();
  input.write(typed);
  return { input, output, isInteractive: () => true, unread: () => input.readableLength > 0 };
}

describe("Spec 2125 phase 4: the coordinator question at afx tower connect", () => {
  let towers: TwoTowers;
  let a: HarnessTower;
  let b: HarnessTower;
  let ws: string;

  /** b's registration as its `cloud-config.json` holds it now. */
  const registration = (): Registration => {
    const config = JSON.parse(readFileSync(join(b.agentFarmDir, 'cloud-config.json'), 'utf8')) as Record<string, string>;
    return { towerId: config.tower_id, apiKey: config.api_key, serverUrl: config.server_url };
  };

  const afx = async (...args: string[]): Promise<CliRun> => {
    const run = await runCli(b, { cwd: ws }, () => runAgentFarm(args));
    if (run.exitCode !== null && run.stderr.at(-1) === `[error] exit ${run.exitCode}`) run.stderr.pop();
    return run;
  };
  const printed = (run: CliRun) => [...run.stdout, ...run.stderr].join('\n');

  /** A token for b: a reauth keeps its Tower id, otherwise a new Tower on the account. */
  const issue = (reauth: boolean) => {
    signIn.token = towers.relay.issueRegistrationToken(towers.owner, reauth ? registration().towerId : null);
  };

  /** `afx tower connect` through the CLI, off a terminal (as this process is). */
  const connect = (...flags: string[]) => afx('tower', 'connect', '--headless', '--service', towers.relay.url, ...flags);

  /** `towerRegister` with `io` standing in for the terminal. */
  const connectAt = (io: ConsentIO, reauth: boolean) =>
    runCli(b, { cwd: ws }, () =>
      towerRegister({ headless: true, serviceUrl: towers.relay.url, reauth, ...(reauth ? {} : { name: 'devvm' }) }, { io }),
    );

  /** Until b's tunnel is up as `towerId` (b's harness record names its first id only). */
  const waitForTunnelAs = async (towerId: string) => {
    const up = await waitFor(
      async () => (await b.tunnelStatus().catch(() => ({ state: 'down' }))).state === 'connected' && towers.relay.session(towerId) !== null,
      30_000,
      100,
    );
    expect(up, `b's tunnel as ${towerId}`).toBe(true);
  };

  const status = async () => (await b.json<{ coordinatorReminder: string | null }>('GET', '/api/peer/status')).body;
  const coordinator = async () =>
    (await b.json<{ registration: { towerId: string } | null; answer: { answer: string } | null; bundleWhole: boolean; reminder: string | null }>(
      'GET',
      '/api/peer/coordinator',
    )).body;
  const roleGrants = () =>
    b.readDb((db) =>
      db.prepare(`SELECT capability, scope, mode, registration FROM peer_grants WHERE subject = 'coordinator' ORDER BY capability`).all(),
    ) as Array<{ capability: string; scope: string; mode: string; registration: string }>;

  const listingCallsSince = (seq: number, towerId: string) =>
    towers.relay.calls.filter((c) => c.seq > seq && c.route === 'listing' && c.towerId === towerId).length;
  const lastSeq = () => towers.relay.calls.at(-1)?.seq ?? 0;

  /** A message from mbp to `codev`'s front door on b, as the stand-in states it now. */
  const forwardFromCoordinator = async (toTowerId: string) => {
    const payload = messagePayload({
      sentAt: Date.now(),
      to: { workspace: 'codev', kind: 'architect' },
      from: { workspace: 'codev', kind: 'architect', name: 'main' },
      body: 'the nightly run is green',
    });
    const result = await towers.relay.forward(toTowerId, { payload, fromTowerId: a.towerId });
    return result.json as { outcome: string; reason?: string };
  };

  beforeAll(async () => {
    // The question is read only at a terminal: this process must not be one, or a connect below would wait on it.
    expect(process.stdin.isTTY === true && process.stdout.isTTY === true).toBe(false);
    towers = await startTwoTowers({ relay: { designation: true }, coordinator: 'a' });
    ({ a, b } = towers);
    ws = makeWorkspace(join(towers.root, 'b', 'codev'), writeInertAgent(towers.root));
    await b.activate(ws);

    // The upgrade case: b's state as a 4.0.0 install holds it, then today's Tower starts on it.
    await b.stop();
    rewriteAsRelease(b.dbPath, '4.0.0', { tables: { site_manager: 'machine_manager' } });
    await b.start();
    await b.waitForTunnel();
    await b.activate(ws);
  }, 180_000);

  afterAll(async () => {
    await towers?.stop();
  }, 120_000);

  it('an upgraded Tower shows the reminder on all five surfaces once its tunnel is up', async () => {
    // Tower lists its peers after auth_ok: that is how an upgraded Tower learns of the role.
    expect(await waitFor(async () => (await status()).coordinatorReminder !== null, 20_000, 100)).toBe(true);
    expect((await status()).coordinatorReminder).toBe(REMINDER.join('\n'));

    // Each surface prints the reminder's two lines; the CLI's warn() marks each one.
    const reminds = (text: string) => REMINDER.every((line) => text.includes(line));
    expect(reminds(printed(await afx('tower', 'status')))).toBe(true);
    const list = printed(await afx('peer', 'list'));
    expect(list).toContain("  * the account's coordinator: may not message or read this Tower");
    expect(list).toContain(REMINDER[0]);
    expect(reminds(printed(await afx('peer', 'coordinator')))).toBe(true);

    // codev doctor's line, from this Tower.
    const doctor = await runCli(b, { cwd: ws }, () => checkCoordinatorReminder(getTowerClient()));
    expect(doctor.result).toEqual({ kind: 'reminder', lines: REMINDER });

    // The Peers panel's route.
    const panel = (await b.json<{ coordinatorReminder: string; towers: Array<{ name: string; coordinator: boolean }> }>('GET', '/api/peer/panel')).body;
    expect(panel.coordinatorReminder).toBe(REMINDER.join('\n'));
    expect(panel.towers.find((t) => t.name === 'mbp')?.coordinator).toBe(true);
  }, 120_000);

  it('off a terminal with no option: connected, nothing granted or recorded, exit 1, and two listing calls', async () => {
    const before = registration();
    const mark = lastSeq();
    issue(true);
    const run = await connect('--reauth');
    expect(run.exitCode, printed(run)).toBe(1);
    expect(printed(run)).toContain("Tower 'devvm' is connected.");
    expect(printed(run)).toContain('Your account has a coordinator (mbp), and this was not run at a terminal');
    // The loopback URL is kept as given, and --reauth keeps the Tower id with a new key.
    expect(registration()).toMatchObject({ towerId: before.towerId, serverUrl: towers.relay.url });
    expect(registration().apiKey).not.toBe(before.apiKey);

    expect(roleGrants()).toEqual([]);
    expect((await coordinator()).answer).toBeNull();
    expect((await status()).coordinatorReminder).toBe(REMINDER.join('\n'));

    // One listing call from the CLI with the new key, one by Tower after its new auth_ok.
    await waitForTunnelAs(before.towerId);
    expect(await waitFor(async () => listingCallsSince(mark, before.towerId) >= 2, 15_000, 100)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(listingCallsSince(mark, before.towerId)).toBe(2);
  }, 120_000);

  it('at a terminal, Enter is a no: recorded, nothing granted, and the reminder gone', async () => {
    issue(true);
    const io = terminal('\n');
    const run = await connectAt(io, true);
    expect(run.result, printed(run)).toBe(0);
    expect(printed(run)).toContain("Your Codev Cloud account has a coordinator: the Tower 'mbp'.");
    expect(printed(run)).toContain("Nothing is granted to the account's coordinator, and your no is recorded.");
    expect((await coordinator()).answer).toMatchObject({ answer: 'deny' });
    expect(roleGrants()).toEqual([]);
    expect((await status()).coordinatorReminder).toBeNull();
    await waitForTunnelAs(registration().towerId);
  }, 120_000);

  it('--reauth keeps the registration: the no stands, and nothing is asked', async () => {
    issue(true);
    const run = await connect('--reauth');
    expect(run.exitCode, printed(run)).toBe(0);
    expect(printed(run)).toContain("A person said no to the account's coordinator (mbp) on");
    expect(printed(run)).toContain(', at this machine, with the command. A person allows it with: afx peer coordinator allow');
    expect(printed(run)).not.toContain('Allow? [y/N]');
    expect((await coordinator()).answer).toMatchObject({ answer: 'deny' });
    await waitForTunnelAs(registration().towerId);
  }, 120_000);

  it("--allow-coordinator with the human's flag allows, and the coordinator's messages are accepted", async () => {
    issue(true);
    const run = await connect('--reauth', '--allow-coordinator', HUMAN);
    expect(run.exitCode, printed(run)).toBe(0);
    expect(printed(run)).toContain(`Remote messaging is on. ${MAY_ALL}`);
    const { towerId } = registration();
    const scope = `${towers.relay.url} ${towerId}`;
    expect(roleGrants()).toEqual([
      { capability: 'mail', scope: 'every-architect', mode: 'deliver', registration: scope },
      // A read grant has no scope or mode: stored as '' (the store reads it back as null).
      { capability: 'read', scope: '', mode: '', registration: scope },
      { capability: 'read-decisions', scope: '', mode: '', registration: scope },
    ]);
    expect((await coordinator()).answer).toMatchObject({ answer: 'allow' });

    await waitForTunnelAs(towerId);
    // The inert architect has no agent profile: accepted, and held for one.
    expect(await forwardFromCoordinator(towerId)).toEqual({ v: 1, outcome: 'held', reason: 'no-profile' });
  }, 120_000);

  it('re-registration with a new Tower id asks again; y allows under it; an answer naming the old one is refused', async () => {
    const old = registration();
    issue(false);
    const io = terminal('y\n');
    const run = await connectAt(io, false);
    expect(run.result, printed(run)).toBe(0);
    const now = registration();
    expect(now.towerId).not.toBe(old.towerId);
    expect(printed(run)).toContain("Your Codev Cloud account has a coordinator: the Tower 'mbp'.");
    expect(printed(run)).toContain(`Remote messaging is on. ${MAY_ALL}`);
    expect(new Set(roleGrants().map((g) => g.registration))).toEqual(new Set([`${towers.relay.url} ${now.towerId}`]));
    expect(roleGrants()).toHaveLength(3);

    const stale = await b.json<{ error: string }>('POST', '/api/peer/coordinator', {
      answer: 'deny',
      registration: { serverUrl: old.serverUrl, towerId: old.towerId },
      humanApproved: true,
    });
    expect(stale).toMatchObject({ status: 409, body: { error: 'REGISTRATION_CHANGED' } });
    expect(roleGrants()).toHaveLength(3);
    expect((await coordinator()).answer).toMatchObject({ answer: 'allow' });
    await waitForTunnelAs(now.towerId);
  }, 120_000);

  it('Tower not running: nothing asked or recorded; the reminder appears once it runs; afx peer coordinator allow lets messages in', async () => {
    await b.stop();
    issue(false);
    const io = terminal('y\n');
    // b is stopped, so the runner cannot target it: the CLI is pointed at its port and directory by hand.
    cliTarget.port = b.port;
    cliTarget.dbPath = b.dbPath;
    const said: string[] = [];
    const out = {
      success: (m: string) => void said.push(`[ok] ${m}`),
      info: (m: string) => void said.push(`[info] ${m}`),
      warn: (m: string) => void said.push(`[warn] ${m}`),
      error: (m: string) => void said.push(`[error] ${m}`),
      line: (m: string) => void said.push(m),
    };
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const exit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);
    let code: number;
    try {
      code = await towerRegister({ headless: true, serviceUrl: towers.relay.url, name: 'devvm' }, { io, out });
    } finally {
      log.mockRestore();
      exit.mockRestore();
    }
    expect(code, said.join('\n')).toBe(0);
    expect(said).toEqual([
      '[warn] Tower is not running here, so the coordinator question was not asked. Once Tower is running, a person allows it with: afx peer coordinator allow',
    ]);
    expect(io.unread()).toBe(true);

    await b.start();
    const { towerId } = registration();
    await waitForTunnelAs(towerId);
    await b.activate(ws);
    expect(await waitFor(async () => (await status()).coordinatorReminder !== null, 20_000, 100)).toBe(true);
    expect((await coordinator()).answer).toBeNull();
    // The bundle from the earlier registration matches nothing under this one.
    const shown = printed(await afx('peer', 'coordinator'));
    expect(REMINDER.every((line) => shown.includes(line))).toBe(true);

    const allowed = await afx('peer', 'coordinator', 'allow', HUMAN);
    expect(allowed.exitCode, printed(allowed)).toBeNull();
    expect(printed(allowed)).toContain(MAY_ALL);
    expect((await status()).coordinatorReminder).toBeNull();
    expect(await forwardFromCoordinator(towerId)).toEqual({ v: 1, outcome: 'held', reason: 'no-profile' });
  }, 180_000);
});
