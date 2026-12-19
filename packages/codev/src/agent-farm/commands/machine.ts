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

import {
  REMOTE_REFUSED_ERROR,
  type AllTowersReadCode,
  type AllTowersReadJson,
  type AllTowersReadOutcome,
  type PeerAgentState,
  type PeerDecisionsRead,
  type PeerListProblem,
  type PeerReadName,
  type PeerReadResponse,
  type PeerTowersResponse,
} from '@cluesmith/codev-types';
import type { PeerRouteFailure, PeerRouteResult } from '@cluesmith/codev-sdk/tower-client';
import { describePeerNeedsInput } from '@cluesmith/codev-sdk/builder-helpers';
import { getTowerClient } from '../lib/tower-client.js';
import { attentionItemCode } from '../utils/attention-item-code.js';
import { towerFailureError } from '../utils/older-tower.js';
import {
  remoteLine,
  renderAllTowersRead,
  renderMachineAgents,
  renderMachineDecisions,
  renderMachineQuota,
  renderMachineStatus,
  unlistedLine,
  type AllTowersRenderEntry,
  type AttentionRead,
} from './machine-render.js';

export { renderAllTowersRead, renderMachineStatus } from './machine-render.js';

export interface MachineOptions {
  json?: boolean;
  /** Tower's port; absent, `CODEV_TOWER_PORT`, else 4100 (Spec 2041). */
  port?: number;
}

/** The options of a read (Spec 2125 section 7; `--all-towers`, Issue #2451). */
export interface MachineReadOptions extends MachineOptions {
  /** Another of my Towers, by name, as `afx peer show` takes it. */
  tower?: string;
  /** Read this Tower locally and every other Tower on the account, with an outcome for each. */
  allTowers?: boolean;
  /** The workspace the read is narrowed to, by its name on the Tower read. */
  workspace?: string;
}

/** At most this many Towers are read concurrently under `--all-towers`. */
export const ALL_TOWERS_CONCURRENCY = 4;

function assertNotBothTowerAndAllTowers(options: MachineReadOptions): void {
  if (options.allTowers && options.tower !== undefined) {
    throw new Error('Cannot combine --all-towers with --tower.');
  }
}

/** `afx machine [--tower <tower> | --all-towers] [--workspace <name>] [--json]`. Resolves to the exit code; throws when Tower cannot be asked or refuses. */
export async function machineStatus(options: MachineReadOptions = {}): Promise<number> {
  assertNotBothTowerAndAllTowers(options);
  if (options.allTowers) return machineReadAllTowers('machine', options);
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

/** `afx machine quota [--tower <tower> | --all-towers] [--json]` (Issue #2452, Issue #2451). Resolves to the exit code. */
export function machineQuota(options: MachineOptions & { tower?: string; allTowers?: boolean } = {}): Promise<number> {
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
  assertNotBothTowerAndAllTowers(options);
  if (options.allTowers) return machineReadAllTowers(read, options);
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

// ---------------------------------------------------------------------------
// afx machine [agents|attention] --all-towers (Issue #2451)
// ---------------------------------------------------------------------------

/** Why `GET /api/peer/towers` could not give a listing at all, in words for a person. */
function listingFailureMessage(answer: PeerTowersResponse, problem: PeerListProblem | null, retryAfterSec: number | null): string {
  switch (problem) {
    case 'not-connected':
      return 'This Tower is not connected to Codev Cloud. Connect it with: afx tower connect';
    case 'not-registered':
      return "This Tower's registration was removed from Codev Cloud. Register it again with: afx tower connect --reauth";
    case 'no-relay':
      return answer.relay.why === 'insecure'
        ? 'This Codev Cloud has no relay here: its server URL is plain http: on a host that is not this machine. Connect over https: with: afx tower connect --service <https://…>'
        : 'This Codev Cloud has no relay: remote reads are unavailable.';
    case 'unauthenticated':
      return "Codev Cloud refused this Tower's key, and this Tower has not listed its peers yet. Run: afx tower connect --reauth";
    case 'cloud-unreachable':
      return 'Codev Cloud is unreachable, and this Tower has not listed its peers yet.';
    case 'rate-limited':
      return `Codev Cloud is limiting this Tower's calls, and this Tower has not listed its peers yet.${retryAfterSec === null ? '' : ` Try again in ${retryAfterSec} s.`}`;
    case 'bad-listing':
      return "Codev Cloud's peer list was not in the expected form (see the Tower log), and this Tower has not listed its peers yet.";
    case 'registration-changed':
      return "This Tower's Codev Cloud registration changed while its peer list was fetched. Try again.";
    case 'recent':
    case null:
      return 'This Tower has not listed its peers from Codev Cloud yet.';
  }
}

/** Require a usable peer listing from `GET /api/peer/towers`, or throw with words explaining why it failed. */
function requireTowerListing(listed: PeerRouteResult<PeerTowersResponse>): PeerTowersResponse {
  if (!listed.ok) {
    if (listed.unknownRoute) {
      throw new Error('this Tower is older: its Codev has no /api/peer/towers. Update it, then restart Tower');
    }
    if (listed.notRunning || listed.status === 0) {
      throw new Error(`Tower did not answer (${listed.error}); is it running? Start it with \`afx tower start\``);
    }
    throw new Error(listed.error);
  }
  const answer = listed.result;
  const { problem, refreshedAt, retryAfterSec } = answer.listing;
  if (problem === 'not-connected' || problem === 'not-registered' || refreshedAt === null) {
    throw new Error(listingFailureMessage(answer, problem, retryAfterSec));
  }
  return answer;
}

/**
 * Wire refusal reasons that represent transport, cloud, validation, or execution failures rather
 * than policy/access/limit refusals (`busy` means the peer failed to build the read within its 4 s
 * deadline, whereas `rate-limited` is an explicit query-limit refusal).
 */
const FAILED_REFUSAL_REASONS: ReadonlySet<string> = new Set([
  'no-answer',
  'cloud-unreachable',
  'cloud-error',
  'tower-error',
  'invalid-answer',
  'not-verified',
  'registration-changed',
  'busy',
]);

function stripRefusedPrefix(text: string): string {
  return text.replace(/^Refused by [^:]+:\s*/, '');
}

function stripTrailingCode(message: string, code: string): string {
  const suffix = ` (${code})`;
  return message.endsWith(suffix) ? message.slice(0, -suffix.length) : message;
}

/** Split a Tower refusal message into its reason and any remedy command or action it names. */
function splitRemedy(message: string): { reason: string; remedy: string | null } {
  const trimmed = message.trim();
  const onTower = /^(.*?)\.\s+(On [^:]+:\s+.+?)\.?$/.exec(trimmed);
  if (onTower) return { reason: stripRefusedPrefix(onTower[1]), remedy: onTower[2] };

  const commandWith = /^(.*?)\.\s+(?:A human (?:turns it on|registers it again) with|Connect (?:it|over https:) with|Ask for one workspace|Ask again):\s+(.+?)\.?$/.exec(trimmed);
  if (commandWith) return { reason: stripRefusedPrefix(commandWith[1]), remedy: commandWith[2] };

  const actionSentence = /^(.*?)\.\s+((?:Upgrade Codev|Check the time|Ask again|Try again)[^.]*?)\.?$/.exec(trimmed);
  if (actionSentence) return { reason: stripRefusedPrefix(actionSentence[1]), remedy: actionSentence[2] };

  const semicolonTry = /^(.*?);\s+((?:try|ask) again [^.]*?)\.?$/i.exec(trimmed);
  if (semicolonTry) {
    const remedy = semicolonTry[2].charAt(0).toUpperCase() + semicolonTry[2].slice(1);
    return { reason: stripRefusedPrefix(semicolonTry[1]), remedy };
  }

  return { reason: stripRefusedPrefix(trimmed).replace(/\.$/, ''), remedy: null };
}

interface TowerReadOutcomeEntry extends AllTowersRenderEntry {
  code: AllTowersReadCode | null;
  read: Record<string, unknown> | null;
}

function notReadEntry(
  tower: string,
  self: boolean,
  outcome: Exclude<AllTowersReadOutcome, 'read'>,
  code: AllTowersReadCode | null,
  reason: string,
  remedy: string | null,
): TowerReadOutcomeEntry {
  return { tower, self, outcome, code, reason, remedy, read: null, lines: [] };
}

/** Classify a failed `getPeerRead` call into `not-connected`, `refused`, or `failed` with code, reason, and remedy. */
function classifyReadFailure(tower: string, self: boolean, failure: PeerRouteFailure): TowerReadOutcomeEntry {
  if (failure.unknownRoute) {
    return notReadEntry(tower, self, 'failed', 'older-tower', 'this Tower is older: its Codev has no /api/peer/read', 'Update Codev, then restart Tower');
  }
  if (failure.notRunning || failure.status === 0) {
    return notReadEntry(tower, self, 'failed', 'tower-down', `Tower did not answer (${failure.error})`, 'afx tower start');
  }
  if (failure.errorCode === 'NO_SUCH_AGENT') {
    return notReadEntry(tower, self, 'refused', 'no-such-agent', stripTrailingCode(failure.error, 'NO_SUCH_AGENT').replace(/\.$/, ''), null);
  }
  if (failure.refusal !== undefined) {
    const { refusedBy, reason: code, retryAfterSec } = failure.refusal;
    const detail = failure.detail ?? failure.refusal.detail;
    if (code === 'tower-offline') {
      return notReadEntry(tower, self, 'not-connected', 'tower-offline', 'offline: no connection to Codev Cloud', null);
    }
    if (code === 'not-connected') {
      return notReadEntry(tower, self, 'not-connected', 'not-connected', 'this Tower is not connected to Codev Cloud', 'afx tower connect');
    }
    if (FAILED_REFUSAL_REASONS.has(code)) {
      const { reason: parsed, remedy: parsedRemedy } = splitRemedy(failure.error);
      let reason = parsed;
      let remedy = parsedRemedy;
      switch (code) {
        case 'no-answer':
          reason = `${tower} did not answer in time`;
          remedy = 'Ask again';
          break;
        case 'cloud-unreachable':
          reason = 'Codev Cloud is unreachable';
          remedy = 'Ask again later';
          break;
        case 'cloud-error':
          reason = 'Codev Cloud could not relay the query (cloud-error)';
          remedy = 'Ask again later';
          break;
        case 'tower-error':
          reason = `${tower}'s answer did not arrive in the expected form`;
          remedy = 'Ask again';
          break;
        case 'not-verified':
          reason = `${tower} could not verify the query`;
          remedy = 'Ask again';
          break;
        case 'busy':
          reason = `${tower} is too busy to answer this read now (busy)`;
          remedy = retryAfterSec !== null ? `Ask again in ${retryAfterSec} seconds` : 'Ask again shortly';
          break;
      }
      return notReadEntry(tower, self, 'failed', code, reason, remedy);
    }
    const { reason: baseReason, remedy: parsedRemedy } = splitRemedy(failure.error);
    let remedy = parsedRemedy;
    if (remedy === null) {
      if (code === 'remote-off') remedy = refusedBy === 'peer' ? `On ${tower}: afx peer on` : 'afx peer on';
      else if (code === 'not-registered') remedy = 'afx tower connect --reauth';
      else if (code === 'rate-limited') remedy = retryAfterSec !== null ? `Try again in ${retryAfterSec} s` : 'Try again later';
      else if (code === 'unsupported-version' && refusedBy === 'peer') remedy = `Upgrade Codev on ${tower}`;
      else if (code === 'clock-skew') remedy = 'Check the time on both machines';
    }
    const reason = detail ? `${baseReason} (${tower} said: ${detail})` : baseReason;
    return notReadEntry(tower, self, 'refused', code, reason, remedy);
  }
  if (failure.errorCode === REMOTE_REFUSED_ERROR) {
    const { reason: baseReason, remedy } = splitRemedy(failure.error);
    const reason = failure.detail ? `${baseReason} (${tower} said: ${failure.detail})` : baseReason;
    return notReadEntry(tower, self, 'refused', null, reason, remedy);
  }
  return notReadEntry(tower, self, 'failed', null, failure.error, null);
}

/** Run `fn` over `items` with at most `limit` calls in flight at once, preserving item order. */
async function mapWithConcurrency<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

type AllTowersTarget = { kind: 'self'; tower: string } | { kind: 'peer'; tower: string; online: boolean };

/**
 * `afx machine [agents|attention|quota] --all-towers [--workspace <name>] [--json]` (Issue #2451):
 * reads the account's Towers from `GET /api/peer/towers`, reads this Tower locally and each other
 * online Tower through Codev Cloud a few at a time, and reports an outcome for every Tower.
 * Exits 0 whenever the listing could be read; throws (exit 1) only when the listing itself could not.
 */
async function machineReadAllTowers(read: PeerReadName, options: MachineReadOptions): Promise<number> {
  const client = getTowerClient(options.port);
  const answer = requireTowerListing(await client.getPeerTowers());
  const ownName = answer.towerName ?? 'this Tower';
  const others = [...answer.towers].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const listingCurrent = answer.listing.fresh || answer.listing.problem === 'recent' || answer.listing.problem === null;

  const targets: AllTowersTarget[] = [
    { kind: 'self', tower: ownName },
    ...others.map((t): AllTowersTarget => ({ kind: 'peer', tower: t.name, online: t.online })),
  ];

  const readOne = async (target: AllTowersTarget): Promise<TowerReadOutcomeEntry> => {
    try {
      if (target.kind === 'self') {
        if (read === 'machine' && options.workspace === undefined) {
          const local = await client.getMachineStatus();
          if (!local.ok) {
            const localCode: AllTowersReadCode | null = local.unknownRoute ? 'older-tower' : local.unanswered ? 'tower-down' : null;
            return notReadEntry(
              target.tower,
              true,
              'failed',
              localCode,
              towerFailureError(local, 'has no /api/machine (4.0.0 named it /api/site)').message,
              null,
            );
          }
          return {
            tower: target.tower,
            self: true,
            outcome: 'read',
            code: null,
            reason: null,
            remedy: null,
            read: local.machine as unknown as Record<string, unknown>,
            lines: renderMachineStatus(local.machine),
          };
        }
        const local = await client.getPeerRead({
          read,
          ...(options.workspace === undefined ? {} : { workspace: options.workspace }),
        });
        if (!local.ok) return classifyReadFailure(target.tower, true, local);
        const response = local.result;
        if (response.read === 'decisions') {
          response.decisions = await withRequestsAndCodes(response.decisions, options.port);
        }
        return {
          tower: target.tower,
          self: true,
          outcome: 'read',
          code: null,
          reason: null,
          remedy: null,
          read: readJson(response),
          lines: readLines(response),
        };
      }

      if (!target.online && listingCurrent) {
        return notReadEntry(target.tower, false, 'not-connected', 'tower-offline', 'offline: no connection to Codev Cloud', null);
      }

      const remote = await client.getPeerRead({
        read,
        tower: target.tower,
        ...(options.workspace === undefined ? {} : { workspace: options.workspace }),
      });
      if (!remote.ok) return classifyReadFailure(target.tower, false, remote);
      const response = remote.result;
      if (response.remote !== undefined && !response.remote.complete) {
        const pages = response.remote.pages;
        const why = response.incomplete?.message ?? 'the read stopped before its last page';
        const { reason, remedy } = splitRemedy(why);
        return notReadEntry(
          target.tower,
          false,
          'failed',
          'incomplete',
          `incomplete (${pages} ${pages === 1 ? 'page' : 'pages'} arrived): ${reason}`,
          remedy,
        );
      }
      return {
        tower: target.tower,
        self: false,
        outcome: 'read',
        code: null,
        reason: null,
        remedy: null,
        read: readJson(response),
        lines: readLines(response),
      };
    } catch (err) {
      return notReadEntry(
        target.tower,
        target.kind === 'self',
        'failed',
        null,
        err instanceof Error ? err.message : String(err),
        null,
      );
    }
  };

  const results = await mapWithConcurrency(targets, ALL_TOWERS_CONCURRENCY, readOne);
  const generatedAt = new Date().toISOString();

  if (options.json) {
    const payload: AllTowersReadJson = {
      generatedAt,
      towers: results.map(({ tower, self, outcome, code, reason, remedy, read: data }) => ({
        tower,
        self,
        outcome,
        code,
        reason,
        remedy,
        read: data,
      })),
    };
    console.log(JSON.stringify(payload, null, 2));
  } else {
    for (const line of renderAllTowersRead(results)) console.log(line);
  }
  return 0;
}
