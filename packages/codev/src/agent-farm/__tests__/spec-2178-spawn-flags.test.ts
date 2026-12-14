/**
 * Spec 2178 (R2–R5): `afx spawn` starts a builder on a profile or one-off, records it, and refuses
 * what cannot start before anything exists.
 *
 * Drives the real `spawn()` against a scratch git workspace (`helpers/spawn-profile-workspace.ts`)
 * whose profiles name stand-in programs by absolute path. Faked: the Tower client (no terminal
 * runs; each request is kept), the builder row, porch init (it writes the project's status.yaml as
 * porch would), and the harness sign-in checks, so no real codex, agy or claude is ever run or
 * looked up.
 *
 * - `--profile` in every mode that makes a worktree (issue, `--task`, `--protocol`, `--worktree`)
 *   writes `.builder-launch.json` before Tower starts the terminal, and the launch script runs the
 *   profile's words on its harness (codex's role flag, none of Claude's).
 * - A fresh default spawn, the global `--builder-cmd` and a one-off are recorded too.
 * - R3: a `choose: person` profile and a one-off need the person's flag, and start with it.
 * - Each refusal (the flag combinations, `--shell`, R4 a–d and f–h, a signed-out harness) exits
 *   naming what is wrong and leaves no worktree, porch project, row or terminal. R4e never applies
 *   to a builder: the one harness that serves a single role, OpenCode, serves builders.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SpawnOptions } from '../types.js';
import { makeSpawnWorkspace, type SpawnWorkspace } from './helpers/spawn-profile-workspace.js';
import { writeShScript } from '../../__tests__/helpers/warm-executables.js';

interface TerminalRequest {
  command: string;
  args: string[];
  cwd: string;
  roleId?: string;
  /** Whether the worktree's launch record existed when Tower was asked for the terminal. */
  recordFirst: boolean;
}

const holder = vi.hoisted(() => ({
  terminals: [] as TerminalRequest[],
  rows: [] as Array<Record<string, unknown>>,
  porchInits: [] as string[],
  checks: [] as string[],
  signedIn: {} as Record<string, boolean | null>,
}));

vi.mock('../lib/tower-client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/tower-client.js')>();
  return {
    ...actual,
    getTowerClient: () => ({
      createTerminal: async (req: Omit<TerminalRequest, 'recordFirst'>) => {
        holder.terminals.push({ ...req, recordFirst: existsSync(join(req.cwd, '.builder-launch.json')) });
        return { id: `term-${holder.terminals.length}` };
      },
      getTerminalWsUrl: (id: string) => `ws://tower.test/${id}`,
    }),
  };
});

vi.mock('../state.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../state.js')>();
  return { ...actual, upsertBuilder: (row: Record<string, unknown>) => { holder.rows.push(row); } };
});

vi.mock('../commands/spawn-worktree.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../commands/spawn-worktree.js')>();
  return {
    ...actual,
    initPorchInWorktree: async (worktreePath: string, protocol: string, projectId: string, name: string) => {
      holder.porchInits.push(projectId);
      const project = join(worktreePath, 'codev', 'projects', `${projectId}-${name}`);
      mkdirSync(project, { recursive: true });
      writeFileSync(join(project, 'status.yaml'), `id: '${projectId}'\nprotocol: ${protocol}\nphase: specify\n`);
    },
  };
});

vi.mock('../../lib/harness-checks.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/harness-checks.js')>();
  return {
    ...actual,
    checkHarness: async (name: string) => {
      holder.checks.push(name);
      return { name, installed: true, signedIn: holder.signedIn[name] ?? true, plan: null, reason: null };
    },
  };
});

const { spawn } = await import('../commands/spawn.js');

const AGY_BLOCK = { roleArgs: ['--role-file', '${ROLE_FILE}'], roleScriptFragment: '--role-file "${ROLE_FILE}"' };
/** What a Claude launch script carries that no other harness's may. */
const CLAUDE_WORDS = ['--session-id', '--append-system-prompt'];

let work: SpawnWorkspace;
let originalCwd: string;
let originalHome: string | undefined;
let errorSpy: ReturnType<typeof vi.spyOn>;
let logSpy: ReturnType<typeof vi.spyOn>;

const errors = () => errorSpy.mock.calls.map((c) => c.join(' ')).join('\n');
const printed = () => logSpy.mock.calls.map((c) => c.join(' ')).join('\n');

function profiles(): Record<string, unknown> {
  return {
    codex: { command: [work.bin('codex'), '-m', 'm2'], harness: 'codex', for: ['builder'] },
    'agy-arch': { command: [work.bin('agy')], harness: 'agy', for: ['architect'] },
    careful: { command: [work.bin('claude'), '--permission-mode', 'plan'], harness: 'claude', choose: 'person' },
    oc: { command: [work.bin('opencode')], harness: 'opencode', for: ['builder'] },
    mixed: { command: [work.bin('codex')], harness: 'claude' },
    absent: { command: [join(work.ws, 'no-such-dir', 'codex')], harness: 'codex' },
    unknown: { command: [work.bin('codex')], harness: 'nope' },
    retired: { command: [work.bin('codex')], harness: 'gemini' },
  };
}

/** The one worktree a spawn made, whose name starts with `prefix`. */
function onlyWorktree(prefix: string): string {
  const dirs = work.worktrees();
  expect(dirs).toHaveLength(1);
  expect(dirs[0].startsWith(prefix)).toBe(true);
  return dirs[0];
}

function record(dir: string): unknown {
  return JSON.parse(work.read(dir, '.builder-launch.json'));
}

/** `options` is refused naming `words`, and nothing exists afterwards. */
async function expectRefused(options: SpawnOptions, words: string | RegExp): Promise<void> {
  await expect(spawn(options)).rejects.toThrow('process.exit(1)');
  if (typeof words === 'string') expect(errors()).toContain(words);
  else expect(errors()).toMatch(words);
  expect(work.worktrees(), 'no worktree').toEqual([]);
  expect(holder.porchInits, 'no porch project').toEqual([]);
  expect(existsSync(join(work.ws, 'codev', 'projects')), 'no porch project in the workspace').toBe(false);
  expect(holder.rows, 'no builder row').toEqual([]);
  expect(holder.terminals, 'no terminal').toEqual([]);
}

beforeEach(() => {
  originalCwd = process.cwd();
  originalHome = process.env.HOME;
  work = makeSpawnWorkspace('spec-2178-spawn-');
  work.writeConfig({ harness: { agy: AGY_BLOCK }, profiles: profiles() });
  // Isolate HOME so a developer's ~/.codev/config.json cannot add a layer.
  process.env.HOME = join(work.ws, '..');
  process.chdir(work.ws);
  holder.terminals = [];
  holder.rows = [];
  holder.porchInits = [];
  holder.checks = [];
  holder.signedIn = {};
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Error(`process.exit(${code})`);
  }) as never);
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  process.chdir(originalCwd);
  if (originalHome === undefined) delete process.env.HOME;
  else process.env.HOME = originalHome;
  work.cleanup();
});

describe.skipIf(process.platform === 'win32')('Spec 2178 R4h — a fresh spawn on a relative program', () => {
  it('looks in the workspace, as the worktree does not exist yet', async () => {
    work.writeConfig({ profiles: { local: { command: ['./tools/codex'], harness: 'codex' } } });
    const options: SpawnOptions = { task: 'x', profile: 'local', noRole: true };
    await expectRefused(options, 'which is not installed here');

    mkdirSync(join(work.ws, 'tools'));
    writeShScript(join(work.ws, 'tools', 'codex'), '#!/bin/sh\nexit 1\n');
    await spawn(options);
    expect(record(onlyWorktree('task-'))).toMatchObject({ command: ['./tools/codex'] });
  });
});

describe.skipIf(process.platform === 'win32')('Spec 2178 — afx spawn --profile in every worktree mode', () => {
  const codexRecord = () => ({ version: 1, profile: 'codex', command: [work.bin('codex'), '-m', 'm2'], harness: 'codex' });

  /** The launch script runs the codex profile's words with codex's role flag and none of Claude's. */
  function expectCodexScript(dir: string, withRole = true): void {
    const script = work.read(dir, '.builder-start.sh');
    expect(script).toContain(`${work.bin('codex')} -m m2${withRole ? " -c model_instructions_file='" : ''}`);
    for (const word of CLAUDE_WORDS) expect(script).not.toContain(word);
    expect(holder.terminals).toHaveLength(1);
    expect(holder.terminals[0].recordFirst, 'the record is written before Tower starts the terminal').toBe(true);
    expect(holder.checks, 'the sign-in is checked on the profile\'s harness').toEqual(['codex']);
  }

  it('an issue: the record names the profile, and the script runs its words on codex', async () => {
    await spawn({ issueNumber: 42, protocol: 'spir', profile: 'codex' });
    expect(onlyWorktree('spir-42')).toBe('spir-42');
    expect(record('spir-42')).toEqual(codexRecord());
    expectCodexScript('spir-42');
    expect(holder.rows).toEqual([expect.objectContaining({ id: 'builder-spir-42', type: 'spec' })]);
    expect(printed()).toContain('codex · codex (codex)');
  });

  it('--task', async () => {
    await spawn({ task: 'Do the thing', profile: 'codex' });
    const dir = onlyWorktree('task-');
    expect(record(dir)).toEqual(codexRecord());
    expectCodexScript(dir);
  });

  it('--protocol', async () => {
    await spawn({ protocol: 'maintain', profile: 'codex' });
    const dir = onlyWorktree('maintain-');
    expect(record(dir)).toEqual(codexRecord());
    expectCodexScript(dir);
  });

  it('--worktree', async () => {
    await spawn({ worktree: true, profile: 'codex' });
    const dir = onlyWorktree('worktree-');
    expect(record(dir)).toEqual(codexRecord());
    expectCodexScript(dir);
  });

  it('a fresh spawn on the default is recorded as the default, and runs as it always has', async () => {
    await spawn({ task: 'Default work' });
    const dir = onlyWorktree('task-');
    expect(record(dir)).toEqual({ version: 1, profile: 'default', command: 'claude', harness: 'claude' });
    const script = work.read(dir, '.builder-start.sh');
    expect(script).toMatch(/\n {2}claude .*--session-id/);
    expect(holder.checks).toEqual(['claude']);
  });

  it('--profile default chooses the workspace default explicitly', async () => {
    work.writeConfig({ profiles: profiles(), shell: { builder: [work.bin('codex'), '-m', 'dflt'] } });
    await spawn({ task: 'Back to the default', profile: 'default' });
    const dir = onlyWorktree('task-');
    expect(record(dir)).toEqual({ version: 1, profile: 'default', command: `${work.bin('codex')} -m dflt`, harness: 'codex' });
    expect(work.read(dir, '.builder-start.sh')).toContain(`${work.bin('codex')} -m dflt -c model_instructions_file=`);
  });

  it('the global --builder-cmd is a default on another command, recorded as what it ran', async () => {
    await spawn({ task: 'Override', builderCmd: `${work.bin('codex')} -m m9` });
    const dir = onlyWorktree('task-');
    expect(record(dir)).toEqual({ version: 1, profile: 'default', command: `${work.bin('codex')} -m m9`, harness: 'codex' });
    expect(work.read(dir, '.builder-start.sh')).toContain(`${work.bin('codex')} -m m9 -c model_instructions_file=`);
  });

  it('R3: a one-off starts with the person\'s flag, recorded as one-off with its harness', async () => {
    await spawn({ task: 'One-off', cmd: `${work.bin('codex')} -m m3`, harness: 'codex', approved: true });
    const dir = onlyWorktree('task-');
    expect(record(dir)).toEqual({ version: 1, profile: 'one-off', command: [work.bin('codex'), '-m', 'm3'], harness: 'codex' });
  });

  it('R3: a choose-person profile starts with the person\'s flag', async () => {
    await spawn({ task: 'Careful', profile: 'careful', approved: true });
    const dir = onlyWorktree('task-');
    expect(record(dir)).toEqual({
      version: 1, profile: 'careful', command: [work.bin('claude'), '--permission-mode', 'plan'], harness: 'claude',
    });
    expect(work.read(dir, '.builder-start.sh')).toContain(`${work.bin('claude')} --permission-mode plan`);
  });

  it('a custom harness (agy) for builders runs its block\'s role fragment', async () => {
    work.writeConfig({
      harness: { agy: AGY_BLOCK },
      profiles: { agyb: { command: [work.bin('agy'), '--model', 'm1'], harness: 'agy', for: ['builder'] } },
    });
    await spawn({ task: 'On agy', profile: 'agyb' });
    const dir = onlyWorktree('task-');
    const script = work.read(dir, '.builder-start.sh');
    expect(script).toContain(`${work.bin('agy')} --model m1 --role-file "${work.inWorktree(dir, '.builder-role.md')}"`);
    for (const word of CLAUDE_WORDS) expect(script).not.toContain(word);
    // The sign-in gate does not check a custom harness.
    expect(holder.checks).toEqual([]);
  });
});

describe.skipIf(process.platform === 'win32')('Spec 2178 — every refusal at spawn leaves nothing behind', () => {
  it('--profile with --cmd', async () => {
    await expectRefused({ task: 't', profile: 'codex', cmd: work.bin('codex'), harness: 'codex' }, '--profile and --cmd cannot be given together');
  });

  it('--cmd without --harness, and --harness without --cmd', async () => {
    await expectRefused({ task: 't', cmd: work.bin('codex') }, '--cmd needs --harness');
    await expectRefused({ task: 't', harness: 'codex' }, '--harness is given only with --cmd');
  });

  it('--builder-cmd with --profile or --cmd', async () => {
    await expectRefused({ task: 't', profile: 'codex', builderCmd: 'claude' }, '--builder-cmd cannot be given with --profile or --cmd');
    await expectRefused({ task: 't', cmd: work.bin('codex'), harness: 'codex', builderCmd: 'claude' }, '--builder-cmd cannot be given with --profile or --cmd');
  });

  it('a --cmd word with "$" (R1)', async () => {
    await expectRefused({ task: 't', cmd: `${work.bin('codex')} $HOME`, harness: 'codex', approved: true }, 'contains "$"');
  });

  it('any choosing flag with --shell', async () => {
    const words = '--shell has no worktree to record it in';
    await expectRefused({ shell: true, profile: 'codex' }, words);
    await expectRefused({ shell: true, cmd: work.bin('codex'), harness: 'codex' }, words);
    await expectRefused({ shell: true, approved: true }, words);
  });

  it('R4a: an undefined profile, listing the defined ones and the files read', async () => {
    await expectRefused({ task: 't', profile: 'nope' }, /No profile named "nope"\. Defined profiles: codex, agy-arch, .*Config files read: .*config\.json/);
  });

  it('R4b: a profile for architects only', async () => {
    await expectRefused({ task: 't', profile: 'agy-arch' }, 'Profile "agy-arch" is for architects only, not builders');
  });

  it('R4c: a choose-person profile and a one-off without the person\'s flag', async () => {
    await expectRefused({ task: 't', profile: 'careful' }, 'needs --a-human-explicitly-approved-this');
    await expectRefused({ task: 't', cmd: work.bin('codex'), harness: 'codex' }, 'A one-off command (--cmd) needs --a-human-explicitly-approved-this');
  });

  it('R4d: an unknown harness and a retired one', async () => {
    await expectRefused({ task: 't', profile: 'unknown' }, 'names harness "nope": Unknown harness "nope"');
    await expectRefused({ task: 't', profile: 'retired' }, /names harness "gemini": .*retired/i);
  });

  it('R4f: a harness Codev cannot deliver messages to (OpenCode)', async () => {
    await expectRefused({ task: 't', profile: 'oc' }, 'Codev cannot deliver messages to it');
  });

  it('R4g: a program and harness that identify different harnesses', async () => {
    await expectRefused({ task: 't', profile: 'mixed' }, 'runs "codex", which is codex, on harness "claude", which is claude');
  });

  it('R4h: a program that is not installed', async () => {
    await expectRefused({ task: 't', profile: 'absent' }, 'which is not installed here (no executable file at that path)');
  });

  it('the same refusals hold in issue mode, before the forge or porch is touched', async () => {
    await expectRefused({ issueNumber: 42, protocol: 'spir', profile: 'mixed' }, 'which is codex, on harness "claude"');
  });

  it('a profile whose harness is signed out, checked on that harness and not the default\'s', async () => {
    holder.signedIn = { codex: false, claude: true };
    await expectRefused({ task: 't', profile: 'codex' }, 'The builder harness codex is signed out on this machine');
    expect(errors()).toContain('Run `codex login`, then spawn again.');
    expect(holder.checks).toEqual(['codex']);
  });
});
