/**
 * Spec 2410, R4.5: what a Codex program takes, learned from `features list` and `--help`, and what a launch
 * adds from it. Fixture outputs for the parsing; stand-in `codex` programs (test scripts, never Codex) for
 * the probe's process handling: definite answers kept, a timeout or a failure to start not kept.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import { writeNodeScript } from '../../__tests__/helpers/warm-executables.js';
import * as os from 'node:os';
import * as path from 'node:path';
import { runTestResets } from '../../lib/test-env.js';
import {
  codexHookPlan, helpListsNoDaemon, knownCodexProbe, parseCodexFeatures, probeCodex, probeCodexFeaturesInThisTest, type CodexProbe,
} from '../utils/codex-probe.js';

/** `codex features list` as Codex prints it: name, stage, on. */
const FEATURES_BOTH = `undo                         stable             false
hooks                        stable             true
daemon_auto_start            stable             true
web_search_request           experimental       false
`;
const FEATURES_NO_SERVER = FEATURES_BOTH.replace(/daemon_auto_start\s+stable\s+true/, 'daemon_auto_start            stable             false');
const FEATURES_NO_HOOKS = FEATURES_BOTH.replace(/hooks\s+stable\s+true/, 'hooks                        stable             false');
const HELP_WITH = `Codex CLI

Usage: codex [OPTIONS] [PROMPT]

Options:
  -c, --config <key=value>  Override a configuration value
      --no-daemon           Run without the shared server
  -h, --help                Print help
`;
const HELP_WITHOUT = HELP_WITH.replace(/.*--no-daemon.*\n/, '');

const probe = (features: string | null, help: string): CodexProbe => ({
  features: features === null ? null : parseCodexFeatures(features),
  noDaemon: helpListsNoDaemon(help),
});

describe('reading what Codex says', () => {
  it('features list: each row\'s name and whether it is on; null when no line is a row', () => {
    expect(parseCodexFeatures(FEATURES_BOTH)).toEqual(new Map([
      ['undo', false], ['hooks', true], ['daemon_auto_start', true], ['web_search_request', false],
    ]));
    expect(parseCodexFeatures('')).toBeNull();
    expect(parseCodexFeatures('error: unrecognized subcommand \'features\'\n')).toBeNull();
    expect(parseCodexFeatures('Hooks are On\n')).toBeNull();
  });

  it('--help: --no-daemon listed as a flag, not as part of another word', () => {
    expect(helpListsNoDaemon(HELP_WITH)).toBe(true);
    expect(helpListsNoDaemon(HELP_WITHOUT)).toBe(false);
    expect(helpListsNoDaemon('      --no-daemon-ever   something else\n')).toBe(false);
    expect(helpListsNoDaemon('  -n, --no-daemon, --solo\n')).toBe(true);
  });
});

describe('what a launch adds (R4.5)', () => {
  it('hooks on and --no-daemon listed: the hooks and the flag', () => {
    expect(codexHookPlan(probe(FEATURES_BOTH, HELP_WITH))).toEqual({ hooks: true, noDaemon: true });
  });

  it('hooks on, no flag, no shared server: the hooks alone', () => {
    expect(codexHookPlan(probe(FEATURES_NO_SERVER, HELP_WITHOUT))).toEqual({ hooks: true, noDaemon: false });
    expect(codexHookPlan(probe(FEATURES_BOTH.replace(/daemon_auto_start.*\n/, ''), HELP_WITHOUT))).toEqual({ hooks: true, noDaemon: false });
  });

  it('hooks on, a shared server and no flag: nothing, since a hook there could not know its agent', () => {
    expect(codexHookPlan(probe(FEATURES_BOTH, HELP_WITHOUT))).toMatchObject({ hooks: false });
  });

  it('no hooks, or a probe with no answer or nothing recognisable: nothing; --no-daemon never alone', () => {
    expect(codexHookPlan(probe(FEATURES_NO_HOOKS, HELP_WITH))).toMatchObject({ hooks: false });
    expect(codexHookPlan(probe(FEATURES_BOTH.replace(/hooks.*\n/, ''), HELP_WITH))).toMatchObject({ hooks: false });
    expect(codexHookPlan(probe(null, HELP_WITH))).toMatchObject({ hooks: false });
    expect(codexHookPlan(null)).toMatchObject({ hooks: false });
  });
});

const posix = process.platform === 'win32' ? describe.skip : describe;

posix('probing a program (stand-in codex programs)', () => {
  let dir: string;

  /** A stand-in `codex`: prints `features` and `help`, exits with the codes given, after `sleepMs`; counts its runs. */
  function standIn(name: string, opts: { features?: string; help?: string; featuresExit?: number; sleepMs?: number }): string {
    const file = path.join(dir, name);
    const runs = path.join(dir, `${name}.runs`);
    writeNodeScript(file, `require('fs').appendFileSync(${JSON.stringify(runs)}, process.argv.slice(2).join(' ') + '\\n');
const args = process.argv.slice(2);
setTimeout(() => {
  if (args[0] === 'features') { process.stdout.write(${JSON.stringify(opts.features ?? FEATURES_BOTH)}); process.exit(${opts.featuresExit ?? 0}); }
  if (args[0] === '--help') { process.stdout.write(${JSON.stringify(opts.help ?? HELP_WITH)}); process.exit(0); }
  process.exit(2);
}, ${opts.sleepMs ?? 0});
`);
    return file;
  }
  const runsOf = (name: string): string[] => fs.readFileSync(path.join(dir, `${name}.runs`), 'utf8').trim().split('\n').sort();

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-probe-'));
  });

  afterEach(() => {
    runTestResets();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('under a test runner nothing is probed unless the test asks', async () => {
    const program = standIn('codex', {});
    expect(await probeCodex(program)).toBeNull();
    expect(fs.existsSync(path.join(dir, 'codex.runs'))).toBe(false);
  });

  it('asks both questions once, and keeps the answer for the life of the process', async () => {
    probeCodexFeaturesInThisTest();
    const program = standIn('codex', {});
    const first = await probeCodex(program);
    expect(first).toEqual({ features: parseCodexFeatures(FEATURES_BOTH), noDaemon: true });
    expect(await probeCodex(program)).toBe(first);
    expect(knownCodexProbe(program)).toBe(first);
    expect(runsOf('codex')).toEqual(['--help', 'features list']);
  });

  it('a features list that fails is a definite answer: no features, kept', async () => {
    probeCodexFeaturesInThisTest();
    const program = standIn('old-codex', { features: "error: unrecognized subcommand 'features'", featuresExit: 2 });
    const answer = await probeCodex(program);
    expect(answer).toEqual({ features: null, noDaemon: true });
    expect(codexHookPlan(answer)).toMatchObject({ hooks: false });
    await probeCodex(program);
    expect(runsOf('old-codex')).toHaveLength(2);
  });

  it('a probe that times out, or a program that cannot start, gives no answer and is not kept', async () => {
    probeCodexFeaturesInThisTest({ timeoutMs: 200 });
    const slow = standIn('slow-codex', { sleepMs: 5_000 });
    const started = Date.now();
    expect(await probeCodex(slow)).toBeNull();
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(knownCodexProbe(slow)).toBeUndefined();
    expect(await probeCodex(path.join(dir, 'no-such-codex'))).toBeNull();
    expect(knownCodexProbe(path.join(dir, 'no-such-codex'))).toBeUndefined();
  });
});
