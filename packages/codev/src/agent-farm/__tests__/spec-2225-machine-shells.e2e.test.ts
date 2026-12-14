/**
 * Spec 2225: machine shells end to end, on a scratch test Tower (its own port, agent-farm directory,
 * socket directory and HOME; the stub Machine Manager), each shell a real `/bin/sh` in a real session
 * process. POSIX only; the Windows half is `spec-2225-machine-shells.windows.test.ts`.
 *
 * Open (`pwd` is the home; the environment), a second; nothing about them is workspace-shaped; a
 * Tower restart keeps both, with the same ids, processes and screens; a shell that exits, one that
 * exits while Tower is stopped and one whose session process is killed go; restarting the Machine
 * Manager leaves them; Close ends a shell's whole tree; `afx rename` inside one; the key and the
 * Host, as for the workspace shell route.
 *
 * Every process signalled here is one this test's Tower started.
 */

import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TOWER_KEY_HEADER, type AddressBookResponse, type MachineShell } from '@cluesmith/codev-types';
import { encodeWorkspacePath, pidsNamingSocketDir } from './helpers/tower-test-utils.js';
import { TestTower, alive, waitUntil } from './helpers/machine-manager-test-tower.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** The built CLI, as a person would run it inside the shell. */
const AFX = path.resolve(HERE, '../../../bin/afx.js');

interface ShellRow { id: string; role_id: string; label: string; cwd: string; shellper_pid: number; workspace_path: string | null }

describe.skipIf(process.platform === 'win32')('Spec 2225 — machine shells on a test Tower', () => {
  let tower: TestTower;
  let one: MachineShell;
  let two: MachineShell;

  async function list(): Promise<MachineShell[]> {
    return (await tower.json<{ shells: MachineShell[] }>('/api/machine-shells')).shells;
  }

  async function open(): Promise<MachineShell> {
    const res = await fetch(`${tower.base}/api/machine-shells`, { method: 'POST' });
    expect(res.status, await res.clone().text()).toBe(201);
    return ((await res.json()) as { shell: MachineShell }).shell;
  }

  async function type(id: string, text: string): Promise<void> {
    const res = await fetch(`${tower.base}/api/terminals/${id}/write`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ data: text }),
    });
    expect(res.status, await res.clone().text()).toBeLessThan(300);
  }

  async function screen(id: string): Promise<string> {
    const res = await fetch(`${tower.base}/api/terminals/${id}/output?lines=500`);
    if (res.status !== 200) return '';
    // Without carriage returns and escape sequences, so a printed line matches `^…$`.
    return ((await res.json()) as { lines: string[] }).lines.join('\n')
      .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\x1b\][^\x07]*\x07/g, '').replace(/\r/g, '');
  }

  async function waitForScreen(id: string, pattern: RegExp, what: string): Promise<RegExpMatchArray> {
    let match: RegExpMatchArray | null = null;
    let last = '';
    try {
      await tower.waitUntil(async () => (match = (last = await screen(id)).match(pattern)) !== null, 15_000, what);
    } catch (err) {
      throw new Error(`${(err as Error).message}\n--- the shell's screen ---\n${JSON.stringify(last.slice(-1_500))}`);
    }
    return match!;
  }

  function shellRows(): ShellRow[] {
    return tower.query<ShellRow>("SELECT * FROM terminal_sessions WHERE workspace_path IS NULL AND type = 'shell' ORDER BY role_id");
  }

  function managerRow(): { id: string; shellper_pid: number } {
    return tower.query<{ id: string; shellper_pid: number }>("SELECT id, shellper_pid FROM terminal_sessions WHERE type = 'machine-manager'")[0];
  }

  function key(): string {
    return fs.readFileSync(path.join(tower.agentFarmDir, 'local-key'), 'utf-8').trim();
  }

  /** A raw request, so no key is added for us. */
  function raw(method: string, target: string, headers: Record<string, string>): Promise<{ status: number; text: string }> {
    return new Promise((resolve, reject) => {
      // A connection of its own each time, as in the routes test: no keep-alive socket reused as Tower closes it.
      const req = http.request({ host: '127.0.0.1', port: tower.port, method, path: target, headers, agent: false }, (res) => {
        let text = '';
        res.setEncoding('utf-8');
        res.on('data', (chunk) => { text += chunk; });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, text }));
      });
      req.on('error', reject);
      req.end();
    });
  }

  beforeAll(async () => {
    tower = await TestTower.create({ SHELL: '/bin/sh', CODEV_ARCHITECT_NAME: 'main' });
    await tower.start();
    await tower.waitUntil(() => tower.machineManagerRows().length > 0, 30_000, 'the Machine Manager to start');
  }, 60_000);

  // A shell a failed case left open is closed here, so the next case starts from the two it expects (#2277).
  afterEach(async () => {
    if (!tower?.handle) return;
    for (const shell of await list()) {
      if (shell.id !== one?.id && shell.id !== two?.id) await fetch(`${tower.base}/api/machine-shells/${shell.id}`, { method: 'DELETE' });
    }
  });

  afterAll(async () => {
    if (!tower) return;
    // Close what is still open while Tower runs; then end anything this Tower's socket directory
    // still names (a shell left by a failed test), once, after Tower has stopped.
    if (tower.handle) {
      for (const shell of await list().catch(() => [])) {
        await fetch(`${tower.base}/api/machine-shells/${shell.id}`, { method: 'DELETE' }).catch(() => undefined);
      }
    }
    const socketDir = tower.socketDir;
    await tower.stop();
    for (const pid of pidsNamingSocketDir(socketDir)) {
      try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ }
    }
    await tower.destroy();
  }, 120_000);

  it('opens a shell in the home directory, with the environment the spec names', async () => {
    one = await open();
    expect(one).toMatchObject({ name: 'Shell 1', state: 'running' });

    await type(one.id, 'pwd\n');
    const homes = [tower.home, fs.realpathSync(tower.home)].map((dir) => dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    await waitForScreen(one.id, new RegExp(`^(${homes.join('|')})$`, 'm'), 'pwd to print the home directory');
    await type(one.id, 'echo "ENV:$SHELLPER_SESSION_ID:$TOWER_PORT:$CODEV_TOWER_PORT:${CODEV_ARCHITECT_NAME-none}:${CODEV_MACHINE_MANAGER-none}:END"\n');
    await waitForScreen(one.id, new RegExp(`^ENV:${one.id}:${tower.port}:${tower.port}:none:none:END$`, 'm'), 'the environment line');

    const rows = shellRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: one.id, workspace_path: null, role_id: 'shell-1', label: 'Shell 1', cwd: tower.home });
    expect(alive(rows[0].shellper_pid)).toBe(true);

    two = await open();
    expect(two.name).toBe('Shell 2');
    await type(two.id, 'echo SECOND-SCREEN\n');
    await waitForScreen(two.id, /^SECOND-SCREEN$/m, "the second shell's echo");
    expect(await list()).toEqual([one, two]);
  }, 60_000);

  it('nothing about them is workspace-shaped, and no read another Tower makes names them', async () => {
    const terminals = await tower.json<{ terminals: Array<{ id: string }> }>('/api/terminals');
    expect(terminals.terminals.map((t) => t.id)).not.toContain(one.id);
    expect(terminals.terminals.map((t) => t.id)).not.toContain(two.id);
    expect((await tower.json<{ workspaces: unknown[] }>('/api/workspaces')).workspaces).toEqual([]);
    expect((await tower.json<{ instances: unknown[] }>('/api/status')).instances).toEqual([]);
    expect((await tower.json<AddressBookResponse>('/api/address-book')).workspaces).toEqual([]);
    expect(tower.query('SELECT workspace_path FROM known_workspaces')).toEqual([]);
    // The sources of another Tower's three reads.
    for (const read of ['/api/machine', '/api/machine/agents', '/api/machine/decisions']) {
      const text = await (await fetch(`${tower.base}${read}`)).text();
      for (const shell of [one, two]) {
        expect(text, read).not.toContain(shell.id);
        expect(text, read).not.toContain(`"${shell.name}"`);
      }
    }
  }, 30_000);

  it('a Tower restart keeps both: same ids, same processes, their screens; the Machine Manager untouched', async () => {
    const before = shellRows();
    const manager = managerRow();

    await tower.restart();

    expect(shellRows()).toEqual(before);
    for (const row of before) expect(alive(row.shellper_pid)).toBe(true);
    expect(managerRow()).toEqual(manager);
    expect(await list()).toEqual([one, two]);
    expect(await screen(two.id)).toMatch(/^SECOND-SCREEN$/m);
    await type(one.id, 'echo AFTER-RESTART\n');
    await waitForScreen(one.id, /^AFTER-RESTART$/m, 'a reconnected shell to answer');
  }, 90_000);

  it('restarting the Machine Manager leaves both shells as they were', async () => {
    const before = shellRows();
    const manager = managerRow();

    const res = await fetch(`${tower.base}/api/machine-manager/restart`, { method: 'POST' });
    expect(res.status).toBe(200);
    await tower.waitUntil(() => managerRow() !== undefined && managerRow().id !== manager.id, 30_000, 'a new Machine Manager');

    expect(shellRows()).toEqual(before);
    expect(await list()).toEqual([one, two]);
  }, 60_000);

  it('a shell that exits goes from the list, with its record', async () => {
    await type(two.id, 'exit\n');

    await tower.waitUntil(async () => (await list()).every((s) => s.id !== two.id), 15_000, 'the exited shell to go');
    expect(shellRows().map((row) => row.id)).toEqual([one.id]);
  }, 30_000);

  it('one that exits while Tower is stopped, and one whose session process is killed, are gone after the start', async () => {
    const leaving = await open();
    const killed = await open();
    const killedPid = shellRows().find((row) => row.id === killed.id)!.shellper_pid;
    // It leaves when told to, by a file made once Tower has stopped: never before, however slow the machine (#2277).
    const leave = path.join(tower.home, 'leave');
    await type(leaving.id, `echo PID:$$; until [ -e "${leave}" ]; do sleep 0.1; done; exit\n`);
    const leavingPid = Number((await waitForScreen(leaving.id, /^PID:(\d+)$/m, 'the pid of the shell that will leave'))[1]);

    await tower.stop();
    process.kill(killedPid, 'SIGTERM');
    fs.writeFileSync(leave, '');
    await waitUntil(() => !alive(killedPid) && !alive(leavingPid), 10_000, 'the shell told to leave and the killed session process to end');
    await tower.start();

    expect((await list()).map((s) => s.id)).toEqual([one.id]);
    expect(shellRows().map((row) => row.id)).toEqual([one.id]);
  }, 90_000);

  it('`afx rename` inside a shell renames it, keeping its number, through this Tower', async () => {
    await type(one.id, `"${process.execPath}" "${AFX}" rename build; echo "RENAMED:$?"\n`);
    await waitForScreen(one.id, /^RENAMED:0$/m, 'afx rename to finish');

    expect(await list()).toEqual([{ ...one, name: 'build' }]);
    expect(shellRows()[0]).toMatchObject({ role_id: 'shell-1', label: 'build' });
    one = { ...one, name: 'build' };
  }, 60_000);

  it('Close ends the shell and everything it started; a second Close is NOT_FOUND', async () => {
    const shell = await open();
    // `$!` ends the line: `/bin/sh` may be bash, whose history expansion takes `!"` as an event.
    await type(shell.id, 'sleep 300 & echo BG:$!\n');
    const bgPid = Number((await waitForScreen(shell.id, /^BG:(\d+)$/m, 'the background pid'))[1]);
    const shellperPid = shellRows().find((row) => row.id === shell.id)!.shellper_pid;
    expect(alive(bgPid)).toBe(true);

    const closed = await fetch(`${tower.base}/api/machine-shells/${shell.id}`, { method: 'DELETE' });
    expect(closed.status).toBe(204);

    await waitUntil(() => !alive(bgPid) && !alive(shellperPid), 10_000, 'the closed shell\'s processes to end');
    expect(shellRows().map((row) => row.id)).toEqual([one.id]);
    expect((await list()).map((s) => s.id)).toEqual([one.id]);
    const again = await fetch(`${tower.base}/api/machine-shells/${shell.id}`, { method: 'DELETE' });
    expect(again.status).toBe(404);
    expect(await again.json()).toMatchObject({ error: 'NOT_FOUND' });
  }, 60_000);

  it('refused without the key, with a wrong key or a Host Tower does not accept, as the workspace shell route is', async () => {
    const workspaceRoute = `/workspace/${encodeWorkspacePath(tower.home)}/api/tabs/shell`;
    const variants: Array<Record<string, string>> = [
      {},
      { [TOWER_KEY_HEADER]: 'f'.repeat(64) },
      { [TOWER_KEY_HEADER]: key(), host: 'rebound.example' },
    ];
    for (const headers of variants) {
      const reference = await raw('POST', workspaceRoute, headers);
      expect(reference.status).toBe(401);
      for (const [method, target] of [['GET', '/api/machine-shells'], ['POST', '/api/machine-shells'], ['DELETE', `/api/machine-shells/${one.id}`]]) {
        expect(await raw(method, target, headers)).toEqual(reference);
      }
    }
    // With the key, and the tunnel client's marker, as through Codev Cloud: accepted.
    const viaCloud = await raw('GET', '/api/machine-shells', { [TOWER_KEY_HEADER]: key(), 'x-codev-tunnel-proxy': '1' });
    expect(viaCloud.status).toBe(200);
    expect(shellRows().map((row) => row.id)).toEqual([one.id]);
  }, 30_000);
});
