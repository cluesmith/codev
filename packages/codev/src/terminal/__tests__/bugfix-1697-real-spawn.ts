/**
 * #1697 on a real spawn, shared by the POSIX e2e file and the native Windows file: a real
 * shellper, started by `SessionManager.createSession` as Tower starts one (the built
 * `shellper-main.js`, scratch socket directory and cwd under `socketTempRoot()`, short enough for
 * a Unix socket path, invented names, never the live Tower's), read by the real process census.
 *
 * - A large argument list and environment start, the agent sees both intact, and neither a
 *   marker variable nor a marker argument reaches the shellper's command line. Without the fix the
 *   markers are in it; on Windows the line is too long and the spawn fails.
 * - Every reader still finds the new-shape shellper: own-shellper reclaim, holder placement, the
 *   own-architect census search, and cleanup by folder, which stops it.
 * - A shellper with no valid launch document refuses to start, saying why, and Tower reports the
 *   session as failed.
 *
 * Needs `pnpm build` (dist/): without it the tests fail rather than skip.
 */

import { afterEach, expect, it } from 'vitest';
import { spawn as cpSpawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SessionManager } from '../session-manager.js';
import { socketTempRoot } from '../../agent-farm/__tests__/helpers/socket-temp-root.js';
import { shellperCommandLineConfig, SHELLPER_LAUNCH_DEADLINE_MS } from '../shellper-launch.js';
import { isShellperInScope, shellperConfigOf } from '../shellper-cmdline.js';
import { readJsonStringField } from '../shellper-config-field.js';
import { WindowsJobHelper } from '../../lib/platform/windows/job-objects.js';
import { killShellperProcesses } from '../../agent-farm/commands/cleanup.js';
import {
  classifyArchitectSessionHolder,
  findOwnArchitectShellpers,
  listProcessEntries,
  placeSessionHolders,
} from '../../agent-farm/servers/architect-session-holder.js';

export const SHELLPER_SCRIPT = fileURLToPath(new URL('../../../dist/terminal/shellper-main.js', import.meta.url));
const ARCHITECT = 'test-1697-architect';
const windows = process.platform === 'win32';
/**
 * The argument list's two large arguments. Windows limits a command line to 32,767 characters,
 * the agent's own included, so there it is the most the agent can be given; POSIX gets 40 KB.
 */
const ARG_CHUNK = windows ? 12_000 : 20_000;
/** The environment's two large variables, 40 KB (Windows limits one variable to 32,767). */
const ENV_CHUNK = 20_000;

const sha = (text: string) => crypto.createHash('sha256').update(text).digest('hex');
/** A session id short enough for a Unix socket path in `socketTempRoot()` (sun_path, about 104 bytes). */
const sessionId = () => `t1697-${crypto.randomUUID().slice(0, 8)}`;

/** The agent: reports what it was given, then idles. */
const AGENT = `
const fs = require('fs');
const crypto = require('crypto');
const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');
const [report, ...args] = process.argv.slice(2);
fs.writeFileSync(report, JSON.stringify({
  args: args.map(sha),
  env: ['BIG_1697_A', 'BIG_1697_B', 'MARKER_VAR_1697'].map((name) => sha(process.env[name] || '')),
}));
setInterval(() => {}, 1000);
`;

/** The process's own environment for the agent, without this session's Codev and Claude Code variables. */
function baseEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined && !/^(CODEV_|CLAUDE)/i.test(name)) env[name] = value;
  }
  return env;
}

async function waitFor<T>(read: () => T | undefined, timeoutMs: number, what: string): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Run the built shellper with `stdin` as its standard input; resolves its exit code and stderr. */
function runShellper(dir: string, stdin: 'ignore' | 'pipe', write?: string): Promise<{ code: number | null; stderr: string }> {
  const config = shellperCommandLineConfig({ socketPath: path.join(dir, 's.sock') }, { cwd: dir, args: [], env: {} });
  const child = cpSpawn(process.execPath, [SHELLPER_SCRIPT, config], { stdio: [stdin, 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr!.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
  if (write !== undefined) child.stdin!.end(write);
  return new Promise((resolve) => child.on('close', (code) => {
    child.stdin?.destroy();
    resolve({ code, stderr });
  }));
}

export function defineRealSpawnSuite(): void {
  let scratch: string | null = null;
  const helpers: WindowsJobHelper[] = [];
  const sessions: Array<{ manager: SessionManager; id: string }> = [];

  afterEach(async () => {
    for (const { manager, id } of sessions.splice(0)) await manager.killSession(id).catch(() => {});
    for (const helper of helpers.splice(0)) helper.stop();
    if (scratch !== null) {
      try {
        fs.rmSync(scratch, { recursive: true, force: true });
      } catch {
        // Windows: a just-ended process may still hold a handle.
      }
    }
    scratch = null;
  });

  async function startManager(dir: string, shellperScript = SHELLPER_SCRIPT): Promise<SessionManager> {
    let jobHelper: WindowsJobHelper | null = null;
    if (windows) {
      jobHelper = new WindowsJobHelper({ log: (message) => console.log(`[job-helper] ${message}`) });
      helpers.push(jobHelper);
      expect(await jobHelper.start()).toBeNull();
    }
    return new SessionManager({ socketDir: path.join(dir, 'r'), shellperScript, nodeExecutable: process.execPath, jobHelper: () => jobHelper });
  }

  it('a large argument list and environment start, the agent sees both intact, and no marker reaches the command line', async () => {
    expect(fs.existsSync(SHELLPER_SCRIPT), `build first: ${SHELLPER_SCRIPT} is missing`).toBe(true);
    scratch = fs.mkdtempSync(path.join(socketTempRoot(), 'c1697-'));
    const agentScript = path.join(scratch, 'agent.cjs');
    fs.writeFileSync(agentScript, AGENT);
    const report = path.join(scratch, 'report.json');
    const markerArg = `MARKER_ARG_1697_${crypto.randomUUID()}`;
    const markerValue = `marker-value-1697-${crypto.randomUUID()}`;
    const agentSession = crypto.randomUUID();
    const args = [agentScript, report, 'a'.repeat(ARG_CHUNK), 'b'.repeat(ARG_CHUNK), markerArg, '--resume', agentSession];
    const env = {
      ...baseEnv(),
      BIG_1697_A: 'c'.repeat(ENV_CHUNK),
      BIG_1697_B: 'd'.repeat(ENV_CHUNK),
      MARKER_VAR_1697: markerValue,
      CODEV_ARCHITECT_NAME: ARCHITECT,
    };

    const manager = await startManager(scratch);
    const id = sessionId();
    await manager.createSession({ sessionId: id, command: process.execPath, args, cwd: scratch, env, cols: 80, rows: 24 });
    sessions.push({ manager, id });
    const pid = manager.getSessionInfo(id)!.pid;

    const seen = await waitFor(() => (fs.existsSync(report) ? JSON.parse(fs.readFileSync(report, 'utf8')) as { args: string[]; env: string[] } : undefined), 30_000, 'the agent to report');
    expect(seen.args).toEqual(args.slice(2).map(sha));
    expect(seen.env).toEqual([env.BIG_1697_A, env.BIG_1697_B, markerValue].map(sha));

    const entry = (await listProcessEntries({ fresh: true })).find((e) => e.pid === pid);
    expect(entry, 'the shellper is in the census').toBeDefined();
    console.log(`[#1697] ${process.platform}: the shellper's command line is ${entry!.cmdline.length} characters`);
    expect(entry!.cmdline).not.toContain(markerValue);
    expect(entry!.cmdline).not.toContain(markerArg);
    expect(entry!.cmdline).not.toContain('a'.repeat(100));
    expect(entry!.cmdline).not.toContain('c'.repeat(100));
    expect(entry!.cmdline.length).toBeLessThan(4096);
  }, 120_000);

  it('every reader finds the new-shape shellper: own-shellper reclaim, holder placement, the census search, cleanup by folder', async () => {
    expect(fs.existsSync(SHELLPER_SCRIPT), `build first: ${SHELLPER_SCRIPT} is missing`).toBe(true);
    scratch = fs.mkdtempSync(path.join(socketTempRoot(), 'c1697-'));
    const agentScript = path.join(scratch, 'agent.cjs');
    fs.writeFileSync(agentScript, AGENT);
    const report = path.join(scratch, 'report.json');
    const agentSession = crypto.randomUUID();

    const manager = await startManager(scratch);
    const id = sessionId();
    const env = { ...baseEnv(), CODEV_ARCHITECT_NAME: ARCHITECT };
    await manager.createSession({ sessionId: id, command: process.execPath, args: [agentScript, report, '--resume', agentSession], cwd: scratch, env, cols: 80, rows: 24 });
    sessions.push({ manager, id });
    const pid = manager.getSessionInfo(id)!.pid;
    await waitFor(() => (fs.existsSync(report) ? true : undefined), 30_000, 'the agent to start');

    const census = await listProcessEntries({ fresh: true });
    const entry = census.find((e) => e.pid === pid)!;
    expect(entry, 'the shellper is in the census').toBeDefined();
    expect(readJsonStringField(shellperConfigOf(entry)!, 'cwd')).toBe(scratch);
    expect(isShellperInScope(entry, path.join(scratch, 'r'))).toBe(true);

    // The shellper alone holds the session, as when its agent child is dead (#1224): ours, reclaimed.
    const identity = { workspacePath: scratch, architectName: ARCHITECT };
    expect(classifyArchitectSessionHolder({ sessionId: agentSession, identity, list: () => [entry] }))
      .toEqual({ reclaimable: [pid], foreign: false, foreignPids: [] });
    // An architect's shellper holding it is an agent's (#2274), with or without its row.
    expect(placeSessionHolders({ sessionId: agentSession, entries: [entry], agents: { pids: new Set() } })).toBe('agent');
    expect(await findOwnArchitectShellpers({ identity })).toEqual([pid]);

    // Cleanup by folder stops it, and its tree.
    expect(await killShellperProcesses(scratch)).toBe(1);
    await waitFor(() => (alive(pid) ? undefined : true), 15_000, 'the shellper to end');
  }, 120_000);

  it('a shellper with no valid launch document refuses to start, saying why', async () => {
    expect(fs.existsSync(SHELLPER_SCRIPT), `build first: ${SHELLPER_SCRIPT} is missing`).toBe(true);
    scratch = fs.mkdtempSync(path.join(socketTempRoot(), 'c1697-'));

    const none = await runShellper(scratch, 'ignore');
    expect(none.code).toBe(1);
    expect(none.stderr).toContain('Shellper refusing to start: no launch document on standard input');

    const malformed = await runShellper(scratch, 'pipe', '{"command":');
    expect(malformed.code).toBe(1);
    expect(malformed.stderr).toContain('Shellper refusing to start: the launch document on standard input is not JSON');

    const incomplete = await runShellper(scratch, 'pipe', JSON.stringify({ command: 'x', args: [], cwd: scratch, env: {}, cols: 80 }));
    expect(incomplete.code).toBe(1);
    expect(incomplete.stderr).toContain('Shellper refusing to start: the launch document has no valid rows');

    // Standard input open and never written: the deadline ends it.
    const started = Date.now();
    const silent = await runShellper(scratch, 'pipe');
    expect(silent.code).toBe(1);
    expect(silent.stderr).toContain(`Shellper refusing to start: no launch document on standard input within ${SHELLPER_LAUNCH_DEADLINE_MS} ms`);
    expect(Date.now() - started).toBeGreaterThanOrEqual(SHELLPER_LAUNCH_DEADLINE_MS - 100);
  }, 60_000);

  it('Tower reports a session whose shellper got no launch document as failed, with the reason', async () => {
    expect(fs.existsSync(SHELLPER_SCRIPT), `build first: ${SHELLPER_SCRIPT} is missing`).toBe(true);
    scratch = fs.mkdtempSync(path.join(socketTempRoot(), 'c1697-'));
    // Starts the real shellper with Tower's command line but no standard input.
    const wrapper = path.join(scratch, 'no-launch.cjs');
    fs.writeFileSync(wrapper, `
const { spawnSync } = require('child_process');
const result = spawnSync(process.execPath, [${JSON.stringify(SHELLPER_SCRIPT)}, process.argv[2]], { stdio: ['ignore', 'inherit', 'inherit'] });
process.exit(result.status === null ? 1 : result.status);
`);
    const manager = await startManager(scratch, wrapper);
    const id = sessionId();
    const created = manager.createSession({ sessionId: id, command: process.execPath, args: ['-e', ''], cwd: scratch, env: baseEnv(), cols: 80, rows: 24 });
    await expect(created).rejects.toThrow(/Shellper refusing to start: no launch document on standard input/);
  }, 60_000);
}
