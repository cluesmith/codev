/**
 * CLI Integration: a framework source, synced and then used, in the BUILT package under plain node
 * (Issue #2291).
 *
 * The lookup of a synced framework once called `require`, which ES modules do not have, inside a
 * `catch`: releases since 3.0.0 found no cache and said nothing. Vitest supplies a
 * `require`, so no unit test could see it. Hence the real commands here, and plain `node` for the
 * file lookup.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setupCliEnv, teardownCliEnv, runAfx, runCodev, type CliEnv } from './helpers.js';

const DIST = resolve(import.meta.dirname, '../../../dist');
const ROLE = 'roles/acme-role.md';

describe('a synced framework (CLI)', () => {
  let cli: CliEnv;
  let withFramework: string;
  let without: string;

  function write(file: string, content: string): void {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }

  /** What the built package, in one plain node process, reads for each workspace in turn, then for the machine. */
  function readInPlainNode(workspaces: string[]): {
    workspaces: Array<{ role: string | null; builder: string }>;
    machine: { command: string | null; files: string[] };
  } {
    const script = `
      const { readCodevFile } = await import(${JSON.stringify(pathToFileURL(join(DIST, 'lib', 'skeleton.js')).href)});
      const { loadConfig, loadMachineConfig, machineConfigFiles } = await import(${JSON.stringify(pathToFileURL(join(DIST, 'lib', 'config.js')).href)});
      const workspaces = ${JSON.stringify(workspaces)}.map((root) => ({
        role: readCodevFile(${JSON.stringify(ROLE)}, root),
        builder: loadConfig(root).shell.builder,
      }));
      const machine = { command: loadMachineConfig().shell.machineManager ?? null, files: machineConfigFiles() };
      console.log(JSON.stringify({ workspaces, machine }));
    `;
    return JSON.parse(execFileSync('node', ['--input-type=module', '-e', script], { env: cli.env, encoding: 'utf-8' }));
  }

  beforeEach(() => {
    cli = setupCliEnv();
    cli.env.USERPROFILE = cli.env.HOME; // os.homedir() on Windows
    withFramework = join(cli.dir, 'with-framework');
    without = join(cli.dir, 'without');
    mkdirSync(join(without, 'codev'), { recursive: true });

    const fetchScript = join(cli.dir, 'fetch.mjs');
    write(join(cli.dir, 'framework', ROLE), 'the acme role');
    write(join(cli.dir, 'framework', 'config.json'), JSON.stringify({
      shell: { builder: 'acme-builder', machineManager: 'acme-manager' },
    }));
    write(fetchScript, `import { cpSync } from 'node:fs';
      cpSync(${JSON.stringify(join(cli.dir, 'framework'))}, process.env.CODEV_OUTPUT_DIR, { recursive: true });`);
    mkdirSync(join(withFramework, 'codev'), { recursive: true });
    write(join(withFramework, '.codev', 'config.json'), JSON.stringify({
      framework: { type: 'command', source: `node "${fetchScript}"` },
    }));

    const synced = runCodev(['sync'], withFramework, cli.env);
    expect(synced.stdout + synced.stderr).toContain('Framework cached successfully');
  });

  afterEach(() => {
    teardownCliEnv(cli);
  });

  it('gives its files and config to the workspace that names it, never to another or to the machine', () => {
    const named = { role: 'the acme role', builder: 'acme-builder' };
    const other = { role: null, builder: 'claude' };
    const machine = { command: null, files: [join(cli.env.HOME!, '.codev', 'config.json')] };

    expect(readInPlainNode([withFramework, without])).toEqual({ workspaces: [named, other], machine });
    expect(readInPlainNode([without, withFramework])).toEqual({ workspaces: [other, named], machine });
  });

  it('afx profiles names the framework as where the builder command comes from', () => {
    const definedIn = (workspace: string): string => {
      const result = runAfx(['profiles', '--json'], workspace, cli.env);
      expect(result.status, result.stderr).toBe(0);
      const entries = JSON.parse(result.stdout) as Array<{ name: string; for: string[]; definedIn: string }>;
      return entries.find((entry) => entry.name === 'default' && entry.for.includes('builder'))!.definedIn;
    };
    expect(definedIn(withFramework)).toContain(join(cli.env.HOME!, '.codev', 'cache', 'framework'));
    expect(definedIn(without)).toBe('shell.builder from the built-in default');
  });
});
