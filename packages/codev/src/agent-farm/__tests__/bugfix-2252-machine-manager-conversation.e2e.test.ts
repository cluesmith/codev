/**
 * Issue #2252, on a test Tower running the stub Machine Manager harness (`helpers/machine-manager-stub.mjs`):
 *
 * - The issue's case. The harness never writes the conversation it was launched with and moves to
 *   another while running (`switch:<id>`, as a `/clear` or an in-session resume moves claude), and
 *   nothing tells Tower. After a Tower restart, the reconnect finds the one transcript written since
 *   the Machine Manager started: the record takes it, nothing is minted, no process is started, and
 *   a crash relaunch resumes it. This is also what an already-affected machine does once the fix is
 *   installed: its record names a conversation with no transcript.
 * - The restart race. A Restart while another process holds the conversation waits for it to let go,
 *   then resumes it; while one keeps holding it, the Restart fails saying so, the record keeps the
 *   conversation and the holder is left alone.
 *
 * The Tower is a throwaway on its own port, agent-farm directory, socket directory and HOME; none is
 * the live one. The holders are node processes this test starts, whose arguments name the
 * conversation as a harness's would.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { MachineManagerActionResponse } from '@cluesmith/codev-types';
import { TestTower, alive } from './helpers/machine-manager-test-tower.js';
import { encodeClaudeProjectDir } from '../utils/claude-session-discovery.js';

describe.skipIf(process.platform === 'win32')('Issue #2252 — the Machine Manager keeps its conversation, on a test Tower', () => {
  let tower: TestTower;
  let live = '';
  const holders: ChildProcess[] = [];

  const transcript = (sessionId: string) =>
    path.join(tower.home, '.claude', 'projects', encodeClaudeProjectDir(tower.machineManagerHome), `${sessionId}.jsonl`);

  function startHolder(sessionId: string, script: string): ChildProcess {
    const child = spawn(process.execPath, ['-e', script, '--', '--resume', sessionId], { stdio: 'ignore' });
    holders.push(child);
    return child;
  }

  function exited(child: ChildProcess): Promise<void> {
    if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
    return new Promise((resolve) => child.once('exit', () => resolve()));
  }

  beforeAll(async () => {
    tower = await TestTower.create();
    // Like the issue's: the conversation it is launched with is never written.
    fs.mkdirSync(tower.machineManagerHome, { recursive: true });
    fs.writeFileSync(path.join(tower.machineManagerHome, 'stub-mode'), 'no-record');
    await tower.start();
  }, 60_000);

  afterAll(async () => {
    for (const child of holders) {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill();
        await exited(child);
      }
    }
    await tower?.destroy();
  }, 60_000);

  it('a conversation change while running, then a Tower restart: the record regains it, nothing is minted, and a crash relaunch resumes it', async () => {
    await tower.waitUntil(() => tower.runs().length === 1, 15_000, 'the Machine Manager to start');
    const [first] = tower.runs();
    const launched = first.args[first.args.indexOf('--session-id') + 1];
    expect(tower.identity()?.session_id).toBe(launched);
    expect(fs.existsSync(transcript(launched))).toBe(false);

    live = randomUUID();
    tower.command(`switch:${live}`);
    await tower.waitUntil(() => fs.existsSync(transcript(live)), 10_000, 'the harness to move to another conversation');

    await tower.restart();

    expect(tower.identity()?.session_id).toBe(live);
    // Reconnected, not started again: the same process.
    expect(tower.runs()).toHaveLength(1);
    expect(alive(first.pid)).toBe(true);

    tower.command('crash');
    await tower.waitUntil(() => tower.runs().length === 2, 15_000, 'the crash relaunch');
    expect(tower.runs()[1].args.slice(0, 2)).toEqual(['--resume', live]);
    expect(tower.identity()?.session_id).toBe(live);
  }, 90_000);

  it('a Restart while another process holds the conversation waits for it to let go, then resumes it', async () => {
    const before = tower.runs().length;
    startHolder(live, 'setTimeout(() => {}, 3000)');

    const restart = await tower.post<MachineManagerActionResponse>('/api/machine-manager/restart');

    expect(restart.machineManager.state).not.toBe('failed');
    await tower.waitUntil(() => tower.runs().length === before + 1, 15_000, 'the restarted harness to run');
    expect(tower.runs()[before].args.slice(0, 2)).toEqual(['--resume', live]);
    expect(tower.identity()?.session_id).toBe(live);
  }, 60_000);

  it('a Restart while another process keeps holding it fails saying so; the record keeps the conversation; the holder is left alone; a new conversation is the way on', async () => {
    const before = tower.runs().length;
    const other = startHolder(live, 'setInterval(() => {}, 1000)');

    const restart = await tower.post<MachineManagerActionResponse>('/api/machine-manager/restart');

    expect(restart.machineManager.state).toBe('failed');
    expect(restart.machineManager.reason).toMatch(new RegExp(`^its conversation is open in pid ${other.pid}(?: \\(node\\))?, so it was kept and not started\\.\\nEnd that process, or run \`afx manager start --new-conversation\`$`));
    expect(tower.identity()?.session_id).toBe(live);
    expect(alive(other.pid!)).toBe(true);
    expect(tower.runs()).toHaveLength(before);

    // The way on, with the holder still there: a start in a new conversation.
    const start = await tower.post<MachineManagerActionResponse>('/api/machine-manager/start?conversation=new');
    expect(start.machineManager.state).not.toBe('failed');
    await tower.waitUntil(() => tower.runs().length === before + 1, 15_000, 'the started harness to run');
    const args = tower.runs()[before].args;
    expect(args[0]).toBe('--session-id');
    expect(args[1]).not.toBe(live);
    expect(tower.identity()?.session_id).toBe(args[1]);
    expect(alive(other.pid!)).toBe(true);
  }, 60_000);
});
