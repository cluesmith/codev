/**
 * Spec 2209, end to end on a real Tower (S2, S12): the owner's question on an Attention item
 * reaches the item's architect through the inbox and its gate, `afx attention answer`, run in that
 * architect's terminal, puts the answer on the item, and the hub's file is never touched. With the
 * hub stopped, another architect's item still works.
 *
 * The architects are a stand-in named `claude` that echoes its input, so a test draws the input box
 * the gate reads; no real agent is run. An isolated Tower on its own port, agent-farm directory,
 * socket directory and HOME (`TestTower`). POSIX only, for the stand-in.
 *
 * On demand, after `npm run build`, never in porch's tests check:
 *
 *   pnpm exec vitest run --config vitest.e2e.config.ts src/agent-farm/__tests__/attention.e2e.test.ts
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import type { TowerWorkspaceStatus } from '@cluesmith/codev-sdk/tower-client';
import type { DecisionQaEntry, DecisionsReadResponse } from '@cluesmith/codev-types';
import { TestTower } from './helpers/machine-manager-test-tower.js';
import { encodeWorkspacePath } from './helpers/tower-test-utils.js';
import { CLAUDE_CLEAN, listedWorkspaceDir } from './helpers/two-towers.js';
import { DEFAULT_DECISIONS_FILE } from '../servers/decisions/file.js';

const AFX = path.resolve(import.meta.dirname, '../../../bin/afx.js');

/** A claude input box with a half-typed line in it, the cursor at its end (send-integration.e2e). */
const CLAUDE_DRAFT = `\x1b[2J\x1b[H❯ \x1b[0mdeploy the hotfix to prod\r\n${'─'.repeat(22)}\r\n\x1b[1;28H`;

const FILE = [
  '# Decisions', '', '## Open', '',
  '### main-1 · Merge the change?', '', '- **Problem:** p', '', '**Your word:** `accept` / `hold`', '',
  '### ops-2 · Restart it?', '', '**Your word:** `yes` / `no`', '',
  '## Ruled', '',
].join('\n');

describe.skipIf(process.platform === 'win32')('Spec 2209 — asking on an Attention item, on a scratch Tower', () => {
  let tower: TestTower;
  let bin: string;
  let workspace: string;
  let guardedPath: string;
  const base = () => `${tower.base}/workspace/${encodeWorkspacePath(workspace)}`;
  const file = () => path.join(workspace, DEFAULT_DECISIONS_FILE);

  /** The built `afx` in the workspace, in the terminal of architect `name`, against this Tower only. */
  function afx(name: string, ...args: string[]): Promise<{ code: number; output: string }> {
    return new Promise((resolve) => {
      execFile(process.execPath, [AFX, ...args], {
        cwd: workspace,
        env: {
          PATH: guardedPath,
          HOME: tower.home,
          TMPDIR: os.tmpdir(),
          NODE_ENV: 'test',
          AF_TEST_DB: `test-${tower.port}.db`,
          CODEV_AGENT_FARM_DIR: tower.agentFarmDir,
          CODEV_TOWER_PORT: String(tower.port),
          CODEV_ARCHITECT_NAME: name,
          FORCE_COLOR: '0',
        },
        timeout: 60_000,
      }, (error, stdout, stderr) => {
        resolve({ code: error ? (typeof error.code === 'number' ? error.code : -1) : 0, output: `${stdout}${stderr}` });
      });
    });
  }

  async function terminalOf(name: string): Promise<string | null> {
    const status = await tower.json<TowerWorkspaceStatus>(`/api/workspaces/${encodeWorkspacePath(workspace)}/status`);
    return status.terminals.find((t) => t.type === 'architect' && t.architectName === name)?.terminalId ?? null;
  }

  /** What an architect's terminal has shown, without its control sequences. */
  async function shown(name: string): Promise<string> {
    const { lines } = await tower.json<{ lines: string[] }>(`/api/terminals/${await terminalOf(name)}/output?lines=10000`);
    return stripVTControlCharacters(lines.join('\n')).replace(/\r/g, '\n');
  }

  /** Draw an input box on an architect's terminal, whose stand-in echoes it. */
  async function draw(name: string, screen: string): Promise<void> {
    const res = await fetch(`${tower.base}/api/terminals/${await terminalOf(name)}/write`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: screen }),
    });
    expect(res.status).toBe(200);
  }

  let press = 0;
  async function ask(id: string, question: string): Promise<void> {
    const res = await fetch(`${base()}/api/decisions/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, question, requestId: `press-${++press}` }),
    });
    expect(res.status, await res.clone().text()).toBe(200);
  }

  async function qa(id: string): Promise<DecisionQaEntry[]> {
    const body = (await (await fetch(`${base()}/api/decisions`)).json()) as DecisionsReadResponse;
    if (!body.ok) throw new Error(body.message);
    return body.document.items.find((item) => item.id === id)!.qa;
  }

  async function lastQuestion(id: string) {
    const entry = (await qa(id)).findLast((e) => e.kind === 'asked');
    return entry?.kind === 'asked' ? entry : null;
  }

  const delivered = (id: string) => tower.waitUntil(
    async () => (await lastQuestion(id))?.delivery === 'delivered',
    30_000,
    `the question on ${id} to be delivered`,
  );

  beforeAll(async () => {
    bin = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codev-2209-bin-')));
    fs.writeFileSync(
      path.join(bin, 'claude'),
      '#!/bin/sh\n# A sign-in or version check gets no answer; anything else echoes what is typed.\n'
        + 'case "$1" in auth|--version) exit 1;; esac\nstty raw -echo\nprintf ready\nexec cat\n',
      { mode: 0o755 },
    );
    guardedPath = [bin, path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter);
    // No lookup through that PATH reaches a real claude.
    expect(execFileSync('/bin/sh', ['-c', 'command -v claude'], { env: { PATH: guardedPath }, encoding: 'utf8' }).trim()).toBe(path.join(bin, 'claude'));

    workspace = listedWorkspaceDir('spec-2209-');
    fs.mkdirSync(path.join(workspace, '.codev'), { recursive: true });
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    fs.writeFileSync(path.join(workspace, '.codev', 'config.json'), JSON.stringify({ shell: { architect: path.join(bin, 'claude'), builder: 'bash', shell: 'bash' } }));
    fs.writeFileSync(file(), FILE);
    execFileSync('git', ['init', '-q'], { cwd: workspace, env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } });

    tower = await TestTower.create({ CODEV_TOWER_MACHINE_MANAGER: 'off', CODEV_TOWER_HARNESS_PATH: guardedPath, PATH: guardedPath });
    await tower.start();
    await tower.post(`/api/workspaces/${encodeWorkspacePath(workspace)}/activate`);
    await tower.waitUntil(async () => (await terminalOf('main')) !== null, 30_000, 'the architect main');
    const added = await fetch(`${tower.base}/api/workspaces/${encodeWorkspacePath(workspace)}/architects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'ops' }),
    });
    expect(added.status, await added.clone().text()).toBeLessThan(300);
    await tower.waitUntil(async () => (await terminalOf('ops')) !== null, 30_000, 'the architect ops');
    // Drawn before its terminal is raw, a screen would come back as `^[` and letters.
    for (const name of ['main', 'ops']) {
      await tower.waitUntil(async () => (await shown(name)).includes('ready'), 15_000, `the stand-in ${name} to be ready`);
    }
  }, 120_000);

  afterAll(async () => {
    if (tower?.handle && workspace) {
      // An architect's shellper outlives Tower: stop the workspace first.
      await fetch(`${tower.base}/api/workspaces/${encodeWorkspacePath(workspace)}/deactivate`, { method: 'POST' }).catch(() => undefined);
    }
    await tower?.destroy();
    for (const dir of [bin, workspace]) if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }, 60_000);

  it('the question reaches the architect, and the answer command puts the answer on the item', async () => {
    await draw('main', CLAUDE_CLEAN);
    await ask('main-1', 'Why now?\nWhat does it cost?');
    await delivered('main-1');

    await tower.waitUntil(async () => (await shown('main')).includes('afx attention answer main-1 1'), 15_000, "the question to show in main's terminal");
    const screen = await shown('main');
    expect(screen).toContain('[USER via Attention tab → main |');
    expect(screen).toContain('QUESTION main-1 #1: Merge the change?');
    expect(screen).toContain('> Why now?\n> What does it cost?');
    expect(await lastQuestion('main-1')).toMatchObject({ number: 1, to: 'main', answered: false });
    expect(await shown('ops')).not.toContain('QUESTION');

    const answer = path.join(workspace, 'answer.md');
    fs.writeFileSync(answer, 'Because it is ready.\n\n- It costs nothing.\n');
    const run = await afx('main', 'attention', 'answer', 'main-1', '1', '--file', answer);
    expect(run, run.output).toMatchObject({ code: 0, output: expect.stringContaining('Answered question 1 on main-1') });

    expect(await qa('main-1')).toMatchObject([
      { kind: 'asked', number: 1, markdown: 'Why now?\nWhat does it cost?', answered: true, delivery: 'delivered' },
      { kind: 'answer', number: 1, name: 'main', markdown: 'Because it is ready.\n\n- It costs nothing.' },
    ]);
    const show = await afx('main', 'attention', 'show', 'main-1');
    expect(show.code, show.output).toBe(0);
    expect(show.output).toContain('main-1 (open)');
    expect(show.output).toContain("main's answer to question 1");
    expect(fs.readFileSync(file(), 'utf8')).toBe(FILE);
  }, 120_000);

  it('waits while the architect has a half-typed line, and is delivered once it is gone', async () => {
    await draw('main', CLAUDE_DRAFT);
    await ask('main-1', 'And if we wait?');
    await tower.waitUntil(async () => (await lastQuestion('main-1'))?.deliveryReason === 'busy:user-text', 15_000, 'the question to be held');
    // Past the inbox's next tries, nothing has been written on the line.
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    expect(await lastQuestion('main-1')).toMatchObject({ number: 2, delivery: 'held' });
    expect(await shown('main')).not.toContain('And if we wait?');

    await draw('main', CLAUDE_CLEAN);
    await delivered('main-1');
    await tower.waitUntil(async () => (await shown('main')).includes('> And if we wait?'), 15_000, "the question to show in main's terminal");
  }, 120_000);

  it("the command refuses, in words, what it cannot answer", async () => {
    const none = await afx('main', 'attention', 'answer', 'main-1', '9', 'Because.');
    expect(none).toMatchObject({ code: 1, output: expect.stringContaining('Item main-1 has no question #9, so the answer was not recorded.') });
    const stranger = await afx('nobody', 'attention', 'answer', 'main-1', '1', 'Because.');
    expect(stranger).toMatchObject({ code: 1, output: expect.stringContaining("No architect named 'nobody' is registered in this workspace") });
  }, 60_000);

  it('answered again, by anyone: the command says it replaces the earlier answer, and show marks that one superseded (Issue #2248)', async () => {
    const run = await afx('ops', 'attention', 'answer', 'main-1', '1', 'Because it is ready. It costs one review.');
    expect(run, run.output).toMatchObject({
      code: 0,
      output: expect.stringContaining('Answered question 1 on main-1. It replaces the earlier answer, which now shows as superseded on the item.'),
    });
    const answers = (await qa('main-1')).filter((e) => e.kind === 'answer');
    expect(answers.map((e) => [e.kind === 'answer' && e.name, 'superseded' in e])).toEqual([['main', true], ['ops', false]]);

    const show = await afx('main', 'attention', 'show', 'main-1');
    expect(show.code, show.output).toBe(0);
    expect(show.output).toMatch(/main's answer to question 1, \d{4}-\d\d-\d\d \d\d:\d\d UTC \(superseded\):\n {2}Because it is ready\./);
    expect(show.output).toMatch(/ops's answer to question 1, \d{4}-\d\d-\d\d \d\d:\d\d UTC:\n {2}Because it is ready\. It costs one review\./);
    // Question 2 has no answer yet: nothing of question 1's replaces anything of it.
    expect(show.output).not.toMatch(/to question 2[^\n]*superseded/);
    expect(fs.readFileSync(file(), 'utf8')).toBe(FILE);
  }, 60_000);

  it("with the hub's terminal stopped, another architect's item still takes a question and its answer", async () => {
    const hub = await terminalOf('main');
    const stopped = await fetch(`${tower.base}/api/terminals/${hub}`, { method: 'DELETE' });
    expect(stopped.status).toBeLessThan(300);
    await tower.waitUntil(async () => (await terminalOf('main')) === null, 15_000, "the hub's terminal to stop");

    await draw('ops', CLAUDE_CLEAN);
    await ask('ops-2', 'Is it safe?');
    await delivered('ops-2');
    await tower.waitUntil(async () => (await shown('ops')).includes('> Is it safe?'), 15_000, "the question to show in ops's terminal");
    const run = await afx('ops', 'attention', 'answer', 'ops-2', '1', 'Yes.');
    expect(run.code, run.output).toBe(0);
    expect((await qa('ops-2')).at(-1)).toMatchObject({ kind: 'answer', name: 'ops', markdown: 'Yes.' });
    expect(fs.readFileSync(file(), 'utf8')).toBe(FILE);
  }, 120_000);
});
