/**
 * `afx peer on|off|list|grants|grant|revoke|limits|show|log` (Spec 1967; approved spec
 * Decisions 6 and 9).
 *
 * The receiving Tower's own decisions about who may message whom, the list of my other
 * Towers, what one of them lets this Tower message (`show`, which asks that Tower), and the
 * record of cross-Tower attempts (`log`, which never shows a body).
 * Tower holds the switch, the grants and the peer list and makes every check; these
 * commands only ask it, and print what it answered.
 *
 * Two of them widen trust and are a human's: `afx peer on` and `afx peer grant` take
 * `--a-human-explicitly-approved-this`, the flag `porch approve` takes. Without it they
 * refuse before asking Tower, and Tower refuses again if asked. `off` and `revoke` only
 * narrow access and take no flag.
 *
 * A grant's subject is one of my other Towers, or the account's coordinator role
 * (`--coordinator`, Spec 2125); its capability is mail (recipients, a mode), `--read` or
 * `--read-decisions`. `afx peer coordinator` shows the role here; `allow` asks the coordinator
 * question (a human's answer) and `deny` removes the role's grants, recording a person's no.
 *
 * Each command throws on a refusal, with the message to print; the CLI wrapper prints it
 * and exits non-zero.
 */

import {
  REMOTE_REFUSED_ERROR,
  type PeerArchitectsReach,
  type PeerListJson,
  type PeerSenderCheck,
  type PeerShowAddressJson,
  type PeerShowJson,
  type PeerShowResponse,
  type RemoteSendRefusal,
  type PeerCloudRelay,
  PeerCoordinatorAnswerLogView,
  PeerCoordinatorChangeView,
  PeerCoordinatorVia,
  PeerCoordinatorResponse,
  PeerGrantChange,
  PeerGrantModeName,
  PeerGrantSubjectView,
  PeerGrantView,
  PeerListedTowerView,
  PeerLogEntry,
  PeerLogResponse,
  PeerMarkView,
  PeerShownAddress,
  PeerSwitchReport,
  PeerSwitchResponse,
  PeerTowerNamed,
  PeerTowersResponse,
} from '@cluesmith/codev-types';
import type { PeerRouteFailure, PeerRouteResult, TowerClient as SdkTowerClient } from '@cluesmith/codev-sdk/tower-client';
import { parseAddress } from '@cluesmith/codev-sdk/address';
import { getTowerClient } from '../lib/tower-client.js';
import { logger } from '../utils/logger.js';
import { olderTowerError } from '../utils/older-tower.js';
import { HUMAN_APPROVAL_FLAG } from '../peer/switch.js';
import { COORDINATOR_ALLOW_COMMAND, answerViaWords } from '../peer/coordinator-words.js';
import {
  DENY_CONFIRMATION,
  REMOTE_OFF_NOTE,
  askLine,
  askQuestion,
  carryOutAllow,
  carryOutDeny,
  isYes,
  mayNowLine,
  processConsentIO,
  questionLines,
  type ConsentIO,
} from './coordinator-consent.js';

/** The Tower calls these commands make. */
export type PeerClient = Pick<
  SdkTowerClient,
  | 'getPeerSwitch'
  | 'setPeerSwitch'
  | 'getPeerGrants'
  | 'addPeerGrants'
  | 'revokePeerGrants'
  | 'getPeerLimits'
  | 'getPeerTowers'
  | 'getPeerShow'
  | 'getPeerLog'
  | 'getPeerCoordinator'
  | 'answerPeerCoordinator'
>;

/** Where the commands print. */
export interface PeerOutput {
  success(message: string): void;
  info(message: string): void;
  warn(message: string): void;
  line(text: string): void;
}

export interface PeerDeps {
  client: PeerClient;
  out: PeerOutput;
  /** The terminal `afx peer coordinator allow|deny` asks at; the process's own by default. */
  io?: ConsentIO;
}

export interface PeerPortOption {
  port?: number;
}

/** `afx peer list` and `afx peer show` take `--json` (Issue #2263). */
export interface PeerJsonOption {
  json?: boolean;
}

/**
 * A refusal under `--json` that is still an answer: `afx peer show`'s, which says whether this Tower
 * can reach that Tower's architects. The CLI prints {@link json} as the command's one object, the
 * words on stderr, and exits 1, as the refusal does without `--json`.
 */
export class PeerJsonRefusal extends Error {
  constructor(message: string, readonly json: PeerShowJson) {
    super(message);
    this.name = 'PeerJsonRefusal';
  }
}

function defaultDeps(options: PeerPortOption): PeerDeps {
  return {
    client: getTowerClient(options.port),
    out: {
      success: (m) => logger.success(m),
      info: (m) => logger.info(m),
      warn: (m) => logger.warn(m),
      line: (t) => console.log(t),
    },
  };
}

/** The answer, or the refusal as a thrown Error with words a person can act on. */
function answerOf<T>(outcome: PeerRouteResult<T>, lacks: string): T {
  if (outcome.ok) return outcome.result;
  return refuse(outcome, lacks);
}

/** A failed call as a thrown Error with words a person can act on. */
function refuse(outcome: PeerRouteFailure, lacks: string): never {
  if (outcome.notRunning) throw new Error('Tower is not running. Start it with: afx tower start');
  if (outcome.unknownRoute) throw new Error(olderTowerError(lacks));
  throw new Error(outcome.error);
}

/** How this Tower is named in what the commands print. */
function thisTower(towerName: string | null): string {
  return towerName ?? 'this Tower';
}

const GRANT_HINT = 'afx peer grant <tower> <recipients>';

/** The words that name the account's coordinator role (Spec 2125). */
const COORDINATOR_WORDS = "the account's coordinator";

function modeText(mode: PeerGrantModeName | null): string {
  if (mode === null) return '';
  return mode === 'hold' ? 'hold for release' : 'deliver';
}

/** Who a grant is for, as a listing prints it: the Tower's name, or the role and the Tower holding it now. */
function subjectLabel(grant: PeerGrantView): string {
  if (grant.subject === 'coordinator') {
    return grant.coordinatorNow === null ? COORDINATOR_WORDS : `${COORDINATOR_WORDS}, now ${grant.coordinatorNow}`;
  }
  return grant.peerName ?? grant.peerTowerId ?? '?';
}

/** The role, at the start of a sentence, with the Tower holding it when this Tower knows it. */
function coordinatorSentence(subject: PeerGrantSubjectView): string {
  if (subject.kind !== 'coordinator') throw new Error(`peer: expected the coordinator as the subject, got a ${subject.kind}`);
  return subject.now === null ? "The account's coordinator" : `The account's coordinator (now ${subject.now})`;
}

/** Is this a read grant (Spec 2125)? Every other grant is mail. */
function isReadGrant(grant: PeerGrantView): boolean {
  return grant.capability === 'read' || grant.capability === 'read-decisions';
}

/** A time as the commands print it. */
function at(epochMs: number): string {
  return new Date(epochMs).toISOString();
}

// ===========================================================================
// afx peer on / off
// ===========================================================================

/**
 * Released mail is the owner's decision about each message, so neither the switch nor a
 * grant takes it back (the architect's ruling, 2026-11-27T04:51Z). `off` and `revoke` say how
 * much of it still waits to be delivered, and how one is stopped. `null` when none waits.
 */
export function releasedWaitingNote(count: number, from: string): string | null {
  if (count === 0) return null;
  const what = count === 1 ? 'One message' : `${count} messages`;
  const verb = count === 1 ? 'was' : 'were';
  return `${what} ${from} ${verb} released by a human and still ${count === 1 ? 'waits' : 'wait'} to be delivered here: a release stands. Stop one with: afx inbox dismiss <id>`;
}

/**
 * What the commands add when a switch change could not be told to Codev Cloud now. The
 * usual case, a report under way, and the cases with nothing to tell, print nothing.
 */
function reportNote(report: PeerSwitchReport | null): string | null {
  switch (report) {
    case 'tunnel-down':
      return "This Tower's tunnel is down: Codev Cloud learns of the change when it reconnects.";
    case 'failed':
      return 'Codev Cloud could not be told of the change now (see the Tower log); it learns of it when the tunnel next connects.';
    case 'reporting':
    case 'not-connected':
    case 'no-relay':
    case null:
      return null;
  }
}

export interface PeerOnOptions extends PeerPortOption {
  humanApproved?: boolean;
}

export async function peerOn(options: PeerOnOptions, deps: PeerDeps = defaultDeps(options)): Promise<void> {
  if (options.humanApproved !== true) {
    throw new Error(`Turning remote messaging on is a human's decision. A human runs: afx peer on ${HUMAN_APPROVAL_FLAG}`);
  }
  const answer: PeerSwitchResponse = answerOf(
    await deps.client.setPeerSwitch({ state: 'on', humanApproved: true }),
    'has no remote-messaging switch',
  );
  const name = thisTower(answer.towerName);
  const grants =
    answer.grantCount === 0
      ? 'No Tower may message it yet. Allow one with: afx peer grant <tower> …'
      : `${answer.grantCount === 1 ? 'One grant applies' : `${answer.grantCount} grants apply`}: afx peer grants`;
  deps.out.success(
    answer.changed ? `Remote messaging is on for ${name}. ${grants}` : `Remote messaging was already on for ${name}. ${grants}`,
  );
  const note = reportNote(answer.cloudReport);
  if (note !== null) deps.out.info(note);
}

export async function peerOff(options: PeerPortOption, deps: PeerDeps = defaultDeps(options)): Promise<void> {
  const answer = answerOf(await deps.client.setPeerSwitch({ state: 'off' }), 'has no remote-messaging switch');
  const name = thisTower(answer.towerName);
  if (!answer.changed) {
    deps.out.success(`Remote messaging was already off for ${name}.`);
    return;
  }
  deps.out.success(`Remote messaging is off for ${name}. It sends nothing to other Towers and accepts nothing from them.`);
  const note = reportNote(answer.cloudReport);
  if (note !== null) deps.out.info(note);
  const released = releasedWaitingNote(answer.releasedWaiting ?? 0, 'from other Towers');
  if (released !== null) deps.out.info(released);
}

// ===========================================================================
// afx peer list
// ===========================================================================

/** What one Tower may message here, as the list prints it: its mail grants, or nothing. */
function mayMessageText(tower: PeerListedTowerView): string {
  if (tower.mayMessage.length === 0) return 'nothing';
  return tower.mayMessage.map((g) => `${g.recipient} (${modeText(g.mode)})`).join(', ');
}

/** What a mark on a peer says, as `afx peer list` and `afx peer log` print it (G10, G12, G15). */
export function markText(mark: PeerMarkView): string {
  switch (mark.mark) {
    case 'not-verifying':
      return `not verifying: its last ${mark.run} messages from here were not verified there, since ${at(mark.since)}. The two Towers may disagree about the contract; this Tower keeps retrying at the capped interval.`;
    case 'cloud-error':
      return `cloud error: Codev Cloud failed the last ${mark.run} messages to it, since ${at(mark.since)}, as it cannot build a valid statement for this pair. This Tower keeps retrying at the capped interval.`;
    case 'clock-out-of-range':
      return `clock out of range: it refused a message from here as clock-skew at ${at(mark.lastAt)}. Its clock may be wrong (Codev Cloud's clock is the reference); this Tower keeps retrying.`;
  }
}

/** What R's clock surface says (G12): this Tower's own clock may be out of range. `null` when it is not. */
export function clockNote(clockSkewSince: number | null | undefined): string | null {
  if (clockSkewSince === null || clockSkewSince === undefined) return null;
  return `This Tower's clock may be out of range: it refused a request from another Tower as clock-skew at ${at(clockSkewSince)}, and Codev Cloud's clock is the reference. Check this machine's clock.`;
}

/** What one Tower may read here by its own grants (Spec 2125), as the list adds it; empty when nothing. */
function mayReadText(tower: PeerListedTowerView): string {
  const reads = tower.mayRead ?? [];
  return reads.length === 0 ? '' : `; may read: ${reads.map((g) => g.recipient).join(', ')}`;
}

/**
 * One line per Tower, in aligned columns: name, owner, the online hint, what it may message and
 * read here. The account's coordinator gets a second line: what it may do here as the coordinator.
 */
export function towerLines(towers: readonly PeerListedTowerView[]): string[][] {
  const rows = towers.map((t) => [t.name, 'you', t.online ? 'online' : 'offline', `may message this Tower: ${mayMessageText(t)}${mayReadText(t)}`]);
  const widths = [0, 1, 2].map((i) => Math.max(0, ...rows.map((r) => r[i].length)));
  return rows.map((r, i) => {
    const line = r.map((c, j) => (j < 3 ? c.padEnd(widths[j]) : c)).join('  ');
    const tower = towers[i];
    if (tower.coordinator !== true) return [line];
    return [line, `  * the account's coordinator: ${tower.asCoordinator ?? 'may not message or read this Tower'}`];
  });
}

/** The reminder's lines (Spec 2125 section 4), or none when it is not shown or Tower is older. */
export function reminderLines(reminder: string | null | undefined): string[] {
  return reminder === null || reminder === undefined ? [] : reminder.split('\n');
}

function relayNote(relay: PeerCloudRelay): string | null {
  if (relay.state !== 'none') return null;
  switch (relay.why) {
    case 'insecure':
      return "This Codev Cloud has no relay here: its server URL is plain http: on a host that is not this machine, so no peer call is made. Connect over https: with: afx tower connect --service <https://…>";
    case 'unsupported':
      return "This Codev Cloud's relay speaks no protocol version this Tower speaks: remote messaging is unavailable.";
    case 'malformed':
      return "This Codev Cloud's relay was not in the expected form: remote messaging is unavailable.";
    case 'stated-none':
    case 'old-cloud':
    case null:
      return 'This Codev Cloud has no relay: remote messaging is unavailable.';
  }
}

/** Why the list shown is not a fresh one, and what to do; `null` when it is fresh or recent enough. */
function listingNote(answer: PeerTowersResponse): string | null {
  const { problem, refreshedAt, retryAfterSec } = answer.listing;
  const from = refreshedAt === null ? 'and this Tower has not listed its peers yet' : `this is the list from ${at(refreshedAt)}`;
  const lastList = refreshedAt === null ? '' : `; the Towers above are from its last list, at ${at(refreshedAt)}`;
  switch (problem) {
    case 'not-connected':
      return `This Tower is not connected to Codev Cloud${lastList}. Connect it with: afx tower connect`;
    case 'not-registered':
      return `This Tower's registration was removed from Codev Cloud${lastList}. Register it again with: afx tower connect --reauth`;
    case 'registration-changed':
      return "This Tower's Codev Cloud registration changed while its peer list was fetched. List again: afx peer list";
    case 'unauthenticated':
      return `Codev Cloud refused this Tower's key; ${from}. Run: afx tower connect --reauth`;
    case 'cloud-unreachable':
      return `Codev Cloud is unreachable; ${from}.`;
    case 'rate-limited':
      return `Codev Cloud is limiting this Tower's calls; ${from}.${retryAfterSec === null ? '' : ` Try again in ${retryAfterSec} s.`}`;
    case 'bad-listing':
      return `Codev Cloud's peer list was not in the expected form (see the Tower log); ${from}.`;
    case 'no-relay':
    case 'recent':
    case null:
      return null;
  }
}

/**
 * `afx peer list`: whether remote messaging is on here, then each of my other Towers with
 * the online hint and what it may message here. It works whatever the switch says, so the
 * owner can see what turning it on will involve.
 */
export async function peerList(options: PeerPortOption & PeerJsonOption, deps: PeerDeps = defaultDeps(options)): Promise<void> {
  const answer = answerOf(await deps.client.getPeerTowers(), 'has no peer list');
  if (options.json) {
    deps.out.line(JSON.stringify(peerListJson(answer)));
    return;
  }
  deps.out.line(answer.remoteMessaging === 'on' ? 'Remote messaging: on' : 'Remote messaging: off — a human turns it on with: afx peer on');
  const lines = towerLines(answer.towers);
  answer.towers.forEach((tower, i) => {
    for (const line of lines[i]) deps.out.line(line);
    // A mark shows while it is set: a Tower older than this CLI sends none.
    for (const mark of tower.marks ?? []) deps.out.line(`  ! ${markText(mark)}`);
  });
  if (answer.towers.length === 0 && answer.listing.refreshedAt !== null) deps.out.line('No other Towers are on your Codev Cloud account.');

  const notes = [listingNote(answer), relayNote(answer.relay)];
  if (answer.tunnel === 'down' && answer.listing.problem !== 'not-connected' && answer.listing.problem !== 'not-registered') {
    notes.push("This Tower's own tunnel is down: it can send, but cannot receive; messages for it wait at their senders.");
  }
  notes.push(clockNote(answer.clockSkewSince));
  for (const note of notes) if (note !== null) deps.out.info(note);
  for (const line of reminderLines(answer.coordinatorReminder)) deps.out.warn(line);
}

// ===========================================================================
// afx peer coordinator [allow | deny] (Spec 2125 section 4)
// ===========================================================================

const LACKS_COORDINATOR = "knows nothing of the account's coordinator";

const NOT_CONNECTED =
  "This Tower is not connected to Codev Cloud, so no grant to the account's coordinator applies here. Connect it with: afx tower connect";

/** Who the account's coordinator is, as this Tower last learned it. */
function whoLine(state: PeerCoordinatorResponse): string {
  const from = state.listedAt === null ? '' : ` (from this Tower's peer list at ${at(state.listedAt)})`;
  switch (state.coordinator.state) {
    case 'named':
      return `The account's coordinator: ${state.coordinator.name}${from}.`;
    case 'self':
      return "This Tower is your account's coordinator.";
    case 'none':
      return `Your account has no coordinator${from}.`;
    case 'not-said':
      return state.listedAt === null
        ? 'This Tower has not listed its peers under its current registration, so it does not know whether your account has a coordinator. List them with: afx peer list'
        : `Codev Cloud does not say whether your account has a coordinator${from}: it is older than coordinators.`;
  }
}

/**
 * Which way an answer came, as the words after a comma (Spec 2388). A role grant's answer is made
 * only with `afx peer grant --coordinator`, which the line already names, so its way is "at this
 * machine" alone.
 */
function answerWay(answer: PeerCoordinatorAnswerLogView['answer'], via: PeerCoordinatorVia): string {
  return answer === 'grant' && via === 'command' ? 'at this machine' : answerViaWords(via);
}

/**
 * Whether, and how, a person answered under the registration Tower holds now, and which way the
 * answer came when Tower knows it (not for an answer recorded before it kept the way, nor from an
 * older Tower).
 */
function answerLine(state: PeerCoordinatorResponse): string {
  const answer = state.answer;
  if (answer === null) return 'No person has answered for the account\'s coordinator under this registration.';
  const when = at(answer.answeredAt);
  const way = answer.via === undefined || answer.via === null ? '' : `, ${answerWay(answer.answer, answer.via)}`;
  switch (answer.answer) {
    case 'allow':
      return `A person allowed it at ${when}${way}.`;
    case 'deny':
      return `A person said no at ${when}${way}.`;
    case 'grant':
      return `A person chose what it may do (afx peer grant --coordinator) at ${when}${way}.`;
  }
}

/** Is any of the role's grants in force here now? */
function mayAnything(state: PeerCoordinatorResponse): boolean {
  return state.may.message !== null || state.may.read || state.may.readDecisions;
}

/**
 * The lines `afx peer coordinator` prints: who the coordinator is, what it may do here now,
 * whether a person has answered, and the reminder while it shows.
 */
export function coordinatorLines(state: PeerCoordinatorResponse): string[] {
  if (state.registration === null) return [NOT_CONNECTED];
  const lines = [whoLine(state)];
  const named = state.coordinator.state === 'named' ? state.coordinator.name : null;
  if (named !== null || mayAnything(state)) lines.push(mayNowLine(named, state.maySentence));
  if (mayAnything(state) && state.remoteMessaging === 'off') lines.push(REMOTE_OFF_NOTE);
  lines.push(answerLine(state));
  lines.push(...reminderLines(state.reminder));
  return lines;
}

export async function peerCoordinator(options: PeerPortOption, deps: PeerDeps = defaultDeps(options)): Promise<void> {
  const state = answerOf(await deps.client.getPeerCoordinator(), LACKS_COORDINATOR);
  for (const line of coordinatorLines(state)) deps.out.line(line);
}

export interface PeerCoordinatorAnswerOptions extends PeerPortOption {
  humanApproved?: boolean;
}

/**
 * The coordinator here, with the listing fetched again first (within the call budget): the role
 * may have been given, moved or cleared since the cached listing, and the question names the
 * Tower holding it now. Refused when this Tower is not connected.
 */
async function connectedCoordinator(deps: PeerDeps): Promise<PeerCoordinatorResponse & { registration: NonNullable<PeerCoordinatorResponse['registration']> }> {
  const state = answerOf(await deps.client.getPeerCoordinator({ refresh: true }), LACKS_COORDINATOR);
  const registration = state.registration;
  if (registration === null) throw new Error(NOT_CONNECTED);
  return { ...state, registration };
}

/**
 * `afx peer coordinator allow`: at a terminal, the connect question's text and the question; off
 * one, a human's flag. A yes does what connect's yes does. A no here changes nothing.
 */
export async function peerCoordinatorAllow(options: PeerCoordinatorAnswerOptions, deps: PeerDeps = defaultDeps(options)): Promise<void> {
  const io = deps.io ?? processConsentIO();
  const humanApproved = options.humanApproved === true;
  if (!humanApproved && !io.isInteractive()) {
    throw new Error(
      `Allowing the account's coordinator is a human's decision. At a terminal a person runs: ${COORDINATOR_ALLOW_COMMAND}. ` +
        `Elsewhere a human runs: ${COORDINATOR_ALLOW_COMMAND} ${HUMAN_APPROVAL_FLAG}`,
    );
  }
  const state = await connectedCoordinator(deps);
  const named = state.coordinator;
  if (named.state === 'self') throw new Error("This Tower is your account's coordinator: there is no other coordinator to allow.");
  if (named.state !== 'named') {
    throw new Error(`${whoLine(state).replace(/\.$/, '')}: nothing was granted.`);
  }
  if (state.bundleWhole && state.remoteMessaging === 'on') {
    deps.out.success(`${mayNowLine(named.name, state.maySentence)} Nothing to add.`);
    return;
  }
  if (mayAnything(state)) deps.out.info(mayNowLine(named.name, state.maySentence));
  if (humanApproved) {
    for (const line of questionLines(named.name)) deps.out.line(line);
  } else if (!(await askQuestion(io, deps.out, named.name))) {
    deps.out.info(`Nothing was changed. A person who means no records it with: afx peer coordinator deny`);
    return;
  }
  const outcome = await carryOutAllow({ client: deps.client, out: deps.out, registration: state.registration });
  if (!outcome.ok) throw new Error(outcome.message);
}

/**
 * `afx peer coordinator deny`: removes every grant of the role here. A person's no is recorded:
 * at a terminal after a confirmation, off one with the human's flag. Without either, access is
 * removed and no answer is recorded, so the reminder stays.
 */
export async function peerCoordinatorDeny(options: PeerCoordinatorAnswerOptions, deps: PeerDeps = defaultDeps(options)): Promise<void> {
  const io = deps.io ?? processConsentIO();
  const state = answerOf(await deps.client.getPeerCoordinator(), LACKS_COORDINATOR);
  if (state.registration === null) throw new Error(NOT_CONNECTED);
  let humanApproved = options.humanApproved === true;
  if (!humanApproved && io.isInteractive()) {
    if (!isYes(await askLine(io, DENY_CONFIRMATION))) {
      deps.out.info('Nothing was changed.');
      return;
    }
    humanApproved = true;
  }
  const outcome = await carryOutDeny({ client: deps.client, out: deps.out, registration: state.registration }, humanApproved);
  if (!outcome.ok) throw new Error(outcome.message);
}

// ===========================================================================
// afx peer grants
// ===========================================================================

export interface PeerGrantsOptions extends PeerPortOption {
  tower?: string;
}

/** Rows in aligned columns under a header, each line trimmed at its end. */
function table(header: string[], rows: string[][]): string[] {
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  const format = (cols: string[]) => cols.map((c, i) => c.padEnd(widths[i])).join('  ').trimEnd();
  return [format(header), ...rows.map(format)];
}

function matchesNothingText(grant: PeerGrantView): string {
  return grant.matchesNothing === null ? '' : `matches nothing: ${grant.matchesNothing}`;
}

/** The lines a set of mail grants prints as, one grant a line, in a fixed layout. */
export function grantLines(grants: readonly PeerGrantView[]): string[] {
  const rows = grants.map((g) => [
    subjectLabel(g),
    g.reaches === null ? g.recipient : `${g.recipient} (now ${g.reaches})`,
    modeText(g.mode),
    matchesNothingText(g),
  ]);
  return table(['TOWER', 'MAY MESSAGE', 'MODE', ''], rows);
}

/** The lines a set of read grants prints as (Spec 2125): who, and what it may read. Reads have no recipients and no mode. */
export function readGrantLines(grants: readonly PeerGrantView[]): string[] {
  return table(['TOWER', 'MAY READ', ''], grants.map((g) => [subjectLabel(g), g.recipient, matchesNothingText(g)]));
}

/** The key a grant's subject is grouped by. */
function subjectKey(grant: PeerGrantView): string {
  return grant.subject === 'coordinator' ? 'coordinator' : `tower ${grant.peerTowerId}`;
}

export async function peerGrants(options: PeerGrantsOptions, deps: PeerDeps = defaultDeps(options)): Promise<void> {
  const answer = answerOf(await deps.client.getPeerGrants(options.tower), 'has no grants');
  deps.out.line(
    answer.remoteMessaging === 'on'
      ? 'Remote messaging: on'
      : 'Remote messaging: off — no grant applies until a human turns it on with: afx peer on',
  );
  if (answer.grants.length === 0) {
    deps.out.line(
      options.tower === undefined
        ? `No grants: no Tower may message this Tower. Allow one with: ${GRANT_HINT}`
        : `No grants for ${options.tower}: it may not message this Tower. Allow it with: afx peer grant ${options.tower} <recipients>`,
    );
    return;
  }
  const mail = answer.grants.filter((g) => !isReadGrant(g));
  const reads = answer.grants.filter(isReadGrant);
  if (mail.length > 0) for (const line of grantLines(mail)) deps.out.line(line);
  if (reads.length > 0) for (const line of readGrantLines(reads)) deps.out.line(line);
  const mixed = new Set(
    mail.map(subjectKey).filter((key) => new Set(mail.filter((g) => subjectKey(g) === key).map((g) => g.mode)).size > 1),
  );
  if (mixed.size > 0) {
    deps.out.line('Where grants for one Tower overlap, its messages are held for release if any of them holds them.');
  }
}

// ===========================================================================
// afx peer grant / revoke
// ===========================================================================

export interface PeerRecipientOptions {
  addresses?: string[];
  workspace?: string;
  /** `--architects`: every architect of every workspace on this Tower. */
  architects?: boolean;
  all?: boolean;
}

/** The subject of a grant or revoke: one of my other Towers, or the account's coordinator role. */
export interface PeerSubjectOptions {
  tower?: string;
  coordinator?: boolean;
}

/** The read capabilities a grant or revoke names (Spec 2125). */
export interface PeerReadOptions {
  read?: boolean;
  readDecisions?: boolean;
}

export interface PeerGrantOptions extends PeerPortOption, PeerSubjectOptions, PeerRecipientOptions, PeerReadOptions {
  deliver?: boolean;
  hold?: boolean;
  humanApproved?: boolean;
}

/** `codev:architect:local, codev:architect:review`, `every architect in codev`, `everything`. */
function recipientsText(grants: readonly PeerGrantView[]): string {
  return grants.map((g) => g.recipient).join(', ');
}

function modeSentence(mode: PeerGrantModeName, now = false): string {
  const are = now ? 'are now' : 'are';
  return mode === 'hold' ? `Messages ${are} held for release.` : `Messages ${are} delivered directly.`;
}

function recipientsOf(options: PeerRecipientOptions): PeerRecipientOptions {
  const recipients: PeerRecipientOptions = {};
  if (options.addresses !== undefined && options.addresses.length > 0) recipients.addresses = options.addresses;
  if (options.workspace !== undefined) recipients.workspace = options.workspace;
  if (options.architects === true) recipients.architects = true;
  if (options.all === true) recipients.all = true;
  return recipients;
}

function readsOf(options: PeerReadOptions): PeerReadOptions {
  const reads: PeerReadOptions = {};
  if (options.read === true) reads.read = true;
  if (options.readDecisions === true) reads.readDecisions = true;
  return reads;
}

/** The subject as a request names it: exactly one of a Tower and `--coordinator`. */
function subjectOf(options: PeerSubjectOptions, command: 'grant' | 'revoke'): PeerSubjectOptions {
  const coordinator = options.coordinator === true;
  if ((options.tower === undefined) === !coordinator) {
    throw new Error(`Name one subject: one of your Towers (afx peer ${command} <tower> …), or the account's coordinator (afx peer ${command} --coordinator …).`);
  }
  return coordinator ? { coordinator: true } : { tower: options.tower };
}

/**
 * `<tower>` and the addresses as the command line read them, for a command that also takes
 * `--coordinator` (Spec 2125). With it the first word is an address when it is one: an address
 * always names its workspace (`codev:architect`, `codev:architect:local`). A word that is not one
 * is a Tower named beside `--coordinator`, both subjects, which {@link subjectOf} refuses.
 */
export function subjectFromWords(
  tower: string | undefined,
  addresses: readonly string[],
  coordinator: boolean,
): PeerSubjectOptions & { addresses: string[] } {
  if (!coordinator) return { tower, addresses: [...addresses] };
  if (tower === undefined) return { coordinator: true, addresses: [...addresses] };
  if (tower.includes(':')) return { coordinator: true, addresses: [tower, ...addresses] };
  return { coordinator: true, tower, addresses: [...addresses] };
}

/** How a subject is written in a command a person can run. */
function subjectWord(options: PeerSubjectOptions): string {
  return options.coordinator === true ? '--coordinator' : (options.tower ?? '<tower>');
}

export async function peerGrant(options: PeerGrantOptions, deps: PeerDeps = defaultDeps(options)): Promise<void> {
  if (options.humanApproved !== true) {
    throw new Error(`Adding a grant is a human's decision. A human runs: afx peer grant ${subjectWord(options)} … ${HUMAN_APPROVAL_FLAG}`);
  }
  if (options.deliver === true && options.hold === true) {
    throw new Error('Choose one mode: --deliver (the default) or --hold, not both.');
  }
  const subject = subjectOf(options, 'grant');
  const recipients = recipientsOf(options);
  const mailNamed = Object.keys(recipients).length > 0;
  // A mode is for mail: sent with recipients (deliver unless --hold), or when one was asked for
  // without them, for Tower to refuse.
  const mode: PeerGrantModeName | undefined =
    options.hold === true ? 'hold' : options.deliver === true || mailNamed ? 'deliver' : undefined;
  const answer = answerOf(
    await deps.client.addPeerGrants({
      ...subject,
      ...recipients,
      ...readsOf(options),
      ...(mode === undefined ? {} : { mode }),
      humanApproved: true,
    }),
    'has no grants',
  );
  // A Tower's grants name it in `tower`, as every version of Tower answers; the role, in `subject`.
  const who = subject.coordinator === true ? coordinatorSentence(answer.subject) : `${towerOf(answer.tower).name} (your Tower)`;
  const by = (kind: PeerGrantChange['change'], mail: boolean) =>
    answer.changes.filter((c) => c.change === kind && isReadGrant(c.grant) !== mail).map((c) => c.grant);
  const mailMode = mode ?? 'deliver';
  const lines: Array<[PeerGrantChange['change'], (text: string) => string, (text: string) => string]> = [
    ['added', (r) => `${who} may message ${r} on this Tower. ${modeSentence(mailMode)}`, (r) => `${who} may read ${r} on this Tower.`],
    ['rebound', (r) => `${who} may message ${r} on this Tower again, under its current registration. ${modeSentence(mailMode)}`, (r) => `${who} may read ${r} on this Tower again, under its current registration.`],
    ['mode-changed', (r) => `${who} may still message ${r} on this Tower. ${modeSentence(mailMode, true)}`, (r) => `${who} may still read ${r} on this Tower.`],
    ['unchanged', (r) => `${who} already may message ${r} on this Tower. ${modeSentence(mailMode)}`, (r) => `${who} already may read ${r} on this Tower.`],
  ];
  for (const [kind, mailLine, readLine] of lines) {
    const mail = by(kind, true);
    if (mail.length > 0) deps.out.success(mailLine(recipientsText(mail)));
    const read = by(kind, false);
    if (read.length > 0) deps.out.success(readLine(recipientsText(read)));
  }
  for (const grant of answer.changes.map((c) => c.grant)) {
    if (grant.matchesNothing !== null) deps.out.warn(`${grant.recipient} matches nothing now: ${grant.matchesNothing}.`);
  }
  if (answer.remoteMessaging === 'off') {
    deps.out.info('Remote messaging is off on this Tower: nothing arrives until a human turns it on with: afx peer on');
  }
}

export interface PeerRevokeOptions extends PeerPortOption, PeerSubjectOptions, PeerRecipientOptions, PeerReadOptions {}

/** The Tower a Tower subject's answer names. */
function towerOf(tower: PeerTowerNamed | null): PeerTowerNamed {
  if (tower === null) throw new Error("peer: Tower's answer names no Tower for a Tower's grants");
  return tower;
}

/** What the removed grants let their subject do, for the sentence that says it may no longer. */
function doneWords(removed: readonly PeerGrantView[]): string {
  const mail = removed.some((g) => !isReadGrant(g));
  const read = removed.some(isReadGrant);
  return mail && read ? 'message or read' : read ? 'read' : 'message';
}

export async function peerRevoke(options: PeerRevokeOptions, deps: PeerDeps = defaultDeps(options)): Promise<void> {
  const subject = subjectOf(options, 'revoke');
  const recipients = recipientsOf(options);
  const reads = readsOf(options);
  const answer = answerOf(await deps.client.revokePeerGrants({ ...subject, ...recipients, ...reads }), 'has no grants');
  // A Tower's grants name it in `tower`, as every version of Tower answers; the role, in `subject`.
  const tower = subject.coordinator === true ? null : towerOf(answer.tower).name;
  const who = tower ?? coordinatorSentence(answer.subject);
  if (Object.keys(recipients).length === 0 && Object.keys(reads).length === 0) {
    const count = answer.removed.length;
    deps.out.success(
      `Removed ${count === 1 ? 'the grant' : `all ${count} grants`} for ${tower ?? COORDINATOR_WORDS}: it may no longer ${doneWords(answer.removed)} this Tower.`,
    );
  } else {
    const mail = answer.removed.filter((g) => !isReadGrant(g));
    const read = answer.removed.filter(isReadGrant);
    if (mail.length > 0) deps.out.success(`${who} may no longer message ${recipientsText(mail)} on this Tower.`);
    if (read.length > 0) deps.out.success(`${who} may no longer read ${recipientsText(read)} on this Tower.`);
  }
  const released = releasedWaitingNote(answer.releasedWaiting ?? 0, `from ${tower ?? COORDINATOR_WORDS}`);
  if (released !== null) deps.out.info(released);
}

// ===========================================================================
// afx peer limits
// ===========================================================================

export async function peerLimits(options: PeerPortOption, deps: PeerDeps = defaultDeps(options)): Promise<void> {
  const answer = answerOf(await deps.client.getPeerLimits(), 'has no peer limits');
  const { tower, cloud } = answer;
  deps.out.line("This Tower's limits (set under peer.limits in ~/.codev/config.json):");
  deps.out.line(`  Messages accepted from one peer   ${tower.acceptedPerPeerPerMinute} a minute`);
  deps.out.line(`  Undelivered from one peer         ${tower.undeliveredPerPeer}`);
  deps.out.line(`  Waiting here for one peer         ${tower.waitingPerPeer}`);
  deps.out.line(`  Record of attempts kept for       ${answer.recordRetentionDays} days (peer.recordRetentionDays, at least 30)`);
  if (cloud === null) {
    deps.out.line("Codev Cloud's limits: not known yet. This Tower learns them from its peer list: afx peer list");
    return;
  }
  deps.out.line(`Codev Cloud's limits (approximate, the cloud's to change; from its peer list at ${at(cloud.listedAt)}):`);
  deps.out.line(`  Messages from this Tower          ${cloud.limits.messagesPerTowerPerMinute} a minute`);
  deps.out.line(`  Messages to one Tower             ${cloud.limits.messagesPerPairPerMinute} a minute`);
  deps.out.line(`  Discovery queries to one Tower    ${cloud.limits.queriesPerPairPerMinute} a minute`);
}

// ===========================================================================
// afx peer show
// ===========================================================================

export interface PeerShowOptions extends PeerPortOption, PeerJsonOption {
  tower: string;
}

/** One address a line, ready to paste, then whether its agent has a live terminal. */
export function shownLines(addresses: readonly PeerShownAddress[]): string[] {
  const width = Math.max(0, ...addresses.map((a) => a.address.length));
  return addresses.map((a) => `${a.address.padEnd(width)}  ${a.live ? 'live' : 'not live'}`);
}

/**
 * What this Tower may read on the peer (Spec 2125), as it answered. `reads` is `null` when the peer
 * did not say, which is a Tower whose Codev predates reads, and absent from a Tower older than the
 * field (one not restarted since its upgrade): both are said as not known.
 */
export function readsLine(tower: string, reads: readonly string[] | null | undefined): string {
  if (reads === null || reads === undefined) {
    return `${tower} does not say what this Tower may read there: its Codev is probably older than remote reads.`;
  }
  if (reads.length === 0) return `Nothing on ${tower} that this Tower may read.`;
  return `This Tower may read on ${tower}: ${reads.join(', ')}.`;
}

/**
 * `afx peer show <tower>`: what runs on one of my other Towers that this Tower may message,
 * and what it may read there, as that Tower answered from its grants (Decision 6; Spec 2125).
 * A refusal, an offline peer or an unreachable cloud included, is thrown with its words: a
 * query is never held.
 */
export async function peerShow(options: PeerShowOptions, deps: PeerDeps = defaultDeps(options)): Promise<void> {
  const outcome = await deps.client.getPeerShow(options.tower);
  if (options.json) {
    deps.out.line(JSON.stringify(peerShowJson(options.tower, outcome)));
    return;
  }
  const answer = answerOf(outcome, LACKS_SHOW);
  const tower = answer.tower.name;
  if (answer.addresses.length === 0) {
    deps.out.line(`Nothing on ${tower} that this Tower may message now.`);
  } else {
    for (const line of shownLines(answer.addresses)) deps.out.line(line);
  }
  if (answer.truncated) {
    deps.out.info(`${tower} trimmed its answer to fit the 65 536-byte limit: some addresses there are not shown.`);
  }
  deps.out.line(readsLine(tower, answer.reads));
}

const LACKS_SHOW = 'cannot ask another Tower what runs there';

// ===========================================================================
// afx peer list --json, afx peer show --json (Issue #2263)
// ===========================================================================

/**
 * This Tower's own state that refuses every send to another Tower, as its sender checks it, in the
 * contract's order; `null` when none does.
 */
function ownRefusal(answer: PeerTowersResponse): PeerSenderCheck | null {
  if (answer.remoteMessaging !== 'on') return 'remote-off';
  if (answer.listing.problem === 'not-connected') return 'not-connected';
  if (answer.listing.problem === 'not-registered') return 'not-registered';
  if (answer.relay.state === 'none' || answer.listing.problem === 'no-relay') return 'no-relay';
  return null;
}

const UNKNOWN_REACH: PeerArchitectsReach = { reach: 'unknown', reason: null, by: null };

/**
 * `afx peer list --json`: Tower's answer as it gave it, a field an older Tower leaves out as `null`,
 * and for each Tower whether this one can reach its architects. The list never says `yes`: that
 * Tower's grants are known only by asking it.
 */
export function peerListJson(answer: PeerTowersResponse): PeerListJson {
  const own = ownRefusal(answer);
  return {
    ...answer,
    clockSkewSince: answer.clockSkewSince ?? null,
    coordinatorReminder: answer.coordinatorReminder ?? null,
    towers: answer.towers.map((tower) => ({
      ...tower,
      mayRead: tower.mayRead ?? null,
      coordinator: tower.coordinator ?? null,
      asCoordinator: tower.asCoordinator ?? null,
      marks: tower.marks ?? null,
      architects:
        own !== null
          ? { reach: 'no', reason: own, by: 'this-tower' }
          : tower.remoteMessaging === 'off'
            ? { reach: 'no', reason: 'remote-off', by: 'peer' }
            : UNKNOWN_REACH,
    })),
  };
}

/**
 * The refusals of a query that may pass by themselves: an offline Tower, a cloud or Tower that did
 * not answer or failed, a limit, an answer that did not verify, clocks too far apart (they say
 * nothing of the grants, and pass once a clock is put right). They leave the answer `unknown`;
 * every other refusal is `no`.
 */
const PASSING_REFUSALS: ReadonlySet<string> = new Set([
  'tower-offline',
  'no-answer',
  'cloud-error',
  'tower-error',
  'cloud-unreachable',
  'rate-limited',
  'busy',
  'registration-changed',
  'invalid-answer',
  'not-verified',
  'clock-skew',
]);

function refusalReach(refusal: RemoteSendRefusal): PeerArchitectsReach {
  return { reach: PASSING_REFUSALS.has(refusal.reason) ? 'unknown' : 'no', reason: refusal.reason, by: refusal.refusedBy };
}

/** Whether a shown address (`afx://<tower>/<workspace>:architect[:<name>]`) names an architect. */
function namesAnArchitect(address: string): boolean {
  const parsed = parseAddress(address);
  return parsed.ok && parsed.address.kind === 'architect';
}

/** `yes` when an address names an architect; `no` when none does in a whole list; `unknown` in a trimmed one. */
function shownReach(addresses: readonly PeerShowAddressJson[], truncated: boolean): PeerArchitectsReach {
  if (addresses.some((a) => a.architect)) return { reach: 'yes', reason: null, by: null };
  if (truncated) return UNKNOWN_REACH;
  return { reach: 'no', reason: 'no-grant', by: 'peer' };
}

/**
 * `afx peer show --json`: that Tower's answer, or its refusal, which is an answer about reach too and
 * is thrown as a {@link PeerJsonRefusal}. Anything else, a refusal without its code included, is
 * thrown as words, and printed as `{ "error": … }`.
 */
export function peerShowJson(asked: string, outcome: PeerRouteResult<PeerShowResponse>): PeerShowJson {
  if (outcome.ok) {
    const answer = outcome.result;
    const addresses = answer.addresses.map((a) => ({ ...a, architect: namesAnArchitect(a.address) }));
    return {
      asked,
      towerId: answer.tower.towerId,
      tower: answer.tower.name,
      answered: true,
      addresses,
      truncated: answer.truncated,
      reads: answer.reads ?? null,
      architects: shownReach(addresses, answer.truncated),
      retryAfterSec: null,
    };
  }
  const refusal = outcome.errorCode === REMOTE_REFUSED_ERROR ? outcome.refusal : undefined;
  if (refusal === undefined) return refuse(outcome, LACKS_SHOW);
  throw new PeerJsonRefusal(outcome.error, {
    asked,
    towerId: null,
    tower: refusal.peer,
    answered: false,
    addresses: null,
    truncated: null,
    reads: null,
    architects: refusalReach(refusal),
    retryAfterSec: refusal.retryAfterSec,
  });
}

// ===========================================================================
// afx peer log
// ===========================================================================

export interface PeerLogOptions extends PeerPortOption {
  /** Only the attempts to and from this Tower (a tower-ref). */
  tower?: string;
  limit?: number;
}

/** Who and what an entry is about, as the log prints it. */
function entrySubject(entry: PeerLogEntry): string {
  const arrow = entry.direction === 'outbound' ? `to ${entry.peer ?? '?'}` : `from ${entry.peer ?? (entry.tunnelSession === null ? '?' : 'an unverified sender')}`;
  // Absent from a Tower older than the field (one not restarted since its upgrade).
  const what = entry.read ?? null;
  // A counted row has no kind; one that names what it asked was a query. Discovery is named as before.
  const read = what === null || what === 'addresses' ? '' : ` ${what}`;
  const kind = `${entry.kind ?? (what === null ? 'request' : 'query')}${read}`;
  const route = entry.from !== null || entry.to !== null ? `  ${entry.from ?? '?'} → ${entry.to ?? '?'}` : '';
  return `${kind} ${arrow}${route}`;
}

/**
 * The outcome an entry records, with its reason, and when only the role admitted it, that (Spec
 * 2125). A read refused `busy` is worded apart from a message held `busy` at a busy prompt.
 */
function entryOutcome(entry: PeerLogEntry): string {
  const reason = entry.outcome === 'refused' && entry.reason === 'busy' ? 'too busy to answer a read' : entry.reason;
  const outcome = reason === null ? entry.outcome : `${entry.outcome} (${reason})`;
  return entry.admittedBy === 'coordinator' ? `${outcome}, as ${COORDINATOR_WORDS}` : outcome;
}

/** A change of the account's coordinator, as its own line of the log (Spec 2125 section 2). */
export function coordinatorChangeLine(change: PeerCoordinatorChangeView): string {
  const now = change.to === null ? 'your account names no coordinator now' : `${COORDINATOR_WORDS} is now ${change.to}`;
  return [at(change.at), '*  ', change.from === null ? now : `${now}, was ${change.from}`].join('  ');
}

/** An answer a person gave to the coordinator question, as its own line of the log (Spec 2388). */
export function coordinatorAnswerLine(answer: PeerCoordinatorAnswerLogView): string {
  const what =
    answer.answer === 'allow'
      ? `a person allowed ${COORDINATOR_WORDS}`
      : answer.answer === 'deny'
        ? `a person said no to ${COORDINATOR_WORDS}`
        : `a person chose what ${COORDINATOR_WORDS} may do (afx peer grant --coordinator)`;
  return [at(answer.at), '*  ', `${what}, ${answerWay(answer.answer, answer.via)}`].join('  ');
}

/**
 * One line for one row of the record. A flood (an aggregate row) is one counted line, never one
 * line per attempt. An outbound message also says what the message itself came to, so an
 * answer this Tower did not use (its registration changed during the call) is seen beside
 * what the message did. No line carries a body: the record keeps none.
 */
export function logLine(entry: PeerLogEntry): string {
  const when = at(entry.at);
  const parts = [when, entry.direction === 'outbound' ? 'out' : 'in ', entrySubject(entry), entryOutcome(entry)];
  if (entry.aggregate) parts.push(`×${entry.count} until ${at(entry.lastAt)}`);
  if (entry.messageId !== null) parts.push(`id ${entry.messageId}`);
  if (entry.payloadSize !== null) parts.push(`${entry.payloadSize} B`);
  if ((entry.answerSize ?? null) !== null) parts.push(`answer ${entry.answerSize} B`);
  if (entry.message !== null) parts.push(`message now: ${entry.message.state}${entry.message.state === 'held' ? ` (${entry.message.reason})` : ''}`);
  return parts.join('  ');
}

/**
 * `afx peer log [--peer <tower>]`: the record of cross-Tower attempts, newest first, with the
 * marks set now (G10, G12, G15). Bodies are never in the record, so never here.
 */
export async function peerLog(options: PeerLogOptions, deps: PeerDeps = defaultDeps(options)): Promise<void> {
  if (options.limit !== undefined && (!Number.isInteger(options.limit) || options.limit < 1)) {
    throw new Error(`'--limit' must be a whole number from 1: got ${String(options.limit)}.`);
  }
  const answer: PeerLogResponse = answerOf(
    await deps.client.getPeerLog({ tower: options.tower, limit: options.limit }),
    'keeps no record of cross-Tower attempts it can show',
  );
  for (const mark of answer.marks) deps.out.line(`! ${mark.peer}: ${markText(mark)}`);
  const clock = clockNote(answer.clockSkewSince);
  if (clock !== null) deps.out.line(`! ${clock}`);
  // Each absent from a Tower older than the field (one not restarted since its upgrade).
  const changes = answer.coordinatorChanges ?? [];
  const answers = answer.coordinatorAnswers ?? [];
  if (answer.entries.length === 0 && changes.length === 0 && answers.length === 0) {
    deps.out.line(options.tower === undefined ? 'No cross-Tower attempts recorded.' : `No cross-Tower attempts recorded with ${options.tower}.`);
    return;
  }
  for (const line of interleavedLog(answer.entries, changes, answers)) deps.out.line(line);
  if (answer.truncated) deps.out.info(`Older attempts are not shown. Show more with: afx peer log --limit <count>`);
}

/**
 * The entries, the coordinator changes and the answers to the coordinator question, each newest
 * first, as one list of lines newest first. A starred line (a change or an answer) and an entry at
 * the same moment: the entry first. A change seen in a statement is timed by its `issuedAt`, before
 * the request it came with was received, so it is never the newer of the two; shown above that
 * request's entry, it would read as following it. An answer and a change at the same moment: the
 * answer first, since a person answers for a coordinator Tower has already learned.
 */
export function interleavedLog(
  entries: readonly PeerLogEntry[],
  changes: readonly PeerCoordinatorChangeView[],
  answers: readonly PeerCoordinatorAnswerLogView[],
): string[] {
  const starred: Array<{ at: number; line: string }> = [];
  let c = 0;
  let a = 0;
  while (c < changes.length || a < answers.length) {
    if (a < answers.length && (c >= changes.length || answers[a].at >= changes[c].at)) {
      starred.push({ at: answers[a].at, line: coordinatorAnswerLine(answers[a++]) });
    } else {
      starred.push({ at: changes[c].at, line: coordinatorChangeLine(changes[c++]) });
    }
  }
  const lines: string[] = [];
  let s = 0;
  for (const entry of entries) {
    while (s < starred.length && starred[s].at > entry.at) lines.push(starred[s++].line);
    lines.push(logLine(entry));
  }
  while (s < starred.length) lines.push(starred[s++].line);
  return lines;
}
