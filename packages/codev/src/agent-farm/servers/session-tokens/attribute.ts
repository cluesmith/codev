/**
 * Spec 2093 (R5): which workspace a session's directory belongs to. The known workspace whose root
 * is its longest path prefix, by whole path segments, so a builder's worktree under
 * `<root>/.builders/` and a consultation run from one count toward that workspace, a nested
 * workspace wins over the one holding it, and `/x/codev-cloud` is not under `/x/codev`. Both sides
 * are compared after resolving symbolic links where the path exists, in `workspaceKey()`'s spelling
 * (on Windows: its canonical case and separators). A directory under no known workspace, and a
 * session that names none, belong to no workspace (null).
 */

import fs from 'node:fs';
import path from 'node:path';
import { isHostPathAtOrUnder } from '../../../lib/host-paths.js';
import { workspaceKey } from '../../utils/workspace-path.js';

/**
 * The path with its symbolic links resolved, in `workspaceKey()`'s spelling. A path that no longer
 * exists (a removed worktree) is resolved through its nearest ancestor that does, so it still
 * compares with a root reached through a link. The key is taken of that ancestor, which exists,
 * and the missing segments are joined after it: on Windows `workspaceKey()` gives an existing path
 * its on-disk spelling (8.3 names expanded) but leaves a missing one as given, so keying the whole
 * path would spell it apart from its workspace's root.
 */
export function resolvedPathKey(target: string, realpath: (p: string) => string = fs.realpathSync): string {
  let current = path.resolve(target);
  const missing: string[] = [];
  while (true) {
    try {
      const resolved = workspaceKey(realpath(current));
      return missing.length === 0 ? resolved : path.join(resolved, ...missing);
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return workspaceKey(path.resolve(target));
      missing.unshift(path.basename(current));
      current = parent;
    }
  }
}

/** A known workspace: its path as Tower lists it, and its resolved key. */
export interface WorkspaceRoot {
  path: string;
  key: string;
}

export function workspaceRoots(paths: readonly string[], realpath?: (p: string) => string): WorkspaceRoot[] {
  return paths.map((p) => ({ path: p, key: resolvedPathKey(p, realpath) }));
}

/** The workspace (its listed path) whose root holds `directoryKey` most closely; null for none. */
export function attributeDirectory(directoryKey: string | null, roots: readonly WorkspaceRoot[]): string | null {
  if (directoryKey === null) return null;
  let best: WorkspaceRoot | null = null;
  for (const root of roots) {
    if (!isHostPathAtOrUnder(directoryKey, root.key)) continue;
    if (best === null || root.key.length > best.key.length) best = root;
  }
  return best?.path ?? null;
}
