import * as vscode from 'vscode';
import type { ConnectionManager } from '../connection-manager.js';
import type { OverviewCache } from '../views/overview-data.js';
import { issueRef } from '../issue-id.js';
import { execCodevCli } from '../cli-process.js';

/**
 * Codev: Cleanup Builder — pick builder, run `afx cleanup`, then refresh the
 * sidebar so the removed builder disappears immediately.
 *
 * Two follow-ups after a successful cleanup:
 *
 *   1. Show success / error toast based on the actual exit status (the old
 *      fire-and-forget spawn silently swallowed errors).
 *   2. Refresh OverviewCache so the Builders tree drops the removed
 *      entry without waiting for the next SSE tick. This fixes the
 *      user-visible bug where a cleaned-up builder lingered.
 */
export async function cleanupBuilder(
  connectionManager: ConnectionManager,
  cache?: OverviewCache,
): Promise<void> {
  const client = connectionManager.getClient();
  const workspacePath = connectionManager.getWorkspacePath();
  if (!client || !workspacePath || connectionManager.getState() !== 'connected') {
    vscode.window.showErrorMessage('Codev: Not connected to Tower');
    return;
  }

  const overview = await client.getOverview(workspacePath);
  const builders = overview?.builders ?? [];
  if (builders.length === 0) {
    vscode.window.showInformationMessage('Codev: No builders to clean up');
    return;
  }

  const picked = await vscode.window.showQuickPick(
    builders.map(b => ({
      label: `${issueRef(b.issueId ?? b.id)} ${b.issueTitle ?? ''}`,
      description: b.phase,
      id: b.id,
    })),
    { placeHolder: 'Select builder to clean up' },
  );
  if (!picked) { return; }

  try {
    await execCodevCli('afx', ['cleanup', '-p', picked.id], { cwd: workspacePath });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    vscode.window.showErrorMessage(`Codev: afx cleanup failed — ${msg}`);
    return;
  }

  vscode.window.showInformationMessage(`Codev: Cleaned up builder #${picked.id}`);

  // Refresh the cache so the sidebar drops the removed builder immediately. Never served a stale
  // shared build (Issue #2036): `afx cleanup` invalidates Tower's overview and broadcasts
  // `overview-changed` (which drops shared builds), and the removed builder leaves the active
  // builder set, which is part of the shared-build key.
  cache?.refresh();
}
