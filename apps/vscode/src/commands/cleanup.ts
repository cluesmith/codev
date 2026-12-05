import * as vscode from 'vscode';
import type { ConnectionManager } from '../connection-manager.js';
import type { OverviewCache } from '../views/overview-data.js';
import { issueRef } from '../issue-id.js';
import { execCodevCli } from '../cli-process.js';

/**
 * Codev: Cleanup Builder — pick builder, run `afx cleanup`, then refresh the
 * sidebar so the removed builder disappears immediately.
 *
 * `afx cleanup`'s exit code decides what the user sees (Spec 1448):
 *
 *   0  removed: a success toast, and OverviewCache is refreshed so the Builders tree drops the
 *      entry without waiting for the next SSE tick (a cleaned-up builder used to linger);
 *   1  kept by cleanup's rule (PR not merged, uncommitted work, a process, a hold, …): a warning
 *      naming each reason, and no refresh, since nothing was removed;
 *   2, or anything else: an error toast, as every failure was before.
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
    const failure = err as { code?: unknown; stdout?: unknown };
    if (failure.code === 1) {
      const why = keptSummary(typeof failure.stdout === 'string' ? failure.stdout : '');
      vscode.window.showWarningMessage(`Codev: afx cleanup kept builder #${picked.id}${why ? ` — ${why}` : ''}`);
      return;
    }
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

/** ANSI SGR sequences, in case the CLI's output was colored. */
const SGR = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');

/**
 * The reasons `afx cleanup` printed for keeping a worktree, joined for a toast: the `  - ` lines
 * under its `Kept …` line. Empty when the output has none.
 */
export function keptSummary(stdout: string): string {
  const lines = stdout.replace(SGR, '').split(/\r?\n/);
  const start = lines.findIndex((l) => /(^|\s)Kept\s/.test(l));
  if (start === -1) {
    return '';
  }
  const reasons: string[] = [];
  for (const line of lines.slice(start + 1)) {
    const m = /^\s+-\s+(.*)$/.exec(line);
    if (!m) {
      break;
    }
    reasons.push(m[1].trim());
  }
  return reasons.join('; ');
}
