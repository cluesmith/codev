/**
 * Spec 1229: a concept command porch prints for a person to paste (the merge task's `pr-merge`
 * line, `porch repair`'s `pr-create` line) carries only the forge settings that command reads.
 * Every non-concept key of the forge configuration becomes a CODEV_* variable when porch runs a
 * concept, and an adopter's key may hold a secret; the printed text reaches the terminal, Tower's
 * state and logs. The adversarial cases come from the PR's review rounds 2 and 3.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { forgeEnvForPrintedCommand, printedForgeEnvNotes, scanForgeReads, shellReads } from '../lib/forge-printed-env.js';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-1229-printed-env-'));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const sorted = (names: Set<string>) => [...names].sort();
const write = (name: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
  fs.writeFileSync(path.join(dir, name), text);
};

describe('shellReads: what shell text reads', () => {
  it('counts $NAME, ${NAME}, ${NAME:-…}, ${#NAME} and an expansion inside double quotes', () => {
    expect(sorted(shellReads('a "$CODEV_A" ${CODEV_B} ${CODEV_C:-x} ${#CODEV_D} "x${CODEV_E}y"'))).toEqual(
      ['CODEV_A', 'CODEV_B', 'CODEV_C', 'CODEV_D', 'CODEV_E'],
    );
  });

  it('does not count a single-quoted, escaped or commented expansion, nor a bare name', () => {
    const text = [
      "echo '$CODEV_SINGLE'",
      'echo \\$CODEV_ESCAPED "\\$CODEV_ESCAPED_IN_DQ"',
      'true # "$CODEV_INLINE_COMMENT"',
      '# $CODEV_LINE_COMMENT',
      'echo CODEV_BARE "CODEV_BARE_DQ"',
      "printf '%s\\n' 'line one",
      "  $CODEV_MULTILINE_SINGLE'",
    ].join('\n');
    expect(sorted(shellReads(text))).toEqual([]);
  });

  it('takes the whole identifier: $CODEV_API_TOKENsuffix reads another variable', () => {
    expect(sorted(shellReads('echo $CODEV_API_TOKENsuffix ${CODEV_API_TOKEN_2}'))).toEqual(['CODEV_API_TOKEN_2', 'CODEV_API_TOKENsuffix']);
  });

  it('a # inside a word or a quoted string is not a comment; an escaped backslash leaves the $ live', () => {
    expect(sorted(shellReads('echo a#b "$CODEV_A" "# $CODEV_B" ${#CODEV_C} "\\\\$CODEV_D"'))).toEqual(['CODEV_A', 'CODEV_B', 'CODEV_C', 'CODEV_D']);
  });
});

describe('scanForgeReads: the command line and the scripts it hands its environment to', () => {
  it('reads the command line and the script it runs: a path program, a shell\'s script (quoted, with a space), each command of a list', () => {
    write('abs.sh', 'echo "$CODEV_REPO"\n');
    write('my scripts/merge.sh', 'gh pr merge --repo "${CODEV_HOST}/x"\n');
    write('rel.sh', 'printf %s "$CODEV_LINEAR_TEAM"\n');
    const scan = scanForgeReads(
      `${path.join(dir, 'abs.sh')} && sh "${path.join(dir, 'my scripts', 'merge.sh')}"; X=1 bash -e rel.sh --note "$CODEV_MERGE_NOTE"`,
      dir,
    );
    expect(sorted(scan.names)).toEqual(['CODEV_HOST', 'CODEV_LINEAR_TEAM', 'CODEV_MERGE_NOTE', 'CODEV_REPO']);
    expect(scan.unfound).toEqual([]);
    expect(scan.truncated).toBe(false);
  });

  it('reads a shell\'s -c string as shell text, its single quotes being the outer line\'s', () => {
    write('inner.sh', 'echo "$CODEV_HOST"\n');
    expect(sorted(scanForgeReads(`sh -c 'gh pr merge --repo "$CODEV_REPO"; ./inner.sh'`, dir).names)).toEqual(['CODEV_HOST', 'CODEV_REPO']);
  });

  it('never reads an argument that is a data file, nor a program found on PATH', () => {
    write('notes.md', 'Set $CODEV_API_TOKEN first.\n');
    write('gh', 'echo "$CODEV_API_TOKEN"\n');
    expect(sorted(scanForgeReads('gh pr merge --body-file notes.md --note "$CODEV_NOTE"', dir).names)).toEqual(['CODEV_NOTE']);
  });

  it('reads no directory, no binary, no file over the cap, and no device', () => {
    fs.mkdirSync(path.join(dir, 'scripts'));
    write('bin', '$CODEV_IN_BINARY\0');
    write('big.sh', '$CODEV_IN_BIG\n' + 'x'.repeat(1024 * 1024));
    const devices = process.platform === 'win32' ? '' : '; sh /dev/zero; sh /dev/stdin';
    expect(sorted(scanForgeReads(`sh scripts; sh bin; sh big.sh${devices}`, dir).names)).toEqual([]);
  });

  it('follows what a script sources or runs: the dirname idiom, a variable directory, a plain path, exec; a loop ends', () => {
    write('forge/merge.sh', [
      '#!/bin/sh',
      '. "$(dirname "$0")/_lib.sh"  # helpers, shared with ./other.sh',
      'source "$HERE/more.sh" || exit 1',
      '. ./top.sh',
      'exec "$(dirname "$0")/run.sh" "$CODEV_PR_NUMBER" 2>&1',
      'true #./other.sh',
    ].join('\n'));
    write('forge/_lib.sh', 'repo() { echo "${CODEV_REPO:-origin}"; }\n. "$(dirname "$0")/merge.sh"\n');
    write('forge/more.sh', 'echo "$CODEV_HOST"\n');
    write('forge/run.sh', 'echo "$CODEV_PR_DRAFT"\n');
    write('top.sh', 'echo "$CODEV_LINEAR_TEAM"\n');
    // Neither a file named only in a comment, nor one named only by another word of a source line.
    write('other.sh', 'echo "$CODEV_API_TOKEN"\n');
    write('forge/dirname', 'echo "$CODEV_API_TOKEN"\n');
    const scan = scanForgeReads(path.join(dir, 'forge', 'merge.sh'), dir);
    expect(sorted(scan.names)).toEqual(['CODEV_HOST', 'CODEV_LINEAR_TEAM', 'CODEV_PR_DRAFT', 'CODEV_PR_NUMBER', 'CODEV_REPO']);
    expect(scan.unfound).toEqual([]);
  });

  it('reports a sourced file it cannot find, rather than passing it over', () => {
    write('merge.sh', '. "$LIB"\n. "$HOME/codev/forge-lib.sh"\nsource ./missing.sh\ngh pr merge "$CODEV_PR_NUMBER"\n');
    const scan = scanForgeReads(`sh ${path.join(dir, 'merge.sh')}`, dir);
    expect(sorted(scan.names)).toEqual(['CODEV_PR_NUMBER']);
    expect(scan.unfound).toEqual(['"$LIB"', '"$HOME/codev/forge-lib.sh"', './missing.sh']);
  });

  it('stops at 16 files and says so, rather than reading on or passing it over', () => {
    for (let n = 0; n < 20; n++) write(`s${n}.sh`, `echo "$CODEV_S${n}"\n. ./s${n + 1}.sh\n`);
    write('s20.sh', 'echo "$CODEV_LAST"\n');
    const scan = scanForgeReads('sh s0.sh', dir);
    expect(scan.names.size).toBe(16);
    expect(scan.names.has('CODEV_LAST')).toBe(false);
    expect(scan.truncated).toBe(true);
  });

  it('the shipped Gitea pr-merge reads CODEV_REPO through its sourced _lib.sh', () => {
    const script = path.resolve(__dirname, '../../scripts/forge/gitea/pr-merge.sh');
    expect(fs.existsSync(script)).toBe(true);
    const scan = scanForgeReads(script, dir);
    expect(sorted(scan.names)).toEqual(['CODEV_PR_HEAD_SHA', 'CODEV_PR_NUMBER', 'CODEV_REPO']);
    expect(scan.unfound).toEqual([]);
  });

  it('every shipped pr-merge and pr-create script is followed to its end: nothing it sources is unfound', () => {
    const forgeDir = path.resolve(__dirname, '../../scripts/forge');
    let checked = 0;
    for (const provider of fs.readdirSync(forgeDir)) {
      for (const concept of ['pr-merge.sh', 'pr-create.sh']) {
        const script = path.join(forgeDir, provider, concept);
        if (!fs.existsSync(script)) continue;
        const scan = scanForgeReads(script, dir);
        expect(scan.unfound, script).toEqual([]);
        expect(scan.truncated, script).toBe(false);
        checked++;
      }
    }
    expect(checked).toBe(6);
  });

  it.skipIf(process.platform === 'win32')('follows a symlink to a script, and a FIFO in its place neither blocks nor counts', () => {
    write('real.sh', 'echo "$CODEV_REPO"\n');
    fs.symlinkSync(path.join(dir, 'real.sh'), path.join(dir, 'link.sh'));
    expect(sorted(scanForgeReads('sh link.sh', dir).names)).toEqual(['CODEV_REPO']);

    const made = spawnSync('mkfifo', [path.join(dir, 'pipe.sh')]);
    expect(made.status).toBe(0);
    // Opening a FIFO for reading with no writer would block forever: the scan must return.
    expect(sorted(scanForgeReads('sh pipe.sh', dir).names)).toEqual([]);
  });
});

describe('forgeEnvForPrintedCommand: only what the command reads', () => {
  const config = { 'pr-merge': 'x', repo: 'acme/widgets', 'api-token': 'tok-SECRET', 'merge-note': 'hi' };

  it('prints a configured key the command reads, never one it does not, and skips what the caller sets', () => {
    write('merge.sh', '# CODEV_API_TOKEN: not used\ngh pr merge "$CODEV_PR_NUMBER" --repo "$CODEV_REPO" --x \'$CODEV_API_TOKEN\'\n');
    const printed = forgeEnvForPrintedCommand(`sh merge.sh "$CODEV_MERGE_NOTE"`, config, dir, ['CODEV_PR_NUMBER']);
    expect(printed).toEqual({ env: { CODEV_MERGE_NOTE: 'hi', CODEV_REPO: 'acme/widgets' }, unset: [], unfound: [], truncated: false });
    expect(JSON.stringify(printed)).not.toContain('tok-SECRET');
  });

  it('names, in order, what the command reads that neither the configuration nor the caller sets', () => {
    const printed = forgeEnvForPrintedCommand('m "$CODEV_ZETA" "$CODEV_ALPHA" "$CODEV_PR_HEAD_SHA"', config, dir, ['CODEV_PR_HEAD_SHA']);
    expect(printed).toEqual({ env: {}, unset: ['CODEV_ALPHA', 'CODEV_ZETA'], unfound: [], truncated: false });
  });

  it('with no configuration, prints nothing of its own', () => {
    expect(forgeEnvForPrintedCommand('m "$CODEV_REPO"', null, dir, [])).toEqual({ env: {}, unset: ['CODEV_REPO'], unfound: [], truncated: false });
  });

  it('notes say what the line leaves out, one sentence each, none when nothing is', () => {
    expect(printedForgeEnvNotes({ unset: [], unfound: [], truncated: false })).toEqual([]);
    expect(printedForgeEnvNotes({ unset: ['CODEV_A'], unfound: ['"$LIB"'], truncated: true })).toEqual([
      "The command reads CODEV_A, which this workspace's forge configuration does not set: the line above leaves it unset.",
      'The command\'s script sources "$LIB", which porch could not find to read: a forge setting read only there is not on the line above.',
      "porch stopped reading the command's scripts at 16 files or 256 paths: a forge setting read past that point is not on the line above.",
    ]);
  });
});
