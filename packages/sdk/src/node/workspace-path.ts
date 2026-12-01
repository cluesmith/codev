/**
 * Node-only workspace identity (`@cluesmith/codev-sdk/node/workspace-path`), Issue #2036.
 *
 * A client that filters Tower's SSE events by the envelope's `workspace` needs to know whether
 * two spellings name the same workspace. Tower's canonical rule (`normalizeWorkspacePath` /
 * `workspaceKey` in `@cluesmith/codev`) lives in the CLI package, which clients cannot depend on,
 * so this is a client rule pinned to Tower's by a parity test in `@cluesmith/codev`: wherever
 * Tower calls two existing paths the same workspace, this does too.
 *
 * It resolves through the OS (`realpathSync.native`), which dereferences symlinks and, on a
 * case-insensitive filesystem (macOS by default, Windows), returns the on-disk spelling, so two
 * case variants of one folder get one identity. Windows paths are also case-folded. This is
 * deliberately more permissive than Tower's POSIX key, which keeps the caller's casing (#1870):
 * a filter that treated case variants as different workspaces would ignore its own events.
 *
 * Unlike Tower, a path that does not exist resolves to `null` rather than `path.resolve`: for a
 * filter, an unresolvable path means "unknown", and a caller must treat unknown as "not provably
 * another workspace".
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
    const native = realpathSync.native(workspacePath);
    if (platform === 'win32') {
      return path.win32.resolve(native).toLowerCase();
    }
    return native;
  } catch {
    return null;
  }
}
