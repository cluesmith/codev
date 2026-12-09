// Unit tests for check-node-pty (#2160): node --test 'scripts/ci/*.test.mjs'
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, it } from 'node:test';
import { CACHE_HINT, checkNodePty } from './check-node-pty.mjs';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'check-node-pty.mjs');

/** node-pty 1.1.0's loader error when no candidate loads: it names only the last probe's error. */
const LOADER_ERROR =
  "Failed to load native module: pty.node, checked: build/Release, build/Debug, prebuilds/linux-x64: Error: Cannot find module './prebuilds/linux-x64//pty.node'";

const dirs = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/**
 * A package whose node_modules holds a stand-in node-pty.
 * @param {{ index?: string, builds?: Record<string, string> }} pty  the module's index.js, and
 *   files under the node-pty directory (path → contents)
 */
function fixture({ index, builds = {} } = {}) {
  // Real path: require() reports a module by it, and macOS's tmpdir is behind a symlink.
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'check-node-pty-')));
  dirs.push(root);
  const pkg = path.join(root, 'pkg');
  mkdirSync(pkg);
  writeFileSync(path.join(pkg, 'package.json'), '{"name":"pkg"}');
  if (index === undefined) return { pkg };
  const ptyDir = path.join(pkg, 'node_modules', 'node-pty');
  mkdirSync(ptyDir, { recursive: true });
  writeFileSync(path.join(ptyDir, 'package.json'), '{"name":"node-pty","main":"index.js"}');
  writeFileSync(path.join(ptyDir, 'index.js'), index);
  for (const [file, contents] of Object.entries(builds)) {
    mkdirSync(path.dirname(path.join(ptyDir, file)), { recursive: true });
    writeFileSync(path.join(ptyDir, file), contents);
  }
  return { pkg, ptyDir };
}

const failingLoader = `throw new Error(${JSON.stringify(LOADER_ERROR)});`;

describe('checkNodePty', () => {
  it('passes when node-pty loads', () => {
    const { pkg } = fixture({ index: 'module.exports = {};' });
    const result = checkNodePty(pkg);
    assert.equal(result.ok, true);
    assert.match(result.lines[0], /^node-pty loads/);
  });

  it("prints a present build's own dlopen error, which node-pty's loader hides", () => {
    const { pkg, ptyDir } = fixture({
      index: failingLoader,
      builds: { 'build/Release/pty.node': 'not a shared object' },
    });
    const file = path.join(ptyDir, 'build/Release/pty.node');
    let dlopenError;
    try {
      process.dlopen({ exports: {} }, file);
    } catch (err) {
      dlopenError = err.message;
    }
    assert.ok(dlopenError, 'the stand-in build must fail to dlopen');

    const result = checkNodePty(pkg);
    assert.equal(result.ok, false);
    assert.ok(result.lines[0].includes(LOADER_ERROR), result.lines[0]);
    assert.ok(result.lines.includes(`build/Release/pty.node: ${dlopenError}`), result.lines.join('\n'));
    assert.ok(result.lines.includes('build/Debug/pty.node: not present'));
    assert.equal(result.lines.at(-1), CACHE_HINT);
  });

  it('says a build is missing when there is none', () => {
    const { pkg } = fixture({ index: failingLoader });
    const result = checkNodePty(pkg);
    assert.equal(result.ok, false);
    assert.ok(result.lines.includes('build/Release/pty.node: not present'));
    assert.ok(result.lines.includes('build/Debug/pty.node: not present'));
  });

  it('fails when node-pty is not installed', () => {
    const { pkg } = fixture();
    const result = checkNodePty(pkg);
    assert.equal(result.ok, false);
    assert.match(result.lines[0], /^node-pty is not installed for /);
  });
});

describe('check-node-pty script', () => {
  it('exits non-zero and prints the build error when node-pty does not load', () => {
    const { pkg } = fixture({
      index: failingLoader,
      builds: { 'build/Release/pty.node': 'not a shared object' },
    });
    const run = spawnSync(process.execPath, [script, pkg], { encoding: 'utf-8' });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /^build\/Release\/pty\.node: .+/m);
    assert.ok(run.stderr.includes(CACHE_HINT));
  });

  it('exits zero when node-pty loads', () => {
    const { pkg } = fixture({ index: 'module.exports = {};' });
    const run = spawnSync(process.execPath, [script, pkg], { encoding: 'utf-8' });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /^node-pty loads/);
  });
});
