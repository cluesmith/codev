/**
 * Issue #2105 (plan phase 5): mail to and from a Machine Manager on another Tower, end to end, on
 * two built test Towers on the stand-in relay (`helpers/two-towers.ts`): `mbp` (a) and `devvm` (b)
 * each run the stub Machine Manager, under a command named `claude`, so the render gate reads its
 * screen with claude's profile (as `spec-2041-send-manager.e2e.test.ts` does). The stand-in states
 * the account's coordinator in its statements (`designation`); it names none until the coordinator
 * cases at the end, so until then mail from mbp is admitted by b's Tower grants alone.
 *
 * Every send is the real `afx send` path: the CLI's own `send` command run in this process as the
 * agent in question, against one Tower's port and database (the harness's runner; the built `afx`
 * always connects to 4100, the live Tower, and is never run here), then that Tower's route, its
 * sender and outbox, the stand-in's relay, the other Tower's receiver, its mailbox and gate.
 * Grants, revokes, `afx peer show`, `afx inbox` and `afx peer coordinator` are the CLI's own
 * commands too, run as a person on the Tower in question.
 *
 * The spec's scenarios, in the order they run (state carries from one to the next):
 *
 * - 4: only `--all` granted to mbp: refused `no-grant`, and discovery says `no-grant`;
 * - 5: a builder on mbp: refused `builder-rule`, with no row and no relay call;
 * - 6: devvm answering as an older Tower (the stand-in's `rewrite-answer` fault, "one a receiver
 *   of another version would give", over a real refusal, so nothing is delivered): a message to
 *   its Machine Manager answered `not-addressable`, and one from mbp's Machine Manager answered
 *   `malformed` after it was held, both end `peer-too-old`, by the peer, naming devvm; the late
 *   one's notice lands in mbp's Machine Manager's own mailbox; a discovery answer without
 *   `manager` gives `afx peer show --json` `peer-too-old`;
 * - 1 and 15: with `manager` granted, delivered with the REMOTE frame and the reply line, and
 *   discovery lists `afx://devvm/manager`;
 * - 8: devvm's Machine Manager replies with the line it was given, and mbp's architect receives
 *   it from `afx://devvm/manager`;
 * - 9: devvm's Machine Manager writes to an architect and to the Machine Manager on mbp under
 *   mbp's grants, and never to a builder there;
 * - 18: a send with no agent identity is delivered, its footer saying there is no reply address;
 * - 2 and 17: stopped, then not ready: held with the gate's reason and the Machine Manager's note,
 *   never read as too old, and delivered once it is running at its ready prompt;
 * - 3: under a `--hold` grant: held for release, and `afx inbox release` delivers it;
 * - 12: `afx peer revoke mbp manager` removes that grant alone, and held mail goes to held for
 *   release;
 * - 16 and 17: off on devvm: `no-such-agent` with the local wording, never too old; discovery says
 *   `no-such-agent`;
 * - 11: the coordinator at the default: delivered, nothing written;
 * - 10: the coordinator with an earlier yes: the three-grant bundle a build before this one stored,
 *   and the database stepped back to v36, migrated at start: one `manager` twin, delivered with no
 *   prompt, and the sentence with the yes's date;
 * - 12: `afx peer revoke --coordinator manager` removes the role's alone;
 * - teardown leaves nothing running.
 *
 * On demand, after `pnpm build`, never in porch's tests check, while the 1-minute load is low:
 *
 *   pnpm exec vitest run --config vitest.e2e.config.ts \
 *     src/agent-farm/__tests__/spec-2105-remote-manager.e2e.test.ts
 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { MachineManagerState, PeerShowJson } from '@cluesmith/codev-types';
import {
  drawCleanClaude,
  makeWorkspace,
  runCli,
  startTwoTowers,
  writeInertAgent,
  type CliAgent,
  type CliRun,
  type HarnessTower,
  type TwoTowers,
} from './helpers/two-towers.js';
import { claudeNamedStub } from './helpers/machine-manager-test-tower.js';
import { encodeWorkspacePath, waitFor } from './helpers/tower-test-utils.js';
import { coordinatorTimeText } from '../peer/coordinator-words.js';
import { peerTooOldMessage } from '../peer/sender.js';

vi.mock('../lib/tower-client.js', async (importOriginal) =>
  (await import('./helpers/two-towers.js')).towerClientModuleFor(await importOriginal()),
);
vi.mock('../db/index.js', async (importOriginal) =>
  (await import('./helpers/two-towers.js')).dbModuleFor(await importOriginal()),
);

const { send } = await import('../commands/send.js');
const { runAgentFarm } = await import('../cli.js');

const HUMAN = '--a-human-explicitly-approved-this';
/** The grace devvm gives a launch to reach its ready prompt. */
const GRACE_MS = 4_000;
const BUILDER = 'builder-spir-77';
const TO_B_MANAGER = 'afx://devvm/manager';
const TIME = String.raw`\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z`;
const FOOTER = '###############################';
const TOO_OLD = peerTooOldMessage('devvm');

interface MailRow {
  id: string;
  workspace_path: string | null;
  to_agent: string;
  from_agent: string | null;
  status: string;
  reason: string | null;
  release_hold: number;
  body: string;
  formatted_message: string;
  remote_tower_id: string | null;
  remote_message_id: string | null;
  remote_sender: string | null;
}

interface OutboxRow {
  message_id: string;
  to_address: string;
  from_address: string | null;
  state: string;
  last_outcome: string | null;
  last_reason: string | null;
}

interface RoleGrant {
  capability: string;
  scope: string;
  mode: string;
  registration: string;
  created_at: number;
  updated_at: number;
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

describe.skipIf(process.platform === 'win32')('Issue #2105 phase 5: the Machine Manager between Towers, end to end', () => {
  let towers: TwoTowers;
  let a: HarnessTower;
  let b: HarnessTower;
  let binDir = '';
  let wsA = '';
  let liveA = '';
  let wsB = '';
  const home: Record<'a' | 'b', string> = { a: '', b: '' };
  let liveArchitect: CliAgent;
  let builder: CliAgent;
  const manager = (tower: 'a' | 'b'): CliAgent => ({ cwd: home[tower], machineManager: true });
  /** A person at a shell in no workspace on that Tower. */
  let person: CliAgent;

  const printed = (run: CliRun): string => [...run.stdout, ...run.stderr].join('\n');
  const towerOf = (label: 'a' | 'b'): HarnessTower => (label === 'a' ? a : b);

  async function until(check: () => boolean | Promise<boolean>, what: string, timeoutMs = 20_000): Promise<void> {
    const ok = await waitFor(async () => check(), timeoutMs, 100);
    if (!ok) {
      throw new Error(
        `timed out after ${timeoutMs} ms waiting for ${what}\n--- Tower a (end) ---\n${a.output.join('').slice(-2_000)}\n--- Tower b (end) ---\n${b.output.join('').slice(-2_000)}`,
      );
    }
  }

  // --- Each Tower's database ------------------------------------------------

  const mailOn = (tower: HarnessTower): MailRow[] =>
    tower.readDb((db) => db.prepare('SELECT * FROM mailbox ORDER BY rowid').all() as MailRow[]);
  /** The Machine Manager's own mail on that Tower: machine scope, agent `manager`. */
  const managerMail = (tower: HarnessTower): MailRow[] =>
    mailOn(tower).filter((row) => row.workspace_path === null && row.to_agent === 'manager');
  const withBody = (rows: MailRow[], body: string): MailRow => {
    const found = rows.filter((row) => row.body === body);
    expect(found, `one row with body ${JSON.stringify(body)}: ${JSON.stringify(found)}`).toHaveLength(1);
    return found[0];
  };
  const outboxOn = (tower: HarnessTower): OutboxRow[] =>
    tower.readDb((db) => db.prepare('SELECT * FROM peer_outbox ORDER BY seq').all() as OutboxRow[]);
  const outboxRow = (tower: HarnessTower, id: string): OutboxRow | undefined => outboxOn(tower).find((row) => row.message_id === id);
  const roleGrants = (): RoleGrant[] =>
    b.readDb((db) =>
      db
        .prepare(`SELECT capability, scope, mode, registration, created_at, updated_at FROM peer_grants WHERE subject = 'coordinator' ORDER BY capability, scope`)
        .all() as RoleGrant[],
    );
  const coordinatorAnswer = (): { coordinator_answer: string | null; coordinator_answered_at: number | null } | undefined =>
    b.readDb((db) => db.prepare('SELECT coordinator_answer, coordinator_answered_at FROM peer_settings WHERE id = 1').get() as never);

  // --- The CLI --------------------------------------------------------------

  const sendAs = (tower: 'a' | 'b', agent: CliAgent, to: string, message: string) =>
    runCli(towerOf(tower), agent, () => send({ builder: to, message }));

  /** An `afx` command as a person on that Tower. */
  const afx = async (tower: 'a' | 'b', ...args: string[]): Promise<CliRun> => {
    const run = await runCli(towerOf(tower), person, () => runAgentFarm(args));
    if (run.exitCode !== null && run.stderr.at(-1) === `[error] exit ${run.exitCode}`) run.stderr.pop();
    return run;
  };
  const ok = async (tower: 'a' | 'b', ...args: string[]): Promise<CliRun> => {
    const run = await afx(tower, ...args);
    expect(run.exitCode, `afx ${args.join(' ')}\n${printed(run)}`).toBeNull();
    return run;
  };
  const show = async (): Promise<PeerShowJson> => {
    const run = await ok('a', 'peer', 'show', 'devvm', '--json');
    return JSON.parse(run.stdout.join('')) as PeerShowJson;
  };
  /** The message id a send printed: the outbox row's on the sending Tower. */
  const messageIdOf = (run: CliRun): string => {
    const id = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/.exec(printed(run));
    if (!id) throw new Error(`no message id in: ${printed(run)}`);
    return id[0];
  };
  /** The one outbox row on mbp for `to`, sent last. */
  const lastTo = (tower: HarnessTower, to: string): OutboxRow => {
    const rows = outboxOn(tower).filter((row) => row.to_address === to);
    expect(rows.length, `rows to ${to}`).toBeGreaterThan(0);
    return rows[rows.length - 1];
  };

  // --- The Machine Managers --------------------------------------------------

  const mmState = async (tower: 'a' | 'b'): Promise<MachineManagerState> =>
    (await towerOf(tower).json<MachineManagerState>('GET', '/api/machine-manager')).body;
  async function stateIs(tower: 'a' | 'b', name: MachineManagerState['state'], timeoutMs = 20_000): Promise<MachineManagerState> {
    await until(async () => (await mmState(tower)).state === name, `${tower}'s Machine Manager to be ${name}`, timeoutMs);
    return mmState(tower);
  }
  /** Tell that Tower's running stub to draw a screen, and give the gate time to see it settle. */
  async function draw(tower: 'a' | 'b', screen: 'ready' | 'trust'): Promise<void> {
    fs.writeFileSync(path.join(home[tower], 'stub-command'), `screen:${screen}`);
    await until(() => !fs.existsSync(path.join(home[tower], 'stub-command')), `${tower}'s stub to take its command`, 5_000);
    await new Promise((resolve) => setTimeout(resolve, 700));
  }
  /** The screen each later launch of that Tower's stub draws first. */
  const bootScreen = (tower: 'a' | 'b', screen: 'ready' | 'trust') => fs.writeFileSync(path.join(home[tower], 'stub-screen'), screen);

  /** The terminal of a running workspace's `main` architect, from its dashboard state. */
  const mainArchitectTerminal = async (tower: HarnessTower, workspacePath: string): Promise<string> => {
    const state = await tower.json<{ architects: Array<{ name: string; terminalId?: string }> }>(
      'GET',
      `/workspace/${encodeWorkspacePath(workspacePath)}/api/state`,
    );
    const terminalId = state.body.architects.find((architect) => architect.name === 'main')?.terminalId;
    if (!terminalId) throw new Error(`no main architect terminal in ${workspacePath}: ${JSON.stringify(state.body.architects)}`);
    return terminalId;
  };

  /** What devvm answered for a relayed request, before any fault rewrote it. */
  const answersOf = (requestId: string): Array<Record<string, unknown>> =>
    towers.relay.forwards
      .filter((forward) => forward.statement?.requestId === requestId && forward.answer !== null)
      .map((forward) => JSON.parse(forward.answer!.body.toString('utf8')) as Record<string, unknown>);

  /** Start devvm with its Machine Manager as `env` says, its tunnel up and its workspace running. */
  async function restartB(env: Record<string, string>): Promise<void> {
    await b.stop();
    b.env = env;
    await b.start();
    await b.waitForTunnel();
    await b.activate(wsB);
  }
  const ON_B = { CODEV_TOWER_MACHINE_MANAGER_READY_GRACE_MS: String(GRACE_MS) };

  beforeAll(async () => {
    binDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codev-2105-bin-')));
    const claude = claudeNamedStub(binDir);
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
      machineManager: { a: claude, b: claude },
      env: { b: ON_B },
    });
    ({ a, b } = towers);
    home.a = path.join(a.agentFarmDir, 'site-manager');
    home.b = path.join(b.agentFarmDir, 'site-manager');
    for (const label of ['a', 'b'] as const) {
      bootScreen(label, 'ready');
      await until(() => fs.existsSync(path.join(home[label], 'stub-runs.jsonl')), `${label}'s stub Machine Manager to run`);
      await draw(label, 'ready');
      await stateIs(label, 'running');
    }

    const inert = writeInertAgent(towers.root);
    wsA = makeWorkspace(path.join(towers.root, 'a', 'codev'), inert);
    wsB = makeWorkspace(path.join(towers.root, 'b', 'codev'), inert);
    // An architect that echoes what it is given, named claude, so the gate delivers to it.
    const echoDir = path.join(towers.root, 'claude-echo');
    fs.mkdirSync(echoDir, { recursive: true });
    const claudeEcho = path.join(echoDir, 'claude');
    fs.writeFileSync(claudeEcho, '#!/bin/sh\nstty raw -echo 2>/dev/null; exec cat\n', { mode: 0o755 });
    liveA = makeWorkspace(path.join(towers.root, 'a', 'live'), claudeEcho);
    await a.activate(wsA);
    await a.activate(liveA);
    await b.activate(wsB);
    const worktree = await a.addBuilder(wsA, BUILDER, 'spir-77', 'main');

    for (const tower of [a, b]) {
      const on = await tower.json('PUT', '/api/peer/switch', { state: 'on', humanApproved: true });
      expect(on.status, JSON.stringify(on.body)).toBe(200);
    }

    const elsewhere = path.join(towers.root, 'elsewhere');
    fs.mkdirSync(elsewhere, { recursive: true });
    person = { cwd: elsewhere };
    liveArchitect = { cwd: liveA, architect: 'main' };
    builder = { cwd: worktree };
  }, 240_000);

  afterAll(async () => {
    await towers?.stop();
    if (binDir) fs.rmSync(binDir, { recursive: true, force: true });
  }, 120_000);

  // -------------------------------------------------------------------------
  // Who may send
  // -------------------------------------------------------------------------

  it('scenario 4: with only --all granted, mail to the Machine Manager is refused no-grant, and discovery says so', async () => {
    await ok('b', 'peer', 'grant', 'mbp', '--all', HUMAN);
    const body = 'Under --all only';
    const run = await sendAs('a', liveArchitect, TO_B_MANAGER, body);
    expect(run.exitCode, printed(run)).toBe(1);
    expect(run.stderr).toContain('[error] Refused by devvm: mbp has no grant there for its Machine Manager. On devvm: afx peer grant mbp manager');
    expect(lastTo(a, TO_B_MANAGER)).toMatchObject({ state: 'refused', last_reason: 'no-grant' });
    expect(managerMail(b).filter((row) => row.body === body)).toEqual([]);

    const shown = await show();
    expect(shown.manager).toEqual({ reach: 'no', reason: 'no-grant', by: 'peer' });
    expect(shown.addresses!.map((entry) => entry.address)).not.toContain(TO_B_MANAGER);
    await ok('b', 'peer', 'revoke', 'mbp', '--all');
  }, 60_000);

  it('scenario 5: a builder is refused builder-rule, with no row and no relay call', async () => {
    const outboxBefore = outboxOn(a).length;
    const callsBefore = towers.relay.calls.filter((call) => call.route === 'relay').length;
    const run = await sendAs('a', builder, TO_B_MANAGER, 'From a builder');
    expect(run.exitCode, printed(run)).toBe(1);
    expect(run.stderr).toContain('[error] A builder cannot write to the Machine Manager on devvm. Ask your architect to send it: afx send architect "…"');
    expect(outboxOn(a)).toHaveLength(outboxBefore);
    expect(towers.relay.calls.filter((call) => call.route === 'relay')).toHaveLength(callsBefore);
  }, 60_000);

  // -------------------------------------------------------------------------
  // A receiving Tower too old to carry the address
  // -------------------------------------------------------------------------

  it('scenario 6, to: a message to the Machine Manager answered not-addressable ends peer-too-old, by the peer, naming devvm', async () => {
    // What devvm itself answered, before the rewrite (the stand-in records the rewritten one).
    const real: Array<Record<string, unknown>> = [];
    towers.relay.injectFault({
      kind: 'rewrite-answer',
      to: b.towerId,
      rewrite: (answer, payload) => {
        if ((JSON.parse(payload.toString('utf8')) as { to?: { kind?: string } }).to?.kind !== 'machine-manager') return answer;
        real.push(answer);
        return { v: 1, outcome: 'refused', reason: 'not-addressable' };
      },
    });
    try {
      const body = 'To a Machine Manager an older Tower cannot name';
      const run = await sendAs('a', liveArchitect, TO_B_MANAGER, body);
      expect(run.exitCode, printed(run)).toBe(1);
      expect(run.stderr).toContain(`[error] ${TOO_OLD}`);
      const row = lastTo(a, TO_B_MANAGER);
      expect(row).toMatchObject({ state: 'refused', last_outcome: 'refused', last_reason: 'peer-too-old' });
      expect(answersOf(row.message_id)).toEqual([{ v: 1, outcome: 'refused', reason: 'not-addressable' }]);
      // What devvm itself said, under the rewrite: a refusal (no grant), so nothing was delivered.
      expect(real).toEqual([{ v: 1, outcome: 'refused', reason: 'no-grant' }]);
      expect(managerMail(b).filter((r) => r.body === body)).toEqual([]);
      const log = await ok('a', 'peer', 'log', '--peer', 'devvm', '-n', '5');
      expect(log.stdout.join('\n')).toContain('peer-too-old');
    } finally {
      towers.relay.clearFaults();
    }
  }, 60_000);

  it('scenario 6, from: mbp\'s Machine Manager, held, answered malformed, ends peer-too-old, told in its own mailbox', async () => {
    towers.relay.setOffline(b.towerId, true);
    const body = 'From a Machine Manager an older Tower cannot read';
    const run = await sendAs('a', manager('a'), 'afx://devvm/codev:architect', body);
    expect(run.exitCode, printed(run)).toBeNull();
    expect(run.result).toBe('held');
    const id = messageIdOf(run);
    expect(outboxRow(a, id)).toMatchObject({ state: 'held', from_address: 'manager', last_reason: 'tower-offline' });

    const real: Array<Record<string, unknown>> = [];
    towers.relay.injectFault({
      kind: 'rewrite-answer',
      to: b.towerId,
      rewrite: (answer, payload) => {
        if ((JSON.parse(payload.toString('utf8')) as { from?: { kind?: string } | null }).from?.kind !== 'machine-manager') return answer;
        real.push(answer);
        return { v: 1, outcome: 'refused', reason: 'malformed' };
      },
    });
    try {
      towers.relay.setOffline(b.towerId, false);
      await until(() => outboxRow(a, id)?.state === 'refused', 'the held message to be refused', 30_000);
    } finally {
      towers.relay.clearFaults();
    }
    expect(outboxRow(a, id)).toMatchObject({ last_outcome: 'refused', last_reason: 'peer-too-old' });
    expect(answersOf(id)).toEqual([{ v: 1, outcome: 'refused', reason: 'malformed' }]);
    expect(real).toEqual([{ v: 1, outcome: 'refused', reason: 'no-grant' }]);
    expect(mailOn(b).filter((row) => row.body === body)).toEqual([]);

    // The late notice: to the Machine Manager's own mailbox, in machine scope, never a workspace.
    await until(() => mailOn(a).some((row) => row.body.startsWith(`Not delivered: the message from manager`)), 'the late notice');
    const notices = mailOn(a).filter((row) => row.body.startsWith('Not delivered:') && row.body.includes(id));
    expect(notices, JSON.stringify(notices)).toHaveLength(1);
    expect(notices[0]).toMatchObject({ workspace_path: null, to_agent: 'manager', remote_tower_id: null });
    expect(notices[0].body.split('\n')).toEqual([
      expect.stringMatching(new RegExp(`^Not delivered: the message from manager to afx://devvm/codev:architect \\(id ${id}, sent ${TIME}\\)\\.$`)),
      TOO_OLD,
      `It was held on this Tower until now, and is not sent again. Its text: afx inbox show ${id}`,
    ]);
  }, 90_000);

  it('scenario 6, discovery: an answer without `manager` is read as a Tower too old to carry it', async () => {
    // A Tower with no grant on devvm is refused the query whole: one grant, so devvm answers it.
    await ok('b', 'peer', 'grant', 'mbp', 'codev:architect', HUMAN);
    towers.relay.injectFault({
      kind: 'rewrite-answer',
      to: b.towerId,
      rewrite: (answer, payload) => {
        if ((JSON.parse(payload.toString('utf8')) as { what?: string }).what !== 'addresses') return answer;
        const { manager: _manager, ...older } = answer;
        return older;
      },
    });
    try {
      const shown = await show();
      expect(shown.answered, JSON.stringify(shown)).toBe(true);
      expect(shown.manager).toEqual({ reach: 'no', reason: 'peer-too-old', by: 'peer' });
      expect(shown.architects).toEqual({ reach: 'yes', reason: null, by: null });
      const text = await ok('a', 'peer', 'show', 'devvm');
      expect(text.stdout.join('\n')).toContain("devvm runs a Codev too old to carry the Machine Manager's address: update Codev on devvm to message its Machine Manager.");
    } finally {
      towers.relay.clearFaults();
    }
  }, 60_000);

  // -------------------------------------------------------------------------
  // Delivered, and the replies
  // -------------------------------------------------------------------------

  let replyLine = '';

  it('scenarios 1 and 15: with `manager` granted, delivered with the REMOTE frame and the reply line; discovery lists it', async () => {
    await ok('b', 'peer', 'grant', 'mbp', 'manager', HUMAN);
    const grants = await ok('b', 'peer', 'grants', 'mbp');
    expect(grants.stdout.join('\n')).toMatch(/manager/);

    const shown = await show();
    expect(shown.manager).toEqual({ reach: 'yes', reason: null, by: null });
    expect(shown.addresses).toContainEqual({ address: TO_B_MANAGER, live: true, architect: false });

    await draw('b', 'ready');
    const body = 'Is devvm healthy after the move?';
    const run = await sendAs('a', liveArchitect, TO_B_MANAGER, body);
    expect(run.exitCode, printed(run)).toBeNull();
    expect(run.result).toBe('delivered');
    const row = withBody(managerMail(b), body);
    expect(row).toMatchObject({ status: 'delivered', remote_tower_id: a.towerId });
    const frame = row.formatted_message.split('\n');
    expect(frame).toHaveLength(3);
    expect(frame[0]).toMatch(new RegExp(`^### \\[REMOTE, your Tower · afx://mbp/live:architect:main → manager \\| ${TIME}\\] ###$`));
    expect(frame[1]).toBe(body);
    expect(frame[2]).toBe(`${FOOTER}  (reply: afx send afx://mbp/live:architect:main "…")`);
    expect(outboxRow(a, row.remote_message_id!)).toMatchObject({ state: 'accepted', last_outcome: 'delivered' });
    replyLine = /\(reply: afx send (\S+) "…"\)$/.exec(frame[2])![1];
  }, 60_000);

  it('scenario 8: the Machine Manager replies with the line it was given, and the architect receives it from afx://devvm/manager', async () => {
    expect(replyLine).toBe('afx://mbp/live:architect:main');
    await ok('a', 'peer', 'grant', 'devvm', 'live:architect', HUMAN);
    await drawCleanClaude(a, await mainArchitectTerminal(a, liveA));
    const body = 'Healthy: every workspace came back';
    const run = await sendAs('b', manager('b'), replyLine, body);
    expect(run.exitCode, printed(run)).toBeNull();
    expect(run.result).toBe('delivered');
    const row = withBody(mailOn(a), body);
    expect(row).toMatchObject({ workspace_path: liveA, to_agent: 'main', status: 'delivered', remote_tower_id: b.towerId });
    expect(row.formatted_message.split('\n')).toEqual([
      expect.stringMatching(new RegExp(`^### \\[REMOTE, your Tower · afx://devvm/manager → main \\| ${TIME}\\] ###$`)),
      body,
      `${FOOTER}  (reply: afx send afx://devvm/manager "…")`,
    ]);
    expect(lastTo(b, replyLine)).toMatchObject({ from_address: 'manager', state: 'accepted', last_outcome: 'delivered' });
  }, 60_000);

  it('scenario 9: the Machine Manager writes to an architect and the Machine Manager on mbp under its grants, never to a builder there', async () => {
    await drawCleanClaude(a, await mainArchitectTerminal(a, liveA));
    const toArchitect = await sendAs('b', manager('b'), 'afx://mbp/live:architect', 'To the front door on mbp');
    expect(toArchitect.exitCode, printed(toArchitect)).toBeNull();
    expect(toArchitect.result).toBe('delivered');
    expect(withBody(mailOn(a), 'To the front door on mbp')).toMatchObject({ workspace_path: liveA, to_agent: 'main', status: 'delivered' });

    // mbp's Machine Manager: refused until mbp grants devvm `manager`, then delivered.
    const refused = await sendAs('b', manager('b'), 'afx://mbp/manager', 'Before the grant');
    expect(refused.exitCode, printed(refused)).toBe(1);
    expect(refused.stderr).toContain('[error] Refused by mbp: devvm has no grant there for its Machine Manager. On mbp: afx peer grant devvm manager');
    await ok('a', 'peer', 'grant', 'devvm', 'manager', HUMAN);
    await draw('a', 'ready');
    const body = 'Manager to manager';
    const toManager = await sendAs('b', manager('b'), 'afx://mbp/manager', body);
    expect(toManager.exitCode, printed(toManager)).toBeNull();
    expect(toManager.result).toBe('delivered');
    const row = withBody(managerMail(a), body);
    expect(row).toMatchObject({ status: 'delivered', remote_tower_id: b.towerId });
    expect(row.formatted_message.split('\n')).toEqual([
      expect.stringMatching(new RegExp(`^### \\[REMOTE, your Tower · afx://devvm/manager → manager \\| ${TIME}\\] ###$`)),
      body,
      `${FOOTER}  (reply: afx send afx://devvm/manager "…")`,
    ]);

    const outboxBefore = outboxOn(b).length;
    const toBuilder = await sendAs('b', manager('b'), `afx://mbp/codev:${BUILDER}`, 'To a builder on mbp');
    expect(toBuilder.exitCode).toBe(1);
    expect(printed(toBuilder)).toContain('The Machine Manager writes to architects and Machine Managers on other Towers, not to builders there.');
    expect(outboxOn(b)).toHaveLength(outboxBefore);
  }, 90_000);

  it('scenario 18: a send with no agent identity is delivered, its footer saying there is no reply address', async () => {
    await draw('b', 'ready');
    const body = 'From a cron task on mbp';
    const sent = await a.json<{ ok?: boolean; delivered?: boolean; error?: string }>('POST', '/api/send', { to: TO_B_MANAGER, message: body });
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    expect(sent.body).toMatchObject({ ok: true, delivered: true });
    const row = withBody(managerMail(b), body);
    expect(row.status).toBe('delivered');
    expect(row.formatted_message.split('\n')).toEqual([
      expect.stringMatching(new RegExp(`^### \\[REMOTE, your Tower · afx://mbp \\(no agent identity\\) → manager \\| ${TIME}\\] ###$`)),
      body,
      `${FOOTER}  (no reply address; the sender on mbp has no agent identity)`,
    ]);
  }, 60_000);

  // -------------------------------------------------------------------------
  // Held, and never read as too old
  // -------------------------------------------------------------------------

  it('scenarios 2 and 17: stopped, held no-live-pty with its note; started, delivered', async () => {
    await b.json('POST', '/api/machine-manager/stop');
    await stateIs('b', 'stopped');
    const body = 'Sent while devvm\'s Machine Manager is stopped';
    const run = await sendAs('a', liveArchitect, TO_B_MANAGER, body);
    expect(run.exitCode, printed(run)).toBeNull();
    expect(run.result).toBe('held');
    expect(printed(run)).toContain(`Message held on devvm for ${TO_B_MANAGER} (no-live-pty)`);
    expect(printed(run)).toContain('devvm says: The Machine Manager is stopped');
    const row = withBody(managerMail(b), body);
    expect(row).toMatchObject({ status: 'held', reason: 'no-live-pty', release_hold: 0 });
    expect(outboxRow(a, row.remote_message_id!)).toMatchObject({ state: 'accepted', last_outcome: 'held', last_reason: 'no-live-pty' });

    bootScreen('b', 'ready');
    await b.json('POST', '/api/machine-manager/start');
    await stateIs('b', 'running', GRACE_MS + 20_000);
    await until(() => withBody(managerMail(b), body).status === 'delivered', 'the held message to drain once it runs', 30_000);
  }, 90_000);

  it('scenario 17: not ready, held busy with its note, never too old; ready, delivered', async () => {
    bootScreen('b', 'trust');
    await b.json('POST', '/api/machine-manager/restart');
    await stateIs('b', 'not-ready', GRACE_MS + 20_000);
    const body = 'Sent while devvm\'s Machine Manager is not ready';
    const run = await sendAs('a', liveArchitect, TO_B_MANAGER, body);
    expect(run.exitCode, printed(run)).toBeNull();
    expect(run.result).toBe('held');
    expect(printed(run)).toContain(`Message held on devvm for ${TO_B_MANAGER} (busy)`);
    expect(printed(run)).toContain('devvm says: The Machine Manager is not ready');
    const row = withBody(managerMail(b), body);
    expect(row).toMatchObject({ status: 'held', reason: 'busy', release_hold: 0 });
    expect(outboxRow(a, row.remote_message_id!)).toMatchObject({ state: 'accepted', last_reason: 'busy' });

    bootScreen('b', 'ready');
    await draw('b', 'ready');
    await stateIs('b', 'running');
    await until(() => withBody(managerMail(b), body).status === 'delivered', 'the held message to drain once it is ready', 30_000);
  }, 90_000);

  it('scenario 3: under a --hold grant, held for release; afx inbox release delivers it', async () => {
    await ok('b', 'peer', 'grant', 'mbp', 'manager', '--hold', HUMAN);
    const body = 'For a person on devvm to release';
    const run = await sendAs('a', liveArchitect, TO_B_MANAGER, body);
    expect(run.exitCode, printed(run)).toBeNull();
    expect(run.result).toBe('held');
    expect(printed(run)).toContain(`Message held on devvm for ${TO_B_MANAGER} (held-for-release)`);
    const row = withBody(managerMail(b), body);
    expect(row).toMatchObject({ status: 'held', release_hold: 1 });

    const inbox = await runCli(b, manager('b'), () => runAgentFarm(['inbox']));
    expect(inbox.exitCode, printed(inbox)).toBeNull();
    expect(printed(inbox)).toContain(row.id);

    await draw('b', 'ready');
    await ok('b', 'inbox', 'release', row.id, HUMAN);
    await until(() => withBody(managerMail(b), body).status === 'delivered', 'the released message to be delivered');
    await ok('b', 'peer', 'grant', 'mbp', 'manager', '--deliver', HUMAN);
  }, 60_000);

  it('scenario 12: `afx peer revoke mbp manager` removes that grant alone, and held mail goes to held for release', async () => {
    await ok('b', 'peer', 'grant', 'mbp', 'codev:architect', HUMAN);
    await b.json('POST', '/api/machine-manager/stop');
    await stateIs('b', 'stopped');
    const body = 'Held when its grant goes';
    const run = await sendAs('a', liveArchitect, TO_B_MANAGER, body);
    expect(run.result, printed(run)).toBe('held');
    expect(withBody(managerMail(b), body)).toMatchObject({ status: 'held', release_hold: 0 });

    await ok('b', 'peer', 'revoke', 'mbp', 'manager');
    const scopes = b.readDb((db) =>
      db.prepare(`SELECT scope FROM peer_grants WHERE subject = 'tower' AND capability = 'mail' ORDER BY scope`).all(),
    );
    expect(scopes).toEqual([{ scope: 'front-door' }]);
    await until(() => withBody(managerMail(b), body).release_hold === 1, 'the held message to go to held for release');
    expect(withBody(managerMail(b), body).status).toBe('held');

    await ok('b', 'inbox', 'dismiss', withBody(managerMail(b), body).id);
    bootScreen('b', 'ready');
    await b.json('POST', '/api/machine-manager/start');
    await stateIs('b', 'running', GRACE_MS + 20_000);
  }, 90_000);

  it('scenarios 16 and 17: off on devvm, refused no-such-agent in the local words, never too old; discovery says no-such-agent', async () => {
    await ok('b', 'peer', 'grant', 'mbp', 'manager', HUMAN);
    // Stopped first, so no Machine Manager shellper outlives the start that has it off.
    await b.json('POST', '/api/machine-manager/stop');
    await stateIs('b', 'stopped');
    await restartB({ ...ON_B, CODEV_TOWER_MACHINE_MANAGER: 'off' });
    await stateIs('b', 'off');

    const run = await sendAs('a', liveArchitect, TO_B_MANAGER, 'To a Machine Manager that is off');
    expect(run.exitCode, printed(run)).toBe(1);
    // devvm's own words beside them: the local send's (scenario 16).
    expect(run.stderr).toContain(
      '[error] Refused by devvm: its Machine Manager cannot take mail: it runs none, or it is off there. ' +
        '(devvm says: The Machine Manager (`manager`) is off on this Tower (turned off for this Tower (CODEV_TOWER_MACHINE_MANAGER=off)), ' +
        'so nothing was sent. Start it for this Tower session with `afx manager start`.)',
    );
    const row = lastTo(a, TO_B_MANAGER);
    expect(row).toMatchObject({ state: 'refused', last_reason: 'no-such-agent' });
    const [answer] = answersOf(row.message_id);
    expect(answer).toMatchObject({ outcome: 'refused', reason: 'no-such-agent' });
    expect(String(answer.detail)).toContain('The Machine Manager (`manager`) is off on this Tower');

    expect((await show()).manager).toEqual({ reach: 'no', reason: 'no-such-agent', by: 'peer' });
  }, 120_000);

  // -------------------------------------------------------------------------
  // The account's coordinator
  // -------------------------------------------------------------------------

  it('scenario 11: the coordinator at the default reaches the Machine Manager, and nothing is written', async () => {
    await ok('b', 'peer', 'revoke', 'mbp');
    towers.relay.setCoordinator(towers.owner, a.towerId);
    await restartB(ON_B);
    await stateIs('b', 'running', GRACE_MS + 20_000);
    expect(roleGrants()).toEqual([]);

    await draw('b', 'ready');
    const body = 'From the coordinator, at the default';
    const run = await sendAs('a', liveArchitect, TO_B_MANAGER, body);
    expect(run.exitCode, printed(run)).toBeNull();
    expect(run.result).toBe('delivered');
    const row = withBody(managerMail(b), body);
    expect(row.status).toBe('delivered');
    expect((JSON.parse(row.remote_sender ?? '{}') as { roles?: string[] }).roles).toEqual(['coordinator']);
    expect(roleGrants()).toEqual([]);
    expect(coordinatorAnswer()?.coordinator_answer ?? null).toBeNull();
  }, 120_000);

  it('scenario 10: an earlier yes, migrated at start, reaches the Machine Manager with no prompt and keeps its date', async () => {
    // A yes as the build before this one stored it: the answer, and the bundle without `manager`.
    await ok('b', 'peer', 'coordinator', 'allow', HUMAN);
    await b.stop();
    b.writeDb((db) => {
      db.prepare(`DELETE FROM peer_grants WHERE subject = 'coordinator' AND scope = 'manager'`).run();
      db.prepare('DELETE FROM _migrations WHERE version = 37').run();
    });
    const before = roleGrants();
    expect(before.map((g) => [g.capability, g.scope])).toEqual([
      ['mail', 'every-architect'],
      ['read', ''],
      ['read-decisions', ''],
    ]);
    const outputBefore = b.output.length;
    await b.start();
    await b.waitForTunnel();
    await b.activate(wsB);
    expect(b.output.slice(outputBefore).join('')).toContain(
      "[info] Gave the account's coordinator the Machine Manager beside every architect: 1 grant(s) (Issue #2105)",
    );
    const everyArchitect = before[0];
    expect(roleGrants()).toEqual([
      everyArchitect,
      {
        capability: 'mail',
        scope: 'manager',
        mode: 'deliver',
        registration: everyArchitect.registration,
        created_at: everyArchitect.created_at,
        updated_at: everyArchitect.updated_at,
      },
      before[1],
      before[2],
    ]);
    await stateIs('b', 'running', GRACE_MS + 20_000);

    await draw('b', 'ready');
    const body = 'From the coordinator, after the upgrade';
    const run = await sendAs('a', liveArchitect, TO_B_MANAGER, body);
    expect(run.exitCode, printed(run)).toBeNull();
    expect(run.result).toBe('delivered');
    expect(withBody(managerMail(b), body).status).toBe('delivered');

    const answeredAt = coordinatorAnswer()!.coordinator_answered_at!;
    const said = await ok('b', 'peer', 'coordinator');
    expect(said.stdout.join('\n')).toMatch(
      new RegExp(
        escaped(
          "may message every architect and the Machine Manager here and read this Tower: as set at this machine on " +
            `${coordinatorTimeText(answeredAt)}.`,
        ),
      ),
    );
  }, 120_000);

  it("scenario 12: `afx peer revoke --coordinator manager` removes the role's alone, and its held mail goes to held for release", async () => {
    await b.json('POST', '/api/machine-manager/stop');
    await stateIs('b', 'stopped');
    const body = 'Held under the role when its grant goes';
    const run = await sendAs('a', liveArchitect, TO_B_MANAGER, body);
    expect(run.result, printed(run)).toBe('held');
    expect(withBody(managerMail(b), body)).toMatchObject({ status: 'held', release_hold: 0 });

    await ok('b', 'peer', 'revoke', '--coordinator', 'manager');
    expect(roleGrants().map((g) => [g.capability, g.scope])).toEqual([
      ['mail', 'every-architect'],
      ['read', ''],
      ['read-decisions', ''],
    ]);
    await until(() => withBody(managerMail(b), body).release_hold === 1, 'the held message to go to held for release');
    await ok('b', 'inbox', 'dismiss', withBody(managerMail(b), body).id);
  }, 90_000);

  it('stops both Towers leaving no process, socket or directory behind', async () => {
    expect(await towers.stop()).toEqual({ processes: [], shellpers: [], paths: [], relayListening: false });
  }, 120_000);
});
