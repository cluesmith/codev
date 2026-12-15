/**
 * Spec 2296: an item a notification led to, in the Attention list: its row, or the line that says why there is
 * none. Pure: no React, no DOM.
 *
 * Whoever asks gives a read that began after the press, so an item that is not in it is really gone. A
 * workspace whose Decisions file could not be read says nothing about its items: that is said, and never that
 * one is closed.
 */

import { isRequestId, isStuckId, STUCK_ID_PREFIX, type MachineAgentsReport, type MachineDecisionsReport } from '@cluesmith/codev-types';
import type { MachineDecisionsList } from './decisionsList.js';

/** An item as a notification names it: its workspace's path, as Tower's reports spell it, and its id there. */
export interface ItemAddress {
  workspace: string;
  item: string;
}

export type FoundItem =
  /** Its row's key in the list. */
  | { kind: 'row'; key: string }
  /** It has no row, and `text` says why. */
  | { kind: 'gone' | 'stopped' | 'unreadable'; text: string };

/** A workspace's name where the decisions read does not have it: the agents read lists the stopped ones too. */
function nameOf(path: string, agents: MachineAgentsReport | null): string {
  return agents?.workspaces.find((ws) => ws.path === path)?.name ?? path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
}

/** A stuck terminal as its id names it, `stuck.<kind>.<agent>`: `builder spir-44`. */
function stuckName(id: string): string {
  const [kind, ...agent] = id.slice(STUCK_ID_PREFIX.length).split('.');
  return agent.length === 0 ? 'The terminal' : `${kind} ${agent.join('.')}`;
}

/** Find `asked` in `report` and the `list` built from it. `agents` is the latest agents read, for a stopped workspace's name. */
export function findOpenItem(
  asked: ItemAddress,
  report: MachineDecisionsReport,
  list: Pick<MachineDecisionsList, 'rows' | 'requests' | 'tracked' | 'stuck'>,
  agents: MachineAgentsReport | null,
): FoundItem {
  // Spec 2299: one set aside is in the Tracking group, and still open.
  const request = [...list.requests, ...list.tracked].find((row) => row.workspacePath === asked.workspace && row.request.id === asked.item);
  if (request !== undefined) return { kind: 'row', key: request.key };
  // An id written more than once in a file: the first of them, which is the card that carries the id's anchor.
  const [first] = list.rows
    .filter((row) => row.workspacePath === asked.workspace && row.item.id === asked.item)
    .sort((a, b) => a.position - b.position);
  if (first !== undefined) return { kind: 'row', key: first.key };
  // Spec 2294: a stuck terminal's card, in the Stuck group.
  const stuck = list.stuck.find((row) => row.workspacePath === asked.workspace && row.terminal.id === asked.item);
  if (stuck !== undefined) return { kind: 'row', key: stuck.key };

  const workspace = report.workspaces.find((ws) => ws.path === asked.workspace);
  if (workspace === undefined) return { kind: 'stopped', text: `${nameOf(asked.workspace, agents)} is not running.` };
  // What is stuck is judged by the workspace's own Tower, whose read has none of it now; one that sends no
  // Stuck items has not answered for it.
  if (isStuckId(asked.item)) {
    const name = stuckName(asked.item);
    return workspace.stuck === undefined
      ? { kind: 'unreadable', text: `Whether ${name} in ${workspace.name} is still stuck cannot be read now.` }
      : { kind: 'gone', text: `${name} in ${workspace.name} is no longer stuck.` };
  }
  const isRequest = isRequestId(asked.item);
  // A request has no name a person knows it by.
  const what = isRequest ? `${workspace.name}'s request` : asked.item;
  const read = isRequest ? workspace.requests !== undefined : workspace.open !== null || workspace.hasFile === false;
  return read
    ? { kind: 'gone', text: `${what} is no longer open.` }
    : { kind: 'unreadable', text: `Whether ${what} is still open cannot be read now.` };
}
