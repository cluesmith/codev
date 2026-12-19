/**
 * The sending Tower's peer machinery as the running Tower wires it (Spec 1967, phases 7 and
 * 9): one cloud client, one peer list, one outbox and one sender per Tower process. Each
 * reads this Tower's registration from `cloud-config.json` on every use, so a new
 * registration needs nothing here.
 *
 * The tunnel module tells this one of each `auth_ok` ({@link onTunnelAuthOk}), lends it the
 * live tunnel session ({@link setTunnelSessionSource}), starts the outbox when Tower starts
 * ({@link startPeerOutbox}) and stops it when Tower stops ({@link shutdownPeerCloud}).
 * Nothing here imports the tunnel module, which route tests replace with a stub.
 */

import type { PeerSwitchReport, PeerSwitchState } from '@cluesmith/codev-types';
import { getGlobalDb } from '../db/index.js';
import { readCloudConfig, updateCloudConfig } from '../lib/cloud-config.js';
import { loadMachineLayers, resolvePeerSettings } from '../../lib/config.js';
import type { TunnelPeerSession, TunnelRelayStatus } from '../lib/tunnel-client.js';
import type { PeerCloudRouteDeps } from '../servers/peer-routes.js';
import { CloudClient } from './cloud-client.js';
import { Outbox } from './outbox.js';
import { listingScope, PeerList, type OwnRegistration } from './peer-list.js';
import { lateEndNotice, Sender } from './sender.js';
import { isMachineManagerOutboxRow } from './store.js';
import { peerNamer } from './surfaces.js';
import { readSwitch } from './switch.js';

type Log = (level: 'INFO' | 'WARN' | 'ERROR', message: string) => void;

/**
 * Stores a notice for the agent that sent a message to another Tower, by the mailbox.
 * `workspacePath` is `null` for the Machine Manager, which is in no workspace (Issue #2105).
 */
export type SenderNotifier = (sender: { workspacePath: string | null; agent: string | null }, notice: string) => void;

let tunnelSession: () => TunnelPeerSession | null = () => null;
let log: Log = () => {};
let wired: { client: CloudClient; list: PeerList } | null = null;
let sending: { outbox: Outbox; sender: Sender } | null = null;
/** What shows mail waiting for a peer (the held-mail indicator), once Tower has started the outbox. */
let onOutboxChanged: () => void = () => {};
/** Tells a sending agent something of its message after the send returned, once Tower has started the outbox. */
let notifySender: SenderNotifier = () => {
  throw new Error('peer: a sending agent is to be told, and Tower has not started the outbox');
};

/**
 * The test-only environment variable that sets the outbox's back-off base, in milliseconds
 * (plan, "Test layers"): honoured only under `NODE_ENV=test`, as `AF_TEST_DB` is, so the
 * two-Tower tests retry in milliseconds. A value that is not a positive integer fails loudly.
 */
export const TEST_PEER_BACKOFF_ENV = 'AF_TEST_PEER_BACKOFF_MS';

/** The back-off base the outbox runs with: the protocol's, unless a test Tower sets its own. */
export function outboxBackoffBaseMs(env: NodeJS.ProcessEnv = process.env): number | undefined {
  return testMilliseconds(env, TEST_PEER_BACKOFF_ENV);
}

/**
 * The test-only environment variable that delays every read this Tower builds for a peer, in
 * milliseconds (Spec 2125, the deadline e2e), so a scratch Tower can be too slow to answer one.
 * Honoured and checked as {@link TEST_PEER_BACKOFF_ENV} is.
 */
export const TEST_PEER_READ_DELAY_ENV = 'AF_TEST_PEER_READ_DELAY_MS';

/** How long a test Tower delays each read it builds for a peer; `undefined` on every other Tower. */
export function peerReadDelayMs(env: NodeJS.ProcessEnv = process.env): number | undefined {
  return testMilliseconds(env, TEST_PEER_READ_DELAY_ENV);
}

/**
 * The test-only environment variable that sets how long a tunnel connection must last before
 * its back-off resets (Issue #2180; `STABLE_CONNECTION_MS`, a minute, everywhere else). The
 * two-Tower tests drop a tunnel seconds after it signs in, again and again, and need each
 * reconnect as prompt as the first. Honoured and checked as {@link TEST_PEER_BACKOFF_ENV} is.
 */
export const TEST_TUNNEL_STABLE_ENV = 'AF_TEST_TUNNEL_STABLE_MS';

/** How long a test Tower's tunnel must last to count as stable; `undefined` on every other Tower. */
export function tunnelStableMs(env: NodeJS.ProcessEnv = process.env): number | undefined {
  return testMilliseconds(env, TEST_TUNNEL_STABLE_ENV);
}

/** A test-only millisecond setting: read only under `NODE_ENV=test`, and a positive whole number or a loud failure. */
function testMilliseconds(env: NodeJS.ProcessEnv, name: string): number | undefined {
  const value = env[name];
  if (env.NODE_ENV !== 'test' || value === undefined) return undefined;
  if (!/^[1-9][0-9]{0,8}$/.test(value)) {
    throw new Error(`${name} must be a positive whole number of milliseconds, got "${value}"`);
  }
  return Number(value);
}

/** The tunnel module lends its live session, and the Tower's log, when it starts. */
export function setTunnelSessionSource(source: () => TunnelPeerSession | null, tunnelLog: Log): void {
  tunnelSession = source;
  log = tunnelLog;
}

function ownRegistration(): OwnRegistration | null {
  const config = readCloudConfig();
  if (config === null) return null;
  return {
    serverUrl: config.server_url,
    towerId: config.tower_id,
    towerName: config.tower_name || null,
    deregistered: Boolean(config.deregistered_at),
  };
}

/**
 * The registration this Tower holds now, as role grants are bound to it (Spec 2125): the cloud's
 * server URL and this Tower's id (`listingScope`), read from `cloud-config.json` on every call;
 * `null` when it has none, or the cloud removed it. One reading for the receiver, the routes and
 * the mailbox's delivery-instant check, so they cannot disagree.
 */
export function currentRegistration(): string | null {
  const own = ownRegistration();
  return own === null || own.deregistered ? null : listingScope(own);
}

/**
 * A listing's `self.slug` is this Tower's current name (G4), kept where `auth_ok.slug` is.
 * Only for the registration the listing was for: one written since, for another Tower, is
 * left alone.
 */
function adoptOwnName(towerId: string, slug: string): void {
  const current = readCloudConfig();
  if (current === null || current.tower_id !== towerId || current.tower_name === slug) return;
  if (updateCloudConfig(current.api_key, { tower_name: slug })) {
    log('INFO', `Codev Cloud identity changed: slug "${current.tower_name}" → "${slug}" (from its peer list)`);
  }
}

/** This Tower's cloud client and peer list. */
export function peerCloud(): { client: CloudClient; list: PeerList } {
  if (wired !== null) return wired;
  const client: CloudClient = new CloudClient({
    registration: () => {
      const config = readCloudConfig();
      return config === null ? null : { serverUrl: config.server_url, apiKey: config.api_key };
    },
    relayStated: (): boolean => list.relayStated(),
    now: Date.now,
    log: (level, message) => log(level, message),
  });
  const list: PeerList = new PeerList({
    db: getGlobalDb,
    now: Date.now,
    client,
    registration: ownRegistration,
    adoptOwnName,
    log: (level, message) => log(level, message),
  });
  wired = { client, list };
  return wired;
}

/** This Tower's outbox and sender, over its cloud client and peer list. */
function peerSending(): { outbox: Outbox; sender: Sender } {
  if (sending !== null) return sending;
  const { client, list } = peerCloud();
  const outbox = new Outbox({
    db: getGlobalDb,
    now: Date.now,
    client,
    list,
    registration: ownRegistration,
    backoffBaseMs: outboxBackoffBaseMs(),
    onEndedLater: (row, end) => {
      const names = { own: ownRegistration()?.towerName ?? 'this Tower', peer: peerNamer(getGlobalDb())(row.peerTowerId) };
      // The Machine Manager's row keeps a stand-in workspace; its notice goes to machine scope.
      const workspacePath = isMachineManagerOutboxRow(row) ? null : row.fromWorkspacePath;
      notifySender({ workspacePath, agent: row.fromAgent }, lateEndNotice(row, end, names));
    },
    log: (level, message) => log(level, message),
    onChanged: () => onOutboxChanged(),
  });
  const sender = new Sender({
    db: getGlobalDb,
    now: Date.now,
    registration: ownRegistration,
    list,
    outbox,
    client,
    // Tower-global, from the machine's config, as the mailbox settings are read.
    limits: () => resolvePeerSettings(loadMachineLayers()).limits,
    log: (level, message) => log(level, message),
  });
  sending = { outbox, sender };
  return sending;
}

/** The sender `/api/send` hands an address on another Tower to. */
export function peerSender(): Sender {
  return peerSending().sender;
}

/**
 * This Tower's outbox, for what `afx inbox` shows and dismisses of mail waiting for a peer:
 * which call is in flight, why the queues are paused, and a dismissal that the queue sees.
 */
export function peerOutbox(): Pick<Outbox, 'inFlightFor' | 'pausedBecause' | 'dismiss'> {
  return peerSending().outbox;
}

/**
 * Tower has started: every peer's queue resumes from its durable rows. `onChanged` is told
 * whenever mail waiting for a peer is added, sent or resolved; `notify` stores a notice for
 * the agent whose held message was refused or expired.
 */
export function startPeerOutbox(onChanged: () => void, notify: SenderNotifier): void {
  onOutboxChanged = onChanged;
  notifySender = notify;
  peerSending().outbox.start();
}

/**
 * Something changed that may let held mail leave now (the switch turned on, a connection
 * under a registration): every peer with held mail is looked at. Nothing before Tower has
 * started the outbox, or after it stopped.
 */
export function wakePeerOutbox(): void {
  sending?.outbox.wake();
}

/**
 * Each `auth_ok`: the relay it stated is noted, and a pending switch-state report is
 * dropped, since that `auth` stated the switch. If the switch changed after the `auth` was
 * sent, the change is reported now, as one made while connected is. Held mail is looked at,
 * since a connection may follow a new registration or bring a relay. `connectedAs` is the
 * registration the session connected under; an `auth_ok` that arrives after another
 * replaced it does none of this.
 *
 * One that states a relay also fetches the peer list once, within its call budget (Spec 2125
 * section 4), so this Tower learns of its account's coordinator, and of one named later, without
 * waiting for a person to list its peers. Its failure is logged and changes nothing else.
 */
export function onTunnelAuthOk(
  relay: TunnelRelayStatus,
  statedSwitch: PeerSwitchState | null,
  connectedAs: Pick<OwnRegistration, 'serverUrl' | 'towerId'>,
): void {
  const { client, list } = peerCloud();
  if (!list.noteAuthOk(relay, connectedAs)) {
    log('INFO', 'Peer: a connection made under a registration since replaced answered; its relay state is not taken in');
    return;
  }
  client.cancelSwitchReport();
  wakePeerOutbox();
  if (relay !== 'available') return;
  refreshListingAfterAuthOk(list);
  if (statedSwitch === null) return;
  const now = readSwitch(getGlobalDb()).state;
  if (now !== statedSwitch) client.reportSwitch(now);
}

/** The one listing fetch after an `auth_ok` that states a relay; never thrown, only logged. */
function refreshListingAfterAuthOk(list: Pick<PeerList, 'refresh'>): void {
  void list.refresh('on-demand').then(
    (result) => {
      if (!result.fresh && result.problem !== 'recent') {
        log('INFO', `Peer: the peer list could not be fetched after connecting (${result.problem ?? 'unknown'}); the cached list stands`);
      }
    },
    (err: unknown) => log('WARN', `Peer: fetching the peer list after connecting failed (${(err as Error).message})`),
  );
}

/**
 * Tell the cloud the switch changed (contract section 2): only while the tunnel is up and
 * its session has a relay. Otherwise there is nothing to tell now, and the next `auth`
 * states the switch.
 */
export function reportSwitchChange(state: PeerSwitchState): PeerSwitchReport {
  const config = readCloudConfig();
  if (config === null || config.deregistered_at) return 'not-connected';
  const session = tunnelSession();
  if (session === null) return 'tunnel-down';
  if (session.relay !== 'available') return 'no-relay';
  peerCloud().client.reportSwitch(state);
  return 'reporting';
}

/**
 * Tower is stopping: a pending switch-state report is dropped, and the outbox sends nothing
 * more. A relay call in flight finishes and is applied; held mail stays in its rows.
 */
export function shutdownPeerCloud(): void {
  wired?.client.cancelSwitchReport();
  sending?.outbox.stop();
}

/** What the peer routes read of the cloud, in production. */
export function peerCloudRouteDeps(): PeerCloudRouteDeps {
  return {
    scopeToRegistration: () => peerCloud().list.scopeToRegistration(),
    registration: currentRegistration,
    refreshListing: () => peerCloud().list.refresh('on-demand'),
    relay: () => peerCloud().list.relay(),
    reportSwitch: reportSwitchChange,
    tunnelUp: () => tunnelSession() !== null,
    wakeOutbox: wakePeerOutbox,
    show: (tower) => peerSender().show(tower),
    read: (tower, read, workspace) => peerSender().read(tower, read, workspace),
    outbox: peerOutbox,
  };
}
