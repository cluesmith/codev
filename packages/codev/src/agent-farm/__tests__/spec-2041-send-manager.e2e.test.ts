/**
 * Spec 2041 (plan phase 5): mail to and from the Machine Manager, end to end, on two built test
 * Towers on the stand-in relay (`helpers/two-towers.ts`): `mbp` runs the stub Machine Manager,
 * `devvm` runs none.
 *
 * Every send is the real `afx send` path: the CLI's own `send` command run in this process as
 * the agent in question, against Tower `mbp`'s port and database (the harness's runner; the
 * built `afx` always connects to 4100, the live Tower, and is never run here). Then Tower's
 * route, its resolvers, the mailbox and the render gate.
 *
 * The Machine Manager is the stub harness launched under a command named `claude`, so the gate
 * reads its screen with claude's profile. Its screens (`machine-manager-stub-screens.mjs`) stand
 * in for a ready prompt and a folder-trust prompt; the test redraws the ready prompt before a
 * send that should be delivered, as the other e2e files draw a clean composer. `mbp`'s ready
 * grace is shortened, and its mailbox escalation is one second, so the held-mail notice comes
 * after three.
 *
 * - Test 15a: the address book's machine-scope slot, and `afx workspace list`'s `manager` row
 *   apart from the workspace rows, for an architect and for the Machine Manager itself.
 * - Test 12: `afx send manager` from an architect, a builder and a shell in no workspace is
 *   delivered onto its clean prompt; held `busy` while its prompt is occupied and drained once
 *   it clears; held `no-live-pty` while it is stopped and drained after it starts again.
 * - Test 14: `afx://devvm/manager` reaches devvm, which runs no Machine Manager and refuses it
 *   `no-such-agent` (Issue #2105); `afx://mbp/manager` is delivered locally; the Machine Manager
 *   sends to an architect on another Tower, and never to a builder there.
 * - Test 13: from the Machine Manager, `live:architect` is delivered with the Machine Manager's header
 *   and the `afx send manager` reply line; bare `architect`, a bare id and `--all` are refused
 *   with "name the workspace".
 * - Test 4c and 15: mail to a Machine Manager that is not ready is held `busy`, and the sender is
 *   told it is not ready, beside the hold and in the held-mail notice; `afx inbox` in its
 *   terminal lists only its own mail; answered, the mail drains and the notice is cleared.
 *
 * On demand, after `pnpm build`, never in porch's tests check:
 *
 *   pnpm exec vitest run --config vitest.e2e.config.ts \
 *     src/agent-farm/__tests__/spec-2041-send-manager.e2e.test.ts
 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressBookResponse, MachineManagerState } from '@cluesmith/codev-types';
import {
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

vi.mock('../lib/tower-client.js', async (importOriginal) =>
  (await import('./helpers/two-towers.js')).towerClientModuleFor(await importOriginal()),
);
vi.mock('../db/index.js', async (importOriginal) =>
  (await import('./helpers/two-towers.js')).dbModuleFor(await importOriginal()),
);

const { send } = await import('../commands/send.js');
const { inboxList } = await import('../commands/inbox.js');
const { workspaceList } = await import('../commands/workspace-list.js');

/** The grace `mbp` gives a launch to reach its ready prompt. */
const GRACE_MS = 4_000;
const ESC = '\x1b';
/** A clean claude composer for the echo architect: the marker and a dim placeholder only. */
const CLAUDE_CLEAN = `${ESC}[2J${ESC}[H❯ ${ESC}[2mTry "fix the flaky test"${ESC}[0m\r\n${'─'.repeat(22)}\r\n`;
const BUILDER = 'builder-spir-77';
const NOTICE_PREFIX = 'mailbox-notice:manager@machine:';

interface MailRow {
  id: string;
  workspace_path: string | null;
  to_agent: string;
  from_agent: string | null;
  from_workspace: string | null;
  status: string;
  reason: string | null;
  detail: string | null;
  body: string;
  formatted_message: string;
  supersede_key: string | null;
}

describe.skipIf(process.platform === 'win32')('Spec 2041 phase 5: afx send manager, end to end', () => {
  let towers: TwoTowers;
  let a: HarnessTower;
  let binDir = '';
  let wsA = '';
  let liveA = '';
  let mmHome = '';
  let architect: CliAgent;
  let builder: CliAgent;
  let nowhere: CliAgent;
  let machineManager: CliAgent;

  const mail = (): MailRow[] => a.readDb((db) => db.prepare('SELECT * FROM mailbox ORDER BY rowid').all() as MailRow[]);
  const mailWithBody = (body: string): MailRow => {
    const rows = mail().filter((row) => row.body === body);
    expect(rows, `one row with body ${JSON.stringify(body)}: ${JSON.stringify(rows)}`).toHaveLength(1);
    return rows[0];
  };
  const mmState = async (): Promise<MachineManagerState> => (await a.json<MachineManagerState>('GET', '/api/machine-manager')).body;
  const printed = (run: CliRun): string => [...run.stdout, ...run.stderr].join('\n');

  async function until(check: () => boolean | Promise<boolean>, what: string, timeoutMs = 20_000): Promise<void> {
    const ok = await waitFor(async () => check(), timeoutMs, 100);
    if (!ok) throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}\n--- Tower output (end) ---\n${a.output.join('').slice(-3_000)}`);
  }

  async function stateIs(name: MachineManagerState['state'], timeoutMs = 20_000): Promise<MachineManagerState> {
    await until(async () => (await mmState()).state === name, `the Machine Manager to be ${name}`, timeoutMs);
    return mmState();
  }

  /** Tell the running stub to draw a screen, and give the gate time to see it settle. */
  async function draw(screen: 'ready' | 'trust'): Promise<void> {
    fs.writeFileSync(path.join(mmHome, 'stub-command'), `screen:${screen}`);
    await until(() => !fs.existsSync(path.join(mmHome, 'stub-command')), 'the stub to take its command', 5_000);
    await new Promise((resolve) => setTimeout(resolve, 700));
  }

  /** The screen each later launch of the stub draws first. */
  const bootScreen = (screen: 'ready' | 'trust') => fs.writeFileSync(path.join(mmHome, 'stub-screen'), screen);

  const sendAs = (agent: CliAgent, to: string, message: string, extra: Record<string, unknown> = {}) =>
    runCli(a, agent, () => send({ builder: to, message, ...extra }));

  beforeAll(async () => {
    binDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codev-mm-bin-')));
    const claude = claudeNamedStub(binDir);
    towers = await startTwoTowers({
      machineManager: { a: claude },
      env: { a: { CODEV_TOWER_MACHINE_MANAGER_READY_GRACE_MS: String(GRACE_MS) } },
    });
    a = towers.a;
    mmHome = path.join(a.agentFarmDir, 'site-manager');

    // The mailbox escalation is read once, when Tower starts its drainer: one second here, so
    // the held-mail notice (three escalation periods) comes after three. A restart reads it,
    // and reconnects the Machine Manager.
    fs.mkdirSync(path.join(a.home, '.codev'), { recursive: true });
    fs.writeFileSync(path.join(a.home, '.codev', 'config.json'), JSON.stringify({ mailbox: { escalationSeconds: 1 } }));
    await a.stop();
    await a.start();
    await a.waitForTunnel();

    bootScreen('ready');
    await until(() => fs.existsSync(path.join(mmHome, 'stub-runs.jsonl')), 'the stub Machine Manager to run');
    await draw('ready');
    await stateIs('running');

    const inert = writeInertAgent(towers.root);
    wsA = makeWorkspace(path.join(towers.root, 'a', 'codev'), inert);
    // An architect that echoes what it is given, named claude, so the gate delivers to it.
    const echoDir = path.join(towers.root, 'claude-echo');
    fs.mkdirSync(echoDir, { recursive: true });
    const claudeEcho = path.join(echoDir, 'claude');
    fs.writeFileSync(claudeEcho, '#!/bin/sh\nstty raw -echo 2>/dev/null; exec cat\n', { mode: 0o755 });
    liveA = makeWorkspace(path.join(towers.root, 'a', 'live'), claudeEcho);
    await a.activate(wsA);
    await a.activate(liveA);
    const worktree = await a.addBuilder(wsA, BUILDER, 'spir-77', 'main');

    const elsewhere = path.join(towers.root, 'elsewhere');
    fs.mkdirSync(elsewhere, { recursive: true });
    architect = { cwd: wsA, architect: 'main' };
    builder = { cwd: worktree };
    nowhere = { cwd: elsewhere };
    machineManager = { cwd: mmHome, machineManager: true };
  }, 240_000);

  afterAll(async () => {
    await towers?.stop();
    if (binDir) fs.rmSync(binDir, { recursive: true, force: true });
  }, 120_000);

  // -------------------------------------------------------------------------
  // Test 15a: the address book and `afx workspace list`
  // -------------------------------------------------------------------------

  it('test 15a: the address book carries the machine-scope slot, and the workspaces are unchanged', async () => {
    const { body: book } = await a.json<AddressBookResponse>('GET', '/api/address-book');
    expect(book.machineManager).toMatchObject({ address: 'manager', live: true, sendable: true });
    expect(book.machineManager!.state.state).toBe('running');
    expect(book.workspaces.map((w) => w.path).sort()).toEqual([wsA, liveA].sort());
    for (const workspace of book.workspaces) {
      for (const agent of workspace.agents) expect(['architect', 'builder', 'shell']).toContain(agent.kind);
    }
    expect(JSON.stringify(book.workspaces)).not.toContain(mmHome);
  });

  it('test 15a: `afx workspace list` shows `manager` after the workspace rows, never as one', async () => {
    const run = await runCli(a, architect, () => workspaceList({}));
    expect(run.exitCode, printed(run)).toBeNull();
    const lines = run.stdout;
    const heading = lines.indexOf('Machine Manager (this Tower, in no workspace)');
    expect(heading, lines.join('\n')).toBeGreaterThan(0);
    expect(lines[heading + 1]).toMatch(/^ {2}manager {4}live$/);
    // Every workspace block comes before it.
    const workspaceHeaders = lines.filter((line) => line.includes(wsA) || line.includes(liveA));
    expect(workspaceHeaders).toHaveLength(2);
    for (const header of workspaceHeaders) expect(lines.indexOf(header)).toBeLessThan(heading);
    expect(lines.join('\n')).not.toContain(mmHome);
  });

  it('test 15a: the Machine Manager\'s own listing names every agent by its workspace', async () => {
    const run = await runCli(a, machineManager, () => workspaceList({ json: true }));
    expect(run.exitCode, printed(run)).toBeNull();
    const book = JSON.parse(run.stdout.join('')) as AddressBookResponse;
    const addresses = book.workspaces.flatMap((w) => w.agents.map((agent) => agent.address));
    expect(addresses).toContain('codev:architect:main');
    expect(addresses).toContain(`codev:${BUILDER}`);
    for (const address of addresses) expect(address === null || address.includes(':')).toBe(true);
    expect(book.machineManager).toMatchObject({ address: 'manager', sendable: true });
  });

  // -------------------------------------------------------------------------
  // Test 12: from anywhere on the Tower
  // -------------------------------------------------------------------------

  it('test 12: `afx send manager` from an architect, a builder and a shell in no workspace is delivered onto its prompt', async () => {
    const cases: Array<[CliAgent, string]> = [
      [architect, 'From the codev architect'],
      [builder, 'From the codev builder'],
      [nowhere, 'From a shell in no workspace'],
    ];
    for (const [agent, body] of cases) {
      await draw('ready');
      const run = await sendAs(agent, 'manager', body);
      expect(run.exitCode, printed(run)).toBeNull();
      await until(() => mailWithBody(body).status === 'delivered', `${body} to be delivered`);
      expect(mailWithBody(body)).toMatchObject({ workspace_path: null, to_agent: 'manager' });
    }

    // Each names its sender by full address, with a reply that works from the Machine Manager's
    // terminal; a shell in no workspace has no address, and gets an architect header with none.
    const fromArchitect = mailWithBody('From the codev architect').formatted_message;
    expect(fromArchitect).toContain('codev:architect:main');
    expect(fromArchitect).toMatch(/\(reply: afx send codev:architect(:main)? "…"\)/);
    const fromBuilder = mailWithBody('From the codev builder').formatted_message;
    expect(fromBuilder).toContain(`codev:${BUILDER}`);
    expect(fromBuilder).toContain(`(reply: afx send codev:${BUILDER} "…")`);
    const fromNowhere = mailWithBody('From a shell in no workspace');
    expect(fromNowhere.formatted_message).toMatch(/^### \[ARCHITECT INSTRUCTION → manager \|/);
    expect(fromNowhere.formatted_message).not.toContain('reply:');
  });

  it('test 12: held `busy` while its prompt is occupied, and drained once it clears', async () => {
    await draw('trust');
    const body = 'Sent while its prompt is occupied';
    const run = await sendAs(architect, 'manager', body);
    expect(run.exitCode, printed(run)).toBeNull();
    expect(printed(run)).toContain('Message held for manager (busy');
    expect(mailWithBody(body)).toMatchObject({ status: 'held', reason: 'busy', workspace_path: null });

    await draw('ready');
    await until(() => mailWithBody(body).status === 'delivered', 'the held message to drain');
  });

  // -------------------------------------------------------------------------
  // Test 14: between Towers
  // -------------------------------------------------------------------------

  it('test 14: another Tower\'s manager is sent to, and devvm, which runs none, refuses it; this Tower\'s, named in full, is delivered here', async () => {
    const refused = await sendAs(architect, 'afx://devvm/manager', 'To devvm\'s Machine Manager');
    expect(refused.exitCode).toBe(1);
    expect(printed(refused)).toContain('Refused by devvm: its Machine Manager cannot take mail: it runs none, or it is off there.');
    expect(mail().some((row) => row.body === 'To devvm\'s Machine Manager')).toBe(false);
    expect(a.readDb((db) => db.prepare("SELECT state, last_reason FROM peer_outbox WHERE to_address = 'afx://devvm/manager'").all())).toEqual([
      { state: 'refused', last_reason: 'no-such-agent' },
    ]);

    await draw('ready');
    const body = 'To my own Machine Manager, the long way';
    const local = await sendAs(architect, 'afx://mbp/manager', body);
    expect(local.exitCode, printed(local)).toBeNull();
    await until(() => mailWithBody(body).status === 'delivered', 'the local send to be delivered');
    expect(mailWithBody(body)).toMatchObject({ workspace_path: null, to_agent: 'manager' });
  });

  it('test 14: the Machine Manager sends to an architect on another Tower as itself, and never to a builder there', async () => {
    await sendAs(machineManager, 'afx://devvm/codev:architect', 'From the Machine Manager to devvm');
    // It left this Tower, stated as the Machine Manager: what devvm answers is its own.
    expect(
      a.readDb((db) => db.prepare("SELECT from_address, from_agent, from_workspace_path FROM peer_outbox WHERE to_address = 'afx://devvm/codev:architect'").all()),
    ).toEqual([{ from_address: 'manager', from_agent: 'manager', from_workspace_path: 'unknown' }]);

    const toBuilder = await sendAs(machineManager, 'afx://devvm/codev:spir-77', 'From the Machine Manager to a builder on devvm');
    expect(toBuilder.exitCode).toBe(1);
    expect(printed(toBuilder)).toContain('The Machine Manager writes to architects and Machine Managers on other Towers, not to builders there.');
    expect(a.readDb((db) => db.prepare("SELECT COUNT(*) AS n FROM peer_outbox WHERE to_address = 'afx://devvm/codev:spir-77'").get())).toEqual({ n: 0 });
  });

  // -------------------------------------------------------------------------
  // Test 13: from the Machine Manager
  // -------------------------------------------------------------------------

  it('test 13: from the Machine Manager, a workspace-qualified send is delivered with its header and reply line', async () => {
    const state = await a.json<{ architects: Array<{ name: string; terminalId?: string }> }>(
      'GET',
      `/workspace/${encodeWorkspacePath(liveA)}/api/state`,
    );
    const terminalId = state.body.architects.find((arch) => arch.name === 'main')?.terminalId;
    expect(terminalId).toBeTruthy();
    const drawn = await a.fetch(`/api/terminals/${terminalId}/write`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: CLAUDE_CLEAN }),
    });
    expect(drawn.ok).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 700)); // past the input settle (#1473)

    const body = 'The Tower is healthy';
    const run = await sendAs(machineManager, 'live:architect', body);
    expect(run.exitCode, printed(run)).toBeNull();
    await until(() => mailWithBody(body).status === 'delivered', 'the Machine Manager\'s message to be delivered');
    const row = mailWithBody(body);
    expect(row).toMatchObject({ workspace_path: liveA, to_agent: 'main', from_agent: 'manager', from_workspace: null });
    const frame = row.formatted_message.split('\n');
    expect(frame).toHaveLength(3);
    expect(frame[0]).toMatch(/^### \[MACHINE MANAGER MESSAGE → main \| .+\] ###$/);
    expect(frame[1]).toBe(body);
    expect(frame[2]).toMatch(/ {2}\(reply: afx send manager "…"\)$/);
  });

  it('test 13: bare `architect`, a bare id and `--all` from the Machine Manager are refused: name the workspace', async () => {
    for (const to of ['architect', BUILDER]) {
      const run = await sendAs(machineManager, to, `Unqualified, to ${to}`);
      expect(run.exitCode, to).toBe(1);
      expect(printed(run)).toContain('must name the workspace');
      expect(mail().some((row) => row.body === `Unqualified, to ${to}`)).toBe(false);
    }
    const all = await runCli(a, machineManager, () => send({ all: true, builder: 'To every builder' }));
    expect(all.exitCode).toBe(1);
    expect(printed(all)).toContain('no builders for --all');
  });

  // -------------------------------------------------------------------------
  // Tests 4c and 15: not ready
  // -------------------------------------------------------------------------

  it('test 4c and 15: mail to a Machine Manager that is not ready is held, its sender told so beside the hold and in the notice', async () => {
    bootScreen('trust');
    await a.json('POST', '/api/machine-manager/restart');
    const notReady = await stateIs('not-ready', GRACE_MS + 20_000);
    expect(notReady.reason).toBeTruthy();

    const body = 'Sent while it is not ready';
    const run = await sendAs(architect, 'manager', body);
    expect(run.exitCode, printed(run)).toBeNull();
    expect(printed(run)).toContain('Message held for manager (busy');
    expect(printed(run)).toContain('The Machine Manager is not ready');
    const held = mailWithBody(body);
    expect(held).toMatchObject({ status: 'held', reason: 'busy', workspace_path: null });

    // The held-mail notice reaches the sender (the codev architect), in its own workspace.
    const notice = (): MailRow | undefined =>
      mail().find((row) => row.supersede_key === `${NOTICE_PREFIX}main` && row.workspace_path === wsA);
    await until(() => notice() !== undefined, 'the held-mail notice to its sender', 30_000);
    expect(notice()!.body).toContain('you sent to the Machine Manager (manager) is held');
    expect(notice()!.body).toContain('The Machine Manager is not ready');
    expect(notice()!.to_agent).toBe('main');

    // Test 15: `afx inbox` in its terminal lists only its own mail: the held row for it, and
    // not the notice held in the codev workspace (its architect is inert).
    const inbox = await runCli(a, machineManager, () => inboxList({}));
    expect(inbox.exitCode, printed(inbox)).toBeNull();
    const listed = printed(inbox);
    expect(listed).toContain(held.id);
    expect(listed).not.toContain(notice()!.id);
    for (const row of mail().filter((r) => r.status === 'held' && r.workspace_path !== null)) {
      expect(listed).not.toContain(row.id);
    }

    // Answered: it is running, the mail drains, and the notice is cleared.
    bootScreen('ready');
    await draw('ready');
    await stateIs('running');
    await until(() => mailWithBody(body).status === 'delivered', 'the held message to drain once it is ready', 30_000);
    await until(() => notice()?.status === 'dismissed', 'the held-mail notice to be cleared', 30_000);
  });

  // -------------------------------------------------------------------------
  // Test 12: across a respawn
  // -------------------------------------------------------------------------

  it('test 12: held `no-live-pty` while it is stopped, with why, and drained after it starts again', async () => {
    await a.json('POST', '/api/machine-manager/stop');
    await stateIs('stopped');

    const body = 'Sent while it is stopped';
    const run = await sendAs(builder, 'manager', body);
    expect(run.exitCode, printed(run)).toBeNull();
    expect(printed(run)).toContain('Message held for manager (no-live-pty');
    expect(printed(run)).toContain('The Machine Manager is stopped');
    expect(mailWithBody(body)).toMatchObject({ status: 'held', reason: 'no-live-pty', workspace_path: null });

    bootScreen('ready');
    await a.json('POST', '/api/machine-manager/start');
    await stateIs('running', GRACE_MS + 20_000);
    await until(() => mailWithBody(body).status === 'delivered', 'the held message to drain after the respawn', 30_000);
  });
});
