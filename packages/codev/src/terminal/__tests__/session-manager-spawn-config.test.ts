/**
 * Spec 1658 Phase 2 and #1697: what `SessionManager.createSession` hands a shellper.
 *
 * #1697: the launch (command, args, cwd, env, size) goes over standard input;
 * the argv JSON holds only what identifies the process: the socket path, cwd,
 * the identity variables and the session flag (the allowlist), nothing else of
 * args or env.
 * POSIX: no secret exists.
 * Windows (seam forced): the endpoint is a named pipe, the argv JSON adds the
 * socket dir (the orphan sweep's scope marker) and session id, and the
 * per-session secret travels in the environment, never in argv.
 *
 * `child_process.spawn` is mocked to capture the launch; the fake child then
 * reports bad info so creation stops right after the spawn.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { forceHostPlatform } from '../../__tests__/helpers/host-platform.js';

interface SpawnCall {
  args: string[];
  env: Record<string, string>;
  stdio: unknown[];
  /** What was written to the child's standard input, once it was closed. */
  stdin: Promise<string>;
}

const spawnCalls: SpawnCall[] = [];

/** Issue #2389: the Windows files `resolveSpawnable` sees while set (lowercased path → text); the real host when null. */
const windowsHost = vi.hoisted(() => ({ files: null as Map<string, string> | null }));

vi.mock('@cluesmith/codev-sdk/node/executable', async (importOriginal) => {
  const real = await importOriginal<typeof import('@cluesmith/codev-sdk/node/executable')>();
  return {
    ...real,
    resolveSpawnable: (...[command, args, options]: Parameters<typeof real.resolveSpawnable>) => {
      const files = windowsHost.files;
      if (files === null) return real.resolveSpawnable(command, args, options);
      return real.resolveSpawnable(command, args, {
        ...options,
        isExecutableFile: (candidate) => files.has(candidate.toLowerCase()),
        readText: (file) => files.get(file.toLowerCase()) ?? null,
      });
    },
  };
});

// What the fake shellper writes to stdout: chunks written in order, then EOF.
const defaultStdout = ['not json'];
let stdoutChunks: string[] = defaultStdout;

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    spawn: vi.fn((_cmd: string, args: string[], opts: { env: Record<string, string>; stdio: unknown[] }) => {
      const child = new EventEmitter() as EventEmitter & { stdin: PassThrough; stdout: PassThrough; kill: () => void; unref: () => void };
      child.stdin = new PassThrough();
      const written: Buffer[] = [];
      child.stdin.on('data', (chunk: Buffer) => written.push(chunk));
      const stdin = new Promise<string>((resolve) => child.stdin.on('end', () => resolve(Buffer.concat(written).toString('utf8'))));
      spawnCalls.push({ args, env: opts.env, stdio: opts.stdio, stdin });
      child.stdout = new PassThrough();
      child.kill = () => {};
      child.unref = () => {};
      const chunks = stdoutChunks;
      setImmediate(() => {
        for (const chunk of chunks.slice(0, -1)) child.stdout.write(chunk);
        child.stdout.end(chunks[chunks.length - 1]);
      });
      return child;
    }),
  };
});

const { SessionManager } = await import('../session-manager.js');
const { SHELLPER_SECRET_ENV, isPipeEndpoint } = await import('../shellper-endpoint.js');

let socketDir: string;

function createOpts(env: Record<string, string> = { TERM: 'xterm-256color' }, args: string[] = ['-l']) {
  return {
    sessionId: 'sess-1658',
    command: '/bin/bash',
    args,
    cwd: '/tmp',
    env,
    cols: 80,
    rows: 24,
  };
}

async function captureLaunch(
  childEnv?: Record<string, string>,
  childArgs?: string[],
): Promise<{ config: Record<string, unknown>; argvJson: string; env: Record<string, string>; launch: Record<string, unknown>; stdinText: string }> {
  const manager = new SessionManager({ socketDir, shellperScript: '/nonexistent.js', nodeExecutable: process.execPath });
  await expect(manager.createSession(createOpts(childEnv, childArgs))).rejects.toThrow('Invalid shellper info JSON');
  expect(spawnCalls).toHaveLength(1);
  expect(spawnCalls[0].stdio[0]).toBe('pipe');
  const argvJson = spawnCalls[0].args[1];
  const stdinText = await spawnCalls[0].stdin;
  return {
    config: JSON.parse(argvJson) as Record<string, unknown>,
    argvJson,
    env: spawnCalls[0].env,
    launch: JSON.parse(stdinText) as Record<string, unknown>,
    stdinText,
  };
}

beforeEach(() => {
  spawnCalls.length = 0;
  socketDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smspawn-'));
});

afterEach(() => {
  stdoutChunks = defaultStdout;
  fs.rmSync(socketDir, { recursive: true, force: true });
});

describe('SessionManager.createSession launch config', () => {
  it('POSIX: argv JSON is the socket path and cwd, the launch is on standard input, and no secret is minted', async () => {
    forceHostPlatform('linux');
    const { config, env, launch } = await captureLaunch();
    expect(config).toEqual({ cwd: '/tmp', socketPath: path.join(socketDir, 'shellper-sess-1658.sock') });
    expect(launch).toEqual({ command: '/bin/bash', args: ['-l'], cwd: '/tmp', env: { TERM: 'xterm-256color' }, cols: 80, rows: 24 });
    expect(env[SHELLPER_SECRET_ENV]).toBeUndefined();
  });

  // #1697: the regression. Every variable and argument was in every shellper's command line.
  for (const platform of ['linux', 'win32'] as const) {
    it(`${platform}: no marker variable or argument reaches argv; the allowlist does, and standard input holds the whole launch`, async () => {
      forceHostPlatform(platform);
      const childEnv = {
        MARKER_VAR_1697: 'marker-value-1697',
        CODEV_ARCHITECT_NAME: 'main',
        CODEV_MACHINE_MANAGER: '1',
        CODEV_SITE_MANAGER: '1',
        TERM: 'xterm-256color',
      };
      const childArgs = ['--model', 'opus', 'MARKER_ARG_1697', '--resume', 'sess-a', '--fork-session', '--session-id', 'sess-b'];
      const { config, argvJson, launch } = await captureLaunch(childEnv, childArgs);

      expect(argvJson).not.toContain('marker-value-1697');
      expect(argvJson).not.toContain('MARKER_ARG_1697');
      expect(argvJson).not.toContain('opus');
      expect(argvJson).not.toContain('xterm-256color');
      expect(config.cwd).toBe('/tmp');
      expect(config.env).toEqual({ CODEV_ARCHITECT_NAME: 'main', CODEV_MACHINE_MANAGER: '1', CODEV_SITE_MANAGER: '1' });
      expect(config.args).toEqual(['--resume', 'sess-a', '--session-id', 'sess-b']);
      expect(config).not.toHaveProperty('command');
      expect(config).not.toHaveProperty('cols');

      expect(launch).toEqual({ command: '/bin/bash', args: childArgs, cwd: '/tmp', env: childEnv, cols: 80, rows: 24 });
    });
  }

  it('Windows: pipe endpoint, scope marker in argv, secret only in the environment', async () => {
    forceHostPlatform('win32');
    const { config, argvJson, env, launch, stdinText } = await captureLaunch();

    expect(isPipeEndpoint(config.socketPath as string)).toBe(true);
    expect(config.socketDir).toBe(socketDir);
    expect(config.sessionId).toBe('sess-1658');

    const secret = env[SHELLPER_SECRET_ENV];
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    // Never in argv (another user can read a process's command line), and never
    // in the env the shellper hands its PTY child.
    expect(argvJson).not.toContain(secret);
    expect(argvJson).not.toContain(SHELLPER_SECRET_ENV);
    expect(stdinText).not.toContain(secret);
    expect(launch.env).not.toHaveProperty(SHELLPER_SECRET_ENV);
    expect(config.deferPty).toBe(true);
  });

  it('Windows: every session gets its own secret', async () => {
    forceHostPlatform('win32');
    const first = (await captureLaunch()).env[SHELLPER_SECRET_ENV];
    spawnCalls.length = 0;
    const second = (await captureLaunch()).env[SHELLPER_SECRET_ENV];
    expect(second).not.toBe(first);
  });
});

describe("SessionManager.createSession: the PTY child's TERM (Issue #1920)", () => {
  // node-pty sets TERM from its `name` on POSIX only. On Windows a child launched straight into
  // ConPTY (the architect's bare `claude`) gets only the env's TERM, and claude without one draws
  // ASCII fallbacks, including a `>` composer marker the render gate did not recognise.
  for (const platform of ['win32', 'linux'] as const) {
    it(`${platform}: an env with no TERM gets xterm-256color for the child`, async () => {
      forceHostPlatform(platform);
      const { launch } = await captureLaunch({ KEEP: '1' });
      expect(launch.env).toEqual({ KEEP: '1', TERM: 'xterm-256color' });
    });
  }

  it("an inherited TERM that names another terminal (mintty's xterm) is replaced", async () => {
    forceHostPlatform('win32');
    const { launch } = await captureLaunch({ TERM: 'xterm' });
    expect((launch.env as Record<string, string>).TERM).toBe('xterm-256color');
  });
});

describe('SessionManager.createSession: a launch cmd.exe cannot take (Issue #2389)', () => {
  it('Windows: rejects naming the program, the length and the limit, and starts no shellper', async () => {
    forceHostPlatform('win32');
    windowsHost.files = new Map([['c:\\tools\\agent.cmd', '@echo %*']]);
    try {
      const manager = new SessionManager({ socketDir, shellperScript: '/nonexistent.js', nodeExecutable: process.execPath });
      const role = 'r'.repeat(16_000);
      const opts = { ...createOpts({ PATH: 'C:\\tools', PATHEXT: '.EXE;.CMD' }, ['--append-system-prompt', role]), command: 'agent' };
      await expect(manager.createSession(opts)).rejects.toThrow(
        /^C:\\tools\\agent\.CMD cannot start: it runs through cmd\.exe, and its command line would be \d+ characters, past cmd\.exe's limit of 8191$/,
      );
      expect(spawnCalls).toHaveLength(0);
    } finally {
      windowsHost.files = null;
    }
  });
});

describe('SessionManager shellper info read', () => {
  it('POSIX: parses the info only at EOF, never from a complete-looking first chunk', async () => {
    // Windows resolves on the first complete info object because 'end' never
    // fires there. POSIX keeps the pre-1658 EOF read: trailing bytes after a
    // valid object make the whole stdout invalid, so creation must fail here.
    forceHostPlatform('linux');
    stdoutChunks = ['{"pid":4242,"startTime":1}', ' trailing'];
    const manager = new SessionManager({ socketDir, shellperScript: '/nonexistent.js', nodeExecutable: process.execPath });
    await expect(manager.createSession(createOpts())).rejects.toThrow('Invalid shellper info JSON');
  });
});
