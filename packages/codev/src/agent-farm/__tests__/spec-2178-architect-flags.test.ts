/**
 * Spec 2178 Phase 4 (R2): the flags that choose what an architect runs, `afx workspace start` and
 * `afx workspace add-architect`, turned into the request Tower checks. Each exclusive or unpaired
 * combination, and the global `--architect-cmd`, is refused before Tower is contacted: through the
 * real command tree, the commands that would contact Tower are never called.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../commands/start.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../commands/start.js')>()),
  start: vi.fn(async () => {}),
}));
vi.mock('../commands/workspace-add-architect.js', () => ({
  workspaceAddArchitect: vi.fn(async () => {}),
}));
vi.mock('../utils/logger.js', () => ({
  logger: {
    info: vi.fn(), warn: vi.fn(), error: vi.fn(), success: vi.fn(),
    header: vi.fn(), kv: vi.fn(), blank: vi.fn(), debug: vi.fn(),
  },
  fatal: vi.fn((msg: string) => {
    throw new Error(`FATAL: ${msg}`);
  }),
}));

import { start } from '../commands/start.js';
import { workspaceAddArchitect } from '../commands/workspace-add-architect.js';
import { logger } from '../utils/logger.js';
import { runAgentFarm } from '../cli.js';
import { architectLaunchRequest } from '../utils/architect-launch-flags.js';
import { chosenLaunchOf } from '../utils/launch-profiles.js';

describe('architectLaunchRequest: the flags as a request', () => {
  const at = 'afx workspace add-architect';

  it('no flags choose nothing: the architect runs its record, else the default', () => {
    expect(architectLaunchRequest({}, at)).toBeUndefined();
    expect(architectLaunchRequest({ approved: true }, at)).toBeUndefined();
  });

  it('--profile names a profile, default included; the person\'s flag rides along', () => {
    expect(architectLaunchRequest({ profile: 'codex' }, at)).toEqual({ profile: 'codex' });
    expect(architectLaunchRequest({ profile: 'default' }, at)).toEqual({ profile: 'default' });
    expect(architectLaunchRequest({ profile: 'plan-only', approved: true }, at)).toEqual({ profile: 'plan-only', approved: true });
  });

  it('--cmd with --harness is a one-off, its words split as a command is', () => {
    expect(architectLaunchRequest({ cmd: '/opt/bin/agy  --model m1', harness: 'agy', approved: true }, at))
      .toEqual({ command: ['/opt/bin/agy', '--model', 'm1'], harness: 'agy', approved: true });
  });

  it('refuses --profile with --cmd', () => {
    expect(() => architectLaunchRequest({ profile: 'codex', cmd: 'codex', harness: 'codex' }, at))
      .toThrow(/--profile and --cmd cannot be given together/);
  });

  it('refuses --cmd without --harness, and --harness without --cmd', () => {
    expect(() => architectLaunchRequest({ cmd: 'codex' }, at)).toThrow(/--cmd needs --harness/);
    expect(() => architectLaunchRequest({ harness: 'codex' }, at)).toThrow(/--harness is given only with --cmd/);
    expect(() => architectLaunchRequest({ profile: 'codex', harness: 'codex' }, at)).toThrow(/--harness is given only with --cmd/);
  });

  it('refuses empty values and a --cmd word R1 refuses', () => {
    expect(() => architectLaunchRequest({ profile: ' ' }, at)).toThrow(/--profile needs/);
    expect(() => architectLaunchRequest({ cmd: 'codex', harness: ' ' }, at)).toThrow(/--harness needs/);
    expect(() => architectLaunchRequest({ cmd: '   ', harness: 'codex' }, at)).toThrow(/--cmd: "command" is empty/);
    expect(() => architectLaunchRequest({ cmd: 'codex -m $MODEL', harness: 'codex' }, at)).toThrow(/--cmd: "command" word 3 contains "\$"/);
    expect(() => architectLaunchRequest({ cmd: 'codex `x`', harness: 'codex' }, at)).toThrow(/contains a backtick/);
  });

  it('refuses the global --architect-cmd, naming --cmd and the command it was given to', () => {
    expect(() => architectLaunchRequest({ architectCmd: 'claude --model opus' }, 'afx workspace start'))
      .toThrow(/--architect-cmd does not apply to `afx workspace start`.*--cmd "<command>" --harness <name>/);
  });
});

describe('chosenLaunchOf: the request as Tower reads it (shape only)', () => {
  it('no field, or null, chooses nothing', () => {
    expect(chosenLaunchOf(undefined, 'launch')).toBeUndefined();
    expect(chosenLaunchOf(null, 'launch')).toBeUndefined();
  });

  it('a profile, default, and a one-off become choices; approved is carried', () => {
    expect(chosenLaunchOf({ profile: 'codex' }, 'launch')).toEqual({ choice: { kind: 'profile', name: 'codex' }, approved: false });
    expect(chosenLaunchOf({ profile: 'default' }, 'launch')).toEqual({ choice: { kind: 'default' }, approved: false });
    expect(chosenLaunchOf({ command: ['/opt/bin/agy', '-m', 'x'], harness: 'agy', approved: true }, 'mainLaunch'))
      .toEqual({ choice: { kind: 'one-off', command: ['/opt/bin/agy', '-m', 'x'], harness: 'agy' }, approved: true });
  });

  it('refuses every other shape, naming the field', () => {
    const refusals: Array<[unknown, RegExp]> = [
      ['codex', /"launch" must be an object/],
      [['codex'], /"launch" must be an object/],
      [{ profile: 'codex', extra: 1 }, /"launch" has unknown key "extra"/],
      [{ profile: 'codex', approved: 'yes' }, /"launch.approved" must be a boolean/],
      [{ profile: 'codex', command: ['codex'], harness: 'codex' }, /names a profile and a one-off command/],
      [{ profile: '' }, /"launch.profile" must be a non-empty string/],
      [{ profile: 7 }, /"launch.profile" must be a non-empty string/],
      [{}, /names neither a profile nor a command/],
      [{ harness: 'codex' }, /"launch.harness" is given only with "command"/],
      [{ command: ['codex'] }, /"launch.command" needs "harness"/],
      [{ command: 'codex', harness: 'codex' }, /"launch.command" must be an array of words/],
      [{ command: [], harness: 'codex' }, /"command" is empty/],
      [{ command: ['codex', 3], harness: 'codex' }, /word 2 is not a string/],
      [{ command: ['codex', '$(id)'], harness: 'codex' }, /word 2 contains "\$"/],
    ];
    for (const [value, message] of refusals) {
      expect(() => chosenLaunchOf(value, 'launch')).toThrow(message);
    }
  });
});

describe('through the command tree: refused before Tower is contacted', () => {
  let exit: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.mocked(start).mockClear();
    vi.mocked(workspaceAddArchitect).mockClear();
    vi.mocked(logger.error).mockClear();
    exit = vi.spyOn(process, 'exit').mockImplementation((() => { throw new Error('__exit__'); }) as never);
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function refused(args: string[], message: RegExp): Promise<void> {
    await expect(runAgentFarm(args)).rejects.toThrow('__exit__');
    expect(exit).toHaveBeenCalledWith(1);
    expect(vi.mocked(logger.error).mock.calls.map((c) => String(c[0])).join('\n')).toMatch(message);
    expect(start).not.toHaveBeenCalled();
    expect(workspaceAddArchitect).not.toHaveBeenCalled();
  }

  it('afx --architect-cmd x workspace start and add-architect are refused, naming --cmd', async () => {
    await refused(['--architect-cmd', 'claude --model opus', 'workspace', 'start'], /--architect-cmd does not apply to `afx workspace start`.*--cmd/);
    await refused(['--architect-cmd', 'codex', 'workspace', 'add-architect', '--name', 'review'], /--architect-cmd does not apply to `afx workspace add-architect`.*--cmd/);
  });

  it('each exclusive or unpaired combination is refused on both commands', async () => {
    for (const command of [['workspace', 'start'], ['workspace', 'add-architect']]) {
      await refused([...command, '--profile', 'codex', '--cmd', 'codex', '--harness', 'codex'], /cannot be given together/);
      await refused([...command, '--cmd', 'codex'], /--cmd needs --harness/);
      await refused([...command, '--harness', 'codex'], /--harness is given only with --cmd/);
    }
  });

  it('a valid choice reaches the command as its request', async () => {
    await runAgentFarm(['workspace', 'start', '--no-browser', '--profile', 'opus']);
    expect(start).toHaveBeenCalledWith({ noBrowser: true, mainLaunch: { profile: 'opus' } });
    await runAgentFarm(['workspace', 'add-architect', '--name', 'design', '--cmd', '/opt/bin/agy --model m1', '--harness', 'agy', '--a-human-explicitly-approved-this']);
    expect(workspaceAddArchitect).toHaveBeenCalledWith({
      name: 'design',
      launch: { command: ['/opt/bin/agy', '--model', 'm1'], harness: 'agy', approved: true },
    });
  });

  it('no flags send no choice, as before', async () => {
    await runAgentFarm(['workspace', 'start']);
    expect(start).toHaveBeenCalledWith({ noBrowser: false });
    await runAgentFarm(['workspace', 'add-architect']);
    expect(workspaceAddArchitect).toHaveBeenCalledWith({ name: undefined });
  });
});
