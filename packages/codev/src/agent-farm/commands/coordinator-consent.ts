/**
 * The account's coordinator at `afx tower connect` (Spec 2402 "Connecting"), and the no of
 * `afx peer coordinator deny` it shares.
 *
 * Nothing here asks a question. Connecting gives the account's coordinator the bundle by the rule
 * Tower reads (`coordinator-access.ts`), so connect prints one line about it and exits 0, at a
 * terminal or off one. The line is built in the spec's order:
 *
 * 1. the listing names this Tower: {@link SELF_SENTENCE}, nothing more;
 * 2. the running Tower cannot say (not running, older than this command, or it did not take up the
 *    registration just written within {@link TAKE_UP_TIMEOUT_MS}): {@link towerCannotSayLine};
 * 3. otherwise the sentence every display uses, its subject from the listing just read and what
 *    the role may do, and why, from the running Tower's rule; the why `by connecting to Codev
 *    Cloud` is left out, since connect prints the line itself.
 *
 * `--deny-coordinator` turns the role off under the registration just written: one call to the
 * running Tower, naming that registration, after take-up. Connect exits 1 only when that call
 * could not be made or was refused; the connection stands whatever this returns.
 *
 * Everything read (the listing, the running Tower, the clock) is injected, so each case is a unit
 * test.
 */

import * as readline from 'node:readline';
import type { PeerCoordinatorAnswerResponse, PeerCoordinatorResponse, PeerListing, PeerRegistrationView } from '@cluesmith/codev-types';
import type { PeerRouteResult, TowerClient as SdkTowerClient } from '@cluesmith/codev-sdk/tower-client';
import { CloudClient } from '../peer/cloud-client.js';
import { listingCoordinator, speaksOfRoles } from '../peer/contract.js';
import {
  COORDINATOR_DENY_COMMAND,
  NO_COORDINATOR_YET_SUBJECT,
  ROLE_SUBJECT,
  SELF_SENTENCE,
  coordinatorSentence,
  namedSubject,
  towerCannotSayLine,
  unreadableSubject,
} from '../peer/coordinator-words.js';
import { olderTowerError } from '../utils/older-tower.js';

/** The Tower calls connect and the coordinator commands make. */
export type ConsentClient = Pick<SdkTowerClient, 'getPeerCoordinator' | 'answerPeerCoordinator'>;

/** The terminal: where `afx peer coordinator allow` asks to confirm, and whether it may. */
export interface ConsentIO {
  input: NodeJS.ReadableStream;
  output: NodeJS.WritableStream;
  /** Are stdin and stdout both terminals? Only then is a confirmation asked. */
  isInteractive: () => boolean;
}

/** Where the lines go. */
export interface ConsentOutput {
  success(message: string): void;
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
  line(text: string): void;
}

/** The process's own terminal. */
export function processConsentIO(): ConsentIO {
  return {
    input: process.stdin,
    output: process.stdout,
    isInteractive: () => process.stdin.isTTY === true && process.stdout.isTTY === true,
  };
}

/** How long connect waits for the running Tower to take up the registration just written. */
export const TAKE_UP_TIMEOUT_MS = 10_000;
/** How often it asks in the meantime. */
export const TAKE_UP_POLL_MS = 250;

export const DENY_COORDINATOR_OPTION = '--deny-coordinator';

/** Only `y` or `yes`, in any case, is a yes; Enter, anything else and end of input are a no. */
export function isYes(answer: string | null): boolean {
  return answer !== null && /^(y|yes)$/i.test(answer.trim());
}

/** What a failed call to the running Tower is, as a sentence. */
function callFailure(outcome: Exclude<PeerRouteResult<unknown>, { ok: true }>, lacks: string): string {
  if (outcome.notRunning) return 'Tower is not running.';
  if (outcome.unknownRoute) return olderTowerError(lacks);
  return /[.!?]$/.test(outcome.error) ? outcome.error : `${outcome.error}.`;
}

/** Does the Tower answer here at all? Nothing listening, or no answer, is a Tower that is not running. */
export async function towerIsRunning(client: Pick<ConsentClient, 'getPeerCoordinator'>): Promise<boolean> {
  const outcome = await client.getPeerCoordinator();
  return outcome.ok || !(outcome.notRunning === true || outcome.status === 0);
}

// ===========================================================================
// What connect learns
// ===========================================================================

/** The listing connect reads with the new key. */
export type ListingAtConnect =
  | { kind: 'named'; towerId: string; name: string }
  | { kind: 'self' }
  /** The listing speaks of roles and names no coordinator. */
  | { kind: 'none' }
  /** The listing says nothing of roles: a cloud without the designation. */
  | { kind: 'not-said' }
  /** The cloud has no relay. */
  | { kind: 'no-relay' }
  /** The listing could not be read; `why` says how. */
  | { kind: 'unreadable'; why: string };

/** The running Tower, as connect finds it under the registration just written. */
export type TowerAtConnect =
  | { kind: 'ready'; state: PeerCoordinatorResponse }
  | { kind: 'not-running' }
  /** No coordinator route, or one that says nothing of the rule (a build before Spec 2402). */
  | { kind: 'older' }
  /** It answered, but did not name the registration just written within {@link TAKE_UP_TIMEOUT_MS}. */
  | { kind: 'not-taken-up'; why: string };

export interface ConnectAnswerOptions {
  denyCoordinator?: boolean;
}

/**
 * The listing as connect reads it, with the key just written: one call, from this process,
 * classified by the contract's reader. `relayStated` is false, as for a cloud this registration
 * has never heard from: a bodyless `404` is a cloud without a relay.
 */
export async function readListingAtConnect(
  registration: PeerRegistrationView & { apiKey: string },
  fetchImpl?: typeof fetch,
): Promise<ListingAtConnect> {
  const client = new CloudClient({
    registration: () => ({ serverUrl: registration.serverUrl, apiKey: registration.apiKey }),
    relayStated: () => false,
    now: Date.now,
    ...(fetchImpl === undefined ? {} : { fetch: fetchImpl }),
    log: () => {},
  });
  const call = await client.listTowers('on-demand');
  if (!call.called) {
    if (call.reason === 'insecure') return { kind: 'no-relay' };
    return { kind: 'unreadable', why: 'no registration to ask with' };
  }
  const answer = call.answer;
  if (!answer.ok) {
    switch (answer.reason) {
      case 'no-relay':
        return { kind: 'no-relay' };
      case 'cloud-unreachable':
        return { kind: 'unreadable', why: 'Codev Cloud is unreachable' };
      case 'bad-listing':
        return { kind: 'unreadable', why: `Codev Cloud's peer list was not in the expected form: ${answer.problem}` };
      case 'unauthenticated':
        return { kind: 'unreadable', why: "Codev Cloud refused this Tower's new key" };
      case 'rate-limited':
        return { kind: 'unreadable', why: "Codev Cloud is limiting this Tower's calls" };
      case 'malformed':
        return { kind: 'unreadable', why: 'Codev Cloud answered as if the request were malformed' };
    }
  }
  return listingAtConnectOf(answer.listing, registration.towerId);
}

/** A listing read whole, by the rule the running Tower reads one. */
export function listingAtConnectOf(listing: PeerListing, towerId: string): ListingAtConnect {
  if (listing.self.towerId !== towerId) return { kind: 'unreadable', why: 'Codev Cloud answered with the peer list of another Tower' };
  if (listing.relay === null) return { kind: 'no-relay' };
  if (!speaksOfRoles(listing.self.roles, listing.towers)) return { kind: 'not-said' };
  const named = listingCoordinator(listing);
  if (named === 'self') return { kind: 'self' };
  if (named === null) return { kind: 'none' };
  return { kind: 'named', towerId: named.towerId, name: named.slug };
}

/** Do two registrations name the same server and Tower? Server URLs compare without trailing slashes. */
export function sameRegistration(a: PeerRegistrationView | null, b: PeerRegistrationView): boolean {
  if (a === null) return false;
  const server = (url: string) => url.replace(/\/+$/, '');
  return server(a.serverUrl) === server(b.serverUrl) && a.towerId === b.towerId;
}

export interface TakeUpClock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

const REAL_CLOCK: TakeUpClock = { now: Date.now, sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) };

/**
 * The running Tower, once it names the registration just written: asked every
 * {@link TAKE_UP_POLL_MS} for up to {@link TAKE_UP_TIMEOUT_MS}. Nothing listening, or no answer,
 * is a Tower that is not running; a `404`, or an answer without the rule's `access`, is one older
 * than this command.
 */
export async function towerAtConnect(
  client: Pick<ConsentClient, 'getPeerCoordinator'>,
  registration: PeerRegistrationView,
  clock: TakeUpClock = REAL_CLOCK,
): Promise<TowerAtConnect> {
  const deadline = clock.now() + TAKE_UP_TIMEOUT_MS;
  for (;;) {
    const outcome = await client.getPeerCoordinator();
    let why: string;
    if (outcome.ok) {
      if ((outcome.result as Partial<PeerCoordinatorResponse>).access === undefined) return { kind: 'older' };
      if (sameRegistration(outcome.result.registration, registration)) return { kind: 'ready', state: outcome.result };
      why = outcome.result.registration === null ? 'it holds no registration yet' : 'it still holds another registration';
    } else {
      if (outcome.notRunning || outcome.status === 0) return { kind: 'not-running' };
      if (outcome.unknownRoute) return { kind: 'older' };
      why = outcome.error;
    }
    if (clock.now() >= deadline) return { kind: 'not-taken-up', why };
    await clock.sleep(TAKE_UP_POLL_MS);
  }
}

// ===========================================================================
// The line
// ===========================================================================

/** The sentence's subject at connect, from the listing just read; `null` when it names this Tower. */
export function connectSubject(listing: ListingAtConnect): string | null {
  switch (listing.kind) {
    case 'self':
      return null;
    case 'named':
      return namedSubject(listing.name, 'connect');
    case 'none':
    case 'not-said':
    case 'no-relay':
      return NO_COORDINATOR_YET_SUBJECT;
    case 'unreadable':
      return unreadableSubject(listing.why);
  }
}

/**
 * Connect's line once the running Tower has said what the rule gives (step 3), or, for a Tower
 * holding the role itself, {@link SELF_SENTENCE}. `subjectForSelf` is the subject a no recorded
 * on the coordinator itself is said under.
 */
export function connectLine(listing: ListingAtConnect, state: PeerCoordinatorResponse, subjectForSelf: string | null = null): string {
  const subject = connectSubject(listing) ?? subjectForSelf;
  if (subject === null || state.access.why === 'not-connected') return SELF_SENTENCE;
  return coordinatorSentence({
    subject,
    maySentence: state.maySentence,
    why: state.access.why,
    since: state.access.since,
    remoteMessaging: state.remoteMessaging,
    includeConnectingWhy: false,
  });
}

// ===========================================================================
// Asking at a terminal (afx peer coordinator allow's confirmation)
// ===========================================================================

/**
 * Ask one question at the terminal and read one line. End of input is `null`. Ctrl-C at the
 * question ends the process as Ctrl-C does anywhere else.
 */
export function askLine(io: ConsentIO, question: string): Promise<string | null> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: io.input, output: io.output });
    let settled = false;
    const settle = (answer: string | null) => {
      if (settled) return;
      settled = true;
      resolve(answer);
    };
    rl.on('SIGINT', () => {
      rl.close();
      process.kill(process.pid, 'SIGINT');
    });
    rl.on('close', () => settle(null));
    rl.question(question, (answer) => {
      settle(answer);
      rl.close();
    });
  });
}

// ===========================================================================
// A no
// ===========================================================================

export interface AnswerContext {
  client: Pick<ConsentClient, 'answerPeerCoordinator'>;
  out: Pick<ConsentOutput, 'success' | 'info'>;
  registration: PeerRegistrationView;
}

/** What one answer call came to: Tower's answer, or why nothing was done, in words to print. */
export type AnswerOutcome = { ok: true; answer: PeerCoordinatorAnswerResponse } | { ok: false; message: string };

const LACKS_COORDINATOR = "cannot take an answer about the account's coordinator";

/** Said when a no could not be recorded: the role was not turned off. */
export function notTurnedOff(why: string): string {
  return `The account's coordinator was not turned off here: ${why} Turn it off with: ${COORDINATOR_DENY_COMMAND}`;
}

/**
 * Carry out a no: one call that records it under `registration` and removes the role's grants
 * here (every no is recorded). Says what the role may do now, in `sentence`'s words (the display's
 * sentence for `afx peer coordinator deny`, connect's line at connect), how many grants went, and
 * how many released messages still wait. On a failure nothing is recorded, and the command is named.
 */
export async function carryOutDeny(
  context: AnswerContext,
  sentence: (coordinator: PeerCoordinatorResponse) => string,
): Promise<AnswerOutcome> {
  const outcome = await context.client.answerPeerCoordinator({ answer: 'deny', registration: context.registration });
  if (!outcome.ok) return { ok: false, message: notTurnedOff(callFailure(outcome, LACKS_COORDINATOR)) };
  const answer = outcome.result;
  context.out.success(sentence(answer.coordinator));
  const removed = answer.removed.length;
  if (removed > 0) context.out.info(`${removed === 1 ? 'Its one grant here was' : `Its ${removed} grants here were`} removed.`);
  if (answer.releasedWaiting > 0) {
    const what = answer.releasedWaiting === 1 ? 'One message' : `${answer.releasedWaiting} messages`;
    context.out.info(
      `${what} from the account's coordinator ${answer.releasedWaiting === 1 ? 'was' : 'were'} released by a human and still ` +
        `${answer.releasedWaiting === 1 ? 'waits' : 'wait'} to be delivered here: a release stands. Stop one with: afx inbox dismiss <id>`,
    );
  }
  return { ok: true, answer };
}

// ===========================================================================
// At afx tower connect
// ===========================================================================

/** What connect's coordinator part reads and writes. It has no terminal: it asks nothing. */
export interface ConnectConsentDeps {
  out: ConsentOutput;
  client: ConsentClient;
  /** The listing, read with the key just written. */
  readListing: () => Promise<ListingAtConnect>;
  clock?: TakeUpClock;
}

export interface ConnectConsentInput extends ConnectAnswerOptions {
  /** The registration just written. */
  registration: PeerRegistrationView;
  /** This Tower's name, as Codev Cloud gave it. */
  towerName: string;
}

/** Why the running Tower could not take a no, as a sentence. */
function cannotTakeNo(tower: Exclude<TowerAtConnect, { kind: 'ready' }>): string {
  switch (tower.kind) {
    case 'not-running':
      return 'Tower is not running.';
    case 'older':
      return olderTowerError(LACKS_COORDINATOR);
    case 'not-taken-up':
      return `Tower did not take up the new registration within ${TAKE_UP_TIMEOUT_MS / 1000} seconds (${tower.why}).`;
  }
}

/**
 * The coordinator part of `afx tower connect`, after the key is written and Tower signalled: one
 * line, in the spec's order. Returns the exit status: 1 only for a `--deny-coordinator` that could
 * not be carried out. The connection itself stands whatever this returns.
 */
export async function coordinatorAtConnect(input: ConnectConsentInput, deps: ConnectConsentDeps): Promise<0 | 1> {
  const out = deps.out;
  const listing = await deps.readListing();
  if (input.denyCoordinator !== true && listing.kind === 'self') {
    out.info(SELF_SENTENCE);
    return 0;
  }
  const tower = await towerAtConnect(deps.client, input.registration, deps.clock);
  if (input.denyCoordinator === true) {
    if (tower.kind !== 'ready') {
      out.error(notTurnedOff(cannotTakeNo(tower)));
      return 1;
    }
    const outcome = await carryOutDeny(
      { client: deps.client, out, registration: input.registration },
      (coordinator) => connectLine(listing, coordinator, ROLE_SUBJECT),
    );
    if (outcome.ok) return 0;
    out.error(outcome.message);
    return 1;
  }
  if (tower.kind !== 'ready') {
    out.info(towerCannotSayLine(tower.kind));
    return 0;
  }
  out.info(connectLine(listing, tower.state));
  return 0;
}
