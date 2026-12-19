/**
 * `afx tower connect` is the account's coordinator's yes, end to end (Spec 2402 "Connecting").
 *
 * Two built Towers on the stand-in relay over loopback, the stand-in's designation on: Tower a
 * (`mbp`) holds the account's coordinator role, Tower b (`devvm`) is the one that connects. Connect
 * runs in this process through the harness's CLI runner, which is not a terminal: it redeems a real
 * registration token at the stand-in (`POST /api/towers/register/redeem`), writes
 * `cloud-config.json` into b's own agent-farm directory, signals b, reads the real listing with the
 * new key, and asks b what the rule gives under the registration just written. Only the device
 * sign-in is replaced, as an external service, and the re-registration prompt is answered yes.
 *
 * - b starts on a database a 4.0.0 install made (the upgrade case): once its tunnel is up, every
 *   surface shows the sentence, and none the reminder;
 * - off a terminal, with no option: connected, exit 0, the one line, nothing granted or recorded,
 *   and exactly two listing calls (one in the CLI process, one by Tower after `auth_ok`);
 * - `--allow-coordinator` is an unknown option, refused before anything is done;
 * - `--deny-coordinator` records the no under the registration just written, and `--reauth` keeps
 *   it and says so;
 * - re-registration with a new Tower id starts from the default again, and an answer naming the
 *   old registration is refused;
 * - Tower not running: `--deny-coordinator` is refused before sign-in; a plain connect says Tower
 *   cannot say yet and exits 0, and once Tower runs the default applies with nothing done.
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
import type { PeerCoordinatorResponse, PeerPanelResponse, PeerStatusResponse } from '@cluesmith/codev-types';
import { cliTarget, makeWorkspace, runCli, startTwoTowers, writeInertAgent, type CliRun, type HarnessTower, type TwoTowers } from './helpers/two-towers.js';
import { messagePayload } from './helpers/stand-in-relay.js';
import { waitFor } from './helpers/tower-test-utils.js';
import { rewriteAsRelease } from './helpers/release-global-db.js';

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

const BUNDLE_MAY = 'may message every architect and the Machine Manager here and read this Tower';
const TURN_OFF = 'To turn it off for this machine: afx peer coordinator deny';
const UNDO = 'A person at this machine turns it back on with: afx peer coordinator allow';
/** Connect's line on a connect with the default: the connect is the why. */
const CONNECT_LINE = `The account's coordinator (mbp) ${BUNDLE_MAY}. ${TURN_OFF}`;
/** Every display's sentence after the upgrade. */
const SENTENCE = `The account's coordinator (now mbp) ${BUNDLE_MAY}: by connecting to Codev Cloud. ${TURN_OFF}`;
const DENIED_AT_CONNECT = new RegExp(
  `The account's coordinator \\(mbp\\) may not message or read this Tower: turned off at this machine on \\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2} UTC\\. ${UNDO}`,
);
/** What the reminder of Spec 2125 said, on any surface. */
const REMINDER_WORDS = /allows it with|was not asked|was not run at a terminal|said no to the account's coordinator/;

interface Registration {
  towerId: string;
  apiKey: string;
  serverUrl: string;
}

describe("Spec 2402: afx tower connect is the account's coordinator's yes", () => {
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

  /** Until b's tunnel is up as `towerId` (b's harness record names its first id only). */
  const waitForTunnelAs = async (towerId: string) => {
    const up = await waitFor(
      async () => (await b.tunnelStatus().catch(() => ({ state: 'down' }))).state === 'connected' && towers.relay.session(towerId) !== null,
      30_000,
      100,
    );
    expect(up, `b's tunnel as ${towerId}`).toBe(true);
  };

  const coordinator = async () => (await b.json<PeerCoordinatorResponse>('GET', '/api/peer/coordinator')).body;
  const roleGrants = () =>
    b.readDb((db) => db.prepare(`SELECT capability FROM peer_grants WHERE subject = 'coordinator' ORDER BY capability`).all()) as Array<{
      capability: string;
    }>;
  const answer = () =>
    b.readDb((db) => db.prepare('SELECT coordinator_answer AS answer, coordinator_answer_scope AS scope FROM peer_settings WHERE id = 1').get()) as
      | { answer: string | null; scope: string | null }
      | undefined;
  const redeemCalls = () => towers.relay.calls.filter((c) => c.route === 'redeem').length;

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
    // Nothing here may be a terminal, or a connect below could wait at one.
    expect(process.stdin.isTTY === true && process.stdout.isTTY === true).toBe(false);
    towers = await startTwoTowers({ relay: { designation: true }, coordinator: 'a' });
    ({ a, b } = towers);
    ws = makeWorkspace(join(towers.root, 'b', 'codev'), writeInertAgent(towers.root));
    await b.activate(ws);

    // The upgrade case: b's state as a 4.0.0 install holds it (connected, the switch never
    // touched, nothing granted), then today's Tower starts on it.
    await b.stop();
    rewriteAsRelease(b.dbPath, '4.0.0', { tables: { site_manager: 'machine_manager' } });
    await b.start();
    await b.waitForTunnel();
    await b.activate(ws);
  }, 180_000);

  afterAll(async () => {
    await towers?.stop();
  }, 120_000);

  it('an upgraded Tower shows the sentence on every surface once its tunnel is up, and the reminder on none', async () => {
    // Tower lists its peers after auth_ok: that is how an upgraded Tower names the coordinator.
    const named = async () => {
      const state = (await b.json<PeerStatusResponse>('GET', '/api/peer/status')).body.coordinator.coordinator;
      return state.state === 'named' && state.name === 'mbp';
    };
    expect(await waitFor(named, 20_000, 100)).toBe(true);
    expect((await coordinator()).sentence).toBe(SENTENCE);

    const status = printed(await afx('tower', 'status'));
    expect(status).toContain(SENTENCE);
    const list = printed(await afx('peer', 'list'));
    expect(list).toContain(`  * the account's coordinator: ${BUNDLE_MAY}: by connecting to Codev Cloud`);
    const shown = printed(await afx('peer', 'coordinator'));
    expect(shown).toContain(SENTENCE);
    const grants = printed(await afx('peer', 'grants'));
    expect(grants).toContain(SENTENCE);
    const log = printed(await afx('peer', 'log'));
    expect(log).toContain(SENTENCE);
    for (const [surface, text] of Object.entries({ status, list, shown, grants, log })) {
      expect(text, surface).not.toMatch(REMINDER_WORDS);
    }

    // The Peers panel's route: the sentence, and no reminder field.
    const panel = (await b.json<PeerPanelResponse & { coordinatorReminder?: unknown }>('GET', '/api/peer/panel')).body;
    expect(panel.coordinator.sentence).toBe(SENTENCE);
    expect('coordinatorReminder' in panel).toBe(false);
    expect(panel.towers.find((t) => t.name === 'mbp')?.coordinator).toBe(true);
    // Nothing written by the upgrade.
    expect(roleGrants()).toEqual([]);
    expect(answer()?.answer ?? null).toBeNull();
  }, 120_000);

  it('off a terminal, with no option: connected, exit 0, the one line, nothing granted or recorded, and two listing calls', async () => {
    const before = registration();
    const mark = lastSeq();
    issue(true);
    const run = await connect('--reauth');
    expect(run.exitCode, printed(run)).toBe(0);
    expect(printed(run)).toContain("[ok] Tower 'devvm' registered successfully.");
    expect(printed(run)).toContain(CONNECT_LINE);
    expect(printed(run)).not.toMatch(REMINDER_WORDS);
    // The loopback URL is kept as given, and --reauth keeps the Tower id with a new key.
    expect(registration()).toMatchObject({ towerId: before.towerId, serverUrl: towers.relay.url });
    expect(registration().apiKey).not.toBe(before.apiKey);

    expect(roleGrants()).toEqual([]);
    expect(answer()?.answer ?? null).toBeNull();
    expect((await coordinator()).access).toEqual({ why: 'connecting', since: null });

    // One listing call from the CLI with the new key, one by Tower after its new auth_ok.
    await waitForTunnelAs(before.towerId);
    expect(await waitFor(async () => listingCallsSince(mark, before.towerId) >= 2, 15_000, 100)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(listingCallsSince(mark, before.towerId)).toBe(2);

    // The inert architect has no agent profile: accepted, and held for one.
    expect(await forwardFromCoordinator(before.towerId)).toEqual({ v: 1, outcome: 'held', reason: 'no-profile' });
  }, 120_000);

  it('--allow-coordinator is an unknown option, refused before anything is done', async () => {
    const before = registration();
    const redeemed = redeemCalls();
    const errors: string[] = [];
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      errors.push(String(chunk));
      return true;
    });
    let run: CliRun;
    try {
      run = await connect('--reauth', '--allow-coordinator');
    } finally {
      stderr.mockRestore();
    }
    expect(run.exitCode).toBe(1);
    expect(errors.join('')).toContain("unknown option '--allow-coordinator'");
    expect(redeemCalls()).toBe(redeemed);
    expect(registration()).toEqual(before);
  }, 60_000);

  it('--deny-coordinator records the no under the registration just written; --reauth keeps it and says so', async () => {
    issue(true);
    const denied = await connect('--reauth', '--deny-coordinator');
    expect(denied.exitCode, printed(denied)).toBe(0);
    expect(printed(denied)).toMatch(DENIED_AT_CONNECT);
    const { towerId, serverUrl } = registration();
    expect(answer()).toEqual({ answer: 'deny', scope: `${serverUrl} ${towerId}` });
    expect((await coordinator()).access.why).toBe('denied');
    await waitForTunnelAs(towerId);
    expect(await forwardFromCoordinator(towerId)).toEqual({ v: 1, outcome: 'refused', reason: 'no-grant' });

    issue(true);
    const reauth = await connect('--reauth');
    expect(reauth.exitCode, printed(reauth)).toBe(0);
    expect(printed(reauth)).toMatch(DENIED_AT_CONNECT);
    expect(answer()?.answer).toBe('deny');
    await waitForTunnelAs(towerId);
    expect(await forwardFromCoordinator(towerId)).toEqual({ v: 1, outcome: 'refused', reason: 'no-grant' });
  }, 120_000);

  it('re-registration with a new Tower id starts from the default again; an answer naming the old registration is refused', async () => {
    const old = registration();
    issue(false);
    const run = await connect('--name', 'devvm');
    expect(run.exitCode, printed(run)).toBe(0);
    const now = registration();
    expect(now.towerId).not.toBe(old.towerId);
    expect(printed(run)).toContain(CONNECT_LINE);
    expect((await coordinator()).access).toEqual({ why: 'connecting', since: null });
    expect(roleGrants()).toEqual([]);

    const stale = await b.json<{ error: string }>('POST', '/api/peer/coordinator', {
      answer: 'deny',
      registration: { serverUrl: old.serverUrl, towerId: old.towerId },
    });
    expect(stale).toMatchObject({ status: 409, body: { error: 'REGISTRATION_CHANGED' } });
    expect((await coordinator()).access.why).toBe('connecting');
    await waitForTunnelAs(now.towerId);
    expect(await forwardFromCoordinator(now.towerId)).toEqual({ v: 1, outcome: 'held', reason: 'no-profile' });
  }, 120_000);

  it('Tower not running: --deny-coordinator is refused before sign-in; a plain connect says Tower cannot say yet and exits 0; once Tower runs, the default applies', async () => {
    await b.stop();
    const before = registration();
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
    const printedLines: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((...args) => void printedLines.push(args.map(String).join(' ')));
    const errorLog = vi.spyOn(console, 'error').mockImplementation((...args) => void printedLines.push(args.map(String).join(' ')));
    const exit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);
    const redeemed = redeemCalls();
    let code: number;
    try {
      issue(false);
      await expect(towerRegister({ headless: true, serviceUrl: towers.relay.url, name: 'devvm', denyCoordinator: true }, { out })).rejects.toThrow('exit 1');
      expect(printedLines.join('\n')).toContain(
        'Tower is not running here, so the no could not be recorded. Start Tower, then connect again with --deny-coordinator.',
      );
      expect(redeemCalls()).toBe(redeemed);
      expect(registration()).toEqual(before);

      code = await towerRegister({ headless: true, serviceUrl: towers.relay.url, name: 'devvm' }, { out });
    } finally {
      log.mockRestore();
      errorLog.mockRestore();
      exit.mockRestore();
    }
    expect(code, said.join('\n')).toBe(0);
    expect(said).toEqual([
      "[info] Tower here cannot say yet what the account's coordinator may do here (it is not running). Once it can, see: afx peer coordinator. " +
        TURN_OFF,
    ]);

    await b.start();
    const { towerId } = registration();
    expect(towerId).not.toBe(before.towerId);
    await waitForTunnelAs(towerId);
    await b.activate(ws);
    expect((await coordinator()).access).toEqual({ why: 'connecting', since: null });
    expect(roleGrants()).toEqual([]);
    expect(await forwardFromCoordinator(towerId)).toEqual({ v: 1, outcome: 'held', reason: 'no-profile' });
  }, 180_000);
});
