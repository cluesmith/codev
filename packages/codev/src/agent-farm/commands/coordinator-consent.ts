/**
 * The coordinator question (Spec 2125 sections 4 and 5): asked at `afx tower connect` and by
 * `afx peer coordinator allow`, and the no of `afx peer coordinator deny`.
 *
 * A person says yes or no on the machine. The question is asked only when stdin and stdout are
 * both terminals; off a terminal, an explicit option answers it, and without one nothing is
 * assumed. A yes or a no is carried out by one call to the running Tower, naming the registration
 * the answer was given under, which Tower refuses unless it holds that one now.
 *
 * Section 5's table is {@link decideAtConnect}: one ordered decision function, the first row that
 * applies deciding. Everything it reads (the listing just fetched, the running Tower's answer, the
 * options and whether this is a terminal) is passed in, so each row is a unit test. The I/O around
 * it (the input and output streams, whether they are terminals, the Tower client, the listing
 * fetch and the clock) is injected the same way.
 *
 * Role files and skills tell agents never to answer the question, never to pass
 * `--allow-coordinator` and never to run `afx peer coordinator allow`. As with `afx peer grant`
 * that is a convention, not a barrier (Spec 1940, Decision 9).
 */

import * as readline from 'node:readline';
import type { PeerCoordinatorAnswerResponse, PeerCoordinatorResponse, PeerListing, PeerRegistrationView } from '@cluesmith/codev-types';
import type { PeerRouteResult, TowerClient as SdkTowerClient } from '@cluesmith/codev-sdk/tower-client';
import { CloudClient } from '../peer/cloud-client.js';
import { listingCoordinator, speaksOfRoles } from '../peer/contract.js';
import { COORDINATOR_ALLOW_COMMAND, STILL_REFUSED_LINE } from '../peer/coordinator-words.js';
import { HUMAN_APPROVAL_FLAG } from '../peer/switch.js';
import { olderTowerError } from '../utils/older-tower.js';

/** The Tower calls the question makes. */
export type ConsentClient = Pick<SdkTowerClient, 'getPeerCoordinator' | 'answerPeerCoordinator'>;

/** Where the question is asked, and whether it may be. */
export interface ConsentIO {
  input: NodeJS.ReadableStream;
  output: NodeJS.WritableStream;
  /** Are stdin and stdout both terminals? Only then is the question asked. */
  isInteractive: () => boolean;
}

/** Where the lines around the question go. */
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

export const ALLOW_COORDINATOR_OPTION = '--allow-coordinator';
export const DENY_COORDINATOR_OPTION = '--deny-coordinator';

// ===========================================================================
// The words
// ===========================================================================

/** The question's text, without its last line (`Allow? [y/N]`), for a coordinator named `name`. */
export function questionLines(name: string): string[] {
  return [
    `Your Codev Cloud account has a coordinator: the Tower '${name}'.`,
    "Allow the account's coordinator to:",
    '  - send messages to every architect on this Tower. They arrive in the architects\' prompts without',
    '    waiting for your release, and an architect may act on them as on any instruction: run',
    '    commands, read and change files, start builders.',
    "  - read this Tower's status: its workspaces and agents, builders' phases and gates, load, memory,",
    "    disk, harness sign-in and the Machine Manager's state",
    "  - read the questions waiting for your ruling in each workspace's decisions file, and their rulings",
    'Builders, shells and the Machine Manager cannot be messaged. The reads return only the above:',
    'never terminal contents, transcripts, messages, or any other file contents.',
    'The permission belongs to whichever Tower your account names as its coordinator, now or later.',
  ];
}

export const QUESTION_PROMPT = 'Allow? [y/N] ';

/** Said beside what the role may do while the switch is off, when nothing arrives. */
export const REMOTE_OFF_NOTE = 'Remote messaging is off on this Tower: nothing arrives until a human turns it on with: afx peer on';

/** The confirmation `afx peer coordinator deny` asks at a terminal. */
export const DENY_CONFIRMATION =
  "Remove every permission of the account's coordinator here, and record that you said no? [y/N] ";

/** Only `y` or `yes`, in any case, is a yes; Enter, anything else and end of input are a no. */
export function isYes(answer: string | null): boolean {
  return answer !== null && /^(y|yes)$/i.test(answer.trim());
}

/** The role and the Tower holding it, at the start of a sentence. */
function coordinatorNamed(name: string | null): string {
  return name === null ? "The account's coordinator" : `The account's coordinator (now ${name})`;
}

/** "The account's coordinator (now mbp) may read this Tower; may not message it or read decisions." */
export function mayNowLine(name: string | null, maySentence: string): string {
  return `${coordinatorNamed(name)} ${maySentence}.`;
}

/** What a failed call to the running Tower is, as a sentence. */
function callFailure(outcome: Exclude<PeerRouteResult<unknown>, { ok: true }>, lacks: string): string {
  if (outcome.notRunning) return 'Tower is not running.';
  if (outcome.unknownRoute) return olderTowerError(lacks);
  return /[.!?]$/.test(outcome.error) ? outcome.error : `${outcome.error}.`;
}

// ===========================================================================
// What connect learns, and section 5's table
// ===========================================================================

/** The listing connect reads with the new key, as section 5's rows need it. */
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

/** The running Tower, as connect finds it once a coordinator is named. */
export type TowerAtConnect =
  | { kind: 'ready'; state: PeerCoordinatorResponse }
  | { kind: 'not-running' }
  | { kind: 'older' }
  /** It answered, but did not name the registration just written within {@link TAKE_UP_TIMEOUT_MS}. */
  | { kind: 'not-taken-up'; why: string };

export interface ConnectAnswerOptions {
  allowCoordinator?: boolean;
  denyCoordinator?: boolean;
}

/** What section 5's first applying row says to do. */
export type ConnectAction =
  /** No coordinator (or no roles, or no relay): ask nothing, grant nothing. `note` with `--allow-coordinator`. */
  | { kind: 'nothing'; note: string | null }
  | { kind: 'self' }
  | { kind: 'unreadable'; why: string }
  /** A coordinator is named: the running Tower must be checked before anything is asked. */
  | { kind: 'check-tower' }
  | { kind: 'tower-unavailable'; tower: Exclude<TowerAtConnect, { kind: 'ready' }>; exitCode: 0 | 1 }
  /** The whole yes bundle exists: say what it may do, and that the switch is off when it is. */
  | { kind: 'whole'; name: string; maySentence: string; remoteMessaging: 'on' | 'off' }
  /** A person already said no under this registration: ask nothing. */
  | { kind: 'denied-before'; name: string; answeredAt: number }
  /** `name`: the coordinator the listing names; `partial`: what it may do already, if anything. */
  | { kind: 'ask'; name: string; partial: string | null }
  | { kind: 'allow'; name: string; partial: string | null }
  | { kind: 'deny' }
  /** Off a terminal with neither option: never assume. */
  | { kind: 'refuse'; name: string; partial: string | null };

/**
 * Section 5's table, in order: the first row that applies decides. `tower` is `null` until the
 * running Tower has been checked, which is done only once a coordinator is named, so a person is
 * never asked a question whose answer cannot be stored.
 *
 * Two readings beyond the table's words: `--deny-coordinator` is carried out even when the whole
 * bundle exists (a person's explicit no is never ignored), and a no a person already gave under
 * this registration is not asked again, as `--reauth` keeps the registration.
 */
export function decideAtConnect(
  listing: ListingAtConnect,
  tower: TowerAtConnect | null,
  options: ConnectAnswerOptions,
  interactive: boolean,
): ConnectAction {
  const optionGiven = options.allowCoordinator === true || options.denyCoordinator === true;
  if (listing.kind === 'none' || listing.kind === 'not-said' || listing.kind === 'no-relay') {
    return { kind: 'nothing', note: options.allowCoordinator === true ? 'Your account has no coordinator; nothing was granted.' : null };
  }
  if (listing.kind === 'self') return { kind: 'self' };
  if (listing.kind === 'unreadable') return { kind: 'unreadable', why: listing.why };
  if (tower === null) return { kind: 'check-tower' };
  if (tower.kind !== 'ready') return { kind: 'tower-unavailable', tower, exitCode: optionGiven ? 1 : 0 };
  const state = tower.state;
  const name = listing.name;
  if (options.denyCoordinator === true) return { kind: 'deny' };
  if (hasWholeBundle(state)) return { kind: 'whole', name, maySentence: state.maySentence, remoteMessaging: state.remoteMessaging };
  if (!optionGiven && state.access.why === 'denied' && state.access.since !== null) {
    return { kind: 'denied-before', name, answeredAt: state.access.since };
  }
  const somethingGranted = state.may.message !== null || state.may.read || state.may.readDecisions;
  const partial = somethingGranted ? state.maySentence : null;
  if (options.allowCoordinator === true) return { kind: 'allow', name, partial };
  if (interactive) return { kind: 'ask', name, partial };
  return { kind: 'refuse', name, partial };
}

/**
 * Does the role have everything a yes gives: the bundle by connecting (Spec 2402), or all of it
 * stored? Nothing would be added by asking.
 */
function hasWholeBundle(state: PeerCoordinatorResponse): boolean {
  if (state.access.why === 'connecting') return true;
  return state.access.why === 'this-machine' && state.may.message === 'every architect here' && state.may.read && state.may.readDecisions;
}

// ===========================================================================
// Reading the listing, and the running Tower
// ===========================================================================

/**
 * The listing as connect reads it, with the key just written (section 5): one call, from this
 * process, classified by the contract's reader. `relayStated` is false, as for a cloud this
 * registration has never heard from: a bodyless `404` is a cloud without a relay.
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

/** A listing read whole, as section 5's rows need it (by the rule the running Tower reads one). */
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
 * is a Tower that is not running; a `404` is one older than the question.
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
// Asking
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

/** Print the question's text and ask it; true only for a yes. */
export async function askQuestion(io: ConsentIO, out: Pick<ConsentOutput, 'line'>, name: string): Promise<boolean> {
  for (const line of questionLines(name)) out.line(line);
  return isYes(await askLine(io, QUESTION_PROMPT));
}

// ===========================================================================
// Carrying out an answer
// ===========================================================================

export interface AnswerContext {
  client: Pick<ConsentClient, 'answerPeerCoordinator'>;
  out: Pick<ConsentOutput, 'success' | 'info'>;
  registration: PeerRegistrationView;
}

/** What one answer call came to: Tower's answer, or why nothing was done, in words to print. */
export type AnswerOutcome = { ok: true; answer: PeerCoordinatorAnswerResponse } | { ok: false; message: string };

const LACKS_COORDINATOR = "cannot take an answer about the account's coordinator";

/** Carry out a yes: one call; on any failure nothing is granted, and the command to run is named. */
export async function carryOutAllow(context: AnswerContext): Promise<AnswerOutcome> {
  const outcome = await context.client.answerPeerCoordinator({ answer: 'allow', registration: context.registration, humanApproved: true });
  if (!outcome.ok) {
    return {
      ok: false,
      message: `Nothing was granted to the account's coordinator: ${callFailure(outcome, LACKS_COORDINATOR)} A person allows it with: ${COORDINATOR_ALLOW_COMMAND}`,
    };
  }
  const answer = outcome.result;
  const named = answer.coordinator.coordinator.state === 'named' ? answer.coordinator.coordinator.name : null;
  context.out.success(mayNowLine(named, answer.coordinator.maySentence));
  // A yes leaves the switch alone (Spec 2402): off always wins.
  if (answer.coordinator.remoteMessaging === 'off') context.out.info(STILL_REFUSED_LINE);
  return { ok: true, answer };
}

/**
 * Carry out a no: one call that removes the role's grants here and records it (Spec 2402: every
 * no is recorded). On a failure nothing is recorded, and the command to run is named.
 */
export async function carryOutDeny(context: AnswerContext, humanApproved: boolean): Promise<AnswerOutcome> {
  const outcome = await context.client.answerPeerCoordinator({ answer: 'deny', registration: context.registration, humanApproved });
  if (!outcome.ok) {
    return {
      ok: false,
      message: `Nothing was changed for the account's coordinator: ${callFailure(outcome, LACKS_COORDINATOR)} A person says no with: afx peer coordinator deny`,
    };
  }
  const answer = outcome.result;
  const removed = answer.removed.length;
  const removedText = removed === 0 ? '' : ` ${removed === 1 ? 'Its one grant here was' : `Its ${removed} grants here were`} removed.`;
  context.out.success(`Nothing is granted to the account's coordinator, and your no is recorded.${removedText}`);
  if (answer.releasedWaiting > 0) {
    const what = answer.releasedWaiting === 1 ? 'One message' : `${answer.releasedWaiting} messages`;
    context.out.info(
      `${what} from the account's coordinator ${answer.releasedWaiting === 1 ? 'was' : 'were'} released by a human and still ` +
        `${answer.releasedWaiting === 1 ? 'waits' : 'wait'} to be delivered here: a release stands. Stop one with: afx inbox dismiss <id>`,
    );
  }
  return { ok: true, answer };
}

/** An answer's exit status at connect: a failure is printed as an error. */
function exitOf(outcome: AnswerOutcome, out: Pick<ConsentOutput, 'error'>): 0 | 1 {
  if (outcome.ok) return 0;
  out.error(outcome.message);
  return 1;
}

// ===========================================================================
// At afx tower connect
// ===========================================================================

export interface ConnectConsentDeps {
  io: ConsentIO;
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

/**
 * The coordinator part of `afx tower connect`, after the key is written and Tower signalled.
 * Returns the exit status: non-zero only for the non-interactive case with a coordinator named,
 * a refused or failed answer call, or an option that could not be carried out. The connection
 * itself stands whatever this returns.
 */
export async function coordinatorAtConnect(input: ConnectConsentInput, deps: ConnectConsentDeps): Promise<0 | 1> {
  const listing = await deps.readListing();
  const interactive = deps.io.isInteractive();
  let action = decideAtConnect(listing, null, input, interactive);
  if (action.kind === 'check-tower') {
    const tower = await towerAtConnect(deps.client, input.registration, deps.clock);
    action = decideAtConnect(listing, tower, input, interactive);
  }
  const out = deps.out;
  const context: AnswerContext = { client: deps.client, out, registration: input.registration };
  switch (action.kind) {
    case 'nothing':
      if (action.note !== null) out.info(action.note);
      return 0;
    case 'self':
      out.info("This Tower is your account's coordinator.");
      return 0;
    case 'unreadable':
      out.warn(`Could not learn whether your account has a coordinator (${action.why}). A person can allow it later with: ${COORDINATOR_ALLOW_COMMAND}`);
      return 0;
    case 'check-tower':
      throw new Error('coordinator consent: the running Tower was checked and still not decided on');
    case 'tower-unavailable':
      out[action.exitCode === 0 ? 'warn' : 'error'](unavailableText(action.tower, input));
      return action.exitCode;
    case 'whole':
      out.info(mayNowLine(action.name, action.maySentence));
      if (action.remoteMessaging === 'off') out.info(REMOTE_OFF_NOTE);
      return 0;
    case 'denied-before':
      out.info(
        `A person at this machine said no to the account's coordinator (${action.name}) on ${new Date(action.answeredAt).toISOString()}. ` +
          `A person allows it with: ${COORDINATOR_ALLOW_COMMAND}`,
      );
      return 0;
    case 'deny':
      return exitOf(await carryOutDeny(context, true), out);
    case 'allow':
      if (action.partial !== null) out.info(mayNowLine(action.name, action.partial));
      for (const line of questionLines(action.name)) out.line(line);
      return exitOf(await carryOutAllow(context), out);
    case 'ask': {
      if (action.partial !== null) out.info(mayNowLine(action.name, action.partial));
      const yes = await askQuestion(deps.io, out, action.name);
      return exitOf(yes ? await carryOutAllow(context) : await carryOutDeny(context, true), out);
    }
    case 'refuse':
      if (action.partial !== null) out.info(mayNowLine(action.name, action.partial));
      out.info(`Tower '${input.towerName}' is connected.`);
      out.error(
        `Your account has a coordinator (${action.name}), and this was not run at a terminal, so the question was not asked and nothing was granted. ` +
          `A person answers it with ${ALLOW_COORDINATOR_OPTION} ${HUMAN_APPROVAL_FLAG} or ${DENY_COORDINATOR_OPTION}, ` +
          `or later with: ${COORDINATOR_ALLOW_COMMAND}`,
      );
      return 1;
  }
}

/** Why the question was not asked, when the running Tower cannot store its answer. */
function unavailableText(tower: Exclude<TowerAtConnect, { kind: 'ready' }>, options: ConnectAnswerOptions): string {
  const option = options.allowCoordinator === true ? ALLOW_COORDINATOR_OPTION : options.denyCoordinator === true ? DENY_COORDINATOR_OPTION : null;
  const notCarried = option === null ? '' : ` ${option} could not be carried out.`;
  switch (tower.kind) {
    case 'not-running':
      return `Tower is not running here, so the coordinator question was not asked.${notCarried} Once Tower is running, a person allows it with: ${COORDINATOR_ALLOW_COMMAND}`;
    case 'older':
      return `The coordinator question was not asked.${notCarried} ${olderTowerError("cannot take an answer about the account's coordinator")} Then a person allows it with: ${COORDINATOR_ALLOW_COMMAND}`;
    case 'not-taken-up':
      return `Tower did not take up the new registration within ${TAKE_UP_TIMEOUT_MS / 1000} seconds (${tower.why}), so the coordinator question was not asked.${notCarried} Once it has, a person allows it with: ${COORDINATOR_ALLOW_COMMAND}`;
  }
}
