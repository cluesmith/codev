/**
 * The test harness's guard on the user-global Agent Farm directory (Spec 2041 incident).
 *
 * On 2026-12-02 a module the harness imports gained a static import of
 * `@cluesmith/codev-core/constants`. Static imports are evaluated before the importing module's
 * body runs, so codev-core read `CODEV_AGENT_FARM_DIR` before `vitest-setup.ts` set it and fixed
 * `AGENT_FARM_DIR` on the developer's real `~/.agent-farm`. The environment variable was right;
 * the constant had already been read. Tests then wrote and deleted the real `cloud-config.json`
 * and rewrote the real `machine-id`, and the live Tower lost its Codev Cloud registration. Only
 * one canary failed loudly.
 *
 * `vitest-setup.ts` uses this module to stop every test before it runs when the directory a test
 * would use is the real one. This module imports only Node built-ins: it must never reach
 * codev-core itself.
 */

import { readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, relative, resolve, sep } from 'node:path';

/** The package whose constant the guard checks. */
export const CORE_PACKAGE = '@cluesmith/codev-core';

/** The developer's real Agent Farm directory, for `home` (default: the current home). */
export function realAgentFarmDir(home: string = homedir()): string {
  return resolve(home, '.agent-farm');
}

/** Whether two paths name one directory: the same resolved path, or the same real path. */
export function sameDirectory(a: string, b: string): boolean {
  const left = resolve(a);
  const right = resolve(b);
  if (left === right) return true;
  try {
    return realpathSync.native(left) === realpathSync.native(right);
  } catch {
    // One of them does not exist, and they differ as written: not the same directory.
    return false;
  }
}

/**
 * A module's static, value-carrying imports and re-exports: `import … from 'x'`, `import 'x'`,
 * `export … from 'x'`. `import type` and `export type` are skipped (erased at compile time), as
 * are dynamic `import()` calls.
 */
const STATIC_IMPORT = /^[ \t]*(?:import|export)[ \t]+(?!type[ \t{])(?:[^'"`;]*?[\s}*]from[ \t]*)?['"]([^'"]+)['"]/gm;

/** The specifiers of `source`'s static imports, in order. */
export function staticImports(source: string): string[] {
  return [...source.matchAll(STATIC_IMPORT)].map((match) => match[1]);
}

/** A relative specifier as the file it names, trying `.ts` for `.js` as the TypeScript sources do. */
function resolveRelative(fromFile: string, specifier: string): string | null {
  const base = resolve(dirname(fromFile), specifier);
  const candidates = base.endsWith('.js')
    ? [`${base.slice(0, -3)}.ts`, `${base.slice(0, -3)}.tsx`, base]
    : [base, `${base}.ts`, `${base}.tsx`, `${base}${sep}index.ts`];
  return candidates.find(isFile) ?? null;
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * The chain of static imports from `entry` to `target` (a package name, matched with or without a
 * subpath), as absolute file paths followed by the specifier that reaches `target`; `null` when
 * there is none. Follows relative imports only: other packages are not entered, which is sound
 * for codev-sdk and codev-types, which never import codev-core (#1189).
 */
export function importChainTo(entry: string, target: string = CORE_PACKAGE): string[] | null {
  const parent = new Map<string, string | null>([[entry, null]]);
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.shift()!;
    let source: string;
    try {
      source = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    for (const specifier of staticImports(source)) {
      if (specifier === target || specifier.startsWith(`${target}/`)) {
        const chain = [specifier];
        for (let at: string | null = file; at !== null; at = parent.get(at) ?? null) chain.unshift(at);
        return chain;
      }
      if (!specifier.startsWith('.')) continue;
      const next = resolveRelative(file, specifier);
      if (next && !parent.has(next)) {
        parent.set(next, file);
        queue.push(next);
      }
    }
  }
  return null;
}

/** `chain` for a message: files relative to `root`, joined by arrows. */
export function formatChain(chain: readonly string[], root: string): string {
  return chain
    .map((link, index) => (index === chain.length - 1 ? link : relative(root, link).split(sep).join('/')))
    .join(' -> ');
}

export interface AgentFarmGuardInput {
  /** The directory as checked: codev-core's `AGENT_FARM_DIR`, or the environment variable. */
  resolved: string;
  /** What `resolved` is: named in the message. */
  source: string;
  /** The developer's real Agent Farm directory. */
  realDir: string;
  /** The static import chain from the setup file to codev-core, if any. */
  chain: readonly string[] | null;
  /** The root `chain` is shown relative to. */
  root: string;
}

/** The error that stops every test, or `null` when `resolved` is not the real directory. */
export function agentFarmGuardError(input: AgentFarmGuardInput): Error | null {
  if (!sameDirectory(input.resolved, input.realDir)) return null;
  const pinned = process.env.CODEV_AGENT_FARM_DIR;
  const cause = input.chain
    ? `The harness's own imports reach codev-core, so its constant was read before the harness ` +
      `set CODEV_AGENT_FARM_DIR. Import chain: ${formatChain(input.chain, input.root)}. Break that ` +
      `chain: nothing vitest-setup.ts imports may import ${CORE_PACKAGE}.`
    : `No static import in vitest-setup.ts reaches ${CORE_PACKAGE}. Either another setup file or ` +
      `an earlier module read the constant before the harness set CODEV_AGENT_FARM_DIR, a test ` +
      `pointed CODEV_AGENT_FARM_DIR at the real directory, or it was exported that way.`;
  return new Error(
    `Test harness guard: ${input.source} is the REAL Agent Farm directory (${input.realDir}). ` +
      `No test runs, so none can read or write the cloud credentials, machine id, local key or ` +
      `databases there. CODEV_AGENT_FARM_DIR is ${pinned ? `"${pinned}"` : 'unset'}. ${cause}`
  );
}
