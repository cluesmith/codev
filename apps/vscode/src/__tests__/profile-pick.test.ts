/**
 * Spec 2178 (R8): the profile pick of Spawn Builder and Add Architect.
 *
 * - Which of `afx profiles --json`'s entries a role is offered, `default` first, and when there is
 *   no pick at all.
 * - A `"choose": "person"` profile is confirmed in a modal naming its harness, and only that
 *   confirmation adds `--a-human-explicitly-approved-this`.
 * - A list that cannot be read says so and starts nothing, never the default in its place.
 * - The chosen name reaches `afx spawn`, and cancelling anywhere starts nothing.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EventEmitter } from 'node:events';
import type { LaunchProfileListing } from '@cluesmith/codev-types';

const vscodeMock = vi.hoisted(() => ({
  window: {
    showErrorMessage: vi.fn(),
    showInformationMessage: vi.fn(),
    showWarningMessage: vi.fn(),
    showInputBox: vi.fn(),
    showQuickPick: vi.fn(),
  },
}));
vi.mock('vscode', () => vscodeMock);

const cli = vi.hoisted(() => ({ spawnCodevCli: vi.fn(), execCodevCli: vi.fn() }));
vi.mock('../cli-process.js', () => cli);

import { parseListing, profileArgs, startableEntries } from '../commands/profile-choice.js';
import { pickProfile } from '../commands/profile-pick.js';
import { spawnBuilder } from '../commands/spawn.js';

const ui = vscodeMock.window;

function entry(name: string, over: Partial<LaunchProfileListing> = {}): LaunchProfileListing {
  return { name, for: ['builder', 'architect'], harness: 'claude', choose: 'anyone', definedIn: 'config.json', startsHere: true, why: null, ...over };
}
const DEFAULT_BUILDER = entry('default', { for: ['builder'] });
const DEFAULT_ARCHITECT = entry('default', { for: ['architect'], harness: null });
const CODEX = entry('codex', { harness: 'codex' });
const OPUS = entry('opus', { for: ['architect'] });
const PLAN_ONLY = entry('plan-only', { choose: 'person' });
const MISSING = entry('missing', { harness: 'agy', startsHere: false, why: 'agy is not installed' });

/** What `afx profiles --json` prints. */
function listing(...entries: LaunchProfileListing[]) {
  cli.execCodevCli.mockResolvedValue({ stdout: JSON.stringify(entries), stderr: '' });
}
const ALL = [DEFAULT_BUILDER, DEFAULT_ARCHITECT, CODEX, OPUS, PLAN_ONLY, MISSING];

/** Answer each quick pick in turn: a string is a protocol, or a profile's label. */
function picks(...answers: (string | undefined)[]) {
  for (const answer of answers) {
    ui.showQuickPick.mockImplementationOnce(async (items: (string | { label: string })[]) =>
      items.find((item) => (typeof item === 'string' ? item : item.label) === answer));
  }
}
/** The profile rows offered, as `label: description`. */
const offered = (call = 0) => (ui.showQuickPick.mock.calls[call][0] as { label: string; description: string }[])
  .map((item) => `${item.label}: ${item.description}`);
const spawned = () => cli.spawnCodevCli.mock.calls.map((c) => c.slice(0, 2));

beforeEach(() => {
  vi.resetAllMocks();
  cli.spawnCodevCli.mockReturnValue(Object.assign(new EventEmitter(), { unref: vi.fn() }));
});

describe('startableEntries', () => {
  it('keeps the entries for the role that start here, default first', () => {
    const shuffled = [MISSING, PLAN_ONLY, OPUS, CODEX, DEFAULT_ARCHITECT, DEFAULT_BUILDER];
    expect(startableEntries(shuffled, 'builder')).toEqual([DEFAULT_BUILDER, PLAN_ONLY, CODEX]);
    expect(startableEntries(shuffled, 'architect')).toEqual([DEFAULT_ARCHITECT, PLAN_ONLY, OPUS, CODEX]);
  });
});

describe('profileArgs', () => {
  it('names the profile, and adds the person\'s flag only when confirmed', () => {
    expect(profileArgs(undefined)).toEqual([]);
    expect(profileArgs({ name: 'codex', confirmed: false })).toEqual(['--profile', 'codex']);
    expect(profileArgs({ name: 'plan-only', confirmed: true }))
      .toEqual(['--profile', 'plan-only', '--a-human-explicitly-approved-this']);
  });
});

describe('parseListing', () => {
  it('reads what afx profiles --json prints', () => {
    expect(parseListing(JSON.stringify(ALL))).toEqual(ALL);
  });

  it.each([
    ['not JSON', 'Launch profiles', 'did not print JSON'],
    ['not a list', '{"name":"default"}', 'did not print a list'],
    ['a null entry', '[null]', 'did not print a list'],
    ['an entry of another shape', '[{"name":"codex"}]', 'did not print a list'],
    ['a choose it does not know', JSON.stringify([{ ...CODEX, choose: 'nobody' }]), 'did not print a list'],
  ])('refuses %s', (_, stdout, words) => {
    expect(() => parseListing(stdout)).toThrow(words);
  });
});

describe('pickProfile', () => {
  it('asks afx in the workspace, and offers the role its profiles with their harness', async () => {
    listing(...ALL);
    picks('codex');
    expect(await pickProfile('builder', '/ws')).toEqual({ kind: 'start', choice: { name: 'codex', confirmed: false } });
    expect(cli.execCodevCli).toHaveBeenCalledWith('afx', ['profiles', '--json'], expect.objectContaining({ cwd: '/ws' }));
    expect(offered()).toEqual(['default: claude', 'codex: codex', 'plan-only: claude · asks you to confirm']);
    expect(ui.showWarningMessage).not.toHaveBeenCalled();
  });

  it('offers an architect its own, and says when the default names no harness', async () => {
    listing(...ALL);
    picks('default');
    expect(await pickProfile('architect', '/ws')).toEqual({ kind: 'start', choice: { name: 'default', confirmed: false } });
    expect(offered()).toEqual(['default: (none named)', 'codex: codex', 'opus: claude', 'plan-only: claude · asks you to confirm']);
  });

  it('asks nothing when only default starts here', async () => {
    listing(DEFAULT_BUILDER, DEFAULT_ARCHITECT, OPUS, MISSING);
    expect(await pickProfile('builder', '/ws')).toEqual({ kind: 'start' });
    expect(ui.showQuickPick).not.toHaveBeenCalled();
  });

  it('still asks when the one entry that starts here is a profile, not the default', async () => {
    listing({ ...DEFAULT_BUILDER, startsHere: false, why: 'unknown harness' }, CODEX);
    picks('codex');
    expect(await pickProfile('builder', '/ws')).toEqual({ kind: 'start', choice: { name: 'codex', confirmed: false } });
  });

  it('stops when the pick is cancelled', async () => {
    listing(...ALL);
    picks(undefined);
    expect(await pickProfile('builder', '/ws')).toEqual({ kind: 'stop' });
  });

  it('stops, saying why the default cannot, when nothing starts here', async () => {
    listing({ ...DEFAULT_BUILDER, startsHere: false, why: 'Unknown harness "x"' }, DEFAULT_ARCHITECT, MISSING);
    expect(await pickProfile('builder', '/ws')).toEqual({ kind: 'stop' });
    expect(ui.showErrorMessage).toHaveBeenCalledWith('Codev: nothing can start a builder here: Unknown harness "x"');
  });

  describe('a "choose": "person" profile', () => {
    it('is confirmed in a modal naming its harness', async () => {
      listing(...ALL);
      picks('plan-only');
      ui.showWarningMessage.mockResolvedValue('Confirm');
      expect(await pickProfile('builder', '/ws')).toEqual({ kind: 'start', choice: { name: 'plan-only', confirmed: true } });
      const [message, options, ...buttons] = ui.showWarningMessage.mock.calls[0];
      expect(message).toBe('Start a builder on the profile "plan-only", which runs on claude?');
      expect(options.modal).toBe(true);
      expect(buttons).toEqual(['Confirm']);
    });

    it('stops when the modal is cancelled', async () => {
      listing(...ALL);
      picks('plan-only');
      ui.showWarningMessage.mockResolvedValue(undefined);
      expect(await pickProfile('architect', '/ws')).toEqual({ kind: 'stop' });
    });
  });

  describe('a list that cannot be read says so and starts nothing', () => {
    it.each([
      ['what afx said', { code: 1, stderr: '[error] Profile "x" in config.json: missing required "harness"\n' }, 'Profile "x" in config.json: missing required "harness"'],
      ['afx not found', { code: 'ENOENT', message: 'spawn afx ENOENT', stderr: '' }, 'afx was not found on PATH (install @cluesmith/codev)'],
      ['afx not answering', { code: null, killed: true, message: 'Command failed', stderr: '' }, 'afx profiles did not answer within 20 seconds'],
      ['a failure with no words', { code: 1, message: 'Command failed: afx profiles --json', stderr: '' }, 'Command failed: afx profiles --json'],
    ])('%s', async (_, error, words) => {
      cli.execCodevCli.mockRejectedValue(Object.assign(new Error(), error));
      expect(await pickProfile('builder', '/ws')).toEqual({ kind: 'stop' });
      expect(ui.showErrorMessage).toHaveBeenCalledWith(`Codev: could not list the profiles to start a builder on: ${words}`);
    });

    it('output that is not the list', async () => {
      cli.execCodevCli.mockResolvedValue({ stdout: 'oops', stderr: '' });
      expect(await pickProfile('architect', '/ws')).toEqual({ kind: 'stop' });
      expect(ui.showErrorMessage).toHaveBeenCalledWith('Codev: could not list the profiles to start an architect on: afx profiles --json did not print JSON');
    });
  });
});

describe('Spawn Builder', () => {
  it('passes the chosen profile to afx spawn, after the protocol', async () => {
    listing(...ALL);
    picks('air', 'codex');
    await spawnBuilder('42', '/ws');
    expect(spawned()).toEqual([['afx', ['spawn', '42', '--protocol', 'air', '--profile', 'codex']]]);
  });

  it('passes default when it is what the person picked', async () => {
    listing(...ALL);
    picks('air', 'default');
    await spawnBuilder('42', '/ws');
    expect(spawned()).toEqual([['afx', ['spawn', '42', '--protocol', 'air', '--profile', 'default']]]);
  });

  it('passes no profile when there was none to pick', async () => {
    listing(DEFAULT_BUILDER, DEFAULT_ARCHITECT);
    picks('air');
    await spawnBuilder('42', '/ws');
    expect(spawned()).toEqual([['afx', ['spawn', '42', '--protocol', 'air']]]);
  });

  it('passes the person\'s flag once the modal is confirmed, and the branch after it', async () => {
    listing(...ALL);
    ui.showInputBox.mockResolvedValueOnce('42').mockResolvedValueOnce('feature/x');
    picks('air', 'plan-only');
    ui.showWarningMessage.mockResolvedValue('Confirm');
    await spawnBuilder(undefined, '/ws');
    expect(spawned()).toEqual([['afx', [
      'spawn', '42', '--protocol', 'air', '--profile', 'plan-only', '--a-human-explicitly-approved-this', '--branch', 'feature/x',
    ]]]);
  });

  it('starts nothing when the modal or the pick is cancelled, or the list cannot be read', async () => {
    listing(...ALL);
    picks('air', 'plan-only');
    ui.showWarningMessage.mockResolvedValue(undefined);
    await spawnBuilder('42', '/ws');

    picks('air', undefined);
    await spawnBuilder('42', '/ws');

    cli.execCodevCli.mockRejectedValue(new Error('no'));
    picks('air');
    await spawnBuilder('42', '/ws');
    expect(spawned()).toEqual([]);
  });

  it.each(['--profile=plan-only', '--cmd=sh', '-p', '42 --profile codex', '#42', '0', '   '])(
    'refuses %j as an issue, before any pick',
    async (issue) => {
      await spawnBuilder(issue, '/ws');
      expect(ui.showErrorMessage).toHaveBeenCalledWith(expect.stringContaining('is not an issue'));
      expect(ui.showQuickPick).not.toHaveBeenCalled();
      expect(spawned()).toEqual([]);
    },
  );

  it.each(['42', 'ENG-123', 'eng-123'])('takes %s as an issue', async (issue) => {
    listing(DEFAULT_BUILDER);
    picks('air');
    await spawnBuilder(issue, '/ws');
    expect(spawned()).toEqual([['afx', ['spawn', issue, '--protocol', 'air']]]);
  });
});
