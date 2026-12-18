/**
 * Spec 2296: the Machine Manager is told what changed on the Attention page, on a trial Tower with the stand-in
 * Machine Manager, a real workspace and its Decisions file edited by hand, with no page open.
 *
 * - What Tower wrote for its launch still leads it to notify: its role weighs each change against the rules, and
 *   the afx skill beside it has the command.
 * - Stopped, changed several times: changes that ride along (Issue #2448: a workspace looked at for the first
 *   time, a ruling with a listed word) write nothing; an item filed that waits on the person writes one held
 *   message, which names everything and quotes the person's rule.
 * - Turned off in the machine config with one held, changed, turned on: the old one is withdrawn, and the
 *   next names everything.
 * - Every other kind of change on an item or a request, made one at a time, is in the held message within 30 s of
 *   being made: edited, a question asked and answered, a request sent, answered, replied to, tracked and ended. On
 *   POSIX also a file that cannot be read, and can be read again.
 * - A notification about an item, by the code that message gives it, reaches a page over Tower's event stream.
 * - Started: that one message is delivered onto its prompt, through the render gate. Then an edit by hand,
 *   and a request that was sent and answered, ride along: nothing is written for them until an item is filed,
 *   and they come in the message that wakes it.
 * - The Machine Manager runs the built `afx notify` in its terminal, with the code from that message.
 *
 * The last three tests need a stand-in named `claude`, whose screen the gate can read: a shell script, so POSIX only.
 * On Windows the held message is checked.
 *
 * On demand, after `pnpm build`, never in porch's tests check:
 *
 *   pnpm exec vitest run --config vitest.e2e.config.ts \
 *     src/agent-farm/__tests__/spec-2296-manager-told.e2e.test.ts
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DecisionRequests, MachineManagerState, NotificationTakeResponse, NotifyResponse } from '@cluesmith/codev-types';
import { NOTIFICATION_RULES_FILE } from '../servers/attention/rules.js';
import { DEFAULT_DECISIONS_FILE } from '../servers/decisions/file.js';
import { attentionItemCode } from '../utils/attention-item-code.js';
import { writeAttentionChangesConfig } from './helpers/attention-changes-config.js';
import { claudeNamedStub, TestTower } from './helpers/machine-manager-test-tower.js';
import { encodeWorkspacePath } from './helpers/tower-test-utils.js';
import { makeWorkspace } from './helpers/two-towers.js';

const WINDOWS = process.platform === 'win32';
/** The spec's bound on a change reaching the inbox when no message was sent in the last minute. */
const TOLD_MS = 30_000;
/** The same when one was. */
const TOLD_NEXT_MS = 90_000;
const RULE = 'Notify me whenever any attention request comes in.';

interface Mail {
  id: string;
  workspace_path: string | null;
  to_agent: string;
  status: string;
  formatted_message: string;
}

const block = (id: string, title: string, word = ''): string =>
  `### ${id} · 2026-12-14 9:45 am PT · ${title}\n\n- **Context:** it is ready.\n\n**Your word:** \`yes\` / \`no\`\n${word === '' ? '' : `\n${word}\n`}`;

describe('Spec 2296 — the Machine Manager is told of Attention changes, end to end', () => {
  let root = '';
  let tower: TestTower;
  let shop = '';

  const write = (...blocks: string[]): void =>
    fs.writeFileSync(path.join(shop, DEFAULT_DECISIONS_FILE), `# Decisions\n\n_Zone: PT_\n\n## Open\n\n${blocks.join('\n')}\n\n## Ruled\n`);
  const mail = (): Mail[] => tower.query<Mail>("SELECT * FROM mailbox WHERE from_agent = 'af-attention' ORDER BY rowid");
  const held = (): Mail[] => mail().filter((row) => row.status === 'held');
  const delivered = (): Mail[] => mail().filter((row) => row.status === 'delivered');
  const stateIs = (name: MachineManagerState['state']): Promise<void> =>
    tower.waitUntil(async () => (await tower.json<MachineManagerState>('/api/machine-manager')).state === name, 30_000, `the Machine Manager to be ${name}`);
  /** Comparisons found `what` on `itemId`, and it is not yet told. */
  const untold = (what: string, itemId: string): Promise<void> =>
    tower.waitUntil(
      () => tower.query("SELECT 1 FROM attention_changes WHERE what = ? AND item_id = ? AND told_at IS NULL", what, itemId).length > 0,
      TOLD_MS,
      `an untold change ${what} on ${itemId || 'the workspace'}`,
    );
  /** Long enough for the changes found to have gathered, had they woken the Machine Manager. */
  const gathered = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 12_000));
  const heldNames = (...words: string[]): Promise<void> =>
    tower.waitUntil(() => held().some((row) => words.every((word) => row.formatted_message.includes(word))), TOLD_MS, `a held message with ${words.join(', ')}`);

  /** A held message with a line that names `name` and says `word`: each change is checked on its item's own line. */
  const heldLine = (name: string, word: string): Promise<void> =>
    tower.waitUntil(
      () => held().some((row) => row.formatted_message.split('\n').some((line) => line.includes(name) && line.includes(word))),
      TOLD_MS,
      `a held line on ${name} that says ${word}`,
    );

  async function post<T = unknown>(route: string, body: unknown): Promise<T> {
    const res = await fetch(`${tower.base}/workspace/${encodeWorkspacePath(shop)}/api/decisions/${route}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    expect(res.ok, `${route}: ${await res.clone().text()}`).toBe(true);
    return (await res.json()) as T;
  }

  beforeAll(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codev-2296-')));
    const bin = path.join(root, 'bin');
    fs.mkdirSync(bin);
    tower = await TestTower.create(WINDOWS ? {} : { CODEV_TOWER_MACHINE_MANAGER_COMMAND: claudeNamedStub(bin) });
    writeAttentionChangesConfig(tower.home, true);
    tower.bootScreen('ready');
    fs.writeFileSync(path.join(tower.machineManagerHome, NOTIFICATION_RULES_FILE), `${RULE}\n`);
    await tower.start();

    const inert = path.join(root, 'inert-agent.mjs');
    fs.writeFileSync(inert, 'setInterval(() => {}, 1000);\n');
    shop = makeWorkspace(path.join(root, 'shop'), `${process.execPath} ${inert}`);
    fs.mkdirSync(path.dirname(path.join(shop, DEFAULT_DECISIONS_FILE)), { recursive: true });
    write(block('main-1', 'Ship it?'), block('main-2', 'Which cover to print'));
    await tower.waitUntil(() => tower.runs().length > 0, 30_000, 'the stand-in Machine Manager to run');
    await tower.post('/api/machine-manager/stop');
    await stateIs('stopped');
    await tower.post(`/api/workspaces/${encodeWorkspacePath(shop)}/activate`);
  }, 120_000);

  afterAll(async () => {
    if (tower?.handle && shop) {
      // Its architect's shellper outlives Tower: stop the workspace first.
      await fetch(`${tower.base}/api/workspaces/${encodeWorkspacePath(shop)}/deactivate`, { method: 'POST' }).catch(() => undefined);
    }
    await tower?.destroy();
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }, 120_000);

  it("what it was given at its launch still leads it to notify: judgment in its role, the how in the afx skill beside it", () => {
    const home = tower.machineManagerHome;
    const role = fs.readFileSync(path.join(home, '.machine-manager-role.md'), 'utf8').replace(/\s+/g, ' ');
    expect(role).toMatch(/weigh each change against the rules, those riding along too: .*? A match gets one notification/);
    expect(role).toMatch(/check it is still open with `afx machine attention`/);
    expect(role).toMatch(/are in the `afx` skill/);
    for (const provider of ['.claude', '.codex']) {
      const skill = fs.readFileSync(path.join(home, provider, 'skills', 'afx', 'SKILL.md'), 'utf8');
      expect(skill).toContain('## afx notify');
      expect(skill).toContain('afx notify --item <code> "<text>"');
    }
  });

  it('stopped: what rides along writes nothing; what wakes it waits in one message with the rest, the rule quoted', async () => {
    await untold('first', '');
    write(block('main-1', 'Ship it?', '`yes`'), block('main-2', 'Which cover to print'));
    await untold('ruled', 'main-1');
    await gathered();
    expect(mail()).toEqual([]);
    write(block('main-2', 'Which cover to print'), block('main-3', 'Rename the shop?'));
    await heldNames(
      'WAITING [', 'decision main-3 · filed, waits on the person: "Rename the shop?"',
      'ALSO shop · looked at for the first time: 2 open, 2 wait on the person', 'decision main-1 · ruled `yes`, then closed',
    );

    const rows = held();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ workspace_path: null, to_agent: 'manager' });
    expect(rows[0].formatted_message).toContain(`> ${RULE}`);
    expect(rows[0].formatted_message).toContain('Waiting on the person now: 2.');
    expect(rows[0].formatted_message).toContain(`[${attentionItemCode(shop, 'main-3')}]`);
    expect(delivered()).toEqual([]);
  }, 120_000);

  it('turned off with one held: it is withdrawn; turned on, the next names everything', async () => {
    const [old] = held();
    writeAttentionChangesConfig(tower.home, false);
    await tower.waitUntil(() => held().length === 0, TOLD_MS, 'the held message to be withdrawn');
    write(block('main-2', 'Which cover to print'), block('main-3', 'Rename the shop?'), block('main-4', 'Paint the door?'));
    await new Promise((resolve) => setTimeout(resolve, 12_000)); // two comparisons, had it been on
    expect(held()).toEqual([]);
    writeAttentionChangesConfig(tower.home, true);
    await heldNames('looked at for the first time', 'main-1', 'main-3', 'decision main-4 · filed');
    expect(held()).toHaveLength(1);
    expect(mail().find((row) => row.id === old.id)?.status).toBe('dismissed');
  }, 120_000);

  // Stopped still, so each change waits in the one held message, and each is timed from the moment it is made.
  const OPEN = [block('main-2', 'Which cover to print'), block('main-3', 'Rename the shop?'), block('main-4', 'Paint the door?')];
  const PAPER = block('main-5', 'Order more paper, and ink?');

  it('every other kind of change on an item or a request is in the inbox within 30 s of being made', async () => {
    write(...OPEN, block('main-5', 'Order more paper?'));
    await heldLine('decision main-5 ', 'filed');
    write(...OPEN, PAPER);
    await heldLine('decision main-5 ', 'edited');
    await post('ask', { id: 'main-5', question: 'Which paper?', requestId: 'press-ask-1' });
    await heldLine('decision main-5 ', 'the person asked a question');
    await post('answer', { id: 'main-5', number: 1, answer: 'The heavy one.', from: 'main' });
    await heldLine('decision main-5 ', 'answered by main');

    const { id } = await post<{ id: string }>('requests', { text: 'Check the backup', requestId: 'press-backup-1' });
    const request = `[${attentionItemCode(shop, id)}] shop · request `;
    await heldLine(request, 'sent');
    await post('answer', { id, number: 1, answer: 'It ran.', from: 'main' });
    await heldLine(request, 'answered by main');
    await post('requests', { id, text: 'Run it again tonight?', requestId: 'press-backup-2' });
    await heldLine(request, 'the person replied');
    await post('requests/track', { id });
    await heldLine(request, 'the person tracked it');
    await post('requests/done', { id });
    await heldLine(request, 'ended, no longer tracked');

    expect(held()).toHaveLength(1);
    expect(delivered()).toEqual([]);
  }, 300_000);

  // chmod does not stop a read on Windows, nor for root.
  it.skipIf(WINDOWS || process.getuid?.() === 0)('a file that cannot be read, and can be read again, each within 30 s', async () => {
    // A new file each time (written aside, then renamed over), so the read is not answered from the parse cache.
    const replace = (mode: number): void => {
      const file = path.join(shop, DEFAULT_DECISIONS_FILE);
      const aside = `${file}.next`;
      fs.writeFileSync(aside, `# Decisions\n\n_Zone: PT_\n\n## Open\n\n${[...OPEN, PAPER].join('\n')}\n\n## Ruled\n`);
      fs.chmodSync(aside, mode);
      fs.renameSync(aside, file);
    };
    try {
      replace(0o000);
      await heldLine('shop · ', 'its Decisions file cannot be read');
    } finally {
      replace(0o644);
    }
    await heldLine('shop · ', 'its Decisions file can be read again');
    // A file that could not be read closed nothing.
    const lines = held()[0].formatted_message.split('\n');
    for (const id of ['main-2', 'main-3', 'main-4', 'main-5']) {
      expect(lines.filter((line) => line.includes(`decision ${id} `) && line.includes('closed'))).toEqual([]);
    }
    expect(held()).toHaveLength(1);
  }, 120_000);

  it('a notification about an item, by its code in the message: a page hears of it, takes it and reports it', async () => {
    const code = /\[([0-9a-f]{8})\] shop · decision main-4 /.exec(held()[0].formatted_message)?.[1];
    const send = async (method: string, route: string, body: unknown): Promise<unknown> => {
      const res = await fetch(`${tower.base}${route}`, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      expect(res.ok, `${route}: ${await res.clone().text()}`).toBe(true);
      return res.json();
    };
    await send('PUT', '/api/notifications/targets/a-browser-1', { on: true, name: 'Chrome on Mac' });
    const page = new AbortController();
    let heard = '';
    const events = await fetch(`${tower.base}/api/events`, { signal: page.signal });
    const listening = (async () => {
      for await (const chunk of events.body!) heard += Buffer.from(chunk).toString('utf8');
    })().catch(() => undefined); // ended by the abort
    try {
      const sending = send('POST', '/api/notifications', { from: 'manager', item: code, text: 'The door needs a colour' }) as Promise<NotifyResponse>;
      await tower.waitUntil(() => heard.includes('notification-waiting'), 5_000, 'the page to hear of it');
      expect(heard).not.toContain('colour');
      const taken = (await send('POST', '/api/notifications/take', { browser: 'a-browser-1', name: 'Chrome on Mac', as: 'browser-tab' })) as NotificationTakeResponse;
      expect(taken).toMatchObject({ manager: 'not-listening', notifications: [{ title: 'shop · main-4', text: 'The door needs a colour', item: 'main-4' }] });
      await send('POST', `/api/notifications/${taken.notifications[0].id}/report`, { browser: 'a-browser-1', state: 'shown' });
      expect(await sending).toEqual({ ok: true, id: taken.notifications[0].id, state: 'shown', shown: [{ name: 'Chrome on Mac', channel: 'browser-tab' }], targets: 1 });
    } finally {
      page.abort();
      await listening;
    }
    expect(tower.log()).toContain(`from manager, item ${code}`);
    expect(tower.log()).not.toContain('colour');
  }, 60_000);

  it.skipIf(WINDOWS)('started: one message is delivered onto its prompt, and the withdrawn one never', async () => {
    const [waiting] = held();
    await tower.post('/api/machine-manager/start');
    await tower.waitUntil(() => delivered().length > 0, 60_000, 'the held message to be delivered');
    expect(delivered().map((row) => row.id)).toEqual([waiting.id]);
    // And the message itself gives the line to run, with the code of each item.
    expect(delivered()[0].formatted_message).toContain('If a change above matches a rule, run: afx notify --item <its code in brackets>');
    await tower.waitUntil(
      () => tower.query<{ n: number }>('SELECT COUNT(*) AS n FROM attention_changes WHERE told_at IS NULL')[0].n === 0,
      TOLD_MS,
      'the changes to be told',
    );
  }, 120_000);

  it.skipIf(WINDOWS)('then a file edited by hand, and a request answered, ride along in the message an item filed wakes', async () => {
    tower.command('screen:ready');
    const open = [block('main-2', 'Which cover to print?'), block('main-3', 'Rename the shop?'), block('main-4', 'Paint the door?')];
    write(...open);
    await post('requests', { text: 'Look into the nightly failure', requestId: 'press-1' });
    const res = await fetch(`${tower.base}/workspace/${encodeWorkspacePath(shop)}/api/decisions/requests`);
    const { requests } = (await res.json()) as { requests: DecisionRequests };
    const [request] = requests.open;
    await post('answer', { id: request.id, number: 1, answer: 'A full disk.', from: 'main' });
    await untold('edited', 'main-2');
    await untold('answered', request.id);
    await gathered();
    expect(delivered()).toHaveLength(1);
    expect(held()).toEqual([]);

    write(...open, block('main-6', 'Hang the sign?'));
    await tower.waitUntil(() => delivered().length > 1, TOLD_NEXT_MS + 10_000, 'the next message to be delivered');
    const { formatted_message: text } = delivered()[1];
    expect(text).toMatch(/^1\. WAITING \[\w+\] shop · decision main-6 · filed, waits on the person: "Hang the sign\?"$/m);
    expect(text).toContain('ALSO [');
    expect(text).toContain('decision main-2 · edited, waits on the person: "Which cover to print?"');
    expect(text).toContain(`[${attentionItemCode(shop, request.id)}] shop · request · sent, then answered by main, waits on the person: "Look into the nightly failure"`);
    expect(text).not.toContain('main-3');
    expect(text).toContain('Waiting on the person now: 5.');
    expect(tower.log()).not.toContain('nightly failure'); // what is logged holds no words
  }, 150_000);

  it.skipIf(WINDOWS)('then it notifies the person with `afx notify`, by the code in that message', async () => {
    const code = /\[([0-9a-f]{8})\] shop · request /.exec(delivered()[1].formatted_message)?.[1];
    const result = path.join(tower.machineManagerHome, 'stub-afx.json');
    const afx = async (...args: string[]): Promise<{ status: number; stdout: string; stderr: string }> => {
      fs.rmSync(result, { force: true });
      tower.command(`afx:${JSON.stringify(args)}`);
      await tower.waitUntil(() => fs.existsSync(result), 30_000, `afx ${args[0]} to finish`);
      return JSON.parse(fs.readFileSync(result, 'utf8')) as { status: number; stdout: string; stderr: string };
    };
    // a-browser-1 is on, and no page is open in it.
    expect(await afx('notify', '--item', code!, "It's answered: a `full` disk")).toMatchObject({
      status: 0, stdout: 'Waiting: no open Tower page has shown it. It shows when one opens, for up to 24 hours.\n',
    });
    expect(tower.query('SELECT sender, item_id, title, text FROM notifications ORDER BY rowid').at(-1)).toMatchObject({
      sender: 'manager', item_id: expect.stringMatching(/^request\./), title: 'shop · request: Look into the nightly failure', text: "It's answered: a `full` disk",
    });
    const { status, stdout } = await afx('notify', '--status');
    expect(status).toBe(0);
    expect(stdout).toContain('Chrome on Mac: turned on');
    expect(stdout).toContain('More may be sent now: 8.');
    expect(await afx('notify', '--item', '00000000')).toMatchObject({ status: 1, stderr: expect.stringContaining('No item on the Attention page has the code 00000000') });
  }, 120_000);
});
