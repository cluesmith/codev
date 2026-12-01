/**
 * Node-only workspace identity (`@cluesmith/codev-sdk/node/workspace-path`), Issue #2036.
 *
 * A client that filters Tower's SSE events by the envelope's `workspace` needs to know whether
 * two spellings name the same workspace. Tower's canonical rule (`normalizeWorkspacePath` /
 * `workspaceKey` in `@cluesmith/codev`) lives in the CLI package, which clients cannot import,
 * so this is a minimal client copy of the same identity: the symlink-dereferenced real path,
 * and on Windows the OS's native spelling (`realpathSync.native`, as Tower uses), case-folded
 * so drive-letter and component case never split one workspace in two. A parity test in `@cluesmith/codev` pins the two to the same answers for
 * existing paths.
 *
 * One deliberate difference: Tower falls back to `path.resolve` for a path that does not exist,
 * while this returns `null`. For a filter, an unresolvable path means "unknown", and a caller
 * must treat unknown as "not provably another workspace".
 */

import { realpathSync } from 'node:fs';
import * as path from 'node:path';

/**
 * The identity of the workspace at `workspacePath`, or `null` when it cannot be resolved
 * (it does not exist on this host, or the filesystem refused). Two paths name the same
 * workspace exactly when both resolve and their identities are equal.
 */
export function resolveWorkspaceIdentity(
  workspacePath: string,
  platform: NodeJS.Platform = process.platform,
): string | null {
  try {
    if (platform === 'win32') {
      const native = realpathSync.native(workspacePath);
      return path.win32.resolve(native).toLowerCase();
    }
    return realpathSync(workspacePath);
  } catch {
    return null;
  }
}
