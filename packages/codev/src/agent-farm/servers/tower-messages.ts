/**
 * Message routing, address resolution, and WebSocket message bus for Tower server.
 * Spec 0110: Messaging Infrastructure — Phases 2 & 3
 *
 * Resolves addresses (`[<workspace>:]architect[:<name>]`, `[<workspace>:]<id>`; Spec 1940)
 * to terminal IDs by querying the workspace terminal registry maintained by
 * tower-terminals.ts.
 * Manages WebSocket subscribers and broadcasts structured message frames.
 */

import path from 'node:path';
import type { WebSocket } from 'ws';
import type { AgentAddress, WorkspaceAgentAddress } from '@cluesmith/codev-types';
import {
  parseAddress,
  isRemoteAddress,
  stripLeadingZeros,
  localAddressOnlyMessage,
  addressSpoofingErrorMessage,
  crossWorkspaceBuilderErrorMessage,
} from '../utils/agent-names.js';
import { getTerminalManager, getWorkspaceTerminals } from './tower-terminals.js';
import type { WorkspaceTerminals } from './tower-types.js';
import {
  lookupBuilderSpawningArchitect,
  getBuilders,
  getArchitects,
  getArchitectByName,
  getRegisteredWorkspaces,
} from '../state.js';
import { DEFAULT_ARCHITECT_NAME } from '../utils/architect-name.js';
import { workspaceKey } from '../utils/workspace-path.js';
import {
  findRegisteredWorkspace,
  findWorkspaceByAddressName,
  isSameWorkspace,
  printableAddressName,
  runningWorkspaces,
} from '../utils/workspace-address.js';
import { MACHINE_MANAGER_ADDRESS, isAddressComponent, tryFormatAddress } from '@cluesmith/codev-sdk/address';
import type { CrossWorkspaceOrigin, ReplyRoute } from '../utils/message-format.js';
import type { PeerWireAddress, PeerWireRecipient, PeerWireSender, PeerWireSenderAddress } from '@cluesmith/codev-types';
import type { MailScope } from '../db/mailbox.js';
import { machineManagerHoldNote, machineManagerPresence } from './machine-manager-presence.js';
import { MACHINE_MANAGER_RECIPIENT, type GrantWorld } from '../peer/grants.js';
import type { RecipientLookup } from '../peer/receiver.js';
import type { PeerSender } from '../peer/sender.js';

// ============================================================================
// Spec 755 error messages — exported as constants so producer and asserter
// share a single source of truth. Tests assert these texts verbatim; changing
// the wording without updating both sides will break the build.
// ============================================================================

export function legacyBuilderErrorMessage(builderId: string, registered: string[]): string {
  const names = registered.length ? registered.join(', ') : '<none>';
  return `legacy builder ${builderId} has no spawning-architect identity and no 'main' architect is registered (registered: ${names})`;
}

export function architectGoneErrorMessage(
  builderId: string,
  missingArchitect: string,
  registered: string[],
): string {
  const names = registered.length ? registered.join(', ') : '<none>';
  return `builder ${builderId} was spawned by architect ${missingArchitect}, which is no longer registered, and no 'main' architect is registered (registered: ${names})`;
}

// The builder rule's two refusals live beside the address helpers, so the cross-Tower
// sender (`peer/sender.ts`) words its refusal the same way without importing this module.
export { addressSpoofingErrorMessage, crossWorkspaceBuilderErrorMessage };

/**
 * Heuristic: does `sender` look like a builder identity (canonical
 * `builder-<protocol>-<id>` or the bare worktree form `<protocol>-<id>[-slug]`)
 * rather than an architect? Used only for the issue #1094 defense-in-depth
 * warning. Any `architect`/`arch`-prefixed name (e.g. the numbered architect
 * names `architect-3`) is excluded; the call site additionally suppresses the
 * warning for any currently-registered architect name.
 */
export function looksLikeBuilderId(sender: string): boolean {
  const s = sender.toLowerCase();
  if (s === 'arch' || s.startsWith('architect')) return false;
  return /^builder-[a-z0-9]+-/.test(s) || /-\d+(?:-[a-z0-9-]+)?$/.test(s);
}

// ============================================================================
// Message Frame
// ============================================================================

/**
 * Structured message frame broadcast to WebSocket subscribers.
 */
export interface MessageFrame {
  type: 'message';
  timestamp: string;
  from: { project: string; agent: string };
  /** `project` is absent for machine-scope mail, to the Machine Manager (Spec 2041). */
  to: { project?: string; agent: string };
  content: string;
  metadata: { raw?: boolean; source?: string; escape?: boolean };
}

// ============================================================================
// Subscriber Management
// ============================================================================

interface MessageSubscriber {
  ws: WebSocket;
  projectFilter?: string;
}

/** Active WebSocket subscribers for the message bus. */
const messageSubscribers = new Set<MessageSubscriber>();

/**
 * Add a WebSocket subscriber to the message bus.
 * @param ws - The WebSocket connection
 * @param projectFilter - Optional project name to filter messages by
 */
export function addSubscriber(ws: WebSocket, projectFilter?: string): void {
  messageSubscribers.add({ ws, projectFilter });
}

/**
 * Remove a WebSocket subscriber from the message bus.
 * @param ws - The WebSocket connection to remove
 */
export function removeSubscriber(ws: WebSocket): void {
  for (const sub of messageSubscribers) {
    if (sub.ws === ws) {
      messageSubscribers.delete(sub);
      return;
    }
  }
}

/**
 * Get the count of active subscribers (for testing/monitoring).
 */
export function getSubscriberCount(): number {
  return messageSubscribers.size;
}

/**
 * Result of resolving a target address to a terminal.
 */
export interface ResolveResult {
  terminalId: string;
  workspacePath: string;
  agent: string;
}

/**
 * The Machine Manager, resolved to its live terminal (Spec 2041): machine scope, so no
 * workspace, and its agent is always `manager`.
 */
export interface MachineManagerResolveResult {
  terminalId: string;
  workspacePath: null;
  agent: typeof MACHINE_MANAGER_ADDRESS;
}

/**
 * Error from address resolution. `NOT_FOUND`, `AMBIGUOUS` and `NO_CONTEXT` are as they
 * were. Spec 1940 adds three: the text is not an address (`MALFORMED_ADDRESS`), this
 * sender may not name that recipient (`REFUSED`), and the address names a Tower, which
 * these resolvers never reach (`LOCAL_ADDRESS_ONLY`; only `/api/send` hands such an
 * address to the sender, Spec 1967).
 */
export interface ResolveError {
  code: 'NOT_FOUND' | 'AMBIGUOUS' | 'NO_CONTEXT' | 'MALFORMED_ADDRESS' | 'REFUSED' | 'LOCAL_ADDRESS_ONLY';
  message: string;
}

/** What the resolvers say of an address that names a Tower: they find agents on this Tower. */
export const LOCAL_ADDRESS_ONLY_MESSAGE = localAddressOnlyMessage('Finding an agent on this Tower');

/**
 * What the resolvers say of the Machine Manager (`manager`, Spec 2041) on a Tower that runs none:
 * its module never started, so nothing answers to the address here.
 */
export const MACHINE_MANAGER_NOT_REACHABLE_MESSAGE =
  `The Machine Manager (\`${MACHINE_MANAGER_ADDRESS}\`) cannot be reached: this Tower runs no Machine Manager.`;

/** What a send to a Machine Manager that is turned off is told: refused, never held. */
export function machineManagerOffMessage(reason: string | null): string {
  return (
    `The Machine Manager (\`${MACHINE_MANAGER_ADDRESS}\`) is off on this Tower${reason ? ` (${reason})` : ''}, so nothing ` +
    'was sent. Start it for this Tower session with `afx manager start`.'
  );
}

/**
 * What the Machine Manager is told when an address it writes names no workspace (Spec 2041, R3):
 * it belongs to none, so there is no workspace to read the address in, and none is guessed.
 */
export const MACHINE_MANAGER_NAME_THE_WORKSPACE =
  'The Machine Manager belongs to no workspace, so an address it writes must name the workspace: ' +
  '<workspace>:architect, <workspace>:architect:<name> or <workspace>:<id>. `afx workspace list` shows them.';

/**
 * Is this sender the Machine Manager (Spec 2041)? It sends as `manager` and gives no workspace.
 * A legacy agent whose id is `manager` sends with its workspace, and stays what it is.
 */
export function isMachineManagerSender(sender: SenderContext): boolean {
  return sender.id === MACHINE_MANAGER_ADDRESS && sender.workspace === undefined;
}

/** The Machine Manager's live terminal, as {@link resolveTarget} answers `manager`. */
function resolveMachineManager(): MachineManagerResolveResult | ResolveError {
  const presence = machineManagerPresence();
  if (presence === null) return { code: 'NOT_FOUND', message: MACHINE_MANAGER_NOT_REACHABLE_MESSAGE };
  const terminalId = presence.terminalId();
  if (terminalId === null) {
    // Off: refused here with why and the remedy, as the registry refuses it, so the immediate
    // and the delayed send say the same. Otherwise the registry answers, and the mail is held
    // `no-live-pty` for it.
    const state = presence.state();
    if (state.state === 'off') return { code: 'NOT_FOUND', message: machineManagerOffMessage(state.reason) };
    return { code: 'NOT_FOUND', message: `The Machine Manager (\`${MACHINE_MANAGER_ADDRESS}\`) has no live terminal.` };
  }
  return { terminalId, workspacePath: null, agent: MACHINE_MANAGER_ADDRESS };
}

/**
 * The Machine Manager on record, as {@link resolveAgentInRegistry} answers `manager`: there is
 * always one, between sessions or not, unless it is off, when mail to it is refused rather
 * than held where nothing will deliver it.
 */
function registeredMachineManager(): MachineManagerRegistryResult | ResolveError {
  const presence = machineManagerPresence();
  if (presence === null) return { code: 'NOT_FOUND', message: MACHINE_MANAGER_NOT_REACHABLE_MESSAGE };
  const state = presence.state();
  if (state.state === 'off') return { code: 'NOT_FOUND', message: machineManagerOffMessage(state.reason) };
  return { workspacePath: null, agent: MACHINE_MANAGER_ADDRESS, kind: 'machine-manager' };
}

/**
 * Why `<workspace>:manager` reaches nobody (Spec 2041): it reads as the id `manager` in that
 * workspace, and no builder or shell may have it. Said when nothing there answers to it.
 */
export const MACHINE_MANAGER_IN_NO_WORKSPACE =
  `the Machine Manager belongs to no workspace; address it as \`${MACHINE_MANAGER_ADDRESS}\``;

/** The not-found message for an id in a workspace, naming the Machine Manager when the id is its word. */
function idNotFoundMessage(agent: string, what: string): string {
  return agent === MACHINE_MANAGER_ADDRESS ? `${what}: ${MACHINE_MANAGER_IN_NO_WORKSPACE}.` : `${what}.`;
}

/**
 * Who is asking (Spec 1940). `id` is the sender's local id, as `/api/send`'s `from`
 * carries it. `workspace` is the sender's workspace: the one an address that names no
 * workspace is read in, and the one the sender is looked up in to learn whether it is a
 * builder.
 */
export interface SenderContext {
  id?: string;
  workspace?: string;
}

/**
 * Read address text with the one shared parser. Callers parse once and hand the
 * structured address to {@link resolveTarget} and {@link resolveAgentInRegistry}.
 */
export function parseTarget(target: string): AgentAddress | ResolveError {
  const parsed = parseAddress(target);
  if (parsed.ok) return parsed.address;
  return {
    code: 'MALFORMED_ADDRESS',
    message: `Malformed address: ${parsed.error.message}. Expected ${parsed.error.expected}.`,
  };
}

/**
 * Spec 1658 (M6): the caller's workspace arrives as the sender spelled it (VS Code `c:\`,
 * Git Bash `C:\`); canonicalize it once so the registry, the architect/builder rows and
 * the mailbox all see one key. POSIX: as given.
 */
function canonicalSender(sender: SenderContext): SenderContext {
  return sender.workspace ? { ...sender, workspace: workspaceKey(sender.workspace) } : sender;
}

/**
 * The workspaces running on this Tower now ({@link runningWorkspaces}), in the spelling the
 * terminal map keys them by. Tower's terminals are those on the map whose session is open:
 * it exists and has not exited. The map keeps an exited builder's or shell's id until the
 * workspace's next rebuild, so being on the map is not enough. A session whose process
 * connection is down still counts while it reconnects: whether it takes input now is a fact
 * about the agent, and the send route holds its mail `no-live-pty`.
 */
export function runningWorkspacePaths(): string[] {
  const manager = getTerminalManager();
  const isOpen = (terminalId: string) => manager.getSession(terminalId)?.status === 'running';
  const withAnOpenTerminal: string[] = [];
  for (const [workspacePath, entry] of getWorkspaceTerminals()) {
    if ([entry.architects, entry.builders, entry.shells].some((terminals) => [...terminals.values()].some(isOpen))) {
      withAnOpenTerminal.push(workspacePath);
    }
  }
  return runningWorkspaces(withAnOpenTerminal);
}

/** The workspace an address points into, and whether it is the sender's own. */
interface TargetWorkspace {
  workspacePath: string;
  /** What the sender wrote before the agent; absent when the address named no workspace. */
  writtenName?: string;
  /** Is this the sender's own workspace? Affinity and the Spec 755 wording depend on it. */
  isSendersOwn: boolean;
}

/**
 * The one workspace lookup, shared by the live and the registry resolver so they cannot
 * disagree about where an address points. An address that names a Tower is refused here:
 * these resolvers find agents on this Tower. `/api/send` gives such an address to the
 * sender instead, which hands one naming this Tower back as a local address (Spec 1967).
 */
function locateWorkspace(address: AgentAddress, sender: SenderContext): TargetWorkspace | ResolveError {
  if (isRemoteAddress(address)) {
    return { code: 'LOCAL_ADDRESS_ONLY', message: LOCAL_ADDRESS_ONLY_MESSAGE };
  }
  const sendersWorkspace = sender.workspace;

  if (address.workspace !== undefined) {
    // The only place the name table is read: an address that names no workspace costs
    // no query here.
    const found = findWorkspaceByAddressName(address.workspace, getRegisteredWorkspaces(), runningWorkspacePaths());
    if (!found.ok) return { code: found.code, message: found.message };
    return {
      workspacePath: found.workspacePath,
      writtenName: address.workspace,
      isSendersOwn: sendersWorkspace !== undefined && isSameWorkspace(found.workspacePath, sendersWorkspace),
    };
  }
  if (!sendersWorkspace) {
    if (isMachineManagerSender(sender)) return { code: 'NO_CONTEXT', message: MACHINE_MANAGER_NAME_THE_WORKSPACE };
    return {
      code: 'NO_CONTEXT',
      message:
        address.kind === 'architect' && address.name !== undefined
          ? 'Cannot resolve architect:<name> address without workspace context.'
          : 'Cannot resolve agent without project context.',
    };
  }
  return { workspacePath: sendersWorkspace, isSendersOwn: true };
}

/**
 * Is the sender a builder, and if so which architect spawned it? Asked of the SENDER's
 * workspace, wherever the message is going. Three-valued, as
 * {@link lookupBuilderSpawningArchitect} is: a name, `null` for a legacy builder, and
 * `undefined` for a sender that is not a builder. A sender that gave no workspace is
 * matched by its id alone, so leaving the workspace out does not make a builder anything
 * else.
 */
function sendersSpawningArchitect(sender: SenderContext): string | null | undefined {
  // The Machine Manager is nobody's builder, whatever a legacy builder row named `manager` says.
  if (!sender.id || isMachineManagerSender(sender)) return undefined;
  return lookupBuilderSpawningArchitect(sender.id, sender.workspace);
}

/**
 * The workspace as an error names it: what the sender wrote, else its directory name. A
 * workspace with a name of its own is not known to the sender by its directory.
 */
function workspaceLabel(target: TargetWorkspace): string {
  return target.writtenName ?? path.basename(target.workspacePath);
}

/** How the sender writes the front door of the workspace an address pointed into. */
function frontDoorAddress(target: TargetWorkspace): string {
  return target.writtenName === undefined ? 'architect' : `${target.writtenName}:architect`;
}

/**
 * The builder rule (Spec 755, extended by Spec 1940), shared by both resolvers: a builder
 * may name an architect only if it is its own spawning architect, however the address is
 * written. Returns the refusal, or null when this sender may name `name` in `target`.
 *
 * In its own workspace a builder naming another architect gets Spec 755's refusal,
 * unchanged, with or without the workspace written in front. An architect in any other
 * workspace is never the one that spawned it, whatever it is called, so that is refused
 * with the way in: the workspace's front door.
 */
function refusalToNameArchitect(name: string, target: TargetWorkspace, sender: SenderContext): ResolveError | null {
  const spawningArchitect = sendersSpawningArchitect(sender);
  if (spawningArchitect === undefined || !sender.id) return null; // not a builder
  if (target.isSendersOwn) {
    if (spawningArchitect === name) return null;
    return { code: 'NOT_FOUND', message: addressSpoofingErrorMessage(sender.id) };
  }
  return { code: 'REFUSED', message: crossWorkspaceBuilderErrorMessage(sender.id, frontDoorAddress(target)) };
}

/**
 * The permission half of resolution on its own (Spec 1940): may `from` send to `address`,
 * which names an agent in the workspace at `workspacePath`? Returns the refusal, or null.
 *
 * It is {@link refusalToNameArchitect}, the rule both resolvers apply, and nothing else: it
 * does not ask whether the agent exists or has a terminal. The reply footer asks it with
 * the RECIPIENT as the sender, so a frame never prints a command the resolver would then
 * refuse, and the two cannot drift apart.
 */
export function refusalToAddress(
  address: AgentAddress,
  workspacePath: string,
  from: SenderContext,
): ResolveError | null {
  if (address.kind !== 'architect' || address.name === undefined) return null;
  const sender = canonicalSender(from);
  const target: TargetWorkspace = {
    workspacePath,
    writtenName: address.workspace,
    isSendersOwn: sender.workspace !== undefined && isSameWorkspace(workspacePath, sender.workspace),
  };
  return refusalToNameArchitect(address.name, target, sender);
}

/** What a failed lookup of a named architect tells the sender about the workspace. */
function architectsHint(architectNames: string[], target: TargetWorkspace): string {
  if (architectNames.length === 0) return 'No architect is registered there.';
  return `Architects there: ${architectNames.join(', ')}. Front door: ${frontDoorAddress(target)}.`;
}

/**
 * Resolve an address to a live terminal.
 *
 * 1. {@link locateWorkspace}: the workspace the address names, by its address name (its
 *    explicit name, else its basename; several matches → AMBIGUOUS), else the sender's
 *    (none → NO_CONTEXT).
 * 2. Within it: a named architect by name, after the builder rule; bare `architect` by
 *    sender affinity or the front door; anything else as a builder id (exact, then tail;
 *    several tail matches → AMBIGUOUS) and then a shell id.
 *
 * Two questions about the sender are kept apart (Spec 1940). *Permission*, whether it is
 * a builder and which architect it may name, is asked of the sender's own workspace for
 * every target. *Affinity*, whether bare `architect` goes to the architect that spawned
 * it, applies only inside the sender's own workspace: from anywhere else bare `architect`
 * is the front door, `main` or else the first registered, whoever sends.
 */
export function resolveTarget(address: WorkspaceAgentAddress, from?: SenderContext): ResolveResult | ResolveError;
export function resolveTarget(
  address: AgentAddress,
  from?: SenderContext,
): ResolveResult | MachineManagerResolveResult | ResolveError;
export function resolveTarget(
  address: AgentAddress,
  from: SenderContext = {},
): ResolveResult | MachineManagerResolveResult | ResolveError {
  // The Machine Manager (Spec 2041): machine scope, found by its own module, from any sender.
  if (address.kind === 'machine-manager') return resolveMachineManager();
  const sender = canonicalSender(from);
  const target = locateWorkspace(address, sender);
  if (isResolveError(target)) return target;
  const { workspacePath } = target;

  const entry = getWorkspaceTerminals().get(workspacePath);
  if (!entry) {
    return {
      code: 'NOT_FOUND',
      message: `Workspace '${workspacePath}' has no registered terminals.`,
    };
  }

  if (address.kind === 'architect') {
    if (address.name !== undefined) {
      const refusal = refusalToNameArchitect(address.name, target, sender);
      if (refusal) return refusal;
      const terminalId = entry.architects.get(address.name);
      if (!terminalId) {
        return {
          code: 'NOT_FOUND',
          message:
            `Architect '${address.name}' not found in workspace '${workspaceLabel(target)}'. ` +
            architectsHint([...entry.architects.keys()], target),
        };
      }
      return { terminalId, workspacePath, agent: address.name };
    }
    return resolveBareArchitect(entry, target, sender);
  }

  return resolveLocalId(address.name, entry, target);
}

/**
 * Bare `architect` against live terminals.
 *
 *   - Fast path: a workspace whose only architect is 'main' returns it directly, with no
 *     database read. This is the common case and it is the same answer either way.
 *   - A builder in this workspace: its spawning architect if registered, otherwise
 *     'main', otherwise the Spec 755 legacy-builder / architect-gone errors.
 *   - Anyone else, and every sender from another workspace: 'main', else the first
 *     registered.
 */
function resolveBareArchitect(
  entry: WorkspaceTerminals,
  target: TargetWorkspace,
  sender: SenderContext,
): ResolveResult | ResolveError {
  const { workspacePath } = target;
  if (entry.architects.size === 0) {
    return {
      code: 'NOT_FOUND',
      message: `No architect terminal found in workspace '${workspaceLabel(target)}'.`,
    };
  }

  // Single-architect fast path: most workspaces have only 'main'. Identical answer to the
  // full resolution path, but skips the database read entirely. Guarantees latency parity
  // for solo-architect users.
  if (entry.architects.size === 1 && entry.architects.has(DEFAULT_ARCHITECT_NAME)) {
    const terminalId = entry.architects.get(DEFAULT_ARCHITECT_NAME)!;
    return { terminalId, workspacePath, agent: 'architect' };
  }

  if (target.isSendersOwn && sender.id) {
    // Builder-context detection via the builder row. Three-valued: "builder with explicit
    // name" / "legacy builder" / "not a builder".
    const spawningArchitect = sendersSpawningArchitect(sender);

    if (spawningArchitect !== undefined) {
      if (spawningArchitect === null) {
        // Legacy builder: row exists, spawnedByArchitect is null. Route to 'main' if
        // present; else fail with the spec's verbatim message.
        const main = entry.architects.get(DEFAULT_ARCHITECT_NAME);
        if (main) return { terminalId: main, workspacePath, agent: 'architect' };
        return {
          code: 'NOT_FOUND',
          message: legacyBuilderErrorMessage(sender.id, [...entry.architects.keys()]),
        };
      }
      // Builder has an explicit spawning architect.
      const own = entry.architects.get(spawningArchitect);
      if (own) return { terminalId: own, workspacePath, agent: 'architect' };
      // Architect-gone fallback: route to 'main' if present; else fail.
      const main = entry.architects.get(DEFAULT_ARCHITECT_NAME);
      if (main) return { terminalId: main, workspacePath, agent: 'architect' };
      return {
        code: 'NOT_FOUND',
        message: architectGoneErrorMessage(sender.id, spawningArchitect, [...entry.architects.keys()]),
      };
    }

    // Issue #1094 defense-in-depth: a sender that LOOKS like a builder id but has no row
    // in its own workspace means affinity routing was silently bypassed, most likely by a
    // non-canonical, unverified builder id (e.g. a bare worktree name). Make it visible
    // instead of quietly delivering to 'main'. A sender in another workspace has no
    // affinity here to bypass, so this is not asked of it.
    if (!entry.architects.has(sender.id) && looksLikeBuilderId(sender.id)) {
      console.warn(
        `[tower] affinity routing bypassed: sender '${sender.id}' looks like a builder id but has ` +
          `no matching row in workspace '${path.basename(workspacePath)}' — routing 'architect' to ` +
          `'main'. The sender may be a non-canonical builder id (issue #1094).`,
      );
    }
  }

  // The front door: 'main' first, then the first registered.
  const terminalId =
    entry.architects.get(DEFAULT_ARCHITECT_NAME) ?? entry.architects.values().next().value!;
  return { terminalId, workspacePath, agent: 'architect' };
}

/** A builder id (exact, then tail with leading zeros stripped) or a shell id, live. */
function resolveLocalId(agent: string, entry: WorkspaceTerminals, target: TargetWorkspace): ResolveResult | ResolveError {
  const { workspacePath } = target;
  // Check builders — exact match (case-insensitive)
  for (const [builderId, terminalId] of entry.builders) {
    if (builderId.toLowerCase() === agent) {
      return { terminalId, workspacePath, agent: builderId };
    }
  }

  // Check builders — tail match with leading-zero stripping
  const strippedAgent = stripLeadingZeros(agent).toLowerCase();
  const tailMatches: Array<{ builderId: string; terminalId: string }> = [];

  for (const [builderId, terminalId] of entry.builders) {
    if (builderId.toLowerCase().endsWith(`-${strippedAgent}`)) {
      tailMatches.push({ builderId, terminalId });
    }
  }

  if (tailMatches.length === 1) {
    return {
      terminalId: tailMatches[0].terminalId,
      workspacePath,
      agent: tailMatches[0].builderId,
    };
  }

  if (tailMatches.length > 1) {
    const candidates = tailMatches.map(m => m.builderId).join(', ');
    return {
      code: 'AMBIGUOUS',
      message: `Agent '${agent}' is ambiguous — matches ${tailMatches.length} builders: ${candidates}. Use the full name.`,
    };
  }

  // Check shells — exact match
  for (const [shellId, terminalId] of entry.shells) {
    if (shellId.toLowerCase() === agent) {
      return { terminalId, workspacePath, agent: shellId };
    }
  }

  return {
    code: 'NOT_FOUND',
    message: idNotFoundMessage(agent, `Agent '${agent}' not found in workspace '${workspaceLabel(target)}'`),
  };
}

/**
 * A target resolved from the durable agent registry (global.db) rather than the
 * live terminal map — a KNOWN agent that currently has no live PTY. There is no
 * `terminalId` by construction (that is the whole point). Spec 1313 uses this to
 * hold mail (`no-live-pty`) for an agent that exists but is offline (e.g. a
 * builder registered in global.db while Tower is mid-restart) instead of 404ing.
 */
export interface RegistryResolveResult {
  workspacePath: string;
  agent: string;
  /** Whether the resolved agent is an architect vs a builder — drives formatting. */
  kind: 'builder' | 'architect';
}

/** The Machine Manager on record (Spec 2041): machine scope, agent `manager`. */
export interface MachineManagerRegistryResult {
  workspacePath: null;
  agent: typeof MACHINE_MANAGER_ADDRESS;
  kind: 'machine-manager';
}

/**
 * Registry fallback for {@link resolveTarget}'s `NOT_FOUND` case (Spec 1313,
 * Phase 4). When no live terminal matches, resolve the address against the
 * persistent global.db registry so a send to a known-but-offline agent is HELD,
 * not dropped. Deliberately narrower than the live resolver:
 *
 * - A builder id — exact then tail match against `getBuilders(ws)`; ambiguous tail
 *   is still AMBIGUOUS (never guess). Shells are not in the registry.
 * - `architect` / `architect:<name>`, with or without a workspace in front —
 *   resolved to a SPECIFIC architect name via the persisted architect rows, under
 *   the same builder rule and the same affinity rule as the live resolver. Without
 *   the named form here, mail to a named architect in another workspace that is
 *   between sessions would be refused when it should be held (Spec 1940).
 * - Any form with a workspace in front — the workspace comes from the same lookup
 *   the live resolver uses ({@link locateWorkspace}), and the agent is held against
 *   ITS registry. Boundary: that lookup finds only a running workspace
 *   ({@link runningWorkspacePaths}), so the target workspace must be running (its
 *   agent's PTY may be dead); a stopped workspace is refused as not running, exactly
 *   as the live resolver refuses it, whatever entry the terminal map holds for it
 *   (Issue #1978). Mail from another Tower is the exception, made in
 *   {@link resolveRemoteRecipient} (#2034).
 *
 * A cleaned-up builder (`afx cleanup`) is deleted from global.db too, so it
 * correctly resolves to NOT_FOUND here — mail is only held for agents that still
 * exist in the registry.
 */
export function resolveAgentInRegistry(address: WorkspaceAgentAddress, from?: SenderContext): RegistryResolveResult | ResolveError;
export function resolveAgentInRegistry(
  address: AgentAddress,
  from?: SenderContext,
): RegistryResolveResult | MachineManagerRegistryResult | ResolveError;
export function resolveAgentInRegistry(
  address: AgentAddress,
  from: SenderContext = {},
): RegistryResolveResult | MachineManagerRegistryResult | ResolveError {
  if (address.kind === 'machine-manager') return registeredMachineManager();
  const sender = canonicalSender(from);
  const target = locateWorkspace(address, sender);
  if (isResolveError(target)) return target;
  return registeredAgentIn(target, address, sender);
}

/** The agent an address names among those on record for its workspace, which the caller has located. */
function registeredAgentIn(
  target: TargetWorkspace,
  address: WorkspaceAgentAddress,
  sender: SenderContext,
): RegistryResolveResult | ResolveError {
  const ws = target.workspacePath;

  if (address.kind === 'architect') {
    if (address.name === undefined) return resolveRegistryArchitect(target, sender);

    const refusal = refusalToNameArchitect(address.name, target, sender);
    if (refusal) return refusal;
    if (!getArchitectByName(ws, address.name)) {
      return {
        code: 'NOT_FOUND',
        message:
          `Architect '${address.name}' is not registered in workspace '${workspaceLabel(target)}'. ` +
          architectsHint(getArchitects(ws).map((a) => a.name), target),
      };
    }
    return { workspacePath: ws, agent: address.name, kind: 'architect' };
  }

  // A builder — exact (case-insensitive), then tail match with leading-zero strip.
  const agent = address.name;
  const builders = getBuilders(ws);
  for (const b of builders) {
    if (b.id.toLowerCase() === agent) return { workspacePath: ws, agent: b.id, kind: 'builder' };
  }
  const stripped = stripLeadingZeros(agent).toLowerCase();
  const tail = builders.filter((b) => b.id.toLowerCase().endsWith(`-${stripped}`));
  if (tail.length === 1) return { workspacePath: ws, agent: tail[0].id, kind: 'builder' };
  if (tail.length > 1) {
    return {
      code: 'AMBIGUOUS',
      message: `Agent '${agent}' is ambiguous — matches ${tail.length} registered builders: ${tail.map((b) => b.id).join(', ')}. Use the full name.`,
    };
  }

  return {
    code: 'NOT_FOUND',
    message: idNotFoundMessage(agent, `Agent '${agent}' is not a live terminal and is not registered in workspace '${workspaceLabel(target)}'`),
  };
}

/**
 * Registry analogue of {@link resolveBareArchitect}, and the same answer: a builder in
 * this workspace gets its spawning architect, else 'main', else the Spec 755 errors;
 * anyone else gets the front door. It must not be more forgiving than the live resolver.
 * The route comes here after the live resolver says NOT_FOUND, and that includes its
 * legacy-builder and architect-gone refusals: answering those with "the first registered"
 * would hold a builder's mail for an architect it has nothing to do with.
 */
function resolveRegistryArchitect(
  target: TargetWorkspace,
  sender: SenderContext,
): RegistryResolveResult | ResolveError {
  const { workspacePath } = target;
  const architects = getArchitects(workspacePath);
  if (architects.length === 0) {
    return { code: 'NOT_FOUND', message: `No architect registered in workspace '${workspaceLabel(target)}'.` };
  }
  const main = getArchitectByName(workspacePath, DEFAULT_ARCHITECT_NAME);

  const spawning = target.isSendersOwn ? sendersSpawningArchitect(sender) : undefined;
  if (spawning !== undefined && sender.id) {
    // A builder in this workspace.
    if (spawning !== null && getArchitectByName(workspacePath, spawning)) {
      return { workspacePath, agent: spawning, kind: 'architect' };
    }
    if (main) return { workspacePath, agent: DEFAULT_ARCHITECT_NAME, kind: 'architect' };
    const registered = architects.map((a) => a.name);
    return {
      code: 'NOT_FOUND',
      message:
        spawning === null
          ? legacyBuilderErrorMessage(sender.id, registered)
          : architectGoneErrorMessage(sender.id, spawning, registered),
    };
  }

  // The front door: 'main' first, then the first registered.
  return { workspacePath, agent: main ? DEFAULT_ARCHITECT_NAME : architects[0].name, kind: 'architect' };
}

// ============================================================================
// Spec 1967: a message from another of my Towers
// ============================================================================

/** The world grants are read against, as this Tower is now (the peer routes build the same one). */
export function liveGrantWorld(): GrantWorld {
  return {
    registered: getRegisteredWorkspaces(),
    running: runningWorkspacePaths(),
    architectsOf: (workspacePath) => getArchitects(workspacePath).map((a) => a.name),
  };
}

/**
 * The workspace on record that `address` names, running or not, as a grant is read (Spec
 * 1967): what is on record outlives a reboot, after which nothing is running yet (#2034). A
 * running workspace has been looked for first. A name that two stopped workspaces answer to
 * is ambiguous.
 */
function locateRegisteredWorkspace(address: PeerWireAddress): TargetWorkspace | ResolveError {
  const found = findRegisteredWorkspace(address.workspace, getRegisteredWorkspaces());
  if (!found.ok) return { code: found.code, message: found.message };
  return { workspacePath: found.workspacePath, writtenName: address.workspace, isSendersOwn: false };
}

/**
 * Step 13 for a message from another Tower: the recipient its address names here, resolved
 * as a send from outside the workspace would be (bare `architect` is the front door), live
 * terminals first and then the registry, as `/api/send` does. A builder is named by its id
 * or a tail of it; an architect by its name; a shell is never a recipient; the Machine Manager
 * as {@link resolveRemoteMachineManager} finds it (Issue #2105).
 *
 * Unlike a local send, it also finds an agent on record in a workspace that is not running
 * (#2034). A local sender is told at once that a workspace is stopped, and can start it; a
 * message held for this Tower while it was away arrives as soon as it is back, before its
 * workspaces are, and refusing it would lose it. A running workspace still wins the name. An
 * address that matches nothing on record, or several, is `no-such-agent`.
 */
export function resolveRemoteRecipient(address: PeerWireRecipient): RecipientLookup {
  if (address.kind === 'machine-manager') return resolveRemoteMachineManager();
  const target: WorkspaceAgentAddress = address;
  const live = resolveTarget(target);
  if (!isResolveError(live)) {
    const entry = getWorkspaceTerminals().get(live.workspacePath);
    // A bare `architect` resolves to the agent `architect`: its name is the terminal's.
    const architect = [...(entry?.architects ?? [])].find(([, terminalId]) => terminalId === live.terminalId)?.[0];
    if (architect !== undefined) {
      return { found: true, recipient: { workspacePath: live.workspacePath, kind: 'architect', name: architect }, workspaceRunning: true };
    }
    if (entry?.builders.get(live.agent) === live.terminalId) {
      return { found: true, recipient: { workspacePath: live.workspacePath, kind: 'builder', name: live.agent }, workspaceRunning: true };
    }
    return { found: false, reason: 'not-addressable' };
  }
  if (live.code !== 'NOT_FOUND') return { found: false, reason: 'no-such-agent' };
  const running = locateWorkspace(target, {});
  const workspace = isResolveError(running) ? locateRegisteredWorkspace(address) : running;
  if (isResolveError(workspace)) return { found: false, reason: 'no-such-agent' };
  const registered = registeredAgentIn(workspace, target, {});
  if (isResolveError(registered)) return { found: false, reason: 'no-such-agent' };
  return {
    found: true,
    recipient: { workspacePath: registered.workspacePath, kind: registered.kind, name: registered.agent },
    workspaceRunning: !isResolveError(running),
  };
}

/**
 * Step 13 for this Tower's Machine Manager (Issue #2105), as the registry answers a local send to
 * it: none on this Tower, or turned off, is `no-such-agent` with the local send's words, since mail
 * is never held where nothing will deliver it; otherwise it is found, running or not, and mail to
 * it waits until it can take it, with why in words for a person ({@link machineManagerHoldNote}).
 */
function resolveRemoteMachineManager(): RecipientLookup {
  const presence = machineManagerPresence();
  if (presence === null) return { found: false, reason: 'no-such-agent', detail: MACHINE_MANAGER_NOT_REACHABLE_MESSAGE };
  const state = presence.state();
  if (state.state === 'off') return { found: false, reason: 'no-such-agent', detail: machineManagerOffMessage(state.reason) };
  return {
    found: true,
    recipient: MACHINE_MANAGER_RECIPIENT,
    live: presence.terminalId() !== null,
    holdNote: () => machineManagerHoldNote(presence.state()),
  };
}

/**
 * The workspace a read from another Tower names (Spec 2125 section 7, `workspace`): the one that
 * answers to the name as a message's address would find it, a running workspace first and then one
 * on record, in step 13's order. `null` when none answers to it, or several do.
 */
export function resolveRemoteWorkspace(name: string): string | null {
  const running = findWorkspaceByAddressName(name, getRegisteredWorkspaces(), runningWorkspacePaths());
  if (running.ok) return running.workspacePath;
  const registered = findRegisteredWorkspace(name, getRegisteredWorkspaces());
  return registered.ok ? registered.workspacePath : null;
}

// ============================================================================
// Provenance: who a message from another workspace is from, and how to answer it
// ============================================================================

/** The sender of a message, as `/api/send` carries it: a local id and a workspace path. */
export interface MessageSender {
  id: string;
  workspace: string;
}

/** The agent a message is addressed to, as the mailbox row names it. */
export interface MessageRecipient {
  /** null for the Machine Manager (Spec 2041), which belongs to no workspace. */
  workspacePath: MailScope;
  /** The canonical recipient: an architect's name, or a builder or shell id. */
  agent: string;
  isArchitect: boolean;
}

/**
 * A sender's local id as the agent part of an address, or null when it is not one. A local
 * id names no workspace and no Tower, and its name fits the address component rule: that
 * is every id `afx send` produces (`architect`, `architect:<name>`, a builder id). Anything
 * else is not an agent Tower can give an address to. `manager` is the Machine Manager, which
 * belongs to no workspace (Spec 2041): it is not an agent in one, so it is not one here.
 */
export function senderAgent(id: string): WorkspaceAgentAddress | null {
  const parsed = parseAddress(id);
  if (!parsed.ok) return null;
  const { address } = parsed;
  if (address.kind === 'machine-manager') return null;
  if (address.workspace !== undefined || isRemoteAddress(address)) return null;
  if (address.name !== undefined && !isAddressComponent(address.name)) return null;
  // An id that merely looks like an architect's (`architect-3`) is neither: today's
  // formatter refuses to call it a builder ({@link looksLikeBuilderId}), and so does this.
  if (address.kind === 'id' && address.name.startsWith('architect')) return null;
  return address;
}

/**
 * The architect that `frontDoor` reaches when `recipient` sends to it now, found the way
 * the send route finds it: live terminals first, then the registry. Null when it reaches
 * nobody.
 */
function reachedByFrontDoor(
  frontDoor: WorkspaceAgentAddress,
  recipient: SenderContext,
): { workspacePath: string; architect: string } | null {
  const live = resolveTarget(frontDoor, recipient);
  if (!isResolveError(live)) {
    const architects = getWorkspaceTerminals().get(live.workspacePath)?.architects ?? new Map<string, string>();
    for (const [architect, terminalId] of architects) {
      if (terminalId === live.terminalId) return { workspacePath: live.workspacePath, architect };
    }
    return null;
  }
  if (live.code !== 'NOT_FOUND') return null;
  const registered = resolveAgentInRegistry(frontDoor, recipient);
  return isResolveError(registered) ? null : { workspacePath: registered.workspacePath, architect: registered.agent };
}

/**
 * Who a message is from and how its recipient can reply, when the sender is an agent in
 * ANOTHER workspace on this Tower (Spec 1940, Decision 7, case 2). Returns null when the
 * message keeps today's frame: the sender is in the recipient's workspace, or its id is
 * not an agent's.
 *
 * The sender's address is composed here, for the frame only, from its local id and its
 * workspace's address name. A workspace whose name cannot be used (ambiguous, shadowed by
 * another workspace's explicit name, or outside the component rule) gives an origin with
 * no workspace and no reply address: a directory name is never put in a frame unchecked.
 *
 * The reply is the first of these that {@link refusalToAddress} allows the recipient to
 * send to:
 *
 * 1. the sender's own address;
 * 2. for a named architect, its workspace's front door, but only when the front door
 *    reaches that architect.
 *
 * A builder that is allowed neither replies through its own architect.
 */
export function crossWorkspaceOrigin(sender: MessageSender, recipient: MessageRecipient): CrossWorkspaceOrigin | null {
  // The Machine Manager (a null scope) is in no workspace, so every sender is from another one.
  if (recipient.workspacePath !== null && isSameWorkspace(sender.workspace, recipient.workspacePath)) return null;
  const agent = senderAgent(sender.id);
  if (agent === null) return null;

  const named = printableAddressName(sender.workspace, getRegisteredWorkspaces(), runningWorkspacePaths());
  if (named.name === null) return { sender: agent, reply: { how: 'no-address' } };
  const senderAddress: AgentAddress = { ...agent, workspace: named.name };
  // A name that fits the component rule can still have no text form: `architect:<id>`
  // reads as a named architect, not as an id in a workspace called `architect`.
  if (!tryFormatAddress(senderAddress).ok) return { sender: agent, reply: { how: 'no-address' } };

  // The Machine Manager replies as itself, from no workspace (Spec 2041).
  const replier: SenderContext = {
    id: recipient.isArchitect ? `architect:${recipient.agent}` : recipient.agent,
    workspace: recipient.workspacePath ?? undefined,
  };
  const mayAddress = (address: AgentAddress): boolean =>
    refusalToAddress(address, sender.workspace, replier) === null;
  // The front door is resolved only when the sender's own address is refused: an architect
  // recipient, which is never refused, costs no resolution here.
  const frontDoorToSender = (): AgentAddress | null => {
    if (agent.kind !== 'architect' || agent.name === undefined) return null;
    const frontDoor: WorkspaceAgentAddress = { kind: 'architect', workspace: named.name };
    if (!mayAddress(frontDoor)) return null;
    const reached = reachedByFrontDoor(frontDoor, replier);
    const reachesSender =
      reached !== null && reached.architect === agent.name && isSameWorkspace(reached.workspacePath, sender.workspace);
    return reachesSender ? frontDoor : null;
  };
  const allowed = mayAddress(senderAddress) ? senderAddress : frontDoorToSender();

  let reply: ReplyRoute;
  if (allowed !== null) reply = { how: 'address', address: allowed };
  else reply = recipient.isArchitect ? { how: 'none' } : { how: 'through-architect' };
  return { sender: senderAddress, reply };
}

/**
 * The sender of a message to another Tower (Spec 1967), as the send route knows it here:
 * the payload's statement of who sends, and whether the builder rule applies.
 *
 * - `agentId` is the sender's local id when it is an agent; `undefined` for a send with no
 *   sender, and for the senders that are not agents (cron, the UIs relaying the owner).
 *   Such a send states `from: null`, and its recipient gets no reply address (G7).
 * - The Machine Manager is stated as `{ kind: 'machine-manager' }`, which its recipient writes
 *   `afx://<tower>/manager` (Issue #2105).
 * - The address names the sending workspace by its address name, as stage 1's reply line
 *   does, and leaves the workspace out when that name cannot be used (ambiguous, shadowed,
 *   or not an address component): a directory name is never stated unchecked.
 * - Whether it is a builder is asked of the sender's own workspace, as both resolvers ask it.
 */
export function peerSenderOf(
  agentId: string | undefined,
  sender: SenderContext,
  workspacePath: string,
): PeerSender {
  const canonical = canonicalSender(sender);
  const machineManager = isMachineManagerSender(canonical);
  const agent = agentId === undefined ? null : senderAgent(agentId);
  let address: PeerWireSender | null = null;
  if (agentId !== undefined && machineManager) {
    address = { kind: 'machine-manager' };
  } else if (agent !== null) {
    address = agent as PeerWireSenderAddress;
    if (canonical.workspace) {
      const named = printableAddressName(canonical.workspace, getRegisteredWorkspaces(), runningWorkspacePaths());
      const withWorkspace: AgentAddress = { ...agent, workspace: named.name ?? undefined };
      if (named.name !== null && tryFormatAddress(withWorkspace).ok) address = withWorkspace as PeerWireSenderAddress;
    }
  }
  return {
    workspacePath,
    agent: sender.id ?? null,
    address,
    isBuilder: sendersSpawningArchitect(canonical) !== undefined,
    // Spec 2041: said only of the Machine Manager, so every other sender is stated as before.
    ...(machineManager ? { isMachineManager: true } : {}),
  };
}

/**
 * Broadcast a structured message frame to all WebSocket subscribers.
 * Filters by project if the subscriber has a projectFilter set.
 */
export function broadcastMessage(message: MessageFrame): void {
  const payload = JSON.stringify(message);

  for (const sub of messageSubscribers) {
    // Apply project filter: message must involve the filtered project (from or to)
    if (sub.projectFilter) {
      if (message.from.project !== sub.projectFilter && message.to.project !== sub.projectFilter) {
        continue;
      }
    }

    try {
      sub.ws.send(payload);
    } catch {
      // If send fails, subscriber is likely disconnected — remove it
      messageSubscribers.delete(sub);
    }
  }
}

/**
 * Helper to check if a resolve result is an error.
 */
export function isResolveError<T extends object>(result: T | ResolveError): result is ResolveError {
  return 'code' in result;
}
