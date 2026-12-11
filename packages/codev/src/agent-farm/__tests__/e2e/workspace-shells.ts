/**
 * Issue #2156: Tower serves a workspace's decisions, and its dashboard's Decisions tab, only while
 * the workspace is running, that is while Tower holds a terminal for it. A suite that drives
 * throwaway workspaces through `/workspace/<base64url(path)>/` starts each one it needs running
 * with a plain shell (no harness), and closes every shell it opened before removing the folders,
 * so no shellper outlives the run.
 */

import { request, expect, type APIRequestContext } from '@playwright/test';
import { towerAuthHeaders } from './tower-key.js';

const opened: Array<{ workspaceUrl: string; id: string }> = [];
let api: APIRequestContext | null = null;

async function client(): Promise<APIRequestContext> {
  api ??= await request.newContext({ extraHTTPHeaders: towerAuthHeaders() });
  return api;
}

/**
 * Start the workspace served at `workspaceUrl` (which ends in `/`) by opening a shell in it, and
 * return the shell's tab id.
 */
export async function startWorkspace(workspaceUrl: string): Promise<string> {
  return (await startShell(workspaceUrl)).id;
}

/** {@link startWorkspace}, also returning the shell's terminal id (Tower's `/api/terminals/:id`). */
export async function startShell(workspaceUrl: string): Promise<{ id: string; terminalId: string }> {
  const response = await (await client()).post(`${workspaceUrl}api/tabs/shell`, { data: {} });
  expect(response.ok(), `opening a shell in ${workspaceUrl}: ${response.status()} ${await response.text()}`).toBe(true);
  const { id, terminalId } = await response.json() as { id: string; terminalId: string };
  opened.push({ workspaceUrl, id });
  return { id, terminalId };
}

/** Close every shell {@link startWorkspace} opened. */
export async function closeWorkspaceShells(): Promise<void> {
  const context = api;
  if (!context) return;
  api = null;
  try {
    for (const { workspaceUrl, id } of opened.splice(0)) {
      const response = await context.delete(`${workspaceUrl}api/tabs/${id}`);
      expect(response.ok(), `closing ${id} in ${workspaceUrl}: ${response.status()}`).toBe(true);
    }
  } finally {
    await context.dispose();
  }
}
