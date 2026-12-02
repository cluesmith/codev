/**
 * The test harness's guard on the real Agent Farm directory (Spec 2041 incident): the helper's
 * parts, the harness's own imports, and the guard firing in a real vitest run of the harness.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CORE_PACKAGE,
  agentFarmGuardError,
  formatChain,
  importChainTo,
  realAgentFarmDir,
  sameDirectory,
  staticImports,
} from './helpers/agent-farm-guard.js';

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'codev-guard-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function write(name: string, source: string): string {
  const file = join(dir, name);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, source);
  return file;
}

describe('staticImports', () => {
  it('reads value imports, side-effect imports and re-exports, across lines', () => {
    const source = [
      `import fs from 'node:fs';`,
      `import { a, b } from './a.js';`,
      `import {`,
      `  c,`,
      `  d,`,
      `} from "./c.js";`,
      `import './side.js';`,
      `export * from './star.js';`,
      `export { e } from './e.js';`,
    ].join('\n');
    expect(staticImports(source)).toEqual(['node:fs', './a.js', './c.js', './side.js', './star.js', './e.js']);
  });

  it('skips type-only imports, dynamic imports, plain exports and comments', () => {
    const source = [
      `import type { T } from './types.js';`,
      `export type { U } from './types.js';`,
      `const m = await import('./dynamic.js');`,
      `export const word = 'from';`,
      `// import x from './commented.js';`,
      ` * import y from './doc.js';`,
    ].join('\n');
    expect(staticImports(source)).toEqual([]);
  });
});

describe('importChainTo', () => {
  it('names the chain from the entry to codev-core', () => {
    const entry = write('setup.ts', `import { a } from './lib/a.js';\nimport type { T } from './typed.js';\n`);
    const a = write('lib/a.ts', `export * from './b.js';\n`);
    const b = write('lib/b.ts', `import {\n  AGENT_FARM_DIR,\n} from '@cluesmith/codev-core/constants';\n`);
    write('typed.ts', `import '${CORE_PACKAGE}';\n`);

    const chain = importChainTo(entry);
    expect(chain).toEqual([entry, a, b, '@cluesmith/codev-core/constants']);
    expect(formatChain(chain!, dir)).toBe('setup.ts -> lib/a.ts -> lib/b.ts -> @cluesmith/codev-core/constants');
  });

  it('finds no chain through a type-only import, a cycle, or a missing file', () => {
    const entry = write('setup.ts', `import type { T } from './typed.js';\nimport './x.js';\nimport './missing.js';\n`);
    write('typed.ts', `import '${CORE_PACKAGE}';\n`);
    write('x.ts', `import './y.js';\n`);
    write('y.ts', `import './x.js';\n`);
    expect(importChainTo(entry)).toBeNull();
  });

  it('the harness itself: nothing vitest-setup.ts imports reaches codev-core', () => {
    expect(importChainTo(join(PACKAGE_ROOT, 'vitest-setup.ts'))).toBeNull();
  });
});

describe('agentFarmGuardError', () => {
  it('lets any other directory through', () => {
    const realDir = realAgentFarmDir(join(dir, 'home'));
    expect(agentFarmGuardError({ resolved: join(dir, 'sandbox', '.agent-farm'), source: 'X', realDir, chain: null, root: dir })).toBeNull();
  });

  it('stops the real directory, also written with a trailing separator, and names the chain', () => {
    const realDir = realAgentFarmDir(join(dir, 'home'));
    const chain = [join(dir, 'vitest-setup.ts'), join(dir, 'src', 'x.ts'), '@cluesmith/codev-core/constants'];
    for (const resolved of [realDir, `${realDir}/`]) {
      const error = agentFarmGuardError({ resolved, source: "codev-core's AGENT_FARM_DIR", realDir, chain, root: dir });
      expect(error?.message).toContain(`Test harness guard: codev-core's AGENT_FARM_DIR is the REAL Agent Farm directory (${realDir}).`);
      expect(error?.message).toContain('No test runs');
      expect(error?.message).toContain('Import chain: vitest-setup.ts -> src/x.ts -> @cluesmith/codev-core/constants.');
    }
    const unchained = agentFarmGuardError({ resolved: realDir, source: 'X', realDir, chain: null, root: dir });
    expect(unchained?.message).toContain('No static import in vitest-setup.ts reaches @cluesmith/codev-core.');
  });

  it.skipIf(process.platform === 'win32')('stops a link to the real directory', () => {
    const realDir = realAgentFarmDir(join(dir, 'home'));
    mkdirSync(realDir, { recursive: true });
    symlinkSync(realDir, join(dir, 'link'));
    expect(sameDirectory(join(dir, 'link'), realDir)).toBe(true);
    expect(agentFarmGuardError({ resolved: join(dir, 'link'), source: 'X', realDir, chain: null, root: dir })).not.toBeNull();
  });
});

/**
 * The real harness around one probe test, in a child vitest whose home is a temporary directory:
 * there, "the real directory" is the temporary home's, so a guard that failed to fire would write
 * nowhere but there.
 */
describe('the guard fires in a real run of the harness', { timeout: 120_000 }, () => {
  const VITEST_CLI = join(PACKAGE_ROOT, 'node_modules', 'vitest', 'vitest.mjs');
  const CONFIG = join(PACKAGE_ROOT, 'src', '__tests__', 'fixtures', 'agent-farm-guard', 'vitest.probe.config.ts');

  function runProbe(home: string, extra: Record<string, string>): { status: number | null; output: string } {
    const env: NodeJS.ProcessEnv = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (key.startsWith('VITEST') || key === 'CODEV_AGENT_FARM_DIR' || key === 'CODEV_GUARD_PROBE_LEAK') continue;
      env[key] = value;
    }
    const result = spawnSync(process.execPath, [VITEST_CLI, 'run', '--config', CONFIG], {
      cwd: PACKAGE_ROOT,
      env: { ...env, HOME: home, USERPROFILE: home, NO_COLOR: '1', FORCE_COLOR: '0', ...extra },
      encoding: 'utf8',
      timeout: 110_000,
    });
    return { status: result.status, output: `${result.stdout}\n${result.stderr}` };
  }

  const marker = (home: string): string => join(realAgentFarmDir(home), 'guard-probe-marker');

  it('control: with the harness intact the probe test runs (in the sandbox)', () => {
    const home = join(dir, 'home');
    mkdirSync(home);
    const run = runProbe(home, {});
    expect(run.output).toMatch(/1 passed/);
    expect(run.status).toBe(0);
    expect(existsSync(marker(home))).toBe(false);
  });

  it('codev-core read before the pin (the incident): the test stops before its body runs', () => {
    const home = join(dir, 'home');
    mkdirSync(home);
    const run = runProbe(home, { CODEV_GUARD_PROBE_LEAK: '1' });
    expect(run.status).not.toBe(0);
    expect(run.output).toContain("Test harness guard: codev-core's AGENT_FARM_DIR is the REAL Agent Farm directory");
    expect(run.output).not.toMatch(/1 passed/);
    expect(existsSync(marker(home))).toBe(false);
  });

  it('CODEV_AGENT_FARM_DIR set to the real directory: setup stops before any test', () => {
    const home = join(dir, 'home');
    mkdirSync(home);
    const run = runProbe(home, { CODEV_AGENT_FARM_DIR: realAgentFarmDir(home) });
    expect(run.status).not.toBe(0);
    expect(run.output).toContain('Test harness guard: CODEV_AGENT_FARM_DIR is the REAL Agent Farm directory');
    expect(existsSync(marker(home))).toBe(false);
  });
});
