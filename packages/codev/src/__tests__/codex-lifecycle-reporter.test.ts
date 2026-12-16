/**
 * Spec 2410, R4: Codex's lifecycle reporter, run as a process (Node, fixture stdin) against a local HTTP
 * stub standing for Tower, as `lifecycle-reporter.test.ts` runs Claude Code's (SC-REP-1); the trust mark it
 * writes (SC-REP-4); and the declarations Codex is given (R4.4).
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  CODEX_DECLARATIONS_ENV,
  CODEX_REPORTER_SCRIPT,
  CODEX_REPORTER_SCRIPT_NAME,
  CODEX_TRUST_MARK_NAME,
  codexDeclarationArgs,
  codexDeclarationsHash,
  codexHookDeclarations,
  codexMarkHome,
  codexTrusts,
  ensureCodexReporterInstalled,
  forgetCodexTrust,
  readCodexTrustMark,
} from '../agent-farm/utils/codex-lifecycle-reporter.js';
import {
  buildLifecycleHookCommand,
  ensureLifecycleReporterInstalled,
  LIFECYCLE_REPORTER_SCRIPT,
  LIFECYCLE_REPORTER_SCRIPT_NAME,
} from '../agent-farm/utils/lifecycle-reporter.js';
import { parseLifecycleEvent } from '../agent-farm/servers/agent-state/route.js';

const KEY = 'b'.repeat(64);
const WORKTREE = '/repo/.builders/spir-2410';
const SESSION = '019b2410-0000-7000-8000-0000000000c1';
const HASH = '0123456789abcdef0123456789abcdef';

let base: string;
let scriptPath: string;
let farmDir: string;
let codexHome: string;

beforeAll(() => {
  base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'codex-reporter-')));
  farmDir = path.join(base, 'farm');
  fs.mkdirSync(farmDir);
  fs.writeFileSync(path.join(farmDir, 'local-key'), `${KEY}\n`);
});

afterAll(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

/** Each test's own hooks folder (the script and its mark) and Codex home. */
let hooksDir: string;
beforeEach(() => {
  hooksDir = fs.mkdtempSync(path.join(base, 'hooks-'));
  scriptPath = path.join(hooksDir, CODEX_REPORTER_SCRIPT_NAME);
  fs.writeFileSync(scriptPath, CODEX_REPORTER_SCRIPT);
  codexHome = path.join(hooksDir, 'codex-home');
});

// --- the stub Tower ---

type StubMode = 'accept' | 'hang' | 'error' | 'reject' | 'old-tower';

interface Stub {
  port: number;
  bodies: Array<Record<string, unknown>>;
  keys: Array<string | undefined>;
  close: () => Promise<void>;
}

const openStubs: Stub[] = [];

async function startStub(mode: StubMode): Promise<Stub> {
  const bodies: Array<Record<string, unknown>> = [];
  const keys: Array<string | undefined> = [];
  const sockets = new Set<import('node:net').Socket>();
  const server = http.createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', d => { body += d; });
    req.on('end', () => {
      const parsed = JSON.parse(body) as Record<string, unknown>;
      bodies.push(parsed);
      keys.push(req.headers['codev-tower-key'] as string | undefined);
      if (mode === 'hang') return;
      if (mode === 'error') return void res.writeHead(500).end('{"error":"boom"}');
      if (mode === 'reject' || (mode === 'old-tower' && 'record' in parsed)) return void res.writeHead(400).end('{"error":"INVALID_EVENT"}');
      res.writeHead(204).end();
    });
  });
  server.on('connection', s => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const stub: Stub = {
    port: (server.address() as AddressInfo).port,
    bodies,
    keys,
    close: () => new Promise<void>(resolve => {
      for (const s of sockets) s.destroy();
      server.close(() => resolve());
    }),
  };
  openStubs.push(stub);
  return stub;
}

afterEach(async () => {
  while (openStubs.length > 0) await openStubs.pop()!.close();
});

// --- running the script ---

interface RunResult { code: number | null; stdout: string; elapsedMs: number }

/** A clean environment: nothing inherited from the test runner's own agent identity or Codex home. */
function env(port: number, extra: Record<string, string> = {}): Record<string, string> {
  return {
    PATH: process.env.PATH ?? '',
    HOME: base,
    CODEV_AGENT_FARM_DIR: farmDir,
    CODEV_TOWER_PORT: String(port),
    CODEV_BUILDER_WORKTREE: WORKTREE,
    CODEX_HOME: codexHome,
    ...extra,
  };
}

function runReporter(payload: unknown, environment: Record<string, string>): Promise<RunResult> {
  return new Promise(resolve => {
    const started = Date.now();
    const child = spawn(process.execPath, [scriptPath], { env: environment, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    child.stdout.on('data', d => { stdout += d; });
    child.on('close', code => resolve({ code, stdout, elapsedMs: Date.now() - started }));
    child.stdin.on('error', () => {});
    child.stdin.end(typeof payload === 'string' ? payload : JSON.stringify(payload));
  });
}

function hook(event: string, fields: Record<string, unknown> = {}): Record<string, unknown> {
  return { session_id: SESSION, transcript_path: `/home/owner/.codex/sessions/2026/12/16/rollout-x-${SESSION}.jsonl`, cwd: WORKTREE, hook_event_name: event, ...fields };
}

async function report(payload: unknown, extra: Record<string, string> = {}): Promise<{ result: RunResult; bodies: Array<Record<string, unknown>> }> {
  const stub = await startStub('accept');
  const result = await runReporter(payload, env(stub.port, extra));
  return { result, bodies: stub.bodies };
}

describe('Codex reporter: what it reports (SC-REP-1)', () => {
  const cases: Array<[string, Record<string, unknown>, Record<string, unknown>]> = [
    ['SessionStart', hook('SessionStart', { source: 'startup', model: 'm' }), { event: 'session-started' }],
    ['UserPromptSubmit', hook('UserPromptSubmit', { prompt: 'go' }), { event: 'turn-started' }],
    ['PreToolUse', hook('PreToolUse', { tool_name: 'shell', tool_input: { command: ['ls'] } }), { event: 'tool-activity' }],
    ['PostToolUse', hook('PostToolUse', { tool_name: 'shell', tool_input: { command: ['ls'] } }), { event: 'tool-activity' }],
    [
      'PermissionRequest with a description',
      hook('PermissionRequest', { tool_name: 'shell', tool_input: { command: ['rm', '-rf', 'build'], description: 'Remove the build\n folder' } }),
      { event: 'needs-input', needsInput: { kind: 'permission', tool: 'shell', summary: 'Remove the build folder' } },
    ],
    [
      'PermissionRequest without one',
      hook('PermissionRequest', { tool_name: 'apply_patch', tool_input: { patch: 'secret text' } }),
      { event: 'needs-input', needsInput: { kind: 'permission', tool: 'apply_patch' } },
    ],
    ['Stop', hook('Stop', { last_assistant_message: 'done' }), { event: 'turn-ended' }],
    ['Interrupt', hook('Interrupt'), { event: 'turn-ended' }],
  ];

  for (const [name, payload, expected] of cases) {
    it(`${name} posts ${JSON.stringify(expected)} for the builder, with its session and record, and Tower's route takes it`, async () => {
      const { result, bodies } = await report(payload);
      expect(result).toMatchObject({ code: 0, stdout: '' });
      expect(bodies).toHaveLength(1);
      const body = bodies[0];
      expect(body).toEqual({
        agent: { kind: 'builder', worktreePath: WORKTREE },
        sessionId: SESSION,
        at: expect.any(Number),
        record: payload.transcript_path,
        ...expected,
      });
      expect(parseLifecycleEvent(body)).not.toBeNull();
    });
  }

  it('a long tool name and description are cut to the route\'s limits', async () => {
    const { bodies } = await report(hook('PermissionRequest', { tool_name: 't'.repeat(100), tool_input: { description: 'd'.repeat(300) } }));
    expect(bodies[0].needsInput).toEqual({ kind: 'permission', tool: 't'.repeat(64), summary: 'd'.repeat(200) });
    expect(parseLifecycleEvent(bodies[0])).not.toBeNull();
  });

  it('an architect is named by its workspace and name', async () => {
    const { bodies } = await report(hook('Stop'), { CODEV_BUILDER_WORKTREE: '', CODEV_ARCHITECT_WORKSPACE: '/repo', CODEV_ARCHITECT_NAME: 'main' });
    expect(bodies[0].agent).toEqual({ kind: 'architect', workspacePath: '/repo', name: 'main' });
  });

  it('with no identity, or the Machine Manager\'s variable alone, it posts nothing', async () => {
    expect((await report(hook('Stop'), { CODEV_BUILDER_WORKTREE: '' })).bodies).toEqual([]);
    expect((await report(hook('Stop'), { CODEV_BUILDER_WORKTREE: '', CODEV_MACHINE_MANAGER: '1' })).bodies).toEqual([]);
  });

  it('SessionEnd and hooks it does not report post nothing', async () => {
    for (const name of ['SessionEnd', 'Notification', 'SubagentStop', undefined]) {
      const { result, bodies } = await report(hook(name as string, name === undefined ? { hook_event_name: undefined } : {}));
      expect(result).toMatchObject({ code: 0, stdout: '' });
      expect(bodies).toEqual([]);
    }
  });

  it('no record field when transcript_path is absent, empty, not a string or too long', async () => {
    for (const value of [undefined, '', 42, `/${'x'.repeat(4096)}`]) {
      const { bodies } = await report({ ...hook('Stop'), transcript_path: value });
      expect(bodies[0]).not.toHaveProperty('record');
    }
  });

  it('sends the local key, read at hook time', async () => {
    const stub = await startStub('accept');
    await runReporter(hook('Stop'), env(stub.port));
    expect(stub.keys).toEqual([KEY]);
  });

  it('a 400 for a report with a record is sent once more without it; any other answer once only', async () => {
    const old = await startStub('old-tower');
    await runReporter(hook('Stop'), env(old.port));
    expect(old.bodies.map(body => 'record' in body)).toEqual([true, false]);
    const reject = await startStub('reject');
    await runReporter(hook('Stop', { transcript_path: undefined }), env(reject.port));
    expect(reject.bodies).toHaveLength(1);
  });

  it('exits 0 silently when Tower is down, slow or failing, and on malformed input', async () => {
    const down = await startStub('accept');
    const port = down.port;
    await down.close();
    openStubs.splice(openStubs.indexOf(down), 1);
    const hang = await startStub('hang');
    const failing = await startStub('error');
    const results = await Promise.all([
      runReporter(hook('Stop'), env(port)),
      runReporter(hook('Stop'), env(hang.port)),
      runReporter(hook('Stop'), env(failing.port)),
      runReporter('not json', env(failing.port)),
      runReporter('[1,2]', env(failing.port)),
      runReporter(hook('Stop', { session_id: 7 }), env(failing.port)),
      runReporter(hook('Stop'), env(failing.port, { CODEV_TOWER_PORT: 'nope' })),
    ]);
    for (const result of results) expect(result).toMatchObject({ code: 0, stdout: '' });
    // Bounded by the request deadline, not the hang.
    expect(results[1].elapsedMs).toBeLessThan(2500);
  });
});

describe('Codex reporter: the trust mark (SC-REP-4)', () => {
  const markFile = () => path.join(hooksDir, CODEX_TRUST_MARK_NAME);
  const mark = () => JSON.parse(fs.readFileSync(markFile(), 'utf8')) as { homes: Record<string, { declarations: string; at: number }> };

  it('SessionStart and SessionEnd write this Codex home\'s entry for the declarations named, with or without an identity', async () => {
    const before = Date.now();
    const { result, bodies } = await report(hook('SessionEnd', { reason: 'exit' }), { [CODEX_DECLARATIONS_ENV]: HASH, CODEV_BUILDER_WORKTREE: '' });
    expect(result).toMatchObject({ code: 0, stdout: '' });
    expect(bodies).toEqual([]);
    expect(mark().homes).toEqual({ [codexHome]: { declarations: HASH, at: expect.any(Number) } });
    expect(mark().homes[codexHome].at).toBeGreaterThanOrEqual(before);
    if (process.platform !== 'win32') expect(fs.statSync(markFile()).mode & 0o777).toBe(0o600);

    const other = 'fedcba9876543210fedcba9876543210';
    await report(hook('SessionStart'), { [CODEX_DECLARATIONS_ENV]: other });
    expect(mark().homes[codexHome].declarations).toBe(other);
    expect(readCodexTrustMark(hooksDir)[codexHome].declarations).toBe(other);
    // Nothing but the mark is left in the folder.
    expect(fs.readdirSync(hooksDir).sort()).toEqual([CODEX_REPORTER_SCRIPT_NAME, CODEX_TRUST_MARK_NAME].sort());
  });

  it('keeps other Codex homes\' entries, and starts afresh from a mark it cannot read', async () => {
    fs.writeFileSync(markFile(), JSON.stringify({ homes: { '/elsewhere/.codex': { declarations: 'aaaaaaaaaaaaaaaa', at: 1 } } }));
    await report(hook('SessionEnd'), { [CODEX_DECLARATIONS_ENV]: HASH });
    expect(Object.keys(mark().homes).sort()).toEqual(['/elsewhere/.codex', codexHome].sort());

    fs.writeFileSync(markFile(), 'not json');
    await report(hook('SessionEnd'), { [CODEX_DECLARATIONS_ENV]: HASH });
    expect(Object.keys(mark().homes)).toEqual([codexHome]);
  });

  it('with CODEX_HOME unset, the home is ~/.codex', async () => {
    const stub = await startStub('accept');
    // The home directory as Node finds it, as Codex does: HOME, and on Windows USERPROFILE.
    const environment = env(stub.port, { [CODEX_DECLARATIONS_ENV]: HASH, USERPROFILE: base });
    delete environment.CODEX_HOME;
    await runReporter(hook('SessionEnd'), environment);
    expect(Object.keys(mark().homes)).toEqual([path.join(base, '.codex')]);
    expect(codexMarkHome({ HOME: base }, base)).toBe(path.join(base, '.codex'));
  });

  it('writes no mark without the declarations\' hash, with one that is not a hash, or on another hook', async () => {
    await report(hook('SessionEnd'));
    await report(hook('SessionEnd'), { [CODEX_DECLARATIONS_ENV]: '../../etc' });
    await report(hook('Stop'), { [CODEX_DECLARATIONS_ENV]: HASH });
    expect(fs.existsSync(markFile())).toBe(false);
  });

  it('reads and forgets entries: --off removes this home\'s, and the file with the last', () => {
    fs.writeFileSync(markFile(), JSON.stringify({ homes: { [codexHome]: { declarations: HASH, at: 5 }, '/other': { declarations: HASH, at: 6 }, '/broken': { at: 'x' } } }));
    expect(readCodexTrustMark(hooksDir)).toEqual({ [codexHome]: { declarations: HASH, at: 5 }, '/other': { declarations: HASH, at: 6 } });
    expect(codexTrusts(HASH, codexHome, hooksDir)).toBe(true);
    expect(codexTrusts('another', codexHome, hooksDir)).toBe(false);
    expect(forgetCodexTrust(codexHome, hooksDir)).toBe(true);
    expect(codexTrusts(HASH, codexHome, hooksDir)).toBe(false);
    expect(forgetCodexTrust(codexHome, hooksDir)).toBe(false);
    expect(forgetCodexTrust('/other', hooksDir)).toBe(true);
    expect(fs.existsSync(markFile())).toBe(false);
  });
});

describe('Codex reporter: the declarations (R4.4)', () => {
  it('one per reported hook and SessionEnd, async but SessionEnd, no matcher, each 3 s, naming the reporter\'s command', () => {
    const declarations = codexHookDeclarations('/farm/hooks/codex-lifecycle-reporter.cjs');
    expect(declarations.map(d => d.slice(0, d.indexOf('=')))).toEqual([
      'hooks.SessionStart', 'hooks.UserPromptSubmit', 'hooks.PreToolUse', 'hooks.PostToolUse', 'hooks.PermissionRequest',
      'hooks.Stop', 'hooks.Interrupt', 'hooks.SessionEnd',
    ]);
    const command = buildLifecycleHookCommand('/farm/hooks/codex-lifecycle-reporter.cjs');
    expect(declarations[0]).toBe(`hooks.SessionStart=[{ hooks = [{ type = "command", command = ${JSON.stringify(command)}, async = true, timeout = 3 }] }]`);
    expect(declarations[7]).toBe(`hooks.SessionEnd=[{ hooks = [{ type = "command", command = ${JSON.stringify(command)}, timeout = 3 }] }]`);
    expect(declarations.join('\n')).not.toContain('matcher');
  });

  it('the command survives TOML quoting: a path with quotes, backslashes and spaces reads back the same', () => {
    const odd = '/farm "x"/a\\b c/codex-lifecycle-reporter.cjs';
    const declaration = codexHookDeclarations(odd)[0];
    const quoted = /command = ("(?:[^"\\]|\\.)*")/.exec(declaration)![1];
    expect(JSON.parse(quoted)).toBe(buildLifecycleHookCommand(odd));
  });

  it('are the same text for every agent, so one hash names them; the arguments are -c each', () => {
    const one = codexHookDeclarations(scriptPath);
    expect(codexHookDeclarations(scriptPath)).toEqual(one);
    expect(codexDeclarationsHash(one)).toMatch(/^[0-9a-f]{32}$/);
    expect(codexDeclarationsHash(one)).toBe(codexDeclarationsHash([...one]));
    expect(codexDeclarationsHash(codexHookDeclarations(`${scriptPath}x`))).not.toBe(codexDeclarationsHash(one));
    expect(codexDeclarationArgs(one)).toEqual(one.flatMap(d => ['-c', d]));
  });

  it('installs the script beside Claude Code\'s files without touching them', () => {
    const dir = fs.mkdtempSync(path.join(base, 'install-'));
    ensureLifecycleReporterInstalled(dir);
    const claude = fs.readFileSync(path.join(dir, LIFECYCLE_REPORTER_SCRIPT_NAME), 'utf8');
    const installed = ensureCodexReporterInstalled(dir);
    expect(installed).toBe(path.join(dir, CODEX_REPORTER_SCRIPT_NAME));
    expect(fs.readFileSync(installed, 'utf8')).toBe(CODEX_REPORTER_SCRIPT);
    if (process.platform !== 'win32') {
      expect(fs.statSync(installed).mode & 0o777).toBe(0o600);
      expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
    }
    expect(fs.readFileSync(path.join(dir, LIFECYCLE_REPORTER_SCRIPT_NAME), 'utf8')).toBe(claude);
    expect(claude).toBe(LIFECYCLE_REPORTER_SCRIPT);
  });
});
