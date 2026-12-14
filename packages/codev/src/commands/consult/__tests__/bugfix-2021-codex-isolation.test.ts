/**
 * #2021: the codex reviewer started with the account's apps, enabled plugins and every configured
 * MCP server, none of which the read-only file sandbox covers. It now starts with `features.apps`
 * and `features.plugins` off, and each MCP server `codex mcp list --json` reports disabled by name.
 *
 * The lane runs here against the REAL `@openai/codex-sdk` and a stand-in codex binary
 * (`consult.codexPath`). The stand-in records every argv and working directory, so these tests pin
 * the exact `--config` overrides the SDK hands the CLI, not just the object codev builds.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { writeNodeScript, writeShScript } from '../../../__tests__/helpers/warm-executables.js';

/** When set, the next `execFileSync` throws this instead of running (the listing's timeout). */
let nextExecFailure: unknown;

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    execFileSync: (...args: Parameters<typeof actual.execFileSync>) => {
      if (nextExecFailure) {
        const failure = nextExecFailure;
        nextExecFailure = undefined;
        throw failure;
      }
      return actual.execFileSync(...args);
    },
  };
});

const { runCodexConsultation, resolveCodexBinary, bundledCodexVersion } = await import('../index.js');
const {
  buildCodexReviewConfig,
  codexMcpListArgs,
  codexMcpListByHand,
  describeCodexIsolation,
  listCodexMcpServers,
  parseCodexMcpList,
  CODEX_MCP_LIST_TIMEOUT_MS,
} = await import('../codex-isolation.js');

interface Invocation { argv: string[]; cwd: string }

let tmpDir: string;
let workspace: string;
let origHome: string | undefined;
let stderr: string[];

/**
 * A codex that answers `--version`, `mcp list --json` (with `listing`) and `exec` (one agent message
 * and a completed turn), logging each invocation.
 */
function writeFakeCodex(listing: { stdout: string; stderr?: string; exitCode?: number }): string {
  const file = join(tmpDir, 'fake-codex');
  const reply = join(tmpDir, 'listing.json');
  writeFileSync(reply, JSON.stringify(listing));
  writeNodeScript(file, `const fs = require('fs');
const argv = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(join(tmpDir, 'invocations.jsonl'))}, JSON.stringify({ argv, cwd: process.cwd() }) + '\\n');
if (argv[0] === '--version') { console.log('codex-cli 9.9.9'); process.exit(0); }
const mcp = argv.indexOf('mcp');
if (mcp !== -1 && argv[mcp + 1] === 'list') {
  const listing = JSON.parse(fs.readFileSync(${JSON.stringify(reply)}, 'utf-8'));
  process.stdout.write(listing.stdout);
  if (listing.stderr) process.stderr.write(listing.stderr);
  process.exit(listing.exitCode ?? 0);
}
if (argv[0] === 'exec') {
  fs.readFileSync(0);
  for (const event of [
    { type: 'thread.started', thread_id: 't1' },
    { type: 'turn.started' },
    { type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: 'VERDICT: COMMENT' } },
    { type: 'turn.completed', usage: { input_tokens: 1, cached_input_tokens: 0, output_tokens: 1 } },
  ]) console.log(JSON.stringify(event));
  process.exit(0);
}
process.exit(64);
`); // not a new executable: its first run is slow on macOS (#2277)
  mkdirSync(join(workspace, '.codev'), { recursive: true });
  writeFileSync(join(workspace, '.codev', 'config.json'), JSON.stringify({ consult: { codexPath: file } }));
  return file;
}

function invocations(): Invocation[] {
  const log = join(tmpDir, 'invocations.jsonl');
  if (!existsSync(log)) return [];
  return readFileSync(log, 'utf-8').trim().split('\n').map((line) => JSON.parse(line) as Invocation);
}

const listingRun = () => invocations().filter((i) => i.argv.includes('mcp'));
const execRun = () => invocations().find((i) => i.argv[0] === 'exec');

/** The values the exec argv passes with `--config`. */
function configOverrides(argv: string[]): string[] {
  return argv.flatMap((arg, i) => (argv[i - 1] === '--config' ? [arg] : []));
}

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), 'bugfix-2021-'));
  workspace = join(tmpDir, 'workspace');
  mkdirSync(workspace);
  // A real ~/.codev/config.json (which may set consult.codexPath) must not leak into assertions.
  origHome = process.env.HOME;
  process.env.HOME = join(tmpDir, 'fake-home');
  stderr = [];
  nextExecFailure = undefined;
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    stderr.push(args.map(String).join(' '));
  });
});

afterEach(() => {
  process.env.HOME = origHome;
  vi.restoreAllMocks();
  rmSync(tmpDir, { recursive: true, force: true });
});

// The stand-in codex is a #!node script, which Windows cannot run as a binary (Spec 1658, M13).
describe.skipIf(process.platform === 'win32')('the codex reviewer starts without apps, plugins or MCP servers (#2021)', () => {
  it('lists the MCP servers with the thread binary, in the thread directory, then disables each one', async () => {
    writeFakeCodex({ stdout: JSON.stringify([{ name: 'alpha', enabled: true }, { name: 'beta@plugin/x', enabled: true }]) });

    await runCodexConsultation('q', 'role', workspace);

    expect(listingRun()).toEqual([{
      argv: ['-c', 'features.apps=false', '-c', 'features.plugins=false', 'mcp', 'list', '--json'],
      cwd: realpathSync(workspace),
    }]);
    const exec = execRun();
    expect(exec).toBeDefined();
    const overrides = configOverrides(exec!.argv);
    expect(overrides).toEqual(expect.arrayContaining([
      'features.apps=false',
      'features.plugins=false',
      'mcp_servers.alpha.enabled=false',
      'mcp_servers.beta@plugin/x.enabled=false',
    ]));
    expect(exec!.argv[exec!.argv.indexOf('--cd') + 1]).toBe(workspace);
    expect(stderr).toContain('[CODEX] isolation: apps off, plugins off, 2 user MCP servers disabled');
  });

  it('leaves web_search to the user\'s own Codex settings', async () => {
    writeFakeCodex({ stdout: '[]' });

    await runCodexConsultation('q', 'role', workspace);

    const overrides = configOverrides(execRun()!.argv);
    expect(overrides.filter((o) => o.startsWith('web_search') || o.startsWith('tools.web_search'))).toEqual([]);
    expect(overrides.filter((o) => o.startsWith('mcp_servers'))).toEqual([]);
    expect(stderr).toContain('[CODEX] isolation: apps off, plugins off, 0 user MCP servers disabled');
  });

  it('fails the lane, with the command to run by hand, when the listing exits non-zero', async () => {
    // A config error can echo a line of the user's Codex config: it is not quoted back.
    writeFakeCodex({ stdout: '', stderr: 'config error near env = { TOKEN = "s3cret" }', exitCode: 2 });
    const outputPath = join(tmpDir, 'review.md');
    writeFileSync(outputPath, 'VERDICT: APPROVE (from an earlier run)');

    const err = await runCodexConsultation('q', 'role', workspace, outputPath).catch((e: unknown) => e as Error);

    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(/^Cannot list the MCP servers a codex review would start \(exit 2\), /);
    expect((err as Error).message).not.toContain('s3cret');
    expect((err as Error).message).toContain('does not start the review');
    expect((err as Error).message).toContain(`To see why, run: cd ${workspace} && `);
    expect((err as Error).message).toContain('mcp list --json');
    // A failure before the thread is not a model rejection.
    expect((err as Error).message).not.toContain('The codex lane ran');
    expect(execRun()).toBeUndefined();
    expect(existsSync(outputPath)).toBe(false);
  });

  it('fails the lane on output it cannot read, without quoting it back', async () => {
    writeFakeCodex({ stdout: 'not json: SECRET-HEADER-VALUE' });

    const err = await runCodexConsultation('q', 'role', workspace).catch((e: unknown) => e as Error);

    expect((err as Error).message).toMatch(/printed 29 bytes that are not JSON/);
    expect((err as Error).message).not.toContain('SECRET-HEADER-VALUE');
    expect(execRun()).toBeUndefined();
  });

  it('fails the lane on a server name a --config override cannot address', async () => {
    writeFakeCodex({ stdout: JSON.stringify([{ name: 'ok' }, { name: 'my.server' }]) });

    const err = await runCodexConsultation('q', 'role', workspace).catch((e: unknown) => e as Error);

    expect((err as Error).message).toContain('cannot disable the MCP server "my.server"');
    expect(execRun()).toBeUndefined();
  });
});

describe('listCodexMcpServers', () => {
  it('fails loudly when the listing times out', () => {
    nextExecFailure = Object.assign(new Error('spawnSync codex ETIMEDOUT'), { code: 'ETIMEDOUT', signal: 'SIGTERM' });

    expect(() => listCodexMcpServers({ command: '/opt/codex', args: [] }, '/work/space'))
      .toThrow(`Cannot list the MCP servers a codex review would start (no answer within ${CODEX_MCP_LIST_TIMEOUT_MS / 1000}s)`);
  });

  it('runs the bundled CLI through its launcher, which is the version the SDK runs', () => {
    const { launch } = resolveCodexBinary(tmpDir);
    expect(launch.command).toBe(process.execPath);
    const version = execFileSync(launch.command, [...launch.args, '--version'], { encoding: 'utf-8' }).trim();
    expect(version).toBe(`codex-cli ${bundledCodexVersion()}`);
    // Starts the real bundled codex: under full-suite load that has taken 6.7s, past the 5s default.
  }, 30_000);
});

describe('the command to run by hand', () => {
  // A POSIX shell runs the pasted line here; Windows gets the PowerShell form, pinned below.
  it.skipIf(process.platform === 'win32')('runs literally when pasted: nothing in a path is expanded', () => {
    const odd = `ws $(touch PWNED-dollar) \`touch PWNED-backtick\` $HOME 'quoted' "double"`;
    const dir = join(tmpDir, odd);
    mkdirSync(dir);
    const out = join(tmpDir, 'argv.txt');
    const command = join(tmpDir, `codex $(touch PWNED-command)`);
    writeShScript(command, `#!/bin/sh\nprintf '%s\\n' "$PWD" "$@" > ${JSON.stringify(out)}\n`);

    const line = codexMcpListByHand({ command, args: [] }, dir, 'linux');
    execFileSync('/bin/sh', ['-c', line], { cwd: tmpDir });

    expect(readFileSync(out, 'utf-8').split('\n').slice(0, 8)).toEqual([
      dir, '-c', 'features.apps=false', '-c', 'features.plugins=false', 'mcp', 'list', '--json',
    ]);
    for (const marker of ['PWNED-dollar', 'PWNED-backtick', 'PWNED-command']) {
      expect(existsSync(join(tmpDir, marker))).toBe(false);
    }
  });

  it('writes a PowerShell line on Windows, single-quoted so nothing is expanded', () => {
    expect(codexMcpListByHand(
      { command: 'C:\\Program Files\\nodejs\\node.exe', args: ["C:\\it's $here\\codex.js"] },
      'C:\\work\\a,b',
      'win32',
    )).toBe(
      "Set-Location -LiteralPath 'C:\\work\\a,b'; & 'C:\\Program Files\\nodejs\\node.exe' " +
      "'C:\\it''s $here\\codex.js' -c features.apps=false -c features.plugins=false mcp list --json",
    );
  });
});

describe('parseCodexMcpList', () => {
  it('returns the names, and only the names', () => {
    expect(parseCodexMcpList(JSON.stringify([
      { name: 'a', transport: { type: 'stdio', command: 'x', env: { TOKEN: 'secret' } } },
      { name: 'b_c-d:e@f/g' },
    ]))).toEqual(['a', 'b_c-d:e@f/g']);
    expect(parseCodexMcpList('[]')).toEqual([]);
  });

  it.each([
    ['{}', /not a list of servers/],
    ['[{"enabled":true}]', /without a string name/],
    ['[null]', /without a string name/],
  ])('rejects %s', (stdout, message) => {
    expect(() => parseCodexMcpList(stdout)).toThrow(message);
  });

  it.each(['a.b', 'a=b', ' a', 'a b', '', 'enabled"x'])('rejects the server name %j', (name) => {
    expect(() => parseCodexMcpList(JSON.stringify([{ name }]))).toThrow(/cannot disable the MCP server/);
  });
});

describe('buildCodexReviewConfig', () => {
  // An opaque path: buildCodexReviewConfig only passes it through.
  const ROLE_FILE = 'role-file.md';

  it('turns apps and plugins off and disables each server', () => {
    expect(buildCodexReviewConfig(ROLE_FILE, ['a', '__proto__'])).toEqual({
      model_instructions_file: ROLE_FILE,
      features: { apps: false, plugins: false },
      mcp_servers: Object.fromEntries([['a', { enabled: false }], ['__proto__', { enabled: false }]]),
    });
  });

  it('adds no mcp_servers table when there are no servers', () => {
    expect(buildCodexReviewConfig(ROLE_FILE, [])).toEqual({
      model_instructions_file: ROLE_FILE,
      features: { apps: false, plugins: false },
    });
  });

  it('refuses a name that would address another key', () => {
    expect(() => buildCodexReviewConfig(ROLE_FILE, ['x.command'])).toThrow(/cannot disable the MCP server "x.command"/);
  });
});

describe('the listing argv and the isolation line', () => {
  it('passes the reviewer features before `mcp list --json`, after any launcher args', () => {
    expect(codexMcpListArgs({ command: 'node', args: ['/pkg/bin/codex.js'] }))
      .toEqual(['/pkg/bin/codex.js', '-c', 'features.apps=false', '-c', 'features.plugins=false', 'mcp', 'list', '--json']);
  });

  it('counts the disabled servers', () => {
    expect(describeCodexIsolation(1)).toBe('[CODEX] isolation: apps off, plugins off, 1 user MCP server disabled');
  });
});
