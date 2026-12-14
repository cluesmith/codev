/**
 * Spec 2178 (R5, R6): a builder keeps what it was started on, through its worktree's
 * `.builder-launch.json`.
 *
 * - The record file: written whole (a temporary file renamed over it), read back, and anything that
 *   is not a record Codev writes (not JSON, another version, a wrong shape, a path that cannot be
 *   read) is unreadable, never taken for a missing file. It is spawn scaffold.
 * - `afx spawn N --resume` (and so `afx workspace recover`, which runs it) runs the record, never
 *   current config. No record: the default, said in one line, then recorded. An unreadable record or
 *   a recorded harness config no longer defines refuses, naming what to do. `--resume --profile Y`
 *   records Y; onto another harness the conversation starts fresh and the resume says so; on the
 *   same harness it is resumed. A resume's sign-in is checked on the record's harness.
 * - `afx refresh` takes the harness from the record first, then the launch script.
 * - The mailbox's recorded tier reads a builder's record from its terminal's directory.
 *
 * `spawn()` runs against a scratch git workspace (`helpers/spawn-profile-workspace.ts`). Faked: the
 * Tower client, the builder row, the sign-in checks, and which conversation a harness finds for
 * the worktree (`resolveHarness`'s providers get a `buildResume` that answers `holder.session`).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeSpawnWorkspace, type SpawnWorkspace } from './helpers/spawn-profile-workspace.js';
import { writeShScript } from '../../__tests__/helpers/warm-executables.js';

type Session = { sessionId: string; args: string[]; scriptFragment: string };

const holder = vi.hoisted(() => ({
  terminals: [] as Array<{ cwd: string }>,
  rows: [] as Array<Record<string, unknown>>,
  checks: [] as string[],
  signedIn: {} as Record<string, boolean | null>,
  session: null as Session | null,
}));

vi.mock('../lib/tower-client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/tower-client.js')>();
  return {
    ...actual,
    getTowerClient: () => ({
      createTerminal: async (req: { cwd: string }) => { holder.terminals.push(req); return { id: `term-${holder.terminals.length}` }; },
      getTerminalWsUrl: (id: string) => `ws://tower.test/${id}`,
    }),
  };
});

vi.mock('../state.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../state.js')>();
  return { ...actual, upsertBuilder: (row: Record<string, unknown>) => { holder.rows.push(row); } };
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

vi.mock('../utils/harness.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/harness.js')>();
  return {
    ...actual,
    resolveHarness: (...args: Parameters<typeof actual.resolveHarness>) =>
      ({ ...actual.resolveHarness(...args), buildResume: () => holder.session }),
  };
});

const { spawn, builderSignIn } = await import('../commands/spawn.js');
const {
  BUILDER_LAUNCH_FILE, parseBuilderLaunchRecord, readBuilderLaunchRecord, writeBuilderLaunchRecord,
} = await import('../utils/builder-launch-record.js');
const { isBuilderScaffold } = await import('../lib/builder-scaffold.js');
const { resolveBuilderContext, ContextResolutionError } = await import('../commands/reset/context.js');
type ContextFsPort = import('../commands/reset/context.js').ContextFsPort;
const { sessionProfileSources } = await import('../servers/agent-profile.js');
const { resolveAgentProfile, AGY_PROFILE, CLAUDE_PROFILE, CODEX_PROFILE } = await import('../servers/gate-profiles.js');

const AGY_BLOCK = { roleArgs: ['--role-file', '${ROLE_FILE}'], roleScriptFragment: '--role-file "${ROLE_FILE}"' };
const SESSION: Session = { sessionId: '21780000-0000-4000-8000-000000000000', args: [], scriptFragment: '--resume 21780000' };
const SAVED_PROMPT = 'You are a Builder.\n\n## Mode: STRICT\n\nThe mission as spawned.\n';
const DIR = 'spir-42';

let work: SpawnWorkspace;
let originalCwd: string;
let originalHome: string | undefined;
let errorSpy: ReturnType<typeof vi.spyOn>;
let logSpy: ReturnType<typeof vi.spyOn>;

const errors = () => errorSpy.mock.calls.map((c) => c.join(' ')).join('\n');
const printed = () => logSpy.mock.calls.map((c) => c.join(' ')).join('\n');

const codexRecord = () => ({ profile: 'codex', command: [work.bin('codex'), '-m', 'm2'], harness: 'codex' });
const profiles = () => ({
  codex: { command: [work.bin('codex'), '-m', 'm2'], harness: 'codex' },
  opus: { command: [work.bin('claude'), '--model', 'opus'], harness: 'claude' },
});

/** A builder worktree as an earlier spawn left it: its porch project, its saved prompt, maybe a record. */
function spawnedWorktree(record?: Record<string, unknown> | string): void {
  work.addWorktree(DIR);
  const project = work.inWorktree(DIR, join('codev', 'projects', '42-profiles-everywhere'));
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, 'status.yaml'), "id: '42'\nprotocol: spir\nphase: implement\n");
  writeFileSync(work.inWorktree(DIR, '.builder-prompt.txt'), SAVED_PROMPT);
  if (typeof record === 'string') writeFileSync(work.inWorktree(DIR, BUILDER_LAUNCH_FILE), record);
  else if (record) writeFileSync(work.inWorktree(DIR, BUILDER_LAUNCH_FILE), JSON.stringify({ version: 1, ...record }));
}

const recordNow = () => JSON.parse(work.read(DIR, BUILDER_LAUNCH_FILE)) as Record<string, unknown>;
const script = () => work.read(DIR, '.builder-start.sh');

async function resume(extra: Record<string, unknown> = {}): Promise<void> {
  await spawn({ issueNumber: 42, protocol: 'spir', resume: true, noRole: true, ...extra });
}

async function expectResumeRefused(extra: Record<string, unknown>, words: string | RegExp): Promise<void> {
  const before = existsSync(work.inWorktree(DIR, BUILDER_LAUNCH_FILE)) ? work.read(DIR, BUILDER_LAUNCH_FILE) : null;
  await expect(resume(extra)).rejects.toThrow('process.exit(1)');
  if (typeof words === 'string') expect(errors()).toContain(words);
  else expect(errors()).toMatch(words);
  expect(holder.terminals, 'no terminal').toEqual([]);
  expect(holder.rows, 'no row').toEqual([]);
  const after = existsSync(work.inWorktree(DIR, BUILDER_LAUNCH_FILE)) ? work.read(DIR, BUILDER_LAUNCH_FILE) : null;
  expect(after, 'the record is left as it was').toBe(before);
}

beforeEach(() => {
  originalCwd = process.cwd();
  originalHome = process.env.HOME;
  work = makeSpawnWorkspace('spec-2178-resume-');
  work.writeConfig({ harness: { agy: AGY_BLOCK }, profiles: profiles() });
  process.env.HOME = join(work.ws, '..');
  process.chdir(work.ws);
  holder.terminals = [];
  holder.rows = [];
  holder.checks = [];
  holder.signedIn = {};
  holder.session = null;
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

describe('Spec 2178 R5 — the record file', () => {
  it('is written whole and read back; a second write replaces it, leaving no temporary file', () => {
    const dir = join(work.ws, 'wt');
    mkdirSync(dir);
    writeBuilderLaunchRecord(dir, { profile: 'default', command: 'claude --x', harness: null });
    writeBuilderLaunchRecord(dir, codexRecord());
    expect(JSON.parse(readFileSync(join(dir, BUILDER_LAUNCH_FILE), 'utf8'))).toEqual({ version: 1, ...codexRecord() });
    expect(readBuilderLaunchRecord(dir)).toEqual({ record: codexRecord() });
    expect(readdirSync(dir)).toEqual([BUILDER_LAUNCH_FILE]);
  });

  it('a worktree without one is missing; a path that cannot be read is unreadable, not missing', () => {
    const dir = join(work.ws, 'wt');
    mkdirSync(dir);
    expect(readBuilderLaunchRecord(dir)).toEqual({ missing: true });
    mkdirSync(join(dir, BUILDER_LAUNCH_FILE));
    expect(readBuilderLaunchRecord(dir)).toEqual({ unreadable: expect.stringContaining(BUILDER_LAUNCH_FILE), file: join(dir, BUILDER_LAUNCH_FILE) });
  });

  it('anything Codev does not write is unreadable, naming the file', () => {
    const file = '/w/.builder-launch.json';
    const unreadable = (text: string) => parseBuilderLaunchRecord(text, file);
    expect(unreadable('{ not json')).toEqual({ unreadable: `${file}: not JSON`, file });
    expect(unreadable('[]')).toEqual({ unreadable: `${file}: not a JSON object`, file });
    expect(unreadable(JSON.stringify({ version: 2, ...codexRecord() }))).toEqual({ unreadable: `${file}: "version" is 2, not 1`, file });
    expect(unreadable(JSON.stringify({ ...codexRecord() }))).toEqual({ unreadable: `${file}: "version" is missing, not 1`, file });
    expect(unreadable(JSON.stringify({ version: 1, profile: 'codex', command: 'codex -m m2', harness: 'codex' })))
      .toEqual({ unreadable: expect.stringContaining('"command" of a codex record is not a non-empty array'), file });
    expect(unreadable(JSON.stringify({ version: 1, profile: 'codex', command: ['codex'], harness: null })))
      .toEqual({ unreadable: expect.stringContaining('only a default record may be'), file });
    expect(unreadable(JSON.stringify({ version: 1, profile: 'codex', command: ['codex'] })))
      .toEqual({ unreadable: expect.stringContaining('"harness" is neither a non-empty string nor null'), file });
  });

  it('is spawn scaffold, as is its temporary file', () => {
    expect(isBuilderScaffold(BUILDER_LAUNCH_FILE)).toBe(true);
    expect(isBuilderScaffold(`${BUILDER_LAUNCH_FILE}.4242.tmp`)).toBe(true);
  });
});

describe.skipIf(process.platform === 'win32')('Spec 2178 R5/R6 — afx spawn --resume runs the record', () => {
  it('after a config change, resumes on the recorded command and harness, and keeps the record', async () => {
    spawnedWorktree(codexRecord());
    // The profile is gone, and the default now names another program.
    work.writeConfig({ shell: { builder: 'claude --model haiku' } });

    await resume();

    expect(script()).toContain(`\n  ${work.bin('codex')} -m m2 "$(cat`);
    expect(script()).not.toContain('--session-id');
    expect(recordNow()).toEqual({ version: 1, ...codexRecord() });
    expect(holder.checks).toEqual(['codex']);
    expect(holder.terminals).toHaveLength(1);
    expect(printed()).not.toContain('had no launch record');
  });

  it('R6: a worktree without a record resumes on the default, says so once, and is recorded from then on', async () => {
    spawnedWorktree();
    await resume();
    expect(printed()).toContain(
      'Builder builder-spir-42 had no launch record (.builder-launch.json; it was spawned before profiles, or on another machine): ' +
      'it resumes on the workspace default, default · claude (claude), and keeps it from now on.',
    );
    expect(recordNow()).toEqual({ version: 1, profile: 'default', command: 'claude', harness: 'claude' });
    expect(script()).toContain('--session-id');
  });

  it('an unreadable record refuses the resume, naming the file and --profile', async () => {
    spawnedWorktree('{ broken');
    await expectResumeRefused({}, /launch record cannot be read \(.*\.builder-launch\.json: not JSON\)\. It is not resumed on the default in its place; choose again: `afx spawn 42 --resume --profile <name>`/);
  });

  it('a recorded custom harness whose block is gone refuses, naming it and the remedies', async () => {
    spawnedWorktree({ profile: 'agyb', command: [work.bin('agy')], harness: 'agy' });
    work.writeConfig({ profiles: profiles() });
    await expectResumeRefused({}, /was started on harness "agy", which config no longer defines .* restore the "harness" block, or choose again: `afx spawn 42 --resume --profile <name>`/);
  });

  it('R4: a recorded program that is gone refuses, before the sign-in check, naming it and the remedies', async () => {
    spawnedWorktree({ profile: 'codex', command: ['/nowhere/codex', '-m', 'm2'], harness: 'codex' });
    await expectResumeRefused({}, 'Builder builder-spir-42 cannot start as it was started before. Profile "codex" runs "codex", ' +
      'which is not installed here (no executable file at that path). Install it, or choose again: `afx spawn 42 --resume --profile <name>`.');
    expect(holder.checks).toEqual([]);
  });

  it('a resume\'s sign-in is checked on the recorded harness', async () => {
    spawnedWorktree(codexRecord());
    holder.signedIn = { codex: false };
    await expectResumeRefused({}, 'The builder harness codex is signed out on this machine');
    expect(holder.checks).toEqual(['codex']);
  });

  it('on the same harness, the conversation is resumed', async () => {
    spawnedWorktree({ profile: 'default', command: 'claude', harness: 'claude' });
    holder.session = SESSION;
    await resume();
    expect(script()).toContain(SESSION.scriptFragment);
  });

  it('--resume --profile on the same harness records the new profile and still resumes the conversation', async () => {
    spawnedWorktree({ profile: 'default', command: 'claude', harness: 'claude' });
    holder.session = SESSION;
    await resume({ profile: 'opus' });
    expect(recordNow()).toEqual({ version: 1, profile: 'opus', command: [work.bin('claude'), '--model', 'opus'], harness: 'claude' });
    expect(script()).toContain(SESSION.scriptFragment);
    expect(script()).toContain(`${work.bin('claude')} --model opus`);
    expect(printed()).not.toContain('starts a fresh one');
  });

  it('--resume --profile onto another harness records it and starts a fresh conversation, saying so', async () => {
    spawnedWorktree(codexRecord());
    holder.session = SESSION;
    await resume({ profile: 'opus' });
    expect(recordNow()).toEqual({ version: 1, profile: 'opus', command: [work.bin('claude'), '--model', 'opus'], harness: 'claude' });
    expect(printed()).toContain(
      'Builder builder-spir-42 moves from harness codex to claude: a conversation cannot move between harnesses, so it starts a fresh one.',
    );
    expect(script()).not.toContain(SESSION.scriptFragment);
    // The fresh session is told it is a resume, ahead of the saved mission.
    expect(script()).toMatch(/\.builder-resume-notice\.txt' '[^']*\.builder-prompt\.txt'/);
    expect(work.read(DIR, '.builder-prompt.txt')).toBe(SAVED_PROMPT);
    expect(holder.checks).toEqual(['claude']);
  });

  it('--resume --profile replaces an unreadable record, starting fresh', async () => {
    spawnedWorktree('{ broken');
    holder.session = SESSION;
    await resume({ profile: 'codex' });
    expect(recordNow()).toEqual({ version: 1, ...codexRecord() });
    expect(printed()).toMatch(/earlier launch record could not be read \(.*not JSON\), so it starts a fresh conversation on harness codex/);
  });

  it('--resume --profile that cannot start is refused before anything changes', async () => {
    spawnedWorktree(codexRecord());
    await expectResumeRefused({ profile: 'nope' }, 'No profile named "nope"');
  });

  it('--resume --profile onto a signed-out harness is refused before anything changes', async () => {
    spawnedWorktree({ profile: 'default', command: 'claude', harness: 'claude' });
    holder.signedIn = { codex: false };
    await expectResumeRefused({ profile: 'codex' }, 'The builder harness codex is signed out on this machine');
    expect(holder.checks).toEqual(['codex']);
  });

  it.each([
    ['--profile', { profile: 'local' }],
    ['--cmd', { cmd: './tools/codex', harness: 'codex', approved: true }],
  ])('R4h: --resume %s on a relative program looks in the worktree, where it runs, not the workspace', async (_flag, choice) => {
    work.writeConfig({ profiles: { local: { command: ['./tools/codex'], harness: 'codex' } } });
    spawnedWorktree(codexRecord());
    const program = (dir: string) => {
      mkdirSync(join(dir, 'tools'));
      writeShScript(join(dir, 'tools', 'codex'), '#!/bin/sh\nexit 1\n');
    };

    program(work.ws);
    await expectResumeRefused(choice, 'which is not installed here');

    program(work.inWorktree(DIR, '.'));
    await resume(choice);
    expect(recordNow()).toMatchObject({ command: ['./tools/codex'], harness: 'codex' });
    expect(holder.terminals).toHaveLength(1);
  });

  it('an unrecorded worktree moved onto another harness than the default starts fresh', async () => {
    spawnedWorktree();
    holder.session = SESSION;
    await resume({ profile: 'codex' });
    expect(printed()).toContain('moves from harness claude to codex');
    expect(script()).not.toContain(SESSION.scriptFragment);
  });
});

describe('Spec 2178 R5 — builderSignIn checks the record\'s harness', () => {
  const answer = (signedIn: boolean) => vi.fn(async (name: string) => ({ name, installed: true, signedIn, plan: null, reason: null }));

  it('a codex record is checked on codex, whatever the workspace default', async () => {
    const check = answer(false);
    expect(await builderSignIn(work.ws, check as never, codexRecord())).toEqual({ refuse: expect.stringContaining('Run `codex login`') });
    expect(check).toHaveBeenCalledWith('codex', expect.objectContaining({ root: work.ws }));
  });

  it('a custom harness is not checked; a default naming none notes its program', async () => {
    const check = answer(false);
    expect(await builderSignIn(work.ws, check as never, { profile: 'agyb', command: ['agy'], harness: 'agy' })).toBeNull();
    expect(await builderSignIn(work.ws, check as never, { profile: 'default', command: 'my-agent --flag', harness: null }))
      .toEqual({ note: expect.stringContaining('its command `my-agent` names no harness Codev knows') });
    expect(check).not.toHaveBeenCalled();
  });
});

describe('Spec 2178 R5 — afx refresh takes the harness from the record, then the script', () => {
  const WORKTREE = join('/ws', '.builders', 'spir-42');
  const RECORD = join(WORKTREE, BUILDER_LAUNCH_FILE);
  const BASE = { builderId: 'builder-spir-42', worktree: WORKTREE, branch: 'builder/spir-42' };
  const SCRIPT = (program: string) => `#!/bin/bash\nwhile true; do\n  ${program} --x "$(cat '${WORKTREE}/.builder-prompt.txt')"\ndone\n`;

  function worktreeFs(files: Record<string, string>, unreadable: string[] = []): ContextFsPort {
    const all: Record<string, string> = { [join(WORKTREE, '.builder-prompt.txt')]: SAVED_PROMPT, ...files };
    return {
      exists: (p) => p === WORKTREE || p in all || unreadable.includes(p),
      read: (p) => (p in all ? all[p] : null),
      listDirs: () => null,
    };
  }
  const recordText = (record: Record<string, unknown>) => JSON.stringify({ version: 1, ...record });

  it('a recorded codex builder is codex, though its script names claude', () => {
    const fs = worktreeFs({ [RECORD]: recordText({ profile: 'codex', command: ['/x/codex'], harness: 'codex' }), [join(WORKTREE, '.builder-start.sh')]: SCRIPT('claude') });
    expect(() => resolveBuilderContext({ fs, ...BASE })).toThrow(/Harness 'codex' has no in-session context reset/);
  });

  it('a recorded claude builder is claude, though its script names codex', () => {
    const fs = worktreeFs({ [RECORD]: recordText({ profile: 'opus', command: ['/x/claude', '--model', 'opus'], harness: 'claude' }), [join(WORKTREE, '.builder-start.sh')]: SCRIPT('codex') });
    expect(resolveBuilderContext({ fs, ...BASE }).harnessName).toBe('claude');
  });

  it('a default naming no harness, or no record at all, falls to the script', () => {
    const script = { [join(WORKTREE, '.builder-start.sh')]: SCRIPT('claude') };
    const nullHarness = worktreeFs({ ...script, [RECORD]: recordText({ profile: 'default', command: './wrap.sh', harness: null }) });
    expect(resolveBuilderContext({ fs: nullHarness, ...BASE }).harnessName).toBe('claude');
    expect(resolveBuilderContext({ fs: worktreeFs(script), ...BASE }).harnessName).toBe('claude');
  });

  it('a default on a custom harness is read from its script, as before records; the record is next', () => {
    const custom = { mine: { roleArgs: [], roleScriptFragment: '' } };
    const files = (program: string) => ({
      [join(WORKTREE, '.builder-start.sh')]: SCRIPT(program),
      [RECORD]: recordText({ profile: 'default', command: `${program} --x`, harness: 'mine' }),
    });
    expect(resolveBuilderContext({ fs: worktreeFs(files('claude')), ...BASE, customHarnesses: custom }).harnessName).toBe('claude');
    expect(() => resolveBuilderContext({ fs: worktreeFs(files('./wrap.sh')), ...BASE, customHarnesses: custom }))
      .toThrow(/Harness 'mine' has no in-session context reset/);
  });

  it('a record that cannot be parsed, or read, refuses naming it', () => {
    const script = { [join(WORKTREE, '.builder-start.sh')]: SCRIPT('claude') };
    const broken = worktreeFs({ ...script, [RECORD]: '{ broken' });
    expect(() => resolveBuilderContext({ fs: broken, ...BASE })).toThrow(ContextResolutionError);
    expect(() => resolveBuilderContext({ fs: broken, ...BASE })).toThrow(`its launch record cannot be read (${RECORD}: not JSON)`);
    const blocked = worktreeFs(script, [RECORD]);
    expect(() => resolveBuilderContext({ fs: blocked, ...BASE })).toThrow(`${RECORD}: it exists but could not be read`);
  });
});

describe('Spec 2178 R5 — the mailbox reads a builder\'s record from its terminal\'s directory', () => {
  const builderSession = (cwd: string) => ({ command: '/bin/bash', launchArgs: [join(cwd, '.builder-start.sh')], cwd });
  const agent = () => ({ kind: 'builder' as const, scope: work.ws });

  function worktreeWith(record: Record<string, unknown> | string | null, scriptProgram = 'claude'): string {
    const dir = join(work.ws, '.builders', 'task-AbCd');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '.builder-start.sh'), `#!/bin/bash\nwhile true; do\n  ${scriptProgram} "x"\ndone\n`);
    if (typeof record === 'string') writeFileSync(join(dir, BUILDER_LAUNCH_FILE), record);
    else if (record) writeBuilderLaunchRecord(dir, record as never);
    return dir;
  }

  it('a recorded codex builder gets codex\'s screen profile, over its script and config', () => {
    work.writeConfig({ shell: { builderHarness: 'claude' } });
    const dir = worktreeWith({ profile: 'codex', command: [work.bin('codex'), '-m', 'm2'], harness: 'codex' });
    expect(resolveAgentProfile(sessionProfileSources(builderSession(dir), agent()))).toBe(CODEX_PROFILE);
  });

  it('a wrapper program on the custom agy harness gets agy\'s; the program decides when it identifies one', () => {
    const wrapped = worktreeWith({ profile: 'agyw', command: ['/opt/me/start-agent.sh'], harness: 'agy' }, './wrapper.sh');
    expect(resolveAgentProfile(sessionProfileSources(builderSession(wrapped), agent()))).toBe(AGY_PROFILE);
    const named = worktreeWith({ profile: 'agyb', command: [work.bin('agy')], harness: 'my-agy' }, './wrapper.sh');
    expect(resolveAgentProfile(sessionProfileSources(builderSession(named), agent()))).toBe(AGY_PROFILE);
  });

  it('a default on a custom harness, its program not first, is read from its script, as before records', () => {
    work.writeConfig({ shell: { builderHarness: 'mine' } });
    const dir = worktreeWith({ profile: 'default', command: 'env X=1 codex', harness: 'mine' }, 'codex');
    expect(resolveAgentProfile(sessionProfileSources(builderSession(dir), agent()))).toBe(CODEX_PROFILE);
  });

  it('a default on a wrapper gets its recorded harness, though config has since named another', () => {
    work.writeConfig({ shell: { builderHarness: 'codex' } });
    const dir = worktreeWith({ profile: 'default', command: './wrap.sh', harness: 'claude' }, './wrap.sh');
    expect(resolveAgentProfile(sessionProfileSources(builderSession(dir), agent()))).toBe(CLAUDE_PROFILE);
  });

  it('no record, a default naming no harness, or an unreadable record: the script decides, as before', () => {
    for (const record of [null, { profile: 'default', command: './wrap.sh', harness: null }, '{ broken']) {
      const dir = worktreeWith(record, 'claude');
      expect(resolveAgentProfile(sessionProfileSources(builderSession(dir), agent()))).toBe(CLAUDE_PROFILE);
    }
  });
});
