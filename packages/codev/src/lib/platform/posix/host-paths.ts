/**
 * Host paths on macOS and Linux (Spec 1658, Amendment 2, phase A2-2).
 *
 * Each method is the POSIX branch its call site used to carry, moved verbatim, except
 * `canonicalFilePath`'s last fallback, for a path whose parent does not exist (#2160).
 * See `host-paths.ts` for the contract. Leaf module: node builtins only.
 */

import { realpathSync } from 'node:fs';
import * as path from 'node:path';
import type { HostPaths } from '../host-paths.js';

function realpathOrSelf(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

function isUnder(candidate: string, dir: string): boolean {
  return candidate.startsWith(dir + '/');
}

export const posixHostPaths: HostPaths = Object.freeze<HostPaths>({
  canonicalize(workspacePath, ops) {
    try {
      return ops.realpath(workspacePath);
    } catch {
      // Path doesn't exist yet — normalize without realpath.
      return path.resolve(workspacePath);
    }
  },

  key(workspacePath) {
    // The path exactly as given (unchanged behaviour; see #1870).
    return workspacePath;
  },

  expandHome(input, home) {
    if (input === '~') {
      return home;
    }
    if (input.startsWith('~/')) {
      return home + input.slice(1);
    }
    return input;
  },

  endsWithSeparator(input) {
    return input.endsWith('/');
  },

  lastSegment(input) {
    return input.split('/').pop() ?? '';
  },

  isUnder,

  isAtOrUnder(candidate, dir) {
    return candidate === dir || isUnder(candidate, dir);
  },

  toForwardSlashes(p) {
    return p;
  },

  splitBuilderWorktree(p) {
    const match = p.match(/^(.+)\/\.builders\/([^/]+)/);
    if (!match) return null;
    return { workspacePath: match[1], worktreeDirName: match[2] };
  },

  hasBuildersSegment(p) {
    return p.includes('/.builders/');
  },

  lastBuildersMarkerIndex(p) {
    return p.lastIndexOf('/.builders/');
  },

  workspaceOfBuilderCwd(cwd) {
    const builderMatch = cwd.match(/^(.+)\/.builders\/[^/]+$/);
    if (builderMatch) {
      return builderMatch[1];
    }
    return null;
  },

  isAbsoluteBuilderWorktree(value) {
    return /^\/.+\/\.builders\/[^/]+/.test(value);
  },

  sameDirectory(a, b) {
    const wanted = new Set([b, realpathOrSelf(b)]);
    const got = new Set([a, realpathOrSelf(a)]);
    return [...got].some((g) => wanted.has(g));
  },

  canonicalFilePath(raw) {
    try {
      return realpathSync(raw);
    } catch {
      // The file is not there (yet): its real parent, followed physically as before, so
      // `<symlinked dir>/../a.md` names the parent of the link's target.
    }
    try {
      return path.join(realpathSync(path.dirname(raw)), path.basename(raw));
    } catch {
      // The parent is not there either: resolve lexically, then realpath the deepest existing
      // ancestor and re-attach the rest. A path through a directory that does not exist
      // (`dir/nested/../a.md`) then canonicalizes like its plain spelling, symlinks in the ancestor
      // included (macOS `/var` → `/private/var`), instead of falling back to the bare lexical
      // form (#2160).
      const resolved = path.resolve(raw);
      const rest: string[] = [];
      for (let dir = resolved; ; dir = path.dirname(dir)) {
        try {
          return path.join(realpathSync(dir), ...rest);
        } catch {
          if (path.dirname(dir) === dir) return resolved;
          rest.unshift(path.basename(dir));
        }
      }
    }
  },
});
