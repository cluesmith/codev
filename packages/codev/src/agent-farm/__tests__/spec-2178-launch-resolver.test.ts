/**
 * Spec 2178 R3/R4: the launch resolver. Each refusal a–h has its own message, they are checked in
 * the spec's order, and a profile or one-off never falls back to the default. The program lookup
 * (R4h) is injected: nothing here looks at this machine's PATH or runs a program.
 */

import { describe, it, expect } from 'vitest';
import type { CodevConfig } from '../../lib/config.js';
import { CLAUDE_HARNESS, CODEX_HARNESS, RetiredHarnessError } from '../utils/harness.js';
import {
  defaultLaunchRecord,
  describeLaunch,
  mailboxHarnessOf,
  providerForRecord,
  resolveLaunchChoice,
  type LaunchChoice,
  type LaunchRole,
  type ResolveLaunchOptions,
} from '../utils/launch-profiles.js';

type Config = Pick<CodevConfig, 'shell' | 'harness' | 'profiles'>;

const AGY_BLOCK = { roleArgs: ['--role-file', '${ROLE_FILE}'], roleScriptFragment: "--role-file '${ROLE_FILE}'" };

const found = () => '/stand-ins/program';
const missing = () => null;

function config(profiles: Record<string, unknown>, extra: Partial<Config> = {}): Config {
  return { shell: { architect: 'claude', builder: 'claude' }, harness: { agy: AGY_BLOCK }, profiles, ...extra };
}

function resolve(
  role: LaunchRole,
  choice: LaunchChoice,
  cfg: Config,
  options: Partial<ResolveLaunchOptions> = {},
) {
  return resolveLaunchChoice(role, choice, cfg, { approved: false, findProgram: found, ...options });
}

const profile = (name: string): LaunchChoice => ({ kind: 'profile', name });

describe('Spec 2178 R4: each refusal, with its own message', () => {
  it('a: an undefined profile lists the defined names and the files read', () => {
    const r = resolve('builder', profile('nope'), config({ codex: { command: 'codex', harness: 'codex' } }), {
      configFiles: ['/home/.codev/config.json', '/ws/.codev/config.json'],
    });
    expect(r).toMatchObject({ ok: false, step: 'a' });
    if (r.ok) return;
    expect(r.message).toContain('No profile named "nope"');
    expect(r.message).toContain('Defined profiles: codex');
    expect(r.message).toContain('/home/.codev/config.json, /ws/.codev/config.json');
  });

  it('b: a profile not for this role', () => {
    const r = resolve('builder', profile('opus'), config({ opus: { command: 'claude --model opus', harness: 'claude', for: ['architect'] } }));
    expect(r).toMatchObject({ ok: false, step: 'b' });
    if (!r.ok) expect(r.message).toContain('is for architects only, not builders');
  });

  it('c: a choose:person profile without the flag, and with it', () => {
    const cfg = config({ plan: { command: 'claude --permission-mode plan', harness: 'claude', choose: 'person' } });
    const refused = resolve('builder', profile('plan'), cfg);
    expect(refused).toMatchObject({ ok: false, step: 'c' });
    if (!refused.ok) expect(refused.message).toContain('--a-human-explicitly-approved-this');
    expect(resolve('builder', profile('plan'), cfg, { approved: true })).toMatchObject({ ok: true });
  });

  it('c: a one-off without the flag, and with it', () => {
    const choice: LaunchChoice = { kind: 'one-off', command: ['codex', '-m', 'gpt-5'], harness: 'codex' };
    const refused = resolve('builder', choice, config({}));
    expect(refused).toMatchObject({ ok: false, step: 'c' });
    if (!refused.ok) expect(refused.message).toContain('A one-off command (--cmd) needs --a-human-explicitly-approved-this');
    const started = resolve('builder', choice, config({}), { approved: true });
    expect(started).toMatchObject({ ok: true, record: { profile: 'one-off', command: ['codex', '-m', 'gpt-5'], harness: 'codex' } });
  });

  it('d: an unknown harness, in the resolver\'s own words', () => {
    const r = resolve('builder', profile('x'), config({ x: { command: 'claude', harness: 'nope' } }));
    expect(r).toMatchObject({ ok: false, step: 'd' });
    if (!r.ok) expect(r.message).toContain('Unknown harness "nope"');
  });

  it('d: a retired harness', () => {
    const r = resolve('builder', profile('g'), config({ g: { command: 'gemini', harness: 'gemini' } }));
    expect(r).toMatchObject({ ok: false, step: 'd' });
    if (!r.ok) expect(r.message.toLowerCase()).toContain('retired');
  });

  it('d: a removed custom harness block', () => {
    const r = resolve('architect', profile('agy'), config({ agy: { command: 'agy', harness: 'agy' } }, { harness: {} }));
    expect(r).toMatchObject({ ok: false, step: 'd' });
    if (!r.ok) expect(r.message).toContain('Unknown harness "agy"');
  });

  it('e: OpenCode as an architect', () => {
    const r = resolve('architect', profile('oc'), config({ oc: { command: 'opencode', harness: 'opencode' } }));
    expect(r).toMatchObject({ ok: false, step: 'e' });
    if (!r.ok) expect(r.message).toContain('can run builders only, not architects');
  });

  it('f: OpenCode as a builder has no screen profile', () => {
    const r = resolve('builder', profile('oc'), config({ oc: { command: 'opencode', harness: 'opencode' } }));
    expect(r).toMatchObject({ ok: false, step: 'f' });
    if (!r.ok) expect(r.message).toContain('Codev cannot deliver messages to it');
  });

  it('f: a wrapper on a custom harness named for the person\'s own setup', () => {
    const cfg = config({ w: { command: '/opt/run-agent.sh', harness: 'mine' } }, { harness: { mine: AGY_BLOCK } });
    expect(resolve('builder', profile('w'), cfg)).toMatchObject({ ok: false, step: 'f' });
  });

  it('g: command agy on harness claude', () => {
    const r = resolve('architect', profile('bad'), config({ bad: { command: 'agy --model m', harness: 'claude' } }));
    expect(r).toMatchObject({ ok: false, step: 'g' });
    if (!r.ok) expect(r.message).toContain('"agy", which is agy, on harness "claude", which is claude');
  });

  it('g: command codex on harness claude', () => {
    expect(resolve('builder', profile('bad'), config({ bad: { command: 'codex', harness: 'claude' } })))
      .toMatchObject({ ok: false, step: 'g' });
  });

  it('h: a program not on PATH, and a path with no executable', () => {
    const onPath = resolve('builder', profile('codex'), config({ codex: { command: 'codex', harness: 'codex' } }), { findProgram: missing });
    expect(onPath).toMatchObject({ ok: false, step: 'h' });
    if (!onPath.ok) expect(onPath.message).toContain('"codex", which is not installed here (not found on PATH)');
    const atPath = resolve('builder', profile('codex'), config({ codex: { command: '/nowhere/codex', harness: 'codex' } }), { findProgram: missing });
    if (!atPath.ok) expect(atPath.message).toContain('no executable file at that path');
    if (!atPath.ok) expect(atPath.message).toContain('Install it, or fix the profile\'s "command".');
  });

  it('h: a one-off has no profile to fix, so the remedy is --cmd', () => {
    const r = resolve('builder', { kind: 'one-off', command: ['codex'], harness: 'codex' }, config(), { approved: true, findProgram: missing });
    expect(r).toMatchObject({ ok: false, step: 'h' });
    if (!r.ok) expect(r.message).toContain('Install it, or name another program in --cmd.');
  });

  it('checks in order: a profile failing both b and h reports b', () => {
    const r = resolve('builder', profile('opus'), config({ opus: { command: 'claude', harness: 'claude', for: ['architect'] } }), { findProgram: missing });
    expect(r).toMatchObject({ ok: false, step: 'b' });
  });

  it('checks in order: a choose:person profile on an unknown harness reports c before d', () => {
    const r = resolve('builder', profile('p'), config({ p: { command: 'claude', harness: 'nope', choose: 'person' } }));
    expect(r).toMatchObject({ ok: false, step: 'c' });
  });
});

describe('Spec 2178 R4: what passes', () => {
  it('a custom harness agy whose program is agy passes f and g', () => {
    const r = resolve('architect', profile('agy'), config({ agy: { command: ['agy', '--model', 'm'], harness: 'agy', for: ['architect'] } }));
    expect(r).toMatchObject({ ok: true, record: { profile: 'agy', command: ['agy', '--model', 'm'], harness: 'agy' } });
    if (r.ok) expect(r.provider.buildRoleInjection('role', '/r.md').args).toEqual(['--role-file', '/r.md']);
  });

  it('a wrapper script on custom harness agy passes f and g', () => {
    // A wrapper whose name identifies nothing: g does not apply, and f finds agy's screen profile by the harness name.
    expect(resolve('architect', profile('w'), config({ w: { command: '/opt/launch.sh', harness: 'agy' } }))).toMatchObject({ ok: true });
    // A wrapper whose own name contains "agy" identifies agy, the same harness as the one named.
    expect(resolve('architect', profile('w'), config({ w: { command: '/opt/run-agy.sh', harness: 'agy' } }))).toMatchObject({ ok: true });
  });

  it('codex on codex starts a builder; claude with a model starts an architect', () => {
    expect(resolve('builder', profile('codex'), config({ codex: { command: 'codex', harness: 'codex' } })))
      .toMatchObject({ ok: true, provider: CODEX_HARNESS });
    expect(resolve('architect', profile('opus'), config({ opus: { command: 'claude --model opus', harness: 'claude' } })))
      .toMatchObject({ ok: true, provider: CLAUDE_HARNESS, record: { command: ['claude', '--model', 'opus'] } });
  });
});

describe('Spec 2178: the default', () => {
  it('records the shell.* text before expansion and the configured harness', () => {
    const cfg: Config = { shell: { architect: ['agy-wrapper', '$MODEL'], architectHarness: 'agy' } };
    expect(defaultLaunchRecord('architect', cfg)).toEqual({ profile: 'default', command: 'agy-wrapper $MODEL', harness: 'agy' });
  });

  it('records the harness the command identifies when none is configured', () => {
    expect(defaultLaunchRecord('builder', { shell: { builder: 'codex -m x' } })).toEqual({ profile: 'default', command: 'codex -m x', harness: 'codex' });
  });

  it('records harness null for a command that names none, and runs it on Claude\'s harness as today', () => {
    const record = defaultLaunchRecord('architect', { shell: { architect: '/opt/wrapper.sh' } });
    expect(record.harness).toBeNull();
    expect(providerForRecord(record, {})).toBe(CLAUDE_HARNESS);
  });

  it('a recorded harness whose custom block was removed throws, never falling back', () => {
    expect(() => providerForRecord({ profile: 'agy', command: ['agy'], harness: 'agy' }, {})).toThrow('Unknown harness "agy"');
  });

  it('a recorded retired harness throws the retirement', () => {
    expect(() => providerForRecord({ profile: 'x', command: ['gemini'], harness: 'gemini' }, {})).toThrow(RetiredHarnessError);
  });

  it('the default choice resolves to the default record', () => {
    const r = resolve('builder', { kind: 'default' }, config({}));
    expect(r).toMatchObject({ ok: true, record: { profile: 'default', command: 'claude', harness: 'claude' } });
  });
});

describe('Spec 2178 R9: output never shows a command\'s arguments', () => {
  it('describes a launch by profile, harness and the program\'s name', () => {
    const text = describeLaunch({ profile: 'one-off', command: ['/opt/bin/codex', '-c', 'token=s3cret'], harness: 'codex' });
    expect(text).toBe('one-off · codex (codex)');
    expect(text).not.toContain('s3cret');
    expect(describeLaunch({ profile: 'default', command: '/opt/w.sh --key=abc', harness: null })).toBe('default · (none named) (w.sh)');
  });
});

describe('Spec 2178 R4g: the mailbox rule', () => {
  it('identifies agy, Antigravity and the built-in harnesses, and nothing else', () => {
    expect(mailboxHarnessOf('/usr/local/bin/agy')).toBe('agy');
    expect(mailboxHarnessOf('Antigravity')).toBe('agy');
    expect(mailboxHarnessOf('codex')).toBe('codex');
    expect(mailboxHarnessOf('claude-experimental')).toBe('claude');
    expect(mailboxHarnessOf('/opt/launch.sh')).toBeNull();
    expect(mailboxHarnessOf('mine')).toBeNull();
  });
});
