/**
 * Spec 1229: a concept command porch prints for a person to paste (the merge task's `pr-merge`
 * line, `porch repair`'s `pr-create` line) carries a configured forge variable only when the
 * command names it. Every non-concept key of the forge configuration becomes a CODEV_* variable
 * when porch runs a concept, and an adopter's key may hold a secret; the printed text reaches the
 * terminal, Tower's state and logs. The rule is by name, not by shell meaning (the architect's
 * ruling on PR #2190).
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { commandText, forgeEnvForPrintedCommand, printedForgeEnvNotes } from '../lib/forge-printed-env.js';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-1229-printed-env-'));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const write = (name: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
  fs.writeFileSync(path.join(dir, name), text);
};
const SECRET = 'tok-SECRET-1229';
const config = { 'pr-merge': 'x', repo: 'acme/widgets', host: 'git.example', 'linear-team': 'ENG', 'merge-note': 'hi', 'api-token': SECRET };

describe('forgeEnvForPrintedCommand: a configured variable is printed only when the command names it', () => {
  it('an unnamed key\'s value appears nowhere', () => {
    const printed = forgeEnvForPrintedCommand('gh pr merge "$CODEV_PR_NUMBER" --repo "$CODEV_REPO"', config, dir, ['CODEV_PR_NUMBER']);
    expect(printed.env).toEqual({ CODEV_REPO: 'acme/widgets' });
    expect(JSON.stringify(printed)).not.toContain(SECRET);
    expect(JSON.stringify(printed)).not.toContain('CODEV_API_TOKEN');
  });

  it('named by $NAME, ${NAME}, in double quotes, in single quotes, or bare: printed', () => {
    const printed = forgeEnvForPrintedCommand(
      `m $CODEV_REPO "\${CODEV_HOST}/x" 'note: $CODEV_MERGE_NOTE' CODEV_LINEAR_TEAM`,
      config,
      dir,
      [],
    );
    expect(printed.env).toEqual({ CODEV_HOST: 'git.example', CODEV_LINEAR_TEAM: 'ENG', CODEV_MERGE_NOTE: 'hi', CODEV_REPO: 'acme/widgets' });
    expect(JSON.stringify(printed)).not.toContain(SECRET);
  });

  it('a whole word only: CODEV_REPOSITORY and XCODEV_REPO do not name CODEV_REPO', () => {
    const printed = forgeEnvForPrintedCommand('m "$CODEV_REPOSITORY" "$XCODEV_REPO" CODEV_REPO_2', config, dir, []);
    expect(printed.env).toEqual({});
  });

  it('a name in a script the command names, and in a helper that script names beside it, is printed', () => {
    write('forge/merge.sh', '#!/bin/sh\n. "$(dirname "$0")/_lib.sh"\ngh pr merge "$CODEV_PR_NUMBER"\n');
    write('forge/_lib.sh', 'repo() { echo "${CODEV_REPO:-origin}"; }\n');
    const printed = forgeEnvForPrintedCommand(`sh ${path.join(dir, 'forge', 'merge.sh')}`, config, dir, ['CODEV_PR_NUMBER']);
    expect(printed).toEqual({ env: { CODEV_REPO: 'acme/widgets' }, unset: [], hidden: false });
  });

  it('one level deep: a helper\'s own helper is not read, and its source line gets the note (architect, 14:18)', () => {
    write('merge.sh', '#!/bin/sh\n. "$(dirname "$0")/a.sh"\ngh pr merge "$CODEV_PR_NUMBER"\n');
    write('a.sh', 'echo "$CODEV_HOST"\n. "$(dirname "$0")/b.sh"\n');
    write('b.sh', 'echo "$CODEV_REPO"\n');
    const printed = forgeEnvForPrintedCommand(`sh ${path.join(dir, 'merge.sh')}`, config, dir, ['CODEV_PR_NUMBER']);
    expect(printed).toEqual({ env: { CODEV_HOST: 'git.example' }, unset: [], hidden: true });
  });

  it('a script mentioned only on a comment line is not read', () => {
    write('merge.sh', '#!/bin/sh\n# see other.sh for the token flow\ngh pr merge "$CODEV_PR_NUMBER"\n');
    write('other.sh', 'echo "$CODEV_API_TOKEN"\n');
    const printed = forgeEnvForPrintedCommand(`sh ${path.join(dir, 'merge.sh')}`, config, dir, ['CODEV_PR_NUMBER']);
    expect(JSON.stringify(printed)).not.toContain(SECRET);
  });

  it('a name the command uses that nothing sets is returned once; a name only in a comment line is not', () => {
    write('merge.sh', '#!/bin/sh\n# Input: CODEV_DOCUMENTED_ONLY\ngh pr merge --method "$CODEV_MERGE_METHOD" "$CODEV_ALPHA" "$CODEV_MERGE_METHOD"\n');
    const printed = forgeEnvForPrintedCommand(`sh ${path.join(dir, 'merge.sh')}`, null, dir, []);
    expect(printed).toEqual({ env: {}, unset: ['CODEV_ALPHA', 'CODEV_MERGE_METHOD'], hidden: false });
  });

  it('a name built indirectly (eval, ${!x}) or read in a sourced file porch did not find: no value, hidden', () => {
    for (const script of [
      'eval "gh pr merge --repo \\$CODEV_$KEY"\n',
      'name=CODEV_API_TOKEN_SUFFIXED; echo "${!name}"\n',
      '. "$FORGE_LIB"\ngh pr merge "$CODEV_PR_NUMBER"\n',
    ]) {
      write('merge.sh', script);
      const printed = forgeEnvForPrintedCommand(`sh ${path.join(dir, 'merge.sh')}`, config, dir, ['CODEV_PR_NUMBER']);
      expect(printed.hidden, script).toBe(true);
      expect(printed.env, script).toEqual({});
      expect(JSON.stringify(printed), script).not.toContain(SECRET);
    }
  });

  it('with no configuration, prints nothing of its own', () => {
    expect(forgeEnvForPrintedCommand('m "$CODEV_REPO"', null, dir, [])).toEqual({ env: {}, unset: ['CODEV_REPO'], hidden: false });
  });
});

describe('commandText: what porch reads for the names', () => {
  it('the shipped presets: Gitea\'s pr-merge reaches its sourced _lib.sh; none hides a name; none follows a script its comments mention', () => {
    const forgeDir = path.resolve(__dirname, '../../scripts/forge');
    const gitea = commandText(path.join(forgeDir, 'gitea', 'pr-merge.sh'), dir);
    expect(gitea.text).toContain('${CODEV_REPO:-');
    // Its header comment mentions pr-create.sh, which a merge never runs.
    expect(gitea.text).not.toContain('Forge concept: pr-create');
    for (const provider of ['github', 'gitlab', 'gitea']) {
      for (const concept of ['pr-merge', 'pr-create']) {
        expect(commandText(path.join(forgeDir, provider, `${concept}.sh`), dir).hidden, `${provider}/${concept}`).toBe(false);
      }
    }
  });

  it('reads no directory, no binary, no file over the cap, and no device', () => {
    fs.mkdirSync(path.join(dir, 'scripts'));
    write('bin', 'CODEV_IN_BINARY\0');
    write('big.sh', 'CODEV_IN_BIG\n' + 'x'.repeat(1024 * 1024));
    const devices = process.platform === 'win32' ? '' : ' /dev/zero /dev/stdin';
    const command = `run scripts bin big.sh${devices}`;
    expect(commandText(command, dir).text).toBe(command);
  });

  it.skipIf(process.platform === 'win32')('a FIFO named by the command neither blocks nor is read', () => {
    const made = spawnSync('mkfifo', [path.join(dir, 'pipe.sh')]);
    expect(made.status).toBe(0);
    // Opening a FIFO for reading with no writer would block forever: the scan must return.
    expect(commandText('sh pipe.sh', dir).text).toBe('sh pipe.sh');
  });
});

describe('printedForgeEnvNotes', () => {
  it('says what the line leaves out, one sentence each, none when nothing is', () => {
    expect(printedForgeEnvNotes({ unset: [], hidden: false }, 'pr-merge')).toEqual([]);
    expect(printedForgeEnvNotes({ unset: ['CODEV_A', 'CODEV_B'], hidden: true }, 'pr-merge')).toEqual([
      "The command names CODEV_A, CODEV_B, which this workspace's forge configuration does not set: the line above leaves them unset.",
      'This pr-merge command reads forge settings the task cannot see: export them yourself.',
    ]);
  });
});
