/**
 * Spec 2320, the whole path on a trial Tower: the setting in the machine's config, the dialog in a real
 * terminal, the program behind it receiving the keys, and what the person is told.
 *
 * The program is a stand-in (`helpers/account-dialog-stand-in.mjs`) launched under a command named
 * `claude`; no real Claude Code runs and no real login is read. The Tower is a throwaway on its own port,
 * agent-farm directory, socket directory and HOME, with a check every second in place of ten.
 *
 * After `pnpm build`, never in porch's tests check:
 *
 *   pnpm exec vitest run --config vitest.e2e.config.ts \
 *     src/agent-farm/__tests__/spec-2320-account-dialog.e2e.test.ts
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { claudeNamedStub, TestTower } from './helpers/machine-manager-test-tower.js';

const STAND_IN = path.join(path.dirname(fileURLToPath(import.meta.url)), 'helpers', 'account-dialog-stand-in.mjs');
const LISTED = 'robin@example.com';
const DOWN = '\x1b[B';
const FOUR = [DOWN, DOWN, DOWN, '\r'];
/** Longer than several checks: what has not happened by then is not going to. */
const SEVERAL_CHECKS_MS = 4_000;

interface Key { t: number; data: string; mark: number; cols: number; shown: string }

describe.skipIf(process.platform === 'win32')('Spec 2320 — Tower answers the account dialog, on a trial Tower', () => {
  let tower: TestTower;
  let claude = '';
  let root = '';
  const notices: string[] = [];
  const events = new AbortController();

  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const machineConfig = () => path.join(tower.home, '.codev', 'config.json');
  const set = (accounts: string[] | null): void => {
    fs.mkdirSync(path.dirname(machineConfig()), { recursive: true });
    const tower2 = accounts === null ? {} : { claudeAccountDialog: { choose: "Continue, and don't ask again", accounts } };
    fs.writeFileSync(machineConfig(), JSON.stringify({ tower: tower2 }));
  };

  async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
    const res = await fetch(`${tower.base}${url}`, {
      method, headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    expect(res.status, `${method} ${url}: ${text}`).toBeLessThan(300);
    return (text === '' ? undefined : JSON.parse(text)) as T;
  }

  /** A terminal running the stand-in. */
  async function terminal(name: string, options: { cols?: number; env?: Record<string, string> } = {}) {
    const dir = path.join(root, name);
    fs.mkdirSync(dir);
    const { id } = await request<{ id: string }>('POST', '/api/terminals', {
      command: claude, args: [], cwd: dir, cols: options.cols ?? 120, rows: 40, label: name,
      env: { ...process.env, STAND_IN_DIR: dir, ...options.env },
    });
    const keys = (): Key[] => {
      try {
        return fs.readFileSync(path.join(dir, 'keys.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Key);
      } catch {
        return [];
      }
    };
    return {
      id,
      keys,
      sent: () => keys().map((key) => key.data),
      tell: async (what: string) => {
        fs.writeFileSync(path.join(dir, 'command'), what);
        await tower.waitUntil(() => !fs.existsSync(path.join(dir, 'command')), 5_000, 'the stand-in to take its command');
      },
      info: () => request<{ cols: number; rows: number; status: string }>('GET', `/api/terminals/${id}`),
      record: () => fs.readFileSync(path.join(tower.agentFarmDir, 'logs', `account-dialog-${id}.log`), 'utf8'),
      end: () => request('DELETE', `/api/terminals/${id}`),
    };
  }

  const answered = (one: { sent(): string[] }, what: string) =>
    tower.waitUntil(() => one.sent().length >= 4, 20_000, `${what} to be answered`);

  async function listen(): Promise<void> {
    const res = await fetch(`${tower.base}/api/events`, { headers: { Accept: 'text/event-stream' }, signal: events.signal });
    const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    void (async () => {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) return;
          buffer += value;
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';
          for (const line of lines) {
            if (!line.startsWith('data:')) continue;
            const event = JSON.parse(line.slice(5)) as { type?: string; title?: string; body?: string };
            if (event.type === 'account-dialog') notices.push(`${event.title}: ${event.body}`);
          }
        }
      } catch { /* ended by the test */ }
    })();
  }

  beforeAll(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2320-e2e-')));
    claude = claudeNamedStub(root, STAND_IN);
    const manager = path.join(root, 'manager');
    fs.mkdirSync(manager);
    tower = await TestTower.create({
      CODEV_ACCOUNT_DIALOG_CHECK_MS: '1000',
      CODEV_TOWER_MACHINE_MANAGER_COMMAND: claude,
      STAND_IN_DIR: manager,
      STAND_IN_SHOWS: 'box',
    });
    await tower.start();
    await listen();
  }, 90_000);

  afterAll(async () => {
    events.abort();
    await tower?.destroy();
    fs.rmSync(root, { recursive: true, force: true });
  }, 90_000);

  it('without the setting nothing is sent; with it, the dialog already up gets three Downs and Enter', async () => {
    const one = await terminal('first');
    await pause(SEVERAL_CHECKS_MS);
    expect(one.sent()).toEqual([]);

    set([LISTED]);
    await answered(one, 'the dialog');
    await tower.waitUntil(() => notices.length === 1, 10_000, 'the notice');
    expect(one.sent()).toEqual(FOUR);
    // What the program itself says it had marked when each key arrived.
    expect(one.keys().map((key) => key.mark)).toEqual([0, 1, 2, 3]);
    expect((await one.info()).status).toBe('running');
    expect(notices[0]).toContain('the dialog closed');
    const record = one.record();
    expect(record).toContain(LISTED);
    expect(record).toMatch(/Outcome, .*: closed/);
    expect(fs.statSync(path.join(tower.agentFarmDir, 'logs', `account-dialog-${one.id}.log`)).mode & 0o777).toBe(0o600);
    expect([tower.log(), ...notices].join('\n')).not.toContain('example.com');

    // Back at once: the choice did not hold, so it is left.
    await one.tell('dialog');
    await pause(SEVERAL_CHECKS_MS);
    expect(one.sent()).toEqual(FOUR);
    await one.end();
  }, 60_000);

  it('a phone-width terminal is made wide for the keys and gets its own width back', async () => {
    set([LISTED]);
    const one = await terminal('narrow', { cols: 47 });
    await answered(one, 'the dialog in a narrow terminal');
    expect(one.sent()).toEqual(FOUR);
    expect(one.keys().map((key) => key.cols)).toEqual([168, 168, 168, 168]);
    await tower.waitUntil(async () => (await one.info()).cols === 47, 10_000, 'the width to be put back');
    expect(one.record()).toContain('Widened to 168 columns');
    // Ended before Tower has its outcome, the attempt would end as "the session ended" and halt the next tests.
    await tower.waitUntil(() => /Outcome, .*: closed/.test(one.record()), 10_000, 'the outcome');
    await one.end();
  }, 60_000);

  it('an account that is not listed, a moved mark and a reworded choice get no key', async () => {
    set([LISTED]);
    const other = await terminal('other', { env: { STAND_IN_ACCOUNT: 'sam@example.com' } });
    const reworded = await terminal('reworded', { env: { STAND_IN_SHOWS: 'other' } });
    await reworded.tell(`screen:${JSON.stringify([
      '─'.repeat(100), '  This session belongs to another account', '', '  Started as    dana@example.org', `  Logged in as  ${LISTED}`, '',
      '  ❯ Exit Claude Code', '    Change login', `    Copy to ${LISTED} and continue`, `    Continue for now for dana@example.org → ${LISTED}`,
      '', '  enter to confirm · esc to exit',
    ])}`);
    const moved = await terminal('moved', { env: { STAND_IN_SHOWS: 'other' } });
    set(null);
    await moved.tell('dialog');
    await request('POST', `/api/terminals/${moved.id}/write`, { data: DOWN });
    await tower.waitUntil(() => moved.sent().length === 1, 5_000, 'the person\'s own Down');
    set([LISTED]);
    // Past the 5 seconds without input too, so it is the mark that keeps Tower away.
    await pause(5_000 + SEVERAL_CHECKS_MS);
    expect(other.sent()).toEqual([]);
    expect(reworded.sent()).toEqual([]);
    expect(moved.sent()).toEqual([DOWN]);
    for (const one of [other, reworded, moved]) await one.end();
  }, 60_000);

  it('a message waits at the Machine Manager\'s dialog and is delivered once Tower has answered it', async () => {
    const dir = path.join(root, 'manager');
    const keys = () => (fs.existsSync(path.join(dir, 'keys.jsonl')) ? fs.readFileSync(path.join(dir, 'keys.jsonl'), 'utf8') : '');
    set(null);
    fs.writeFileSync(path.join(dir, 'command'), 'dialog');
    await tower.waitUntil(() => !fs.existsSync(path.join(dir, 'command')), 5_000, 'the dialog');
    await pause(1_000);
    const sent = await request<{ ok: boolean }>('POST', '/api/send', { to: 'manager', message: 'spec 2320 says hello', from: 'a-test' });
    expect(sent.ok).toBe(true);
    await pause(SEVERAL_CHECKS_MS);
    expect(keys()).toBe('');

    set([LISTED]);
    await tower.waitUntil(() => keys().includes('spec 2320 says hello'), 60_000, 'the message');
    const got = keys().trim().split('\n').map((line) => JSON.parse(line) as Key);
    expect(got.slice(0, 4).map((key) => key.data)).toEqual(FOUR);
    // Nothing of the message went into the dialog: all of it came while the input box was up.
    expect(got.slice(4).every((key) => key.shown === 'box')).toBe(true);
  }, 120_000);

  it('Issue #2382: at 61 columns, takes "Continue" on the confirming screen too, wide, and gives the width back', async () => {
    set([LISTED]);
    const logFrom = tower.log().length;
    const one = await terminal('confirming', { cols: 61, env: { STAND_IN_AFTER: 'confirm' } });
    await tower.waitUntil(() => one.sent().length >= 6, 20_000, 'both screens to be answered');
    await tower.waitUntil(() => notices.some((text) => text.includes(`terminal ${one.id}: answered, and the dialog closed`)), 10_000, 'the notice');
    // What the program itself had on its screen, and marked, when each key arrived.
    expect(one.keys().map((key) => [key.data, key.shown, key.mark, key.cols])).toEqual([
      [DOWN, 'dialog', 0, 168], [DOWN, 'dialog', 1, 168], [DOWN, 'dialog', 2, 168], ['\r', 'dialog', 3, 168],
      ['\x1b[A', 'confirm', 1, 168], ['\r', 'confirm', 0, 168],
    ]);
    await tower.waitUntil(async () => (await one.info()).cols === 61, 10_000, 'the width to be put back');
    await pause(SEVERAL_CHECKS_MS);
    expect(one.sent()).toHaveLength(6);
    expect(one.record()).toMatch(/Claude Code asks to confirm[\s\S]*Up, with the mark on "Go Back"[\s\S]*Enter, with the mark on "Continue"[\s\S]*Outcome, .*: closed/);
    expect(tower.log().slice(logFrom)).toContain(`(terminal ${one.id}): "Continue, and don't ask again" taken, outcome closed`);
    await one.end();
  }, 60_000);

  it('after an answer that did not close the dialog, no other terminal is answered; nothing keeps the stop waiting', async () => {
    set([LISTED]);
    const logFrom = tower.log().length;
    const stays = await terminal('stays', { env: { STAND_IN_AFTER: 'dialog' } });
    await answered(stays, 'the dialog that stays');
    const next = await terminal('next');
    await tower.waitUntil(() => notices.some((text) => text.includes('still on the screen')), 60_000, 'the notice that it stayed');
    await pause(SEVERAL_CHECKS_MS);
    expect(stays.sent()).toEqual(FOUR);
    expect(next.sent()).toEqual([]);
    // This case's own halt, after its own terminal, said for the next one: not a line an earlier case left.
    expect(tower.log().slice(logFrom)).toContain(`(terminal ${next.id}) is left to a person: Tower stopped answering after terminal ${stays.id}`);

    const began = Date.now();
    await tower.stop();
    expect(Date.now() - began).toBeLessThan(15_000);
  }, 120_000);
});
