/**
 * Spec 2410, R4.6 (SC-REP-4): `afx codex-view` runs Codex once with exactly the agents' declarations and
 * `--no-daemon`, no prompt, and says Codex runs the reporter exactly when the trust mark for those
 * declarations appears; `--off` deletes it. Against stand-in `codex` programs (test scripts, never Codex):
 * one that, like a Codex whose person trusted the hooks, runs the `SessionEnd` command it was given as it
 * quits; one that quits without running it.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import { writeNodeScript } from '../../__tests__/helpers/warm-executables.js';
import * as os from 'node:os';
import * as path from 'node:path';
import { runTestResets } from '../../lib/test-env.js';
import { CODEX_VIEW_NOTHING, CODEX_VIEW_ON, codexView } from '../commands/codex-view.js';
import {
  CODEX_DECLARATIONS_ENV, CODEX_REPORTER_SCRIPT_NAME, CODEX_TRUST_MARK_NAME, codexDeclarationArgs, codexDeclarationsHash,
  codexHookDeclarations, readCodexTrustMark,
} from '../utils/codex-lifecycle-reporter.js';
import { probeCodexFeaturesInThisTest } from '../utils/codex-probe.js';
import { probeCodexInThisTest } from '../utils/codex-update-check.js';

const FEATURES = 'hooks                        stable             true\ndaemon_auto_start            stable             true\n';
const HELP = 'Options:\n      --no-daemon           Run without the shared server\n';

const posix = process.platform === 'win32' ? describe.skip : describe;

posix('afx codex-view (stand-in codex programs)', () => {
  let dir: string;
  let hooks: string;
  let home: string;
  let work: string;
  let lines: string[];

  /**
   * A stand-in `codex`. Answers the probe; otherwise writes what it was run with to `<name>.run` and, when
   * `trusts`, runs the `SessionEnd` declaration's command with a `SessionEnd` input, as Codex does on quitting.
   */
  function standIn(name: string, opts: { trusts: boolean; features?: string; help?: string }): string {
    const file = path.join(dir, name);
    writeNodeScript(file, `const fs = require('fs');
const args = process.argv.slice(2);
if (args.includes('features')) { process.stdout.write(${JSON.stringify(opts.features ?? FEATURES)}); process.exit(0); }
if (args[0] === '--help') { process.stdout.write(${JSON.stringify(opts.help ?? HELP)}); process.exit(0); }
fs.writeFileSync(${JSON.stringify(path.join(dir, `${name}.run`))}, JSON.stringify({
  args,
  cwd: process.cwd(),
  declarations: process.env.${CODEX_DECLARATIONS_ENV},
  builder: process.env.CODEV_BUILDER_WORKTREE,
  architect: process.env.CODEV_ARCHITECT_WORKSPACE,
}));
if (${opts.trusts}) {
  const end = args.find(arg => arg.startsWith('hooks.SessionEnd='));
  const command = JSON.parse(/command = ("(?:[^"\\\\]|\\\\.)*")/.exec(end)[1]);
  require('child_process').execFileSync('/bin/sh', ['-c', command], {
    input: JSON.stringify({ session_id: 's-1', transcript_path: '/x.jsonl', cwd: process.cwd(), hook_event_name: 'SessionEnd', reason: 'exit' }),
  });
}
`);
    return file;
  }
  const ranWith = (name: string) => JSON.parse(fs.readFileSync(path.join(dir, `${name}.run`), 'utf8')) as {
    args: string[]; cwd: string; declarations: string; builder: string; architect: string;
  };

  const run = (program: string, extra: Partial<Parameters<typeof codexView>[0]> = {}) => codexView({
    program,
    cwd: work,
    dir: hooks,
    env: { PATH: process.env.PATH ?? '', HOME: dir, CODEX_HOME: home, CODEV_BUILDER_WORKTREE: '/repo/.builders/x' },
    say: line => lines.push(line),
    ...extra,
  });

  beforeEach(() => {
    dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'codex-view-')));
    hooks = path.join(dir, 'hooks');
    home = path.join(dir, 'codex-home');
    work = path.join(dir, 'work');
    fs.mkdirSync(work);
    lines = [];
    probeCodexFeaturesInThisTest();
  });

  afterEach(() => {
    runTestResets();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('runs Codex with exactly the agents\' declarations and --no-daemon, no prompt, in this folder, as no agent', async () => {
    const program = standIn('codex', { trusts: true });
    expect(await run(program)).toBe(0);
    const declarations = codexHookDeclarations(path.join(hooks, CODEX_REPORTER_SCRIPT_NAME));
    const seen = ranWith('codex');
    expect(seen.args).toEqual([...codexDeclarationArgs(declarations), '--no-daemon']);
    expect(seen.cwd).toBe(work);
    expect(seen.declarations).toBe(codexDeclarationsHash(declarations));
    expect(seen.builder).toBe('');
    expect(seen.architect).toBe('');
  });

  it("adds issue #2417's update key when the Codex run takes it, so no update question comes before the hooks' review", async () => {
    probeCodexInThisTest();
    const program = standIn('codex', { trusts: true });
    expect(await run(program)).toBe(0);
    const declarations = codexHookDeclarations(path.join(hooks, CODEX_REPORTER_SCRIPT_NAME));
    expect(ranWith('codex').args).toEqual([...codexDeclarationArgs(declarations), '--no-daemon', '-c', 'check_for_update_on_startup=false']);
  });

  it('says Codex runs the reporter when the mark for those declarations appears', async () => {
    const program = standIn('codex', { trusts: true });
    expect(await run(program)).toBe(0);
    const hash = codexDeclarationsHash(codexHookDeclarations(path.join(hooks, CODEX_REPORTER_SCRIPT_NAME)));
    expect(readCodexTrustMark(hooks)[home]).toEqual({ declarations: hash, at: expect.any(Number) });
    expect(lines.at(-1)).toBe(CODEX_VIEW_ON);
  });

  it('says nothing changes when Codex quits without running it, and when the only mark is an older one', async () => {
    expect(await run(standIn('codex', { trusts: false }))).toBe(1);
    expect(lines.at(-1)).toBe(CODEX_VIEW_NOTHING);
    expect(fs.existsSync(path.join(hooks, CODEX_TRUST_MARK_NAME))).toBe(false);

    // A mark for these declarations from before this run is not this run's.
    const hash = codexDeclarationsHash(codexHookDeclarations(path.join(hooks, CODEX_REPORTER_SCRIPT_NAME)));
    fs.writeFileSync(path.join(hooks, CODEX_TRUST_MARK_NAME), JSON.stringify({ homes: { [home]: { declarations: hash, at: 1 } } }));
    lines = [];
    expect(await run(standIn('codex', { trusts: false }))).toBe(1);
    expect(lines.at(-1)).toBe(CODEX_VIEW_NOTHING);
  });

  it('with a Codex that cannot run the reporter, starts nothing and says why', async () => {
    const program = standIn('codex', { trusts: true, features: 'hooks  stable  false\n' });
    expect(await run(program)).toBe(1);
    expect(fs.existsSync(path.join(dir, 'codex.run'))).toBe(false);
    expect(lines).toEqual(["Codex cannot run Codev's reporter: this Codex has no hooks, or they are off. Nothing changes."]);
  });

  it('a Codex with no shared server and no flag gets the declarations without --no-daemon', async () => {
    const program = standIn('codex', { trusts: true, features: 'hooks  stable  true\ndaemon_auto_start  stable  false\n', help: 'Options:\n' });
    expect(await run(program)).toBe(0);
    expect(ranWith('codex').args).not.toContain('--no-daemon');
  });

  it('a program that cannot start: says so, nothing changes', async () => {
    probeCodexFeaturesInThisTest();
    expect(await run(path.join(dir, 'no-such-codex'))).toBe(1);
    expect(lines.at(-1)).toMatch(/^Codex cannot run Codev's reporter: Codex did not answer the probe\./);
  });

  it('--off deletes this Codex home\'s mark and leaves others; a second --off has nothing to do', async () => {
    await run(standIn('codex', { trusts: true }));
    const marks = readCodexTrustMark(hooks);
    fs.writeFileSync(path.join(hooks, CODEX_TRUST_MARK_NAME), JSON.stringify({ homes: { ...marks, '/other/.codex': { declarations: 'x', at: 2 } } }));
    lines = [];
    expect(await run('unused', { off: true })).toBe(0);
    expect(Object.keys(readCodexTrustMark(hooks))).toEqual(['/other/.codex']);
    expect(lines[0]).toMatch(/^Codev's reporter is off for Codex at /);
    lines = [];
    expect(await run('unused', { off: true })).toBe(0);
    expect(lines[0]).toMatch(/was not running Codev's reporter: nothing to turn off\.$/);
  });
});
