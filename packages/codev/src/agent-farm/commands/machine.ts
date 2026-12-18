/**
 * `afx machine [--json]` (Spec 2041): how the machine stands, in one call. It prints Tower's machine
 * status (`GET /api/machine`): load, memory and fleet RSS, disk per volume, the workspaces with their
 * live agents, repositories and open decisions, the Codev version, the harnesses and the Machine
 * Manager. Numbers, not verdicts. Named for the machine so it is not confused with `afx manager`, the
 * agent.
 *
 * The reads (Spec 2125 section 7), from `GET /api/peer/read`, the projection that also answers
 * another Tower, so the local and remote shapes are one:
 *
 * - `afx machine --tower <tower> [--workspace <name>]`: the `machine` read of another of my Towers,
 *   printed by the same renderer, under a line naming the Tower and when it was read. Without
 *   `--tower`, `--workspace` prints this Tower's `machine` read narrowed to that workspace.
 * - `afx machine agents [--tower <tower>] [--workspace <name>]`: each workspace's agents, and the
 *   builders waiting at a human gate first.
 * - `afx machine quota [--tower <tower>]` (Issue #2452): each harness's quota shares, as Tower's quota
 *   readers last found them. Asking is what lets those readers run, never more often than each one's
 *   spacing allows; it is the machine's, and takes no `--workspace`.
 * - `afx machine attention [--tower <tower>] [--workspace <name>]`: what waits on the owner. On this Tower
 *   it adds the owner's requests and the stuck terminals (Spec 2294), and the code that names each in a
 *   message to the Machine Manager (Spec 2296), and each Decisions file's problems (Issue #2437), from
 *   `GET /api/machine/decisions`.
 *
 * Another Tower answers a read in pages, which its Tower follows and joins: printed, it is one read.
 * `--json` prints the read's object; a read of another Tower adds `remote` (`tower`, `readAt`,
 * `pages`, `complete`). Bare `afx machine --json` prints the full local report, as before. A refusal
 * exits non-zero with its reason, and so does an incomplete read (a page refused after the first),
 * after printing what it has.
 */

import type { PeerAgentState, PeerDecisionsRead, PeerReadName, PeerReadResponse } from '@cluesmith/codev-types';
import { describePeerNeedsInput } from '@cluesmith/codev-sdk/builder-helpers';
import { getTowerClient } from '../lib/tower-client.js';
import { attentionItemCode } from '../utils/attention-item-code.js';
import { towerFailureError } from '../utils/older-tower.js';
import {
  remoteLine,
  renderMachineAgents,
  renderMachineDecisions,
  renderMachineQuota,
  renderMachineStatus,
  unlistedLine,
  type AttentionRead,
} from './machine-render.js';

export { renderMachineStatus } from './machine-render.js';

export interface MachineOptions {
  json?: boolean;
  /** Tower's port; absent, `CODEV_TOWER_PORT`, else 4100 (Spec 2041). */
  port?: number;
}

/** The options of a read (Spec 2125 section 7). */
export interface MachineReadOptions extends MachineOptions {
  /** Another of my Towers, by name, as `afx peer show` takes it. */
  tower?: string;
  /** The workspace the read is narrowed to, by its name on the Tower read. */
  workspace?: string;
}

/** `afx machine [--tower <tower>] [--workspace <name>] [--json]`. Resolves to the exit code; throws when Tower cannot be asked or refuses. */
export async function machineStatus(options: MachineReadOptions = {}): Promise<number> {
  if (options.tower !== undefined || options.workspace !== undefined) return machineRead('machine', options);
  const result = await getTowerClient(options.port).getMachineStatus();
  if (!result.ok) throw towerFailureError(result, 'has no /api/machine (4.0.0 named it /api/site)');
  if (options.json) {
    console.log(JSON.stringify(result.machine, null, 2));
    return 0;
  }
  for (const line of renderMachineStatus(result.machine)) console.log(line);
  return 0;
}

/**
 * This Tower's `decisions` read with the owner's requests, the stuck terminals and each one's code (Spec
 * 2296), and each Decisions file's problems (Issue #2437). The requests are read after it, so a workspace
 * that stopped between the two has none to show, and says so.
 */
async function withRequestsAndCodes(read: PeerDecisionsRead, port: number | undefined): Promise<AttentionRead> {
  const result = await getTowerClient(port).getMachineDecisions();
  if (!result.ok) throw towerFailureError(result, 'has no /api/machine/decisions');
  const own = new Map(result.report.workspaces.map((w) => [w.path, w]));
  return {
    ...read,
    workspaces: read.workspaces.map((w) => {
      const running = own.get(w.path);
      if (running !== undefined && running.requests === undefined) throw towerFailureError({ error: '', unknownRoute: true }, 'does not read the requests');
      return {
        ...w,
        items: w.items?.map((item) => ({ code: attentionItemCode(w.path, item.id), ...item })) ?? null,
        // Spec 2299: and those set aside in Tracking, which are still open.
        requests: running?.requests === undefined ? null : [
          ...running.requests.open.map((request) => ({ code: attentionItemCode(w.path, request.id), setAside: false, ...request })),
          ...(running.requests.tracked ?? []).map((request) => ({ code: attentionItemCode(w.path, request.id), setAside: true, ...request })),
        ],
        ...(running?.stuck === undefined ? {} : { stuck: running.stuck.map((terminal) => ({ code: attentionItemCode(w.path, terminal.id), ...terminal })) }),
        // Issue #2437: its file's problems, which the read between Towers does not carry.
        ...(running?.open == null ? {} : {
          problems: running.open.problems,
          ...(running.open.outsideOpen === undefined ? {} : { outsideOpen: running.open.outsideOpen }),
        }),
      };
    }),
  };
}

/** `afx machine agents [--tower <tower>] [--workspace <name>] [--json]`. Resolves to the exit code. */
export function machineAgents(options: MachineReadOptions = {}): Promise<number> {
  return machineRead('agents', options);
}

/**
 * `afx machine attention [--tower <tower>] [--workspace <name>] [--json]`, also run as `afx machine decisions`
 * (its name before Spec 2209). It reads the `decisions` read, whose name stays. Resolves to the exit code.
 */
export function machineDecisions(options: MachineReadOptions = {}): Promise<number> {
  return machineRead('decisions', options);
}

/** `afx machine quota [--tower <tower>] [--json]` (Issue #2452). Resolves to the exit code. */
export function machineQuota(options: MachineOptions & { tower?: string } = {}): Promise<number> {
  return machineRead('quota', options);
}

/**
 * The object `--json` prints for a read: the read's object, and `remote` when another Tower was read
 * (Spec 2125 section 7). The same object locally and remotely, apart from `remote`. In the agents
 * read, each `needsInput` also gets `words`, which this reader writes from its identifiers (Issue #2191).
 */
export function readJson(response: PeerReadResponse): Record<string, unknown> {
  const object =
    response.read === 'agents'
      ? { ...response.agents, workspaces: response.agents.workspaces.map((w) => ({
          ...w,
          architects: w.architects.map((a) => ({ ...a, agentState: withWords(a.agentState) })),
          builders: w.builders.map((b) => ({ ...b, agentState: withWords(b.agentState) })),
        })) }
      : (response as unknown as Record<PeerReadName, Record<string, unknown>>)[response.read];
  return response.remote === undefined ? { ...object } : { ...object, remote: response.remote };
}

/** A served state with its `needsInput` worded by this reader (Issue #2191); unchanged without one. */
function withWords(agentState: PeerAgentState | null) {
  if (agentState?.needsInput === undefined) return agentState;
  return { ...agentState, needsInput: { ...agentState.needsInput, words: describePeerNeedsInput(agentState.needsInput) } };
}

/** What a read's `unlisted` counts, for the line that says so. */
const UNLISTED_WORDS: Readonly<Record<PeerReadName, string>> = {
  machine: 'workspaces or volumes',
  agents: 'workspaces',
  decisions: 'workspaces',
  quota: 'harnesses, accounts, groups or windows',
};

/** A read's lines for a person: the line naming the Tower read, the read itself, and what it left out. */
export function readLines(response: PeerReadResponse): string[] {
  const lines: string[] = [];
  if (response.remote !== undefined) lines.push(remoteLine(response.remote, response.pageTimes), '');
  switch (response.read) {
    case 'machine':
      lines.push(...renderMachineStatus(response.machine));
      break;
    case 'agents':
      lines.push(...renderMachineAgents(response.agents));
      break;
    case 'decisions':
      lines.push(...renderMachineDecisions(response.decisions));
      break;
    case 'quota':
      lines.push(...renderMachineQuota(response.quota));
      break;
  }
  const unlisted = unlistedLine(response.unlisted, UNLISTED_WORDS[response.read]);
  if (unlisted !== null) lines.push('', unlisted);
  return lines;
}

/**
 * One read, printed. A refusal throws with its words (and the other Tower's own, when it gave any);
 * an incomplete read prints what it has, says why it stopped on stderr, and resolves to 1.
 */
async function machineRead(read: PeerReadName, options: MachineReadOptions): Promise<number> {
  const result = await getTowerClient(options.port).getPeerRead({
    read,
    ...(options.tower === undefined ? {} : { tower: options.tower }),
    ...(options.workspace === undefined ? {} : { workspace: options.workspace }),
  });
  if (!result.ok) {
    if (result.unknownRoute) {
      throw new Error('this Tower is older: its Codev has no /api/peer/read. Update it, then restart Tower');
    }
    if (result.status === 0) throw new Error(`Tower did not answer (${result.error}); is it running? Start it with \`afx tower start\``);
    const said = result.detail === undefined ? '' : `\n${options.tower ?? 'That Tower'} said: ${result.detail}`;
    throw new Error(`${result.error}${said}`);
  }
  const response = result.result;
  if (response.read === 'decisions' && options.tower === undefined) {
    response.decisions = await withRequestsAndCodes(response.decisions, options.port);
  }
  if (options.json) console.log(JSON.stringify(readJson(response), null, 2));
  else for (const line of readLines(response)) console.log(line);
  if (response.remote !== undefined && !response.remote.complete) {
    const pages = response.remote.pages;
    const why = response.incomplete?.message ?? 'the read stopped before its last page.';
    console.error(`The read is incomplete: only ${pages} ${pages === 1 ? 'page' : 'pages'} arrived. ${why}`);
    return 1;
  }
  return 0;
}
