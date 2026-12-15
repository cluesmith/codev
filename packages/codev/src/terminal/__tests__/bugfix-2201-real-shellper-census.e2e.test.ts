/**
 * Issue #2201, on the real thing: a REAL shellper, started as Tower starts one
 * (`process.execPath`, the built `shellper-main.js`, its JSON config, its launch
 * on standard input), read by
 * the REAL census: its table, and its program read (macOS `ps -o ucomm`, Linux
 * `/proc/<pid>/exe`). The unit tests feed the reader fixtures; this proves the
 * kernel on this platform and this Node release report a shellper as one.
 *
 * It is the guard against the next rename: Linux `ucomm` is the main thread's
 * name, and Node v26.15.0 renamed it `node-MainThread`, which this test caught.
 * CI runs it on both Node lines; it prints what the program read gave.
 *
 * On Linux it also replaces the runtime under a running shellper (a Node
 * upgrade under a running Tower), whose exe link then ends ` (deleted)`.
 *
 * And the review's case as a real process: a program that is not node (`sh`),
 * given no options, whose arguments end in that shellper's launch line and
 * config. It is never recognised, and cleanup never stops it.
 *
 * Scratch only: its own socket directory and cwd under the OS temp dir,
 * invented names, never the live Tower's. Needs `pnpm build` (dist/).
 */

import { afterEach, describe, expect, it } from 'vitest';
import { spawn as cpSpawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { processes } from '../../lib/platform/processes.js';
import { isShellperInScope, isShellperProcess, shellperConfigOf, shellpersOfTower } from '../shellper-cmdline.js';
import { readJsonStringField } from '../shellper-config-field.js';
import { shellperCommandLineConfig, writeShellperLaunch } from '../shellper-launch.js';
import { killShellperProcesses } from '../../agent-farm/commands/cleanup.js';
import { findOwnArchitectShellpers } from '../../agent-farm/servers/architect-session-holder.js';
import { isRunning, killProcessAndGroup, stopShellperTree } from './shellper-tree-teardown.js';

const SHELLPER_SCRIPT = path.resolve(import.meta.dirname, '../../../dist/terminal/shellper-main.js');
const ARCHITECT = 'test-2201-architect';

describe.skipIf(process.platform === 'win32')('#2201: a real shellper, read by the real census', () => {
  let scratch: string | null = null;
  let shellperPid: number | null = null;
  let wrapper: ChildProcess | null = null;

  afterEach(async () => {
    try {
      if (wrapper?.pid !== undefined && isRunning(wrapper.pid)) killProcessAndGroup(wrapper.pid);
      if (shellperPid !== null && scratch !== null) await stopShellperTree(shellperPid, scratch);
    } finally {
      shellperPid = null;
      wrapper = null;
      if (scratch !== null) fs.rmSync(scratch, { recursive: true, force: true });
      scratch = null;
    }
  });

  /** Start a shellper the way Tower does, in `dir`, and resolve its pid once its socket exists. */
  async function startShellper(dir: string, runtime = process.execPath): Promise<{ pid: number; config: string }> {
    const socketPath = path.join(dir, 's.sock');
    const launch = {
      command: '/bin/sh',
      args: ['-c', 'sleep 300'],
      cwd: dir,
      env: { PATH: process.env.PATH ?? '', HOME: dir, TERM: 'xterm-256color', CODEV_ARCHITECT_NAME: ARCHITECT },
      cols: 80,
      rows: 24,
    };
    const config = shellperCommandLineConfig({ socketPath }, launch);
    const stderrFd = fs.openSync(path.join(dir, 'shellper.log'), 'a');
    const child = cpSpawn(runtime, [SHELLPER_SCRIPT, config], { detached: true, stdio: ['pipe', 'pipe', stderrFd] });
    fs.closeSync(stderrFd);
    writeShellperLaunch(child.stdin!, launch, () => {});
    if (child.pid !== undefined) shellperPid = child.pid;
    const info = await new Promise<{ pid: number }>((resolve, reject) => {
      let data = '';
      const timer = setTimeout(() => reject(new Error(`no shellper info: ${fs.readFileSync(path.join(dir, 'shellper.log'), 'utf-8')}`)), 15_000);
      child.stdout!.on('data', (chunk) => { data += chunk.toString(); });
      child.stdout!.on('end', () => {
        clearTimeout(timer);
        try { resolve(JSON.parse(data)); } catch (err) { reject(err); }
      });
      child.on('error', (err) => { clearTimeout(timer); reject(err); });
    });
    child.unref();
    shellperPid = info.pid;
    const deadline = Date.now() + 10_000;
    while (!fs.existsSync(socketPath)) {
      if (Date.now() > deadline) throw new Error('the shellper never opened its socket');
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return { pid: info.pid, config };
  }

  it('the census reads it as a shellper: its program is node, and every reader that stops shellpers finds it', async () => {
    // A proof that skips proves nothing: without dist/ this fails.
    expect(fs.existsSync(SHELLPER_SCRIPT), `build first: ${SHELLPER_SCRIPT} is missing`).toBe(true);
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-2201-'));
    const { pid } = await startShellper(scratch);

    const census = await processes().strictCensus(15_000);
    const entry = census.find((e) => e.pid === pid);
    console.log(`[#2201] ${process.platform} ${os.release()}, Node ${process.version} at ${process.execPath}: shellper pid ${pid} reads program=${JSON.stringify(entry?.program)}`);
    expect(entry, 'the shellper is in the census').toBeDefined();
    // Exactly the runtime's own file name: the kernel's name for it, not renamed by the runtime.
    expect(entry!.program).toBe(path.basename(process.execPath));
    expect(isShellperProcess(entry!)).toBe(true);
    expect(readJsonStringField(shellperConfigOf(entry!)!, 'cwd')).toBe(scratch);
    expect(isShellperInScope(entry!, scratch)).toBe(true);
    expect(shellpersOfTower(census, scratch).ours).toEqual([pid]);

    // The session holder's census read finds it as this (invented) architect's own.
    expect(await findOwnArchitectShellpers({ identity: { workspacePath: scratch, architectName: ARCHITECT } })).toEqual([pid]);

    // Cleanup's census search stops it, and its tree.
    expect(await killShellperProcesses(scratch)).toBe(1);
    const gone = Date.now() + 10_000;
    while (isRunning(pid) && Date.now() < gone) await new Promise((resolve) => setTimeout(resolve, 50));
    expect(isRunning(pid)).toBe(false);
  });

  it.skipIf(process.platform !== 'linux')('Linux: a shellper whose runtime was replaced while it runs (exe link ends " (deleted)") is still one', async () => {
    expect(fs.existsSync(SHELLPER_SCRIPT), `build first: ${SHELLPER_SCRIPT} is missing`).toBe(true);
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-2201-'));
    const runtime = path.join(scratch, 'bin', 'node');
    fs.mkdirSync(path.dirname(runtime));
    fs.copyFileSync(process.execPath, runtime);
    fs.chmodSync(runtime, 0o755);
    const { pid } = await startShellper(scratch, runtime);
    fs.unlinkSync(runtime);

    const link = fs.readlinkSync(`/proc/${pid}/exe`);
    const census = await processes().strictCensus(15_000);
    const entry = census.find((e) => e.pid === pid);
    console.log(`[#2201] replaced runtime: exe link ${JSON.stringify(link)}, program=${JSON.stringify(entry?.program)}`);
    expect(link).toBe(`${runtime} (deleted)`);
    expect(entry?.program).toBe('node');
    expect(isShellperProcess(entry!)).toBe(true);
    expect(shellpersOfTower(census, scratch).ours).toEqual([pid]);
  });

  it("the review's case, a real program that is not node whose arguments end in the launch line, is never one and never stopped", async () => {
    expect(fs.existsSync(SHELLPER_SCRIPT), `build first: ${SHELLPER_SCRIPT} is missing`).toBe(true);
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-2201-'));
    const hold = path.join(scratch, 'hold.sh');
    fs.writeFileSync(hold, 'sleep 300\n');
    const config = JSON.stringify({ command: '/bin/sh', cwd: scratch, socketPath: path.join(scratch, 's.sock') });
    // `/bin/sh <script> <node> <shellper-main.js> <config>`: no option anywhere.
    wrapper = cpSpawn('/bin/sh', [hold, process.execPath, SHELLPER_SCRIPT, config], { detached: true, stdio: 'ignore' });
    wrapper.unref();
    const pid = wrapper.pid!;
    await new Promise((resolve) => setTimeout(resolve, 300));

    const census = await processes().strictCensus(15_000);
    const entry = census.find((e) => e.pid === pid);
    console.log(`[#2201] the wrapper pid ${pid} reads program=${JSON.stringify(entry?.program)}`);
    expect(entry, 'the wrapper is in the census').toBeDefined();
    expect(entry!.cmdline.endsWith(`${process.execPath} ${SHELLPER_SCRIPT} ${config}`)).toBe(true);
    expect(entry!.program).toBeDefined();
    expect(isShellperProcess(entry!)).toBe(false);
    expect(isShellperInScope(entry!, scratch)).toBe(false);

    expect(await killShellperProcesses(scratch)).toBe(0);
    expect(isRunning(pid)).toBe(true);
  });
});
