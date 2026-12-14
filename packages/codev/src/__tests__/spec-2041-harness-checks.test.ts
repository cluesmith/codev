/**
 * Spec 2041 (plan phase 6, test 16a's harness half): the claude, codex and opencode install and
 * sign-in checks live in `lib/harness-checks.ts`, which `codev doctor` and Tower both call.
 *
 * - Doctor's harness section ("AI CLI Dependencies" and "AI Model Verification") is
 *   byte-identical to what doctor printed before the checks moved, with the same stub CLIs. The
 *   expected sections below were captured from doctor before the move and are compared after it.
 * - Tower's reading of the same checks: one installed and signed in, one installed and not
 *   signed in, one missing; opencode's sign-in is reported as not checked.
 *
 * Every CLI here is a stub on an isolated PATH: no real harness runs.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStubClaude, STUB_LOGGED_IN_STATUS, STUB_LOGGED_OUT_STATUS, type StubClaude, type StubClaudeOptions } from './helpers/stub-claude.js';
import { SPAWNING_TEST_TIMEOUT_MS } from './helpers/spawning-test-timeout.js';

// Every test here runs doctor or a harness check over stub CLIs: up to 1.4 s alone, 9 processes
// for a doctor run (two of them the Node stub claude), past 5 s on a loaded machine (#2076). The
// hooks get as long, since `afterEach` waits out a run its test left behind.
vi.setConfig({ testTimeout: SPAWNING_TEST_TIMEOUT_MS, hookTimeout: SPAWNING_TEST_TIMEOUT_MS });

vi.mock('chalk', () => {
  const identity = (s: string) => s;
  const chainable = () => {
    const fn = (s: string) => s;
    (fn as unknown as Record<string, unknown>).bold = identity;
    return fn;
  };
  return {
    default: {
      bold: identity,
      green: chainable(),
      yellow: chainable(),
      red: chainable(),
      blue: identity,
      dim: identity,
      gray: chainable(),
    },
  };
});

// Doctor's Tower section reads port 4100's owner; nothing here may look at the live Tower.
vi.mock('../agent-farm/utils/port.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../agent-farm/utils/port.js')>();
  return { ...actual, getProcessesOnPort: () => [] };
});

const SAVED_ENV = [
  'PATH', 'HOME', 'CODEV_CLAUDE_BIN', 'CODEV_AGY_BIN', 'CODEV_ALLOW_REAL_CLAUDE', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN',
] as const;

interface StubCli {
  /** stdout and exit code for `--version`. */
  version?: { stdout: string; exitCode?: number };
  /** stdout, stderr and exit code for `login status` (codex). */
  login?: { stdout?: string; stderr?: string; exitCode: number };
}

let tmpDir: string;
let binDir: string;
let savedEnv: Record<string, string | undefined>;
let originalCwd: string;
const stubs: StubClaude[] = [];

/** `which`, the one host tool doctor's lookup runs, beside the stubs; nothing else from the host PATH. */
function linkWhich(dir: string): void {
  const which = ['/usr/bin/which', '/bin/which'].find((candidate) => fs.existsSync(candidate));
  if (!which) throw new Error('no which on this host');
  fs.symlinkSync(which, path.join(dir, 'which'));
}

function writeStubCli(name: string, cli: StubCli): void {
  const version = cli.version ?? { stdout: `${name} 1.0.0` };
  const login = cli.login ?? { stdout: 'Logged in', exitCode: 0 };
  const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  const script = [
    '#!/bin/sh',
    'case "$1" in',
    `  --version) printf '%s\\n' ${quote(version.stdout)}; exit ${version.exitCode ?? 0} ;;`,
    `  login) printf '%s' ${quote(login.stdout ?? '')}; printf '%s' ${quote(login.stderr ?? '')} >&2; exit ${login.exitCode} ;;`,
    'esac',
    'exit 0',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(binDir, name), script, { mode: 0o755 });
}

function pinClaude(options?: StubClaudeOptions): StubClaude {
  const stub = createStubClaude(options);
  stubs.push(stub);
  process.env.CODEV_CLAUDE_BIN = stub.bin;
  return stub;
}

/**
 * The doctor runs and harness checks under way. A test that times out leaves its run going, and
 * the test itself resumes when that run ends and may start the next: they would print into the
 * next test's capture and run under its environment (#2076). `afterEach` waits until none is.
 */
const underWay = new Set<Promise<unknown>>();

function track<T>(run: Promise<T>): Promise<T> {
  underWay.add(run);
  const done = () => underWay.delete(run);
  run.then(done, done);
  return run;
}

/** Doctor's harness section: from "AI CLI Dependencies" to the line before the next section. */
async function doctorHarnessSection(): Promise<string[]> {
  const lines: string[] = [];
  vi.spyOn(console, 'log').mockImplementation((...args) => {
    lines.push(args.join(' '));
  });
  // Doctor erases each "verifying..." line with a cursor escape on stdout.
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  vi.resetModules();
  await track(import('../commands/doctor.js').then(({ doctor }) => doctor()));
  const start = lines.findIndex((line) => line.startsWith('AI CLI Dependencies'));
  const verification = lines.findIndex((line) => line.startsWith('AI Model Verification'));
  expect(start).toBeGreaterThanOrEqual(0);
  expect(verification).toBeGreaterThan(start);
  let end = verification + 2;
  while (end < lines.length && lines[end] !== '') end++;
  return lines.slice(start, end);
}

beforeEach(() => {
  // Only when the last afterEach gave up waiting: fail here by name, not on the leftover's output.
  if (underWay.size > 0) throw new Error(`${underWay.size} doctor run or harness check from the previous test is still under way`);
  savedEnv = Object.fromEntries(SAVED_ENV.map((key) => [key, process.env[key]]));
  originalCwd = process.cwd();
  tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codev-2041-harness-')));
  binDir = path.join(tmpDir, 'bin');
  fs.mkdirSync(binDir);
  linkWhich(binDir);
  process.env.PATH = binDir;
  // No machine config and no workspace: the claude check runs in login mode.
  process.env.HOME = path.join(tmpDir, 'home');
  fs.mkdirSync(process.env.HOME);
  const cwd = path.join(tmpDir, 'cwd');
  fs.mkdirSync(cwd);
  process.chdir(cwd);
  // agy is not a harness the Machine Manager runs: keep its rows fixed (not installed).
  process.env.CODEV_AGY_BIN = path.join(tmpDir, 'no-agy');
  delete process.env.CODEV_ALLOW_REAL_CLAUDE;
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_AUTH_TOKEN;
});

afterEach(async () => {
  // A run its test outlived ends here, before anything it uses is restored; a failure of it is its
  // own test's, already reported. After each wait the test gets a turn (its `await` resumes after
  // this hook's) to start its next run, which is waited for too.
  while (underWay.size > 0) {
    await Promise.allSettled(underWay);
    await new Promise((resolve) => setImmediate(resolve));
  }
  process.chdir(originalCwd);
  for (const key of SAVED_ENV) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  for (const stub of stubs.splice(0)) stub.cleanup();
  fs.rmSync(tmpDir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const NOT_INSTALLED_AGY = '  ○ Gemini (agy) not installed (install: curl -fsSL https://antigravity.google/cli/install.sh | bash, then run `agy` once to sign in)';

describe.skipIf(process.platform === 'win32')('Spec 2041 — doctor\'s harness section is unchanged by the move', () => {
  it('claude signed in, codex installed and not signed in, opencode missing', async () => {
    pinClaude();
    writeStubCli('codex', {
      version: { stdout: 'codex-cli 0.167.0' },
      login: { stderr: 'Not logged in. Run `codex login` to authenticate.', exitCode: 1 },
    });

    expect(await doctorHarnessSection()).toEqual([
      'AI CLI Dependencies (at least one required)',
      '',
      '  ✓ Claude       2.1.326',
      '  ✓ Codex        working',
      '  ○ OpenCode     not installed (npm install -g opencode-ai)',
      NOT_INSTALLED_AGY,
      '',
      'AI Model Verification (checking auth & connectivity)',
      '',
      '  ⋯ Claude       verifying...',
      '  ✓ Claude       logged in (claude.ai) · max',
      '  ⋯ Codex        verifying...',
      '  ✗ Codex        auth error (Run "codex login status" in this directory and confirm it works without codev first)',
    ]);
  });

  it('claude logged out, codex signed in, opencode installed', async () => {
    pinClaude({ authStatus: { stdout: `${JSON.stringify(STUB_LOGGED_OUT_STATUS)}\n`, exitCode: 1 } });
    writeStubCli('codex', { version: { stdout: 'codex-cli 0.167.0' }, login: { stdout: 'Logged in using ChatGPT', exitCode: 0 } });
    writeStubCli('opencode', { version: { stdout: '0.15.0' } });

    expect(await doctorHarnessSection()).toEqual([
      'AI CLI Dependencies (at least one required)',
      '',
      '  ✓ Claude       2.1.326',
      '  ✓ Codex        working',
      '  ✓ OpenCode     working',
      NOT_INSTALLED_AGY,
      '',
      'AI Model Verification (checking auth & connectivity)',
      '',
      '  ⋯ Claude       verifying...',
      '  ⚠ Claude       not logged in (claude reports no login (authMethod: none). Run `claude auth login`.)',
      '  ⋯ Codex        verifying...',
      '  ✓ Codex        operational',
      '  ⋯ OpenCode     verifying...',
      '  ✓ OpenCode     operational',
    ]);
  });

  it('claude missing, codex whose --version fails, opencode whose --version fails', async () => {
    // The PATH walk needs the real-claude opt-in under a test runner (#1323); PATH holds no claude.
    delete process.env.CODEV_CLAUDE_BIN;
    process.env.CODEV_ALLOW_REAL_CLAUDE = '1';
    writeStubCli('codex', { version: { stdout: 'boom', exitCode: 2 }, login: { exitCode: 0 } });
    writeStubCli('opencode', { version: { stdout: 'boom', exitCode: 3 } });

    expect(await doctorHarnessSection()).toEqual([
      'AI CLI Dependencies (at least one required)',
      '',
      '  ⚠ Claude       not found (The claude CLI was not found on PATH. Codev runs your installed claude ' +
        '(the claude review lane, and the merge session of `codev update` and `codev adopt`). Install claude: ' +
        '`curl -fsSL https://claude.ai/install.sh | bash` for the native install, or ' +
        '`npm install -g @anthropic-ai/claude-code` for an npm install. Or set CODEV_CLAUDE_BIN to its absolute path.)',
      '  ⚠ Codex        (version unknown) (may be incompatible)',
      '  ⚠ OpenCode     (version unknown) (may be incompatible)',
      NOT_INSTALLED_AGY,
      '',
      'AI Model Verification (checking auth & connectivity)',
      '',
    ]);
  });
});

describe.skipIf(process.platform === 'win32')('Spec 2041 — Tower reads the same checks as installed and signed in', () => {
  async function check(name: 'claude' | 'codex' | 'opencode', env: NodeJS.ProcessEnv = process.env) {
    const root = process.env.HOME!;
    return track(import('../lib/harness-checks.js').then(({ checkHarness }) => checkHarness(name, { root, env })));
  }

  it('one installed and signed in, one installed and not signed in, one missing', async () => {
    pinClaude();
    writeStubCli('codex', {
      version: { stdout: 'codex-cli 0.167.0' },
      login: { stderr: 'Not logged in. Run `codex login` to authenticate.', exitCode: 1 },
    });

    // Spec 2093: claude's plan is the login's, named by `claudePlanName` (#2270): the stub's `max`
    // with no planTier is Max or Ultra, so it is as reported. The others report none.
    expect(await check('claude')).toEqual({ name: 'claude', installed: true, signedIn: true, plan: 'max', reason: null });
    expect(await check('codex')).toEqual({
      name: 'codex',
      installed: true,
      signedIn: false,
      plan: null,
      reason: 'auth error: Run "codex login status" in this directory and confirm it works without codev first',
    });
    expect(await check('opencode')).toEqual({
      name: 'opencode', installed: false, signedIn: null, plan: null, reason: 'not installed: npm install -g opencode-ai',
    });
  });

  it('opencode installed: its sign-in is not checked; codex signed in', async () => {
    writeStubCli('opencode', { version: { stdout: '0.15.0' } });
    writeStubCli('codex', { login: { stdout: 'Logged in using ChatGPT', exitCode: 0 } });
    expect(await check('opencode')).toEqual({
      name: 'opencode',
      installed: true,
      signedIn: null,
      plan: null,
      reason: 'sign-in not checked: opencode is multi-provider and has no login of its own',
    });
    expect(await check('codex')).toEqual({ name: 'codex', installed: true, signedIn: true, plan: null, reason: null });
  });

  it('#2270: a login on the Ultra plan is named Ultra, one on Max named Max', async () => {
    pinClaude({ authStatus: { stdout: `${JSON.stringify({ ...STUB_LOGGED_IN_STATUS, planTier: 'max_20x' })}\n` } });
    expect(await check('claude')).toMatchObject({ signedIn: true, plan: 'Ultra' });
    pinClaude({ authStatus: { stdout: `${JSON.stringify({ ...STUB_LOGGED_IN_STATUS, planTier: 'max_5x' })}\n` } });
    expect(await check('claude')).toMatchObject({ signedIn: true, plan: 'Max' });
  });

  it('claude logged out is installed and not signed in; below the floor, its sign-in is not checked', async () => {
    pinClaude({ authStatus: { stdout: `${JSON.stringify(STUB_LOGGED_OUT_STATUS)}\n`, exitCode: 1 } });
    expect(await check('claude')).toMatchObject({ installed: true, signedIn: false, plan: null });
    expect((await check('claude')).reason).toContain('claude auth login');

    const old = pinClaude({ version: { stdout: '2.1.100 (Claude Code)\n' } });
    const result = await check('claude');
    expect(result).toMatchObject({ installed: true, signedIn: null });
    expect(result.reason).toMatch(/^sign-in not checked: 2\.1\.100: claude 2\.1\.100 is older than/);
    expect(old.invocations('authStatus')).toHaveLength(0);
  });

  it('claude not found is not installed', async () => {
    delete process.env.CODEV_CLAUDE_BIN;
    process.env.CODEV_ALLOW_REAL_CLAUDE = '1';
    const result = await check('claude');
    expect(result).toMatchObject({ name: 'claude', installed: false, signedIn: null });
    expect(result.reason).toMatch(/^not found: The claude CLI was not found on PATH/);
  });

  it('looks CLIs up on the PATH it is given, not the process PATH', async () => {
    writeStubCli('codex', { login: { stdout: 'Logged in', exitCode: 0 } });
    const env = { ...process.env, PATH: binDir };
    process.env.PATH = path.join(tmpDir, 'empty');
    fs.mkdirSync(process.env.PATH);
    expect(await check('codex', env)).toMatchObject({ installed: true, signedIn: true });
    expect(await check('codex')).toMatchObject({ installed: false });
  });

  it('a slow CLI never blocks the event loop', async () => {
    writeStubCli('codex', { login: { stdout: 'Logged in', exitCode: 0 } });
    // `login status` answers after a second.
    const script = fs.readFileSync(path.join(binDir, 'codex'), 'utf8').replace('  login) ', '  login) sleep 1; ');
    fs.writeFileSync(path.join(binDir, 'codex'), script, { mode: 0o755 });
    fs.symlinkSync(['/bin/sleep', '/usr/bin/sleep'].find((p) => fs.existsSync(p))!, path.join(binDir, 'sleep'));

    let ticks = 0;
    const ticker = setInterval(() => { ticks++; }, 50);
    try {
      expect(await check('codex')).toMatchObject({ installed: true, signedIn: true });
    } finally {
      clearInterval(ticker);
    }
    expect(ticks).toBeGreaterThanOrEqual(10);
  });
});
