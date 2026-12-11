/**
 * Spec 2136: the release contract check, run with no build (a fresh checkout) or with one older than the
 * checkout, stops at its first statement with a line naming `pnpm build`, not a missing-module error or
 * a result about old code. The scratch folders here are temporary (opaque: `os.tmpdir()`).
 */

import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { missingBuild, staleBuild } from '../require-build.mjs';
import { TOWER_ENTRY } from '../scratch-claude-tower.mjs';

const SCRIPTS = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const PACKAGE = resolve(SCRIPTS, '..');

describe('the build a script needs', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'require-build-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('says nothing when every file is built', () => {
    mkdirSync(join(root, 'agent-farm/servers'), { recursive: true });
    writeFileSync(join(root, 'agent-farm/servers/gate-profiles.js'), '');
    writeFileSync(join(root, 'agent-farm/servers/render-gate.js'), '');
    expect(missingBuild(root, ['agent-farm/servers/gate-profiles.js', 'agent-farm/servers/render-gate.js'])).toBeNull();
  });

  it('names the first file missing, how many more, and pnpm build', () => {
    mkdirSync(join(root, 'agent-farm/servers'), { recursive: true });
    writeFileSync(join(root, 'agent-farm/servers/render-gate.js'), '');
    expect(missingBuild(root, ['agent-farm/servers/gate-profiles.js', 'agent-farm/servers/render-gate.js'])).toBe(
      'Codev is not built here (no dist/agent-farm/servers/gate-profiles.js): run `pnpm build` in packages/codev, then run this again.',
    );
    expect(missingBuild(join(root, 'none'), ['a.js', 'b.js', 'c.js'])).toBe(
      'Codev is not built here (no dist/a.js and 2 more): run `pnpm build` in packages/codev, then run this again.',
    );
  });

  it('a build is stale once a source changes after it, and when it carries no stamp', () => {
    // A scratch repository with the real stamp tool and a codev package's folders.
    const dist = join(root, 'packages/codev/dist');
    const tool = join(root, 'scripts/build-stamp.mjs');
    const source = join(root, 'packages/codev/reader.ts');
    mkdirSync(dist, { recursive: true });
    mkdirSync(join(root, 'scripts'));
    copyFileSync(resolve(PACKAGE, '../../scripts/build-stamp.mjs'), tool);
    writeFileSync(join(root, '.gitignore'), 'dist/\n');
    writeFileSync(source, 'one');
    execFileSync('git', ['init', '-q'], { cwd: root });

    expect(staleBuild(dist)).toMatch(/^No build stamp at .* To go on, run `pnpm build` in packages\/codev, then run this again\.$/);

    execFileSync(process.execPath, [tool, 'write', join(dist, 'build-stamp.json')]);
    expect(staleBuild(dist)).toBeNull();

    writeFileSync(source, 'two');
    expect(staleBuild(dist)).toMatch(/does not match the checkout: sources changed since it was built\. To go on, run `pnpm build`/);
  }, 60_000);

  it('the contract check, from a checkout with no build, stops with that line before loading anything built', () => {
    // The script and its helpers as they are here, in a folder with no `dist/` beside them.
    const scripts = join(root, 'scripts');
    mkdirSync(join(scripts, 'lib'), { recursive: true });
    copyFileSync(join(SCRIPTS, 'claude-contract-check.mts'), join(scripts, 'claude-contract-check.mts'));
    for (const file of readdirSync(join(SCRIPTS, 'lib')).filter(name => name.endsWith('.mts'))) {
      copyFileSync(join(SCRIPTS, 'lib', file), join(scripts, 'lib', file));
    }
    // tsx is resolved from this package; the copied script finds nothing of it beside itself.
    const run = spawnSync(process.execPath, ['--import', 'tsx', join(scripts, 'claude-contract-check.mts')], {
      cwd: PACKAGE,
      encoding: 'utf8',
      timeout: 60_000,
    });
    expect(run.stderr).not.toContain('ERR_MODULE_NOT_FOUND');
    // The Tower's entry first (named by the helper that starts it, with the Machine Manager off).
    expect(run.stderr.trim()).toBe(
      `claude-contract-check: Codev is not built here (no dist/${TOWER_ENTRY} and 6 more): run \`pnpm build\` in packages/codev, then run this again.`,
    );
    expect(run.stdout).toBe('');
    expect(run.status).toBe(1);
  }, 90_000);
});
