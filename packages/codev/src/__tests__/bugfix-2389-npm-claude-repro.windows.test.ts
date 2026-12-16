/**
 * Issue #2389, step 1 (one-off, on a scratch branch only; never merged): on a real Windows host, does an
 * npm-installed Claude Code take an argument of the architect role's size when started the way `ptyCommand`
 * starts it? Installs Claude Code with npm into a throwaway global prefix and runs `claude --version` only:
 * no sign-in, no API call. Run by the `windows.yml` targeted job with filter `bugfix-2389`.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveSpawnable } from '@cluesmith/codev-sdk/node/executable';
import { CLAUDE_HARNESS } from '../agent-farm/utils/harness.js';
import { ptyCommand } from '../lib/pty-command.js';
import { loadNodePty } from '../terminal/node-pty-loader.js';

const onWindows = process.platform === 'win32';
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

const { argsToCommandLine } = createRequire(import.meta.url)('node-pty/lib/windowsPtyAgent') as {
  argsToCommandLine(file: string, args: string[] | string): string;
};

let prefix = '';
let env: Record<string, string | undefined> = {};

function log(label: string, value: unknown): void {
  console.log(`[bugfix-2389] ${label}: ${typeof value === 'string' ? value : JSON.stringify(value)}`);
}

function plain(text: string): string {
  return text
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[@-Z\\-_]/g, '')
    .trim();
}

/** Run a program in a real ConPTY, as the shellper does, and collect its screen until it exits. */
function runInPty(file: string, args: string[] | string): Promise<{ exitCode: number | null; output: string }> {
  return new Promise((resolve) => {
    let output = '';
    let pty: import('node-pty').IPty;
    try {
      pty = loadNodePty().spawn(file, args, { name: 'xterm-256color', cols: 200, rows: 50, cwd: prefix, env: env as Record<string, string> });
    } catch (err) {
      resolve({ exitCode: null, output: `spawn threw: ${(err as Error).message}` });
      return;
    }
    const timer = setTimeout(() => {
      output += '\n[timed out after 60 s]';
      try { pty.kill(); } catch { /* gone */ }
    }, 60_000);
    pty.onData((d) => { output += d; });
    pty.onExit(({ exitCode }) => {
      clearTimeout(timer);
      // ConPTY can deliver the last of the screen just after the exit.
      setTimeout(() => resolve({ exitCode, output: plain(output) }), 1_000);
    });
  });
}

/** The same launch without a PTY: CreateProcess with the same line, stdout and stderr apart. */
function runPlain(command: string, args: string[]) {
  const spawnable = resolveSpawnable(command, args, { env });
  const r = spawnSync(spawnable.command, spawnable.args, {
    encoding: 'utf-8',
    env: env as NodeJS.ProcessEnv,
    windowsHide: true,
    windowsVerbatimArguments: spawnable.windowsVerbatimArguments,
    timeout: 60_000,
  });
  return { status: r.status, error: r.error?.message ?? null, stdout: (r.stdout ?? '').trim().slice(0, 300), stderr: (r.stderr ?? '').trim().slice(0, 300) };
}

function architectArgs(): string[] {
  const roleFile = path.join(REPO_ROOT, 'codev-skeleton', 'roles', 'architect.md');
  const role = fs.readFileSync(roleFile, 'utf-8').replace(/\r\n/g, '\n');
  log('architect role (LF)', `${role.length} characters`);
  return [...CLAUDE_HARNESS.buildRoleInjection(role, roleFile).args, '--version'];
}

describe.runIf(onWindows)('#2389 step 1: npm-installed Claude Code started the way ptyCommand starts it', () => {
  beforeAll(() => {
    prefix = fs.mkdtempSync(path.join(os.tmpdir(), 'bugfix-2389-claude-npm-'));
    // A user's npm, not the workflow's: no Git Bash script shell.
    const npmEnv: Record<string, string | undefined> = { ...process.env };
    for (const key of Object.keys(npmEnv)) {
      if (key.toLowerCase() === 'npm_config_script_shell') delete npmEnv[key];
    }
    const npmCli = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
    const install = spawnSync(process.execPath, [npmCli, 'install', '-g', '--prefix', prefix, '--no-audit', '--no-fund', '--foreground-scripts', '@anthropic-ai/claude-code'], {
      encoding: 'utf-8', env: npmEnv as NodeJS.ProcessEnv, windowsHide: true, timeout: 600_000,
    });
    log('npm install -g @anthropic-ai/claude-code exit', install.status);
    log('npm install output (tail)', `${install.stdout ?? ''}\n${install.stderr ?? ''}`.trim().slice(-1500));
    expect(install.status).toBe(0);
    env = {
      ...process.env,
      PATH: `${prefix};${process.env.PATH ?? ''}`,
      DISABLE_AUTOUPDATER: '1',
      CLAUDE_CONFIG_DIR: path.join(prefix, 'claude-config'),
    };
    delete env.Path;
  }, 600_000);

  afterAll(() => {
    if (prefix) fs.rmSync(prefix, { recursive: true, force: true });
  });

  it('npm writes claude.cmd for Claude Code: the shim, as written', () => {
    log('prefix entries', fs.readdirSync(prefix));
    const pkg = JSON.parse(fs.readFileSync(path.join(prefix, 'node_modules', '@anthropic-ai', 'claude-code', 'package.json'), 'utf-8'));
    log('installed version and bin', { version: pkg.version, bin: pkg.bin });
    const shim = fs.readFileSync(path.join(prefix, 'claude.cmd'), 'utf-8');
    console.log(`[bugfix-2389] claude.cmd, as npm wrote it:\n${shim}`);
    expect(shim.length).toBeGreaterThan(0);
  });

  it("cmd.exe's own limit, measured: the longest /c string it runs", () => {
    const comspec = process.env.ComSpec ?? process.env.COMSPEC ?? 'cmd.exe';
    const runs = (length: number): boolean => {
      const n = length - '"echo "'.length;
      const r = spawnSync(comspec, ['/d', '/s', '/c', `"echo ${'x'.repeat(n)}"`], { encoding: 'utf-8', windowsHide: true, windowsVerbatimArguments: true });
      return r.status === 0 && r.stdout.trim() === 'x'.repeat(n);
    };
    let lo = 1_000;
    let hi = 20_000;
    expect(runs(lo)).toBe(true);
    expect(runs(hi)).toBe(false);
    while (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2);
      if (runs(mid)) lo = mid; else hi = mid;
    }
    const over = spawnSync(comspec, ['/d', '/s', '/c', `"echo ${'x'.repeat(hi)}"`], { encoding: 'utf-8', windowsHide: true, windowsVerbatimArguments: true });
    log("longest /c string cmd.exe runs (quotes included)", lo);
    log('one past it', { status: over.status, stderr: over.stderr.trim(), stdout: over.stdout.trim().slice(0, 100) });
  });

  it('claude --version, short, the way ptyCommand starts it', async () => {
    const launch = ptyCommand('claude', ['--version'], env);
    log('ptyCommand file', launch.file);
    log('ptyCommand args', launch.args);
    const run = await runInPty(launch.file, launch.args);
    log('in a PTY', run);
    expect(run.output).toMatch(/\d+\.\d+\.\d+/);
  }, 120_000);

  it("claude.exe started directly takes the architect role's argument", async () => {
    const exe = path.join(prefix, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
    const args = architectArgs();
    log('direct line length', argsToCommandLine(exe, args).length);
    const run = await runInPty(exe, args);
    log('direct, in a PTY', run);
    expect(run.output).toMatch(/\d+\.\d+\.\d+/);
  }, 120_000);

  it("claude with the architect role's argument, the way ptyCommand starts it (the bug)", async () => {
    const args = architectArgs();
    const launch = ptyCommand('claude', args, env);
    const line = argsToCommandLine(launch.file, launch.args);
    log('ptyCommand file', launch.file);
    log('ptyCommand line length (CreateProcess)', line.length);
    log('ptyCommand line start', line.slice(0, 220));
    if (typeof launch.args === 'string') log('the /c string length', launch.args.split(' ').slice(3).join(' ').length);
    log('without a PTY', runPlain('claude', args));
    const run = await runInPty(launch.file, launch.args);
    log('in a PTY', { exitCode: run.exitCode, output: run.output.slice(0, 600) });
    expect(run.output).toMatch(/\d+\.\d+\.\d+/);
  }, 120_000);
});
