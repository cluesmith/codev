/**
 * Spec 1229, the architect's ruling on the printed merge line: `codev forge <concept>
 * [CODEV_NAME=value ...]` runs one forge concept as porch runs it, its configuration read inside.
 *
 * Each case is a scratch workspace (a `codev/` directory and `.codev/config.json`) whose concept
 * is a bare `.sh` path, so it runs through the same launch as porch's forge calls on every
 * platform: `exec` under /bin/sh on POSIX, Git Bash on Windows.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { FORGE_RUN_REFUSED, forgeRun } from '../commands/forge.js';
import { writeShScript } from './helpers/warm-executables.js';

const TOKEN = 'tok-SECRET-codev-forge-1229';

let root: string;

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'spec-1229-codev-forge-')));
  fs.mkdirSync(path.join(root, 'codev'));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function script(name: string, body: string): string {
  const file = path.join(root, name);
  writeShScript(file, `#!/bin/sh\n${body}\n`);
  return file;
}

function configure(forge: Record<string, string | null>): void {
  fs.mkdirSync(path.join(root, '.codev'), { recursive: true });
  fs.writeFileSync(path.join(root, '.codev', 'config.json'), JSON.stringify({ forge }));
}

async function run(args: string[], timeoutMs?: number): Promise<{ code: number; stdout: string; stderr: string }> {
  let stdout = '';
  let stderr = '';
  const code = await forgeRun(args, {
    cwd: root,
    stdout: (text) => { stdout += text; },
    stderr: (text) => { stderr += text; },
    ...(timeoutMs ? { timeoutMs } : {}),
  });
  return { code, stdout, stderr };
}

const received = () => path.join(root, 'received.txt');

describe('codev forge (Spec 1229)', () => {
  it('runs the concept with the configured settings and the caller\'s inputs; passes its stdout through and prints nothing else', async () => {
    const merge = script('merge.sh', [
      `printf '%s\\n' "$CODEV_API_TOKEN" "$CODEV_REPO" "$CODEV_PR_NUMBER" "$CODEV_PR_HEAD_SHA" "$CODEV_PR_BODY" > received.txt`,
      'echo "merged #$CODEV_PR_NUMBER"',
    ].join('\n'));
    configure({ 'pr-merge': merge, repo: 'acme/widgets', 'api-token': TOKEN });

    const ran = await run(['pr-merge', 'CODEV_PR_NUMBER=7', 'CODEV_PR_HEAD_SHA=abc123', 'CODEV_PR_BODY=a=b\nsecond line']);

    expect(ran).toEqual({ code: 0, stdout: 'merged #7\n', stderr: '' });
    expect(fs.readFileSync(received(), 'utf-8')).toBe(`${TOKEN}\nacme/widgets\n7\nabc123\na=b\nsecond line\n`);
  });

  it('a failing concept: its stdout, its stderr and its exit code pass through, with one line naming the code', async () => {
    const merge = script('merge.sh', 'echo "checked #$CODEV_PR_NUMBER"\necho "refused: the head moved" >&2\nexit 3');
    configure({ 'pr-merge': merge, 'api-token': TOKEN });

    const ran = await run(['pr-merge', 'CODEV_PR_NUMBER=7']);

    expect(ran).toEqual({ code: 3, stdout: 'checked #7\n', stderr: 'refused: the head moved\ncodev forge: pr-merge exited 3.\n' });
    expect(ran.stdout + ran.stderr).not.toContain(TOKEN);
    expect(ran.stdout + ran.stderr).not.toContain(merge);
  });

  it('a configuration key that is not a concept is refused and never run, and its value is not printed', async () => {
    const marker = path.join(root, 'ran.txt');
    configure({ 'api-token': `${TOKEN}; touch '${marker}'` });

    const ran = await run(['api-token']);

    expect(ran.code).toBe(FORGE_RUN_REFUSED);
    expect(ran.stdout).toBe('');
    expect(ran.stderr).toMatch(/^codev forge: 'api-token' is not a forge concept\. The concepts: .*\bpr-merge\b/);
    expect(ran.stderr).not.toContain(TOKEN);
    expect(fs.existsSync(marker)).toBe(false);
  });

  it('a concept this workspace disables is refused', async () => {
    configure({ 'pr-merge': null, 'api-token': TOKEN });

    expect(await run(['pr-merge', 'CODEV_PR_NUMBER=7'])).toEqual({
      code: FORGE_RUN_REFUSED,
      stdout: '',
      stderr: "codev forge: pr-merge is disabled in this workspace's forge configuration.\n",
    });
  });

  it('an input whose name is not CODEV_* is refused before anything runs, named without its value', async () => {
    const merge = script('merge.sh', 'echo ran > received.txt');
    configure({ 'pr-merge': merge });

    const refusals = await Promise.all([
      run(['pr-merge', 'REPO=acme/widgets']),
      run(['pr-merge', 'codev_pr_number=7']),
      run(['pr-merge', 'CODEV_PR_NUMBER=7', 'tok-bare-secret']),
      run(['pr-merge', 'CODEV-PR=7']),
    ]);

    expect(refusals.map((r) => r.code)).toEqual([FORGE_RUN_REFUSED, FORGE_RUN_REFUSED, FORGE_RUN_REFUSED, FORGE_RUN_REFUSED]);
    expect(refusals.map((r) => r.stderr)).toEqual([
      "codev forge: 'REPO' is not an input: give each input as CODEV_NAME=value.\n",
      "codev forge: 'codev_pr_number' is not an input: give each input as CODEV_NAME=value.\n",
      'codev forge: argument 3 is not an input: give each input as CODEV_NAME=value.\n',
      "codev forge: 'CODEV-PR' is not an input: give each input as CODEV_NAME=value.\n",
    ]);
    expect(refusals.map((r) => r.stderr).join('')).not.toMatch(/acme|tok-bare-secret/);
    expect(fs.existsSync(received())).toBe(false);
  });

  it('with no concept named, says how to call it', async () => {
    expect(await run([])).toEqual({
      code: FORGE_RUN_REFUSED,
      stdout: '',
      stderr: 'codev forge: name a concept: codev forge <concept> [CODEV_NAME=value ...]\n',
    });
  });

  it('a configuration that cannot be parsed is refused without quoting it', async () => {
    fs.mkdirSync(path.join(root, '.codev'));
    fs.writeFileSync(path.join(root, '.codev', 'config.json'), `{"forge": {"api-token": "${TOKEN}" "pr-merge": 1}}`);

    const ran = await run(['pr-merge', 'CODEV_PR_NUMBER=7']);

    expect(ran.code).toBe(FORGE_RUN_REFUSED);
    expect(ran.stderr).toMatch(/^codev forge: this workspace's configuration \(.+\) could not be read; run codev doctor\.\n$/);
    expect(ran.stderr).not.toContain(TOKEN);
  });

  it.skipIf(process.platform === 'win32')('a concept past the time limit is stopped, exits 124 and says the forge may have acted', async () => {
    const merge = script('merge.sh', 'exec sleep 30');
    configure({ 'pr-merge': merge });

    const ran = await run(['pr-merge', 'CODEV_PR_NUMBER=7'], 300);

    expect(ran).toEqual({
      code: 124,
      stdout: '',
      stderr: 'codev forge: pr-merge was stopped after 0.3s; the forge may have acted on it, so look before running it again.\n',
    });
  });
});
