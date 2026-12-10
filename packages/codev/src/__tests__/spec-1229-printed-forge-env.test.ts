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
    fs.mkdirSync(path.join(dir, 'CODEV_DIR_NAME'));
    fs.writeFileSync(path.join(dir, 'bin'), Buffer.concat([Buffer.from('CODEV_IN_BINARY'), Buffer.from([0])]));
    fs.writeFileSync(path.join(dir, 'big.sh'), 'CODEV_IN_BIG\n' + 'x'.repeat(1024 * 1024));
    const devices = process.platform === 'win32' ? '' : ' /dev/zero /dev/stdin';
    const names = referencedForgeNames(`run ${path.join(dir, 'CODEV_DIR_NAME')} bin big.sh${devices}`, dir);
    // The directory's own name is in the command line itself; nothing is read from inside it.
    expect([...names]).toEqual(['CODEV_DIR_NAME']);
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
