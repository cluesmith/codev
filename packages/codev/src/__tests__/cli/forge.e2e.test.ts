/**
 * `codev forge` through the built binary (Spec 1229): the line porch prints for a merge, run
 * as a person runs it. The concept is a bare `.sh` path, so it takes porch's own launch on every
 * platform, Git Bash on Windows.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { runCodev, setupCliEnv, teardownCliEnv, type CliEnv } from './helpers.js';

const TOKEN = 'tok-SECRET-cli-forge-1229';

describe('codev forge (Spec 1229)', () => {
  let cli: CliEnv;
  let workspace: string;

  beforeEach(() => {
    cli = setupCliEnv();
    workspace = join(cli.dir, 'workspace');
    mkdirSync(join(workspace, 'codev'), { recursive: true });
    mkdirSync(join(workspace, '.codev'));
  });

  afterEach(() => {
    teardownCliEnv(cli);
  });

  function configure(mergeBody: string): void {
    const script = join(workspace, 'merge.sh');
    writeFileSync(script, `#!/bin/sh\n${mergeBody}\n`, { mode: 0o755 });
    writeFileSync(join(workspace, '.codev', 'config.json'), JSON.stringify({ forge: { 'pr-merge': script, 'api-token': TOKEN } }));
  }

  it('runs pr-merge with the configured token and the given inputs, and passes its output and exit code through', () => {
    configure('printf \'%s\\n\' "$CODEV_API_TOKEN" "$CODEV_PR_NUMBER" "$CODEV_PR_HEAD_SHA" > received.txt\necho "merged #$CODEV_PR_NUMBER"');

    const ran = runCodev(['forge', 'pr-merge', 'CODEV_PR_NUMBER=7', 'CODEV_PR_HEAD_SHA=abc123'], workspace, cli.env);

    expect(ran).toEqual({ stdout: 'merged #7\n', stderr: '', status: 0 });
    expect(readFileSync(join(workspace, 'received.txt'), 'utf-8')).toBe(`${TOKEN}\n7\nabc123\n`);
  });

  it('a failing pr-merge exits with its own code, its stderr passed through, and no setting printed', () => {
    configure('echo "refused: the head moved" >&2\nexit 3');

    const ran = runCodev(['forge', 'pr-merge', 'CODEV_PR_NUMBER=7'], workspace, cli.env);

    expect(ran.status).toBe(3);
    expect(ran.stderr).toBe('refused: the head moved\ncodev forge: pr-merge exited 3.\n');
    expect(ran.stdout + ran.stderr).not.toContain(TOKEN);
  });

  it('refuses a configuration key that is not a concept, and an input that is not CODEV_*, running nothing', () => {
    configure('echo ran > received.txt');

    const key = runCodev(['forge', 'api-token'], workspace, cli.env);
    const input = runCodev(['forge', 'pr-merge', 'REPO=acme/widgets'], workspace, cli.env);

    expect(key.status).toBe(2);
    expect(key.stderr).toContain("codev forge: 'api-token' is not a forge concept.");
    expect(input.status).toBe(2);
    expect(input.stderr).toBe("codev forge: 'REPO' is not an input: give each input as CODEV_NAME=value.\n");
    expect(key.stderr + input.stderr).not.toContain(TOKEN);
    expect(existsSync(join(workspace, 'received.txt'))).toBe(false);
  });
});
