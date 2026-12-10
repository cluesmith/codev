/**
 * Spec 1229: a concept command porch prints for a person to paste (the merge task's `pr-merge`
 * line, `porch repair`'s `pr-create` line) carries only the forge settings that command reads.
 * Every non-concept key of the forge configuration becomes a CODEV_* variable when porch runs a
 * concept, and an adopter's key may hold a secret; the printed text reaches the terminal, Tower's
 * state and logs.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { forgeEnvForPrintedCommand, referencedForgeNames } from '../lib/forge.js';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-1229-printed-env-'));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('referencedForgeNames: what a command reads', () => {
  it('names in the command line, and in a script file the command names (absolute, relative, quoted with a space)', () => {
    fs.writeFileSync(path.join(dir, 'abs.sh'), 'echo "$CODEV_REPO"\n');
    fs.mkdirSync(path.join(dir, 'my scripts'));
    fs.writeFileSync(path.join(dir, 'my scripts', 'merge.sh'), 'gh pr merge --repo "${CODEV_HOST}/x"\n');
    fs.writeFileSync(path.join(dir, 'rel.sh'), 'printf %s "$CODEV_LINEAR_TEAM"\n');
    const names = referencedForgeNames(
      `sh ${path.join(dir, 'abs.sh')} && sh "${path.join(dir, 'my scripts', 'merge.sh')}" && sh rel.sh --note "$CODEV_MERGE_NOTE"`,
      dir,
    );
    expect([...names].sort()).toEqual(['CODEV_HOST', 'CODEV_LINEAR_TEAM', 'CODEV_MERGE_NOTE', 'CODEV_REPO']);
  });

  it('reads no directory, no binary, no file over the cap, and no device', () => {
    fs.mkdirSync(path.join(dir, 'scripts'));
    fs.writeFileSync(path.join(dir, 'bin'), Buffer.concat([Buffer.from('$CODEV_IN_BINARY'), Buffer.from([0])]));
    fs.writeFileSync(path.join(dir, 'big.sh'), '$CODEV_IN_BIG\n' + 'x'.repeat(1024 * 1024));
    const devices = process.platform === 'win32' ? '' : ' /dev/zero /dev/stdin';
    expect([...referencedForgeNames(`run scripts bin big.sh${devices}`, dir)]).toEqual([]);
  });

  it('counts only shell reads: no comment line, no bare name, no literal argument (codex delta review)', () => {
    fs.writeFileSync(
      path.join(dir, 'merge.sh'),
      [
        '#!/bin/sh',
        '# Input: CODEV_PR_NUMBER; CODEV_API_TOKEN is not used here',
        '  # an old line: gh pr merge --token "$CODEV_API_TOKEN"',
        'echo CODEV_SECRET_NAME_ONLY',
        'gh pr merge "$CODEV_PR_NUMBER" ${CODEV_REPO:+--repo "$CODEV_REPO"} --body "${#CODEV_NOTE}"',
      ].join('\n'),
    );
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'CODEV_DATA_NAME and CODEV_API_TOKEN\n');
    const names = referencedForgeNames('sh merge.sh --note CODEV_LITERAL --body-file notes.txt', dir);
    expect([...names].sort()).toEqual(['CODEV_NOTE', 'CODEV_PR_NUMBER', 'CODEV_REPO']);
  });

  it('follows what a script sources: the dirname idiom, a variable directory, a plain path; a sourcing loop ends (claude delta review)', () => {
    fs.mkdirSync(path.join(dir, 'forge'));
    fs.writeFileSync(path.join(dir, 'forge', 'merge.sh'), '#!/bin/sh\n. "$(dirname "$0")/_lib.sh"\nsource "$HERE/more.sh" || exit 1\n. ./top.sh\nrun "$CODEV_PR_NUMBER"\n');
    fs.writeFileSync(path.join(dir, 'forge', '_lib.sh'), 'repo() { echo "${CODEV_REPO:-origin}"; }\n. "$(dirname "$0")/merge.sh"\n');
    fs.writeFileSync(path.join(dir, 'forge', 'more.sh'), 'echo "$CODEV_HOST"\n');
    fs.writeFileSync(path.join(dir, 'top.sh'), 'echo "$CODEV_LINEAR_TEAM"\n');
    // A file a source line does not name is not read, even beside the script.
    fs.writeFileSync(path.join(dir, 'forge', 'other.sh'), 'echo "$CODEV_API_TOKEN"\n');
    const names = referencedForgeNames(`sh ${path.join(dir, 'forge', 'merge.sh')}`, dir);
    expect([...names].sort()).toEqual(['CODEV_HOST', 'CODEV_LINEAR_TEAM', 'CODEV_PR_NUMBER', 'CODEV_REPO']);
  });

  it('the shipped Gitea pr-merge reads CODEV_REPO through its sourced _lib.sh', () => {
    const script = path.resolve(__dirname, '../../scripts/forge/gitea/pr-merge.sh');
    expect(fs.existsSync(script)).toBe(true);
    expect([...referencedForgeNames(script, dir)].sort()).toEqual(['CODEV_PR_HEAD_SHA', 'CODEV_PR_NUMBER', 'CODEV_REPO']);
  });

  it.skipIf(process.platform === 'win32')('follows a symlink to a script, and a FIFO in its place neither blocks nor counts', () => {
    fs.writeFileSync(path.join(dir, 'real.sh'), 'echo "$CODEV_REPO"\n');
    fs.symlinkSync(path.join(dir, 'real.sh'), path.join(dir, 'link.sh'));
    expect([...referencedForgeNames('sh link.sh', dir)]).toEqual(['CODEV_REPO']);

    const made = spawnSync('mkfifo', [path.join(dir, 'pipe.sh')]);
    expect(made.status).toBe(0);
    // Opening a FIFO for reading with no writer would block forever: the scan must return.
    expect([...referencedForgeNames('sh pipe.sh', dir)]).toEqual([]);
  });
});

describe('forgeEnvForPrintedCommand: only what the command reads', () => {
  const config = { 'pr-merge': 'x', repo: 'acme/widgets', 'api-token': 'tok-SECRET', 'merge-note': 'hi' };

  it('prints a configured key the command reads, never one it does not, and skips what the caller sets', () => {
    fs.writeFileSync(path.join(dir, 'merge.sh'), 'gh pr merge "$CODEV_PR_NUMBER" --repo "$CODEV_REPO"\n');
    const { env, unset } = forgeEnvForPrintedCommand(`sh merge.sh "$CODEV_MERGE_NOTE"`, config, dir, ['CODEV_PR_NUMBER']);
    expect(env).toEqual({ CODEV_MERGE_NOTE: 'hi', CODEV_REPO: 'acme/widgets' });
    expect(unset).toEqual([]);
    expect(JSON.stringify(env)).not.toContain('tok-SECRET');
  });

  it('names, in order, what the command reads that neither the configuration nor the caller sets', () => {
    const { env, unset } = forgeEnvForPrintedCommand('m "$CODEV_ZETA" "$CODEV_ALPHA" "$CODEV_PR_HEAD_SHA"', config, dir, ['CODEV_PR_HEAD_SHA']);
    expect(env).toEqual({});
    expect(unset).toEqual(['CODEV_ALPHA', 'CODEV_ZETA']);
  });

  it('with no configuration, prints nothing of its own', () => {
    expect(forgeEnvForPrintedCommand('m "$CODEV_REPO"', null, dir, [])).toEqual({ env: {}, unset: ['CODEV_REPO'] });
  });
});
