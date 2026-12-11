/**
 * The address book (Spec 1940, Decision 6, stage 1): every workspace on this Tower and
 * its agents, each as the address ONE caller would type, so nobody has to guess one.
 *
 * The listing is true for whoever asks. It does not work out for itself whether an
 * address reaches its agent: it writes the address, reads it back with the shared parser
 * and resolves it as the caller, live terminals and then the registry, exactly as the send
 * route does. So an address marked sendable is one `afx send` accepts from that caller
 * now, and reaches the agent it is printed beside; the listing and the resolver cannot
 * drift apart, because the listing is the resolver's answer.
 *
 * Nothing is hidden: an agent the caller may not name is still listed, with the way in.
 */

import type {
  AddressBookAgent,
  AddressBookResponse,
  AddressBookMachineManager,
  AddressBookWorkspace,
  AgentAddress,
} from '@cluesmith/codev-types';
import type { DiscoveryWorkspace } from '../peer/discovery.js';
import { architectsNotStarted } from './architects-not-started.js';
import { MACHINE_MANAGER_ADDRESS, tryFormatAddress } from '@cluesmith/codev-sdk/address';
import { machineManagerPresence } from './machine-manager-presence.js';
import { getTerminalManager, getWorkspaceTerminals } from './tower-terminals.js';
import type { WorkspaceTerminals } from './tower-types.js';
import { getArchitects, getBuilders, getRegisteredWorkspaces, workspaceCopyOf } from '../state.js';
import { isSameWorkspace, printableAddressName } from '../utils/workspace-address.js';
import { workspaceKey } from '../utils/workspace-path.js';
import {
  isResolveError,
  parseTarget,
  refusalToAddress,
  resolveAgentInRegistry,
  resolveTarget,
  runningWorkspacePaths,
  type SenderContext,
} from './tower-messages.js';

/** An agent Tower knows in a running workspace: registered, on the terminal map, or both. */
interface Seat {
  kind: AddressBookAgent['kind'];
  /** An architect's name, or a builder's or a shell's id. */
  name: string;
  /** Its entry on the terminal map, if it has one. */
  terminalId: string | undefined;
}

/** `known`, then whatever the terminal map holds that `known` does not, in the map's order. */
function seatsOfKind(kind: Seat['kind'], known: string[], onMap: Map<string, string>): Seat[] {
  const names = [...new Set([...known, ...onMap.keys()])];
  return names.map((name) => ({ kind, name, terminalId: onMap.get(name) }));
}

/**
 * Every agent of a running workspace: architects (the front door's order: `main`, then by
 * registration), builders, shells. An architect or a builder comes from its registry row
 * and from the terminal map, since either can be missing: a row with no terminal is an
 * agent between sessions, whose mail is held. A shell exists only as a terminal.
 */
function seatsOf(workspacePath: string, entry: WorkspaceTerminals): Seat[] {
  return [
    ...seatsOfKind('architect', getArchitects(workspacePath).map((a) => a.name), entry.architects),
    ...seatsOfKind('builder', getBuilders(workspacePath).map((b) => b.id), entry.builders),
    ...seatsOfKind('shell', [], entry.shells),
  ];
}

/** The address of a seat, with or without its workspace in front. */
function addressOf(seat: Seat, workspace: string | undefined): AgentAddress {
  const agent: AgentAddress =
    seat.kind === 'architect' ? { kind: 'architect', name: seat.name } : { kind: 'id', name: seat.name };
  return workspace === undefined ? agent : { ...agent, workspace };
}

/** The address as text, or null when it has no text that reads back as itself. */
function textOf(address: AgentAddress): string | null {
  const formatted = tryFormatAddress(address);
  return formatted.ok ? formatted.text : null;
}

/** Whom `text` reaches when `caller` sends to it now, found as the send route finds it. */
function reachedBy(
  text: string,
  caller: SenderContext,
):
  | { workspacePath: string | null; terminalId: string }
  | { workspacePath: string | null; agent: string; isArchitect: boolean }
  | null {
  const address = parseTarget(text);
  if (isResolveError(address)) return null;
  const live = resolveTarget(address, caller);
  if (!isResolveError(live)) return { workspacePath: live.workspacePath, terminalId: live.terminalId };
  if (live.code !== 'NOT_FOUND') return null;
  const held = resolveAgentInRegistry(address, caller);
  if (isResolveError(held)) return null;
  return { workspacePath: held.workspacePath, agent: held.agent, isArchitect: held.kind === 'architect' };
}

/** Does `text`, sent by `caller` now, reach `seat` in the workspace at `workspacePath`? */
function reaches(text: string, seat: Seat, workspacePath: string, caller: SenderContext): boolean {
  const reached = reachedBy(text, caller);
  // A null scope is the Machine Manager (Spec 2041), which is never a workspace's seat: a legacy
  // agent with the id `manager` written without its workspace reaches it instead.
  if (reached === null || reached.workspacePath === null || !isSameWorkspace(reached.workspacePath, workspacePath)) return false;
  if ('terminalId' in reached) return reached.terminalId === seat.terminalId;
  // Held for an agent with no terminal: the registry names it, and says which kind it is.
  return reached.agent === seat.name && reached.isArchitect === (seat.kind === 'architect');
}

/**
 * Is this entry on the terminal map a terminal that takes input now? The send route's own
 * test, so `live` here and a send that is not held `no-live-pty` are the same fact: the
 * session exists (the map keeps an entry for a while after its terminal has exited) and
 * is writable (its process connection is up).
 */
function hasLiveTerminal(terminalId: string): boolean {
  return getTerminalManager().getSession(terminalId)?.writable === true;
}

/**
 * One line of the book. `notStarted` is what an architect that has yet to start waits for.
 * `workspaceName` is the workspace's printable address name, or
 * null; `isCallersOwn` says whether the caller is in this workspace, where an address
 * needs no workspace in front.
 */
function agentEntry(
  seat: Seat,
  workspacePath: string,
  workspaceName: string | null,
  isCallersOwn: boolean,
  caller: SenderContext,
  notStarted: string | undefined,
): AddressBookAgent {
  const live = seat.terminalId !== undefined && hasLiveTerminal(seat.terminalId);
  const entry: AddressBookAgent = { kind: seat.kind, name: seat.name, address: null, live, sendable: false };
  if (notStarted !== undefined) entry.notStarted = notStarted;

  // A workspace with no name is reached only from inside, where the short form will do.
  if (workspaceName === null && !isCallersOwn) return entry;
  const address = addressOf(seat, workspaceName ?? undefined);
  const text = textOf(address);
  if (text === null) return entry;
  entry.address = text;

  // The permission check on its own first: it is what tells "you may not name this agent",
  // which has a way in, from "this address reaches someone else", which has none.
  if (refusalToAddress(address, workspacePath, caller) !== null) {
    // In the caller's own workspace that is its own architect; in another, the front door.
    const wayIn = textOf(
      isCallersOwn || workspaceName === null ? { kind: 'architect' } : { kind: 'architect', workspace: workspaceName },
    );
    if (wayIn !== null && reachedBy(wayIn, caller) !== null) entry.reachThrough = wayIn;
    return entry;
  }
  entry.sendable = reaches(text, seat, workspacePath, caller);
  return entry;
}

/** The lines of one running workspace; an architect that has yet to start says what it waits for (Spec 2178). */
function agentEntries(
  workspacePath: string,
  terminals: WorkspaceTerminals,
  workspaceName: string | null,
  isCallersOwn: boolean,
  caller: SenderContext,
): AddressBookAgent[] {
  const isRunning = (name: string): boolean => {
    const terminalId = terminals.architects.get(name);
    return terminalId !== undefined && hasLiveTerminal(terminalId);
  };
  const words = new Map(architectsNotStarted(workspacePath, isRunning).map((a) => [a.name, a.words]));
  return seatsOf(workspacePath, terminals).map((seat) =>
    agentEntry(seat, workspacePath, workspaceName, isCallersOwn, caller, seat.kind === 'architect' ? words.get(seat.name) : undefined));
}

/**
 * A workspace Tower knows, in the spelling it runs under when it is running. `entry` is its
 * slot on the terminal map, read only when it is running: a stopped workspace can have a
 * slot too (Issue #1978).
 */
type ListedWorkspace = { path: string; running: true; entry: WorkspaceTerminals } | { path: string; running: false };

/**
 * Every workspace Tower knows, once each, told apart by key as the naming module tells
 * them: the running ones first, then the registered ones that are not running, each group
 * in path order.
 */
function listedWorkspaces(
  registeredPaths: string[],
  running: string[],
  terminals: Map<string, WorkspaceTerminals>,
): ListedWorkspace[] {
  const byKey = new Map<string, ListedWorkspace>();
  for (const path of running) {
    const entry = terminals.get(path);
    // `running` is read off these slots, so a running workspace without one is a bug here.
    if (entry === undefined) throw new Error(`running workspace ${path} has no slot on the terminal map`);
    byKey.set(workspaceKey(path), { path, running: true, entry });
  }
  for (const path of registeredPaths) {
    const key = workspaceKey(path);
    if (!byKey.has(key)) byKey.set(key, { path, running: false });
  }
  const inPathOrder = (a: ListedWorkspace, b: ListedWorkspace) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const all = [...byKey.values()];
  return [...all.filter((w) => w.running).sort(inPathOrder), ...all.filter((w) => !w.running).sort(inPathOrder)];
}

/**
 * The address book as `from` sees it. `from` is the caller as `/api/send` knows a sender:
 * its local id and its workspace, either of which may be absent (a person in a plain
 * shell), in which case it is nobody's builder and in no workspace.
 */
export function addressBook(from: SenderContext = {}): AddressBookResponse {
  const caller: SenderContext = from.workspace ? { ...from, workspace: workspaceKey(from.workspace) } : from;
  const registered = getRegisteredWorkspaces();
  const running = runningWorkspacePaths();

  const workspaces = listedWorkspaces(registered.map((w) => w.workspacePath), running, getWorkspaceTerminals()).map((listed): AddressBookWorkspace => {
    const named = printableAddressName(listed.path, registered, running);
    const isCallersOwn = caller.workspace !== undefined && isSameWorkspace(listed.path, caller.workspace);
    const agents = listed.running
      ? agentEntries(listed.path, listed.entry, named.name, isCallersOwn, caller)
      : [];
    const workspace: AddressBookWorkspace = {
      path: listed.path,
      running: listed.running,
      addressName: named.name,
      agents,
      // Spec 2104 (C1): `afx workspace list` labels a copy until it is cut over.
      copyOf: workspaceCopyOf(listed.path),
    };
    if (named.name === null) workspace.unaddressableReason = named.reason;
    return workspace;
  });
  const machineManager = machineManagerSlot(caller);
  return machineManager === undefined ? { workspaces } : { workspaces, machineManager };
}

/**
 * The machine-scope slot (Spec 2041): the Machine Manager, beside the workspaces and never one of
 * them. `sendable` is the send route's own answer for this caller, as it is for every agent
 * here: `manager` resolved as the caller, live and then on record. Absent on a Tower that
 * runs no Machine Manager.
 */
function machineManagerSlot(caller: SenderContext): AddressBookMachineManager | undefined {
  const presence = machineManagerPresence();
  if (presence === null) return undefined;
  const terminalId = presence.terminalId();
  const reached = reachedBy(MACHINE_MANAGER_ADDRESS, caller);
  return {
    address: MACHINE_MANAGER_ADDRESS,
    live: terminalId !== null && hasLiveTerminal(terminalId),
    sendable: reached !== null && reached.workspacePath === null,
    state: presence.state(),
  };
}

/**
 * What discovery may list (Spec 1967, plan phase 10): every running workspace, in the
 * book's order, with its architects and builders as the book finds them, and whether each
 * has a live terminal. Only running ones: Spec 1940 has a full grant show "every active
 * workspace". Mail for an architect on record in a stopped workspace is held all the same
 * (step 13, #2034), so an address can be sent to without being listed here. A registered
 * agent of a running workspace with no live terminal is listed, not live: mail for it is
 * accepted and held. Shells are left out: no other Tower ever reaches one.
 */
export function discoverableWorkspaces(): DiscoveryWorkspace[] {
  const registered = getRegisteredWorkspaces();
  const running = runningWorkspacePaths();
  const workspaces: DiscoveryWorkspace[] = [];
  for (const listed of listedWorkspaces([], running, getWorkspaceTerminals())) {
    if (!listed.running) continue;
    workspaces.push({
      workspacePath: listed.path,
      addressName: printableAddressName(listed.path, registered, running).name,
      seats: seatsOf(listed.path, listed.entry).flatMap((seat) =>
        seat.kind === 'shell'
          ? []
          : [{ kind: seat.kind, name: seat.name, live: seat.terminalId !== undefined && hasLiveTerminal(seat.terminalId) }],
      ),
    });
  }
  return workspaces;
}
