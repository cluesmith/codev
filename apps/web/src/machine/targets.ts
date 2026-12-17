/**
 * Spec 2045 (R9, R10): where each row's two open icons go, one small function per row kind and
 * surface, so a third surface or a change of target stays local.
 *
 * - **Dashboard**: Codev's dashboard for the workspace, in another tab: at the agent's terminal for
 *   an architect or builder row (`?tab=<its tab id>`), at the Decisions tab and item for a Decisions
 *   row (`?tab=decisions&item=<id>`). A row with no live terminal behind it (the "no architect" row,
 *   an architect that is not running, an agent that exited) opens the workspace's dashboard with no
 *   tab, and is named so.
 * - **Codev IDE**: the folder the page's `openIde` opens (it keeps the key-gated cookie mint and the
 *   URI form of the path): the workspace for a workspace, architect or Decisions row, the builder's
 *   worktree for a builder row. Disabled, with the reason, when the IDE server is not available.
 *
 * Every dashboard URL is built on the workspace's base, which a view takes from `dashboardBase`
 * unless a host that embeds these views gives its own (`workspaceBase`, Issue #2344). The default is
 * relative (`./workspace/<enc>/`), so it holds under Codev Cloud's `/t/<tower>/` prefix. Each target
 * carries its accessible name, which is also its tooltip.
 */

import { encodeWorkspacePath } from '@cluesmith/codev-sdk/workspace';
import type { MachineIdeAvailability } from '@cluesmith/codev-types';

export interface DashboardTarget {
  /** On the workspace's base: relative to the Tower page by default. */
  href: string;
  /** The icon's accessible name and tooltip. */
  label: string;
}

export interface IdeTarget {
  /** The folder to hand the page's `openIde`: a workspace path or a builder's worktree. */
  folder: string;
  /** The icon's accessible name; its tooltip while it is enabled. */
  label: string;
  /** Why it is disabled, for its tooltip; null when the IDE can be opened. */
  disabledReason: string | null;
}

interface WorkspaceRef {
  /** The workspace's path, as Tower spells it in its reports. */
  path: string;
  name: string;
}

/**
 * The default base of a workspace's routes and of every link to it, ending in `/`: its dashboard,
 * under `pageBase`, the Tower page's base for workspace routes (ending in `/`; `./` by default).
 * The one place it is built: both views' default `workspaceBase` is this.
 */
export function dashboardBase(workspacePath: string, pageBase = './'): string {
  return `${pageBase}workspace/${encodeWorkspacePath(workspacePath)}/`;
}

function withQuery(base: string, params: Record<string, string>): string {
  return `${base}?${new URLSearchParams(params).toString()}`;
}

/** `base` is the workspace's base (`workspaceBase`), ending in `/`. */
export function workspaceDashboardTarget(ws: { name: string }, base: string): DashboardTarget {
  return { href: base, label: `Open ${ws.name}'s dashboard` };
}

/**
 * An agent's terminal in its workspace's dashboard; the workspace's dashboard alone when it has no
 * live terminal (no tab, not running, exited). `agentName` is the architect's name or the builder's id.
 */
function agentDashboardTarget(ws: { name: string }, base: string, agentName: string | null, tabId: string | null, hasTerminal: boolean): DashboardTarget {
  if (agentName === null || tabId === null || !hasTerminal) return workspaceDashboardTarget(ws, base);
  return { href: withQuery(base, { tab: tabId }), label: `Open ${agentName}'s terminal in the dashboard` };
}

export function architectDashboardTarget(
  ws: { name: string },
  base: string,
  architect: { name: string | null; tabId: string | null; hasTerminal: boolean },
): DashboardTarget {
  return agentDashboardTarget(ws, base, architect.name, architect.tabId, architect.hasTerminal);
}

export function builderDashboardTarget(
  ws: { name: string },
  base: string,
  builder: { id: string; tabId: string | null; hasTerminal: boolean },
): DashboardTarget {
  return agentDashboardTarget(ws, base, builder.id, builder.tabId, builder.hasTerminal);
}

/**
 * Issue #2403: a stuck agent's terminal in its workspace's dashboard, where Open goes on a page that
 * cannot show its session itself; the workspace's dashboard when the agent has no tab there.
 */
export function stuckDashboardTarget(row: { workspaceName: string; terminal: { agent: string; tabId: string | null; terminalId: string | null } }, base: string): DashboardTarget {
  return agentDashboardTarget({ name: row.workspaceName }, base, row.terminal.agent, row.terminal.tabId, row.terminal.terminalId !== null);
}

/** The Attention tab, scrolled to the item (R10); the tab alone for an item with no id. Its id stays `decisions`. */
export function decisionDashboardTarget(row: { workspaceName: string; itemId: string }, base: string): DashboardTarget {
  if (row.itemId === '') {
    return { href: withQuery(base, { tab: 'decisions' }), label: `Open ${row.workspaceName}'s Attention tab` };
  }
  return {
    href: withQuery(base, { tab: 'decisions', item: row.itemId }),
    label: `Open ${row.itemId} in ${row.workspaceName}'s Attention tab`,
  };
}

function ideDisabledReason(ide: MachineIdeAvailability): string | null {
  if (ide.available) return null;
  return ide.reason ?? 'The Codev IDE is not available.';
}

/** The workspace in the Codev IDE: for a workspace, architect or Decisions row. */
export function workspaceIdeTarget(ws: WorkspaceRef, ide: MachineIdeAvailability): IdeTarget {
  return { folder: ws.path, label: `Open ${ws.name} in the Codev IDE`, disabledReason: ideDisabledReason(ide) };
}

/** An architect row opens its workspace: architects work in the workspace itself. */
export function architectIdeTarget(ws: WorkspaceRef, ide: MachineIdeAvailability): IdeTarget {
  return workspaceIdeTarget(ws, ide);
}

/** A Decisions row opens its workspace. */
export function decisionIdeTarget(row: { workspacePath: string; workspaceName: string }, ide: MachineIdeAvailability): IdeTarget {
  return workspaceIdeTarget({ path: row.workspacePath, name: row.workspaceName }, ide);
}

/** The builder's worktree in the Codev IDE, so the person lands on its code. */
export function builderIdeTarget(builder: { id: string; worktreePath: string }, ide: MachineIdeAvailability): IdeTarget {
  return {
    folder: builder.worktreePath,
    label: `Open ${builder.id}'s worktree in the Codev IDE`,
    disabledReason: ideDisabledReason(ide),
  };
}
