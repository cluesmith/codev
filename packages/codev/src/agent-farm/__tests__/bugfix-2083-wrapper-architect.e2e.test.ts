/**
 * Issue #2083, end to end: an architect started through a wrapper script.
 *
 * A scratch Tower (isolated HOME, state, sockets and port — never the machine's own Tower)
 * activates a workspace whose `shell.architect` is a real script on disk, `start-agent.sh claude`.
 * Tower launches the script, so the architect's running command is the wrapper, which names no
 * harness. Before the fix every message to it was held `no-profile`; the harness named in
 * `shell.architectHarness` was never consulted.
 *
 * The wrapper stands in for one that execs the harness: it turns its terminal into an echo line
 * (`stty raw -echo; exec cat`), so the test can draw the Claude composer the render gate reads
 * and see the delivered bytes come back. No real harness runs.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  activateWorkspace,
  cleanupAllTerminals,
  cleanupTestWorkspace,
  createTestWorkspace,
  encodeWorkspacePath,
  getWorkspaceState,
  startTower,
  waitFor,
  type TowerHandle,
} from './helpers/tower-test-utils.js';

const PORT = 14830;
const ESC = '\x1b';
/** What the wrapper prints once its line is raw: bytes written before then would be echoed by the tty. */
const WRAPPER_READY = 'wrapper ready';
/** A clean Claude composer: the marker and a dim placeholder, closed by its rule line. */
const CLEAN_COMPOSER = `${ESC}[2J${ESC}[H❯ ${ESC}[2mTry "fix the flaky test"${ESC}[0m\r\n${'─'.repeat(22)}\r\n`;

interface SendAnswer {
  ok: boolean;
  delivered?: boolean;
  held?: boolean;
  reason?: string | null;
  mailboxId?: string;
}

describe('Issue #2083: mail to an architect behind a wrapper script (scratch Tower)', () => {
  let tower: TowerHandle;
  let home: string;
  const workspaces: string[] = [];
  /** Tower's own output, for the message when a wait below runs out. */
  let towerLog = '';

  beforeAll(async () => {
    // Its own HOME: the machine config (~/.codev/config.json) is a layer of every workspace's
    // config, and the developer's own must not name an architect harness for this test.
    home = mkdtempSync(join(tmpdir(), 'bugfix-2083-home-'));
    tower = await startTower(PORT, { HOME: home }, { onOutput: (chunk) => { towerLog += chunk; } });
  }, 60_000);

  afterAll(async () => {
    for (const ws of workspaces) {
      await fetch(`http://localhost:${PORT}/api/workspaces/${encodeWorkspacePath(ws)}/deactivate`, { method: 'POST' }).catch(() => {});
    }
    await cleanupAllTerminals(PORT);
    await tower?.stop();
    for (const ws of workspaces) cleanupTestWorkspace(ws);
    rmSync(home, { recursive: true, force: true });
  });

  /** A workspace whose architect is `<ws>/start-agent.sh claude`, with `architectHarness` when given. */
  function wrapperWorkspace(architectHarness?: string): { ws: string; wrapper: string } {
    const ws = realpathSync(createTestWorkspace());
    workspaces.push(ws);
    const wrapper = join(ws, 'start-agent.sh');
    writeFileSync(wrapper, `#!/bin/sh\nstty raw -echo 2>/dev/null\nprintf '${WRAPPER_READY}\\r\\n'\nexec cat\n`, { mode: 0o755 });
    writeConfig(ws, wrapper, architectHarness);
    return { ws, wrapper };
  }

  function writeConfig(ws: string, wrapper: string, architectHarness?: string): void {
    writeFileSync(join(ws, '.codev', 'config.json'), JSON.stringify({
      shell: { architect: `${wrapper} claude`, ...(architectHarness ? { architectHarness } : {}), builder: 'bash', shell: 'bash' },
    }));
  }

  /** Activate, returning the activate answer's mail notices. */
  async function activate(ws: string): Promise<{ mailNotices?: string[] }> {
    const res = await fetch(`http://localhost:${PORT}/api/workspaces/${encodeWorkspacePath(ws)}/activate`, { method: 'POST' });
    expect(res.ok).toBe(true);
    const body = (await res.json()) as { mailNotices?: string[] };
    return { mailNotices: body.mailNotices };
  }

  async function write(terminalId: string, data: string): Promise<void> {
    const res = await fetch(`http://localhost:${PORT}/api/terminals/${terminalId}/write`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data }),
    });
    expect(res.ok).toBe(true);
  }

  /**
   * Wait for the architect's wrapper to be up, draw a clean composer on it, and give the input
   * settle (300 ms) room to pass; returns its terminal id. The id is read again on every check, so
   * a terminal Tower replaced while starting is followed, and a timeout says what was seen.
   */
  async function drawCleanComposer(ws: string): Promise<string> {
    let terminalId: string | undefined;
    const up = await waitFor(async () => {
      terminalId = (await getWorkspaceState(PORT, ws)).architect?.terminalId;
      return terminalId !== undefined && terminalShows(terminalId, WRAPPER_READY);
    }, 30_000);
    if (!up) {
      const output = terminalId ? await outputOf(terminalId) : '(no architect terminal)';
      throw new Error(
        `the wrapper never printed '${WRAPPER_READY}' (terminal ${terminalId ?? 'none'}).\n` +
        `terminal output:\n${output}\nTower log (tail):\n${towerLog.slice(-4000)}`,
      );
    }
    await write(terminalId!, CLEAN_COMPOSER);
    await new Promise((r) => setTimeout(r, 1500));
    return terminalId!;
  }

  async function send(ws: string, message: string): Promise<SendAnswer> {
    const res = await fetch(`http://localhost:${PORT}/api/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ to: 'architect', message, from: 'bugfix-2083', workspace: ws, fromWorkspace: ws }),
    });
    expect(res.ok).toBe(true);
    return (await res.json()) as SendAnswer;
  }

  async function outputOf(terminalId: string): Promise<string> {
    const res = await fetch(`http://localhost:${PORT}/api/terminals/${terminalId}/output?lines=200`);
    if (!res.ok) return `(output: HTTP ${res.status})`;
    const { lines } = (await res.json()) as { lines: string[] };
    return lines.join('\n');
  }

  async function terminalShows(terminalId: string, text: string): Promise<boolean> {
    return (await outputOf(terminalId)).includes(text);
  }

  it('with shell.architectHarness set, `afx send architect` answers delivered', async () => {
    const { ws } = wrapperWorkspace('claude');
    const { mailNotices } = await activate(ws);
    expect(mailNotices).toBeUndefined();

    const terminalId = await drawCleanComposer(ws);
    const answer = await send(ws, 'wrapped architect, configured harness');

    expect(answer).toMatchObject({ ok: true, delivered: true, held: false });
    expect(await waitFor(() => terminalShows(terminalId, 'wrapped architect, configured harness'), 5_000)).toBe(true);
  }, 60_000);

  it('without it, activation says the mail will be held, the send holds no-profile, and naming the harness later delivers it with no restart', async () => {
    const { ws, wrapper } = wrapperWorkspace();
    const { mailNotices } = await activate(ws);
    expect(mailNotices).toEqual([
      `Messages to architect 'main' will be held (no-profile): Tower cannot identify the agent that "${wrapper}" starts. ` +
      'Set shell.architectHarness in .codev/config.json to the harness it starts (claude or codex).',
    ]);

    const terminalId = await drawCleanComposer(ws);
    const answer = await send(ws, 'held until the harness is named');
    expect(answer).toMatchObject({ ok: true, delivered: false, held: true, reason: 'no-profile' });

    // The owner names the harness. Tower is not restarted and the architect keeps running: the
    // next delivery pass reads the setting and delivers what was held.
    writeConfig(ws, wrapper, 'claude');
    expect(await waitFor(() => terminalShows(terminalId, 'held until the harness is named'), 15_000)).toBe(true);
  }, 60_000);
});
