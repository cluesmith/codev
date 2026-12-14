/**
 * Tests for codev sync — remote framework source caching.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { getCacheDir, getFrameworkCacheDir, resolveCodevFile } from '../lib/skeleton.js';

describe('sync module', () => {
  describe('getCacheDir', () => {
    it('returns path under ~/.codev/cache/framework/', () => {
      const dir = getCacheDir('myorg/repo', 'v1.0.0');
      expect(dir).toContain(path.join('.codev', 'cache', 'framework') + path.sep);
      expect(dir).toContain('v1.0.0');
    });

    it('uses "default" when ref is not specified', () => {
      const dir = getCacheDir('myorg/repo');
      expect(dir).toContain('default');
    });

    it('different sources get different cache dirs', () => {
      const dir1 = getCacheDir('myorg/repo-a', 'v1.0');
      const dir2 = getCacheDir('myorg/repo-b', 'v1.0');
      expect(dir1).not.toBe(dir2);
    });

    it('different subpaths from same repo get different cache dirs', () => {
      const dir1 = getCacheDir('myorg/repo/team-a', 'v1.0');
      const dir2 = getCacheDir('myorg/repo/team-b', 'v1.0');
      expect(dir1).not.toBe(dir2);
    });
  });
});

describe('framework cache in resolution chain', () => {
  const SOURCE = 'acme/framework';
  let tmpDir: string;
  let workspace: string;
  let cacheDir: string;
  const saved: Record<string, string | undefined> = {};

  function writeFile(file: string, content: string): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codev-sync-test-'));
    // os.homedir() reads HOME on POSIX and USERPROFILE on Windows; point both at a temp home.
    for (const name of ['HOME', 'USERPROFILE']) {
      saved[name] = process.env[name];
      process.env[name] = path.join(tmpDir, 'home');
    }
    workspace = path.join(tmpDir, 'workspace');
    writeFile(path.join(workspace, '.codev', 'config.json'), JSON.stringify({ framework: { source: SOURCE } }));
    cacheDir = getCacheDir(SOURCE);
    writeFile(path.join(cacheDir, 'roles', 'test.md'), 'cache content');
  });

  afterEach(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('resolveCodevFile checks the cache of the source the workspace names', () => {
    expect(resolveCodevFile('roles/test.md', workspace)).toBe(path.join(cacheDir, 'roles', 'test.md'));
  });

  it('local files take precedence over cache', () => {
    const local = path.join(workspace, 'codev', 'roles', 'test.md');
    writeFile(local, 'local content');
    expect(resolveCodevFile('roles/test.md', workspace)).toBe(local);
  });

  it('.codev/ overrides take precedence over cache', () => {
    const override = path.join(workspace, '.codev', 'roles', 'test.md');
    writeFile(override, 'override content');
    expect(resolveCodevFile('roles/test.md', workspace)).toBe(override);
  });

  it('returns null when neither the workspace nor its cache has the file', () => {
    expect(resolveCodevFile('roles/nonexistent.md', workspace)).toBeNull();
  });

  it('finds no cache for a workspace that names no source, names "local", or names one never synced', () => {
    const projectFile = path.join(workspace, '.codev', 'config.json');
    for (const config of [{}, { framework: { source: 'local' } }, { framework: { source: 'acme/never-synced' } }]) {
      writeFile(projectFile, JSON.stringify(config));
      expect(getFrameworkCacheDir(workspace)).toBeNull();
    }
  });

  it('reads the source from every file codev sync reads it from, the later file winning', () => {
    const globalFile = path.join(tmpDir, 'home', '.codev', 'config.json');
    const projectFile = path.join(workspace, '.codev', 'config.json');
    const localFile = path.join(workspace, '.codev', 'config.local.json');
    fs.mkdirSync(getCacheDir(SOURCE, 'v1'), { recursive: true });

    writeFile(projectFile, '{}');
    writeFile(globalFile, JSON.stringify({ framework: { source: SOURCE } }));
    expect(getFrameworkCacheDir(workspace)).toBe(cacheDir);

    writeFile(localFile, JSON.stringify({ framework: { ref: 'v1' } }));
    expect(getFrameworkCacheDir(workspace)).toBe(getCacheDir(SOURCE, 'v1'));

    writeFile(projectFile, JSON.stringify({ framework: { source: 'local' } }));
    expect(getFrameworkCacheDir(workspace)).toBeNull();

    writeFile(projectFile, JSON.stringify({ framework: null }));
    expect(getFrameworkCacheDir(workspace)).toBeNull();
  });
});
