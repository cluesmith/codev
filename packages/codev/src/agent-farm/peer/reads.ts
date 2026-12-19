/**
 * The reads of a Tower (Spec 2125 section 6; `quota`, Issue #2452), both halves in one module so they cannot drift:
 *
 * - **The receiving Tower's projection.** {@link projectMachine}, {@link projectAgents},
 *   {@link projectDecisions} and {@link projectQuota} fill section 6's fields one by one from the local reads, then bound
 *   every value by {@link PEER_READ_RULES} and put the entries in their order. The same projection
 *   answers this Tower's own `GET /api/peer/read` and a peer, so the two shapes are one.
 * - **The asking Tower's check.** {@link validateReadPage} reads a page's object against the same
 *   rules, refusing the whole of it at the first field that does not fit.
 *
 * Bounding (the receiving side), by field rule:
 * - every string loses the excluded code points (the list contract section 5 gives for
 *   `fromOwnerEmail`) and any lone surrogate; a question or ruling over 1 000 code points is cut to
 *   999 and ends in "…", an Impact line over 500 to 499 the same way; a time is written as its UTC
 *   instant;
 * - a value that still does not fit its bound is dropped: a nullable one becomes null; any other
 *   leaves out the nearest entry of a list that holds it (an agent, a builder, an item, a volume);
 *   a workspace or volume left out, by this or by the 16-volume limit, is counted in `unlisted`.
 *   A machine-wide value with nothing to leave out of (the Codev version, say) fails the read: it
 *   is never sent outside its bound.
 *
 * Ordering: workspaces by path, in byte order; architects `main` first, then by name; builders by
 * id; a machine read's agents architects first, then builders; decision items in file order.
 *
 * Pages (section 6, "Pages"): {@link pageRead} cuts a read into answers of whole entries under the
 * 65 536-byte cap, each but the last with a cursor this Tower signs for the asking Tower ({@link openCursor}
 * reads one back), and {@link joinReadPages} joins them again at the asking Tower.
 */

import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import {
  PEER_MAX_ANSWER_BYTES,
  PEER_PROTOCOL_VERSION,
  PEER_READ_ACCOUNT_KEY_PATTERN,
  PEER_READ_CUT_MARK,
  PEER_READ_INSTANT_PATTERN,
  PEER_READ_MAX_CURSOR_CHARS,
  PEER_READ_MAX_OWN_WORDS,
  PEER_READ_NAMES,
  PEER_READ_OWN_WORDS_MAX_AGE_MS,
  PEER_READ_RULES,
  PEER_READ_SCREEN_PATTERN,
  PEER_READ_STRING_BOUNDS,
  PEER_READ_STUCK_CAUSES,
  isFollowupLine,
  type MachineAgentsReport,
  type MachineDecisionsReport,
  type MachineHarnessQuota,
  type MachineStatus,
  type PeerAgentsRead,
  type PeerAgentState,
  type PeerDecisionsRead,
  type PeerDecisionFollowup,
  type PeerMachineAgent,
  type PeerMachineRead,
  type PeerNeedsInput,
  type PeerQuotaRead,
  type PeerOwnWords,
  type PeerReadName,
  type PeerReadObjects,
  type PeerReadPage,
  type PeerReadResult,
  type PeerReadRule,
  type PeerReadStringKind,
  type PeerStuck,
  type ServedAgentState,
  type StuckTerminal,
} from '@cluesmith/codev-types';
import { isRecognisedScreen, NO_INPUT_BOX_SCREEN } from '@cluesmith/codev-sdk/hold-verdict';
import { impactText } from '../servers/decisions/impact.js';
import { isSameWorkspace } from '../utils/workspace-address.js';
import { workspaceKey } from '../utils/workspace-path.js';
import { holdsExcludedCodePoint, readPageJson, withoutExcludedCodePoints } from './contract.js';

/** What the reads are built from: the local machine reads, as the `/api/machine*` routes make them. */
export interface PeerReadSources {
  machine(): Promise<MachineStatus>;
  /** The agents read without the IDE's availability, which no read carries. */
  agents(): Promise<Pick<MachineAgentsReport, 'generatedAt' | 'workspaces'>>;
  /**
   * Issue #2449: the Stuck items of each of these running workspaces, one list each in their order, as
   * Tower judges them for its Attention page, over the terminals it holds. Never the Machine Manager's.
   */
  stuck(workspacePaths: readonly string[]): Promise<StuckTerminal[][]>;
  decisions(): Promise<MachineDecisionsReport>;
  /**
   * Issue #2452: what Tower's quota readers last found, asked now (which starts a reading that is
   * due, and never waits on one), and when it was asked.
   */
  quota(): Promise<{ generatedAt: string; quota: MachineHarnessQuota[] }>;
  /**
   * Issue #2449: what Tower's Attention log holds of each of these workspaces, one each in their order:
   * when it first saw each item now open, and the newest rulings the Attention page wrote at or after
   * `since` (epoch ms) that carry more than a word, at most {@link PEER_READ_MAX_OWN_WORDS}. Throws when
   * the log cannot be read, which fails the read: never an empty record.
   */
  attentionLog(workspacePaths: readonly string[], since: number): AttentionLogRecord[];
  /** Spec 2462: active follow-up summaries only, keyed as the workspace read is. */
  followups?(workspacePaths: readonly string[]): ReadonlyMap<string, readonly PeerDecisionFollowup[]> | undefined;
  /**
   * The workspace a read's `workspace` names here, as a message's address would find it: a running
   * one first, then one on record. `null` when none answers to the name.
   */
  workspaceNamed(name: string): string | null;
}

/** Issue #2449: what the decisions read takes from Tower's Attention log of one workspace. */
export interface AttentionLogRecord {
  /** Epoch ms Tower first saw each item now open, by its id; an id open more than once has its earliest. */
  firstSeen: ReadonlyMap<string, number>;
  /** Rulings the Attention page wrote, newest first. */
  pageRulings: readonly PageRuling[];
}

/** Issue #2449: a ruling the Attention page wrote (route `tab`), as the log keeps it. */
export interface PageRuling {
  itemId: string;
  /** The item's heading as the log last recorded it; '' when the heading is the id alone. */
  title: string;
  /** The option its first line names; null when it names none. */
  word: string | null;
  /** Everything under the word line, as the page wrote it. */
  text: string;
  /** Epoch ms the log recorded it. */
  at: number;
}

// ===========================================================================
// Strings and numbers: one predicate per bound, for both halves
// ===========================================================================

const utf8 = new TextEncoder();

function lengthOf(text: string, unit: 'bytes' | 'code-points' | 'characters'): number {
  if (unit === 'bytes') return utf8.encode(text).length;
  if (unit === 'code-points') return Array.from(text).length;
  return text.length;
}

/** Does `text` fit the bound of a string of this kind, and hold no excluded code point? */
export function fitsReadString(kind: PeerReadStringKind, text: string): boolean {
  const bound = PEER_READ_STRING_BOUNDS[kind];
  const length = lengthOf(text, bound.unit);
  if (length < bound.min || length > bound.max || holdsExcludedCodePoint(text)) return false;
  if (kind === 'screen') return PEER_READ_SCREEN_PATTERN.test(text);
  if (kind === 'account-key') return PEER_READ_ACCOUNT_KEY_PATTERN.test(text);
  if (kind === 'followup-id') return /^followup\.[a-f0-9]{8}$/.test(text);
  if (kind === 'followup-title' || kind === 'followup-owes') return isFollowupLine(text, bound.max);
  return kind !== 'instant' || (PEER_READ_INSTANT_PATTERN.test(text) && namesARealTime(text));
}

/** A time's calendar fields, as ISO 8601 writes them: date, hours, minutes, and seconds if given. */
const TIME_FIELDS = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/;

/**
 * Does `text` name a time that exists: a month of the year, a day of that month, an hour of the
 * day, a minute and a second? `Date.parse` would read 30 February as 2 March, and 24:00 as the next
 * day: such a time is refused, never moved. The month's last day is day 0 of the next month, and
 * `setUTCFullYear` counts months from 0, so the month as written (from 1) names that next month.
 */
function namesARealTime(text: string): boolean {
  const fields = TIME_FIELDS.exec(text);
  if (fields === null) return false;
  const [year, month, day, hour, minute, second] = fields.slice(1).map((field) => (field === undefined ? 0 : Number(field)));
  const lastOfMonth = new Date(0);
  lastOfMonth.setUTCFullYear(year, month, 0);
  return month >= 1 && month <= 12 && day >= 1 && day <= lastOfMonth.getUTCDate() && hour <= 23 && minute <= 59 && second <= 59;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Does `value` fit a rule that is not an object or a list? Strings are taken as they are. */
function fitsLeaf(rule: PeerReadRule, value: unknown): boolean {
  switch (rule.kind) {
    case 'string':
      return typeof value === 'string' && fitsReadString(rule.string, value);
    case 'enum':
      return typeof value === 'string' && rule.values.includes(value);
    case 'integer':
      return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= rule.max;
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) && value >= 0;
    case 'boolean':
      return typeof value === 'boolean';
    case 'object':
    case 'list':
      throw new Error(`reads: a ${rule.kind} rule is not a leaf`);
  }
}

// ===========================================================================
// The receiving Tower: cleaning and bounding
// ===========================================================================

/** A time with its zone, as ISO 8601 writes one, which the receiving Tower writes as its UTC instant. */
const ZONED_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;

/** Cut `text` to `max` code points, the last of them the cut mark, when it is longer. */
function cutText(text: string, max: number): string {
  const codePoints = Array.from(text);
  return codePoints.length <= max ? text : codePoints.slice(0, max - 1).join('') + PEER_READ_CUT_MARK;
}

/**
 * A string as the receiving Tower sends it: cleaned, cut where its kind is cut, a time as its UTC
 * instant. A time that does not exist is left as it is, so its bound refuses it.
 */
function cleanString(kind: PeerReadStringKind, text: string): string {
  const clean = withoutExcludedCodePoints(text);
  if (kind === 'question' || kind === 'ruling' || kind === 'impact') return cutText(clean, PEER_READ_STRING_BOUNDS[kind].max);
  if (kind === 'instant' && ZONED_TIME.test(clean) && namesARealTime(clean)) {
    const ms = Date.parse(clean);
    if (Number.isFinite(ms)) return new Date(ms).toISOString();
  }
  return clean;
}

/** A value bounded, or the path of the field that did not fit (`machine.machineManager.since`). */
type Bounded = { fits: true; value: unknown } | { fits: false; field: string };

/** `value` bounded by `rule`, or that it does not fit; `unlisted` counts entries left out of counted lists. */
function bound(rule: PeerReadRule, value: unknown, unlisted: { count: number }, at: string): Bounded {
  const bounded: Bounded = value === null ? { fits: false, field: at } : boundPresent(rule, value, unlisted, at);
  if (bounded.fits) return bounded;
  return rule.nullable ? { fits: true, value: null } : bounded;
}

function boundPresent(rule: PeerReadRule, value: unknown, unlisted: { count: number }, at: string): Bounded {
  switch (rule.kind) {
    case 'string': {
      if (typeof value !== 'string') return { fits: false, field: at };
      const clean = cleanString(rule.string, value);
      return fitsReadString(rule.string, clean) ? { fits: true, value: clean } : { fits: false, field: at };
    }
    case 'object': {
      if (!isPlainObject(value)) return { fits: false, field: at };
      const out: Record<string, unknown> = {};
      for (const [field, fieldRule] of Object.entries(rule.fields)) {
        if (value[field] === undefined) {
          if (fieldRule.optional) continue;
          return { fits: false, field: `${at}.${field}` };
        }
        const bounded = bound(fieldRule, value[field], unlisted, `${at}.${field}`);
        if (!bounded.fits) return bounded;
        out[field] = bounded.value;
      }
      return { fits: true, value: out };
    }
    case 'list': {
      if (!Array.isArray(value)) return { fits: false, field: at };
      const kept: unknown[] = [];
      let left = 0;
      for (const [index, entry] of value.entries()) {
        const bounded = bound(rule.of, entry, unlisted, `${at}[${index}]`);
        if (bounded.fits && (rule.max === undefined || kept.length < rule.max)) kept.push(bounded.value);
        else left++;
      }
      if (rule.unlisted) unlisted.count += left;
      return { fits: true, value: kept };
    }
    default:
      return fitsLeaf(rule, value) ? { fits: true, value } : { fits: false, field: at };
  }
}

/**
 * A read this Tower cannot answer: a machine-wide value (one no list entry holds, so nothing can be
 * left out instead) is outside its bound. Named by the field's path, never its value, so a log may
 * say which.
 */
export class ReadOutOfBound extends Error {
  constructor(readonly field: string) {
    super(`reads: this Tower's read holds a machine-wide value outside its bound, at ${field}`);
    this.name = 'ReadOutOfBound';
  }
}

/** A read's object bounded by its rules, and how many workspaces and volumes were left out. */
function boundRead<Read extends PeerReadName>(read: Read, raw: PeerReadObjects[Read]): { object: PeerReadObjects[Read]; unlisted: number } {
  const unlisted = { count: 0 };
  const bounded = bound(PEER_READ_RULES[read], raw, unlisted, read);
  if (!bounded.fits) throw new ReadOutOfBound(bounded.field);
  return { object: bounded.value as PeerReadObjects[Read], unlisted: unlisted.count };
}

// ===========================================================================
// Order
// ===========================================================================

/** Byte order of the UTF-8 forms, as section 6 orders paths and names. */
export function byteOrder(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

/** Architects: `main` first, then by name. */
function architectOrder(a: string, b: string): number {
  if (a === b) return 0;
  if (a === 'main') return -1;
  if (b === 'main') return 1;
  return byteOrder(a, b);
}

function byPath<T extends { path: string }>(entries: T[]): T[] {
  return entries.sort((a, b) => byteOrder(a.path, b.path));
}

/** What orders a machine read's agent within its kind, and keys it: an architect's name, a builder's id. */
function machineAgentKey(agent: PeerMachineAgent): string {
  return agent.kind === 'architect' ? agent.name : agent.id;
}

function machineAgentOrder(a: PeerMachineAgent, b: PeerMachineAgent): number {
  if (a.kind !== b.kind) return a.kind === 'architect' ? -1 : 1;
  return a.kind === 'architect' ? architectOrder(a.name, b.name) : byteOrder(machineAgentKey(a), machineAgentKey(b));
}

// ===========================================================================
// The projections
// ===========================================================================

/** Is `path` the workspace a read was narrowed to? Compared by workspace key. Every one when not narrowed. */
function within(path: string, workspacePath: string | null): boolean {
  return workspacePath === null || isSameWorkspace(path, workspacePath);
}

function agentStateOf(state: ServedAgentState | null): PeerAgentState | null {
  if (state === null) return null;
  const read: PeerAgentState = { state: state.state, since: state.since };
  if (state.state === 'needs-input' && state.needsInput !== undefined) read.needsInput = needsInputOf(state.needsInput);
  return read;
}

/**
 * What a `needs-input` agent waits on, by identifiers only (Issue #2191). The kind is one of a
 * fixed set. A dialog's screen id is carried only when it is one of the screens Tower recognises, or
 * (Issue #2214) the id of one Tower has found no input box on.
 * The served `summary` and `tool`, which quote a command, a path or a screen's words, are never
 * read here, so no text of the agent's screen can reach another Tower.
 */
function needsInputOf(detail: NonNullable<ServedAgentState['needsInput']>): PeerNeedsInput {
  const screen = detail.screen ?? null;
  const known = screen !== null && (isRecognisedScreen(screen) || screen === NO_INPUT_BOX_SCREEN);
  return { kind: detail.kind, screen: detail.kind === 'dialog' && known ? screen : null };
}

/**
 * The `machine` read of `status`: section 6's fields, shells left out, bounded and ordered. Narrowed
 * to one workspace, its per-workspace lists (`workspaces`, `memory.byWorkspace`, each volume's
 * `workspaces`) hold only that one; the machine-wide fields are whole.
 */
export function projectMachine(status: MachineStatus, workspacePath: string | null = null): PeerReadResult {
  const raw: PeerMachineRead = {
    codevVersion: status.codevVersion,
    load: status.load === null ? null : { one: status.load.one, five: status.load.five, fifteen: status.load.fifteen },
    cpus: status.cpus,
    memory: {
      total: status.memory.total,
      available: status.memory.available,
      fleetRss: status.memory.fleetRss,
      byWorkspace:
        status.memory.byWorkspace === null
          ? null
          : status.memory.byWorkspace.filter((w) => within(w.workspace, workspacePath)).map((w) => ({ workspace: w.workspace, rss: w.rss })),
    },
    volumes: status.volumes.map((v) => ({
      path: v.path,
      free: v.free,
      total: v.total,
      agentFarm: v.agentFarm,
      workspaces: v.workspaces.filter((w) => within(w, workspacePath)),
    })),
    workspaces: status.workspaces
      .filter((w) => within(w.path, workspacePath))
      .map((w) => ({
        path: w.path,
        name: w.name,
        running: w.running,
        repository: w.repository,
        decisionsFile: w.decisionsFile,
        openDecisions: w.openDecisions,
        agents: w.agents.flatMap((a) =>
          a.kind === 'shell' ? [] : [{ kind: a.kind, id: a.id, name: a.name, spawnedByArchitect: a.spawnedByArchitect }],
        ),
      })),
    harnesses: status.harnesses.map((h) => ({ name: h.name, installed: h.installed, signedIn: h.signedIn, checkedAt: h.checkedAt })),
    machineManager: { state: status.machineManager.state, since: status.machineManager.since },
  };
  const { object, unlisted } = boundRead('machine', raw);
  // Section 6: the per-workspace lists hold only the read's workspaces, so each page carries the
  // entries of its own. Memory is counted by shellper, which a workspace not listed (one in a temp
  // directory, one left out by a bound) can have.
  const listed = new Set(object.workspaces.map((w) => workspaceKey(w.path)));
  if (object.memory.byWorkspace !== null) object.memory.byWorkspace = object.memory.byWorkspace.filter((m) => listed.has(workspaceKey(m.workspace)));
  for (const volume of object.volumes) volume.workspaces = volume.workspaces.filter((path) => listed.has(workspaceKey(path)));
  byPath(object.workspaces);
  for (const workspace of object.workspaces) workspace.agents.sort(machineAgentOrder);
  object.memory.byWorkspace?.sort((a, b) => byteOrder(a.workspace, b.workspace));
  for (const volume of object.volumes) volume.workspaces.sort(byteOrder);
  return { read: 'machine', unlisted, machine: object };
}

/** A local value that says "none" with the empty string, as the read says it: null. */
function noneIfEmpty(text: string): string | null {
  return text === '' ? null : text;
}

/**
 * Issue #2449: an agent's Stuck item as the read carries it, its cause and since when, as a field to
 * spread: none when Tower lists no item for it, or one whose cause is not among the identifiers a read
 * carries. An architect is matched by its name, a builder by its role id, as Tower's registry keys them:
 * an architect's name is lowercase by rule (`validateArchitectName`), a role id is lowercased here as
 * Tower lowercases it to find a builder.
 */
function stuckField(records: readonly StuckTerminal[], kind: 'architect' | 'builder', key: string | null): { stuck?: PeerStuck } {
  if (key === null) return {};
  const record = records.find((r) => r.kind === kind && (kind === 'architect' ? r.agent === key : r.agent.toLowerCase() === key));
  if (record === undefined || !(PEER_READ_STUCK_CAUSES as readonly string[]).includes(record.cause)) return {};
  return { stuck: { cause: record.cause as PeerStuck['cause'], since: record.since } };
}

/**
 * The `agents` read of `report`: section 6's fields, bounded and ordered, narrowed to one workspace when
 * given. With `stuck` (each running workspace's Stuck items, by its path as `report` gives it), each agent Tower
 * lists as stuck carries its cause and since when (Issue #2449); without it, none does.
 */
export function projectAgents(
  report: Pick<MachineAgentsReport, 'generatedAt' | 'workspaces'>,
  workspacePath: string | null = null,
  stuck?: ReadonlyMap<string, readonly StuckTerminal[]>,
): PeerReadResult {
  const raw: PeerAgentsRead = {
    generatedAt: report.generatedAt,
    workspaces: report.workspaces
      .filter((w) => within(w.path, workspacePath))
      .map((w) => {
        const records = stuck?.get(w.path) ?? [];
        return {
          path: w.path,
          name: w.name,
          running: w.running,
          unreadable: w.error !== null,
          architects: w.architects.map((a) => ({
            name: a.name,
            agentState: agentStateOf(a.agentState),
            ...stuckField(records, 'architect', a.name),
          })),
          builders: w.builders.map((b) => ({
            id: b.id,
            issueId: b.issueId,
            protocol: noneIfEmpty(b.protocol),
            phase: noneIfEmpty(b.phase),
            protocolPhase: noneIfEmpty(b.protocolPhase),
            progress: b.progress,
            blockedGate: b.blockedGate,
            blockedSince: b.blockedSince,
            spawnedByArchitect: b.spawnedByArchitect,
            pr: b.pr === null ? null : { number: b.pr.number, merged: b.pr.merged },
            agentState: agentStateOf(b.agentState),
            ...stuckField(records, 'builder', b.roleId),
          })),
        };
      }),
  };
  const { object, unlisted } = boundRead('agents', raw);
  byPath(object.workspaces);
  for (const workspace of object.workspaces) {
    workspace.architects.sort((a, b) => architectOrder(a.name, b.name));
    workspace.builders.sort((a, b) => byteOrder(a.id, b.id));
  }
  return { read: 'agents', unlisted, agents: object };
}

/**
 * The kinds whose first option the Decisions tab badges as recommended: those whose words are a
 * choice (`recommends` in workspace-views' decisions/kinds.ts). A task's or information's words are not.
 */
const RECOMMENDING_KINDS: ReadonlySet<string> = new Set(['decision', 'operational']);

/** An option's word, or null when there is none or nothing of it is left once cleaned: a ruling's bound takes the empty string. */
function wordOrNull(word: string | undefined): string | null {
  return word === undefined || withoutExcludedCodePoints(word) === '' ? null : word;
}

/**
 * A text of several lines as one: each line break or tab, with the spaces around it, becomes one space.
 * A read carries none of them (they are excluded code points: tab, line feed, carriage return, U+2028,
 * U+2029), and removing one alone would join the words on either side.
 */
function oneLine(text: string): string {
  return text.replace(/ *[\t\r\n\u2028\u2029][ \t\r\n\u2028\u2029]*/g, ' ');
}

/**
 * Issue #2449: the owner's own words in a ruling the Attention page wrote, or null when it is a listed
 * word alone. The page writes the word on the first line, then the comment after a blank line, or the
 * comment alone; the log's `word` is the option the first line names. So the words are what follows the
 * word's line, or with no word, the whole ruling.
 */
export function ownWordsOf(ruling: Pick<PageRuling, 'word' | 'text'>): string | null {
  const words = (ruling.word === null ? ruling.text : ruling.text.split('\n').slice(1).join('\n')).trim();
  return words === '' ? null : words;
}

/**
 * Issue #2449: a workspace's own-words answers from its page rulings: newest first, none recorded before
 * `since` (epoch ms), at most {@link PEER_READ_MAX_OWN_WORDS}.
 */
function ownWordsFrom(rulings: readonly PageRuling[], since: number): PeerOwnWords[] {
  const answers: PeerOwnWords[] = [];
  for (const ruling of [...rulings].sort((a, b) => b.at - a.at)) {
    if (answers.length === PEER_READ_MAX_OWN_WORDS) break;
    const words = ruling.at >= since ? ownWordsOf(ruling) : null;
    if (words === null) continue;
    answers.push({
      id: ruling.itemId,
      question: ruling.title === '' ? null : ruling.title,
      word: wordOrNull(ruling.word ?? undefined),
      words: oneLine(words),
      answeredAt: new Date(ruling.at).toISOString(),
    });
  }
  return answers;
}

/** Issue #2449: the earliest instant an own-words answer may have been recorded and still be read, for a read made at `generatedAt`. */
export function ownWordsSince(generatedAt: string): number {
  return Date.parse(generatedAt) - PEER_READ_OWN_WORDS_MAX_AGE_MS;
}

/**
 * The `decisions` read of `report`: each workspace the local read covers, and every item of its
 * `## Open` section with its question, ruling, asked time, kind, recommended word and Impact line
 * only (Issue #2435); bounded, items in file order. With `log` (each workspace's Attention log record,
 * by its path as `report` gives it), each item also carries when Tower first saw it waiting, and each workspace the
 * owner's own-words answers (Issue #2449); without it, neither is there.
 */
export function projectDecisions(
  report: MachineDecisionsReport,
  workspacePath: string | null = null,
  log?: ReadonlyMap<string, AttentionLogRecord>,
  followups?: ReadonlyMap<string, readonly PeerDecisionFollowup[]>,
): PeerReadResult {
  const since = ownWordsSince(report.generatedAt);
  const raw: PeerDecisionsRead = {
    generatedAt: report.generatedAt,
    workspaces: report.workspaces
      .filter((w) => within(w.path, workspacePath))
      .map((w) => {
        const record = log?.get(w.path);
        if (log !== undefined && record === undefined) throw new Error('reads: the Attention log was not read for a workspace of the decisions read');
        const commitments = followups?.get(w.path);
        if (followups !== undefined && commitments === undefined) throw new Error('reads: follow-ups were not read for a workspace of the decisions read');
        return {
          path: w.path,
          name: w.name,
          hasFile: w.hasFile,
          items:
            w.open === null
              ? null
              : w.open.items.map((item) => {
                  const kind = item.kind ?? 'decision';
                  const firstSeen = record?.firstSeen.get(item.id);
                  return {
                    id: item.id,
                    question: item.question,
                    currentRuling: oneLine(item.currentRuling),
                    askedAt: item.stamp?.instant ?? null,
                    kind,
                    recommended: RECOMMENDING_KINDS.has(kind) ? wordOrNull(item.options.find((option) => option.recommended)?.word) : null,
                    impact: impactText(item.bodyMarkdown),
                    ...(record === undefined ? {} : { firstSeenAt: firstSeen === undefined ? null : new Date(firstSeen).toISOString() }),
                  };
                }),
          ...(record === undefined ? {} : { ownWords: ownWordsFrom(record.pageRulings, since) }),
          ...(commitments === undefined ? {} : { followups: [...commitments].sort((a, b) => byteOrder(a.id, b.id)) }),
        };
      }),
  };
  const { object, unlisted } = boundRead('decisions', raw);
  byPath(object.workspaces);
  return { read: 'decisions', unlisted, decisions: object };
}

/**
 * Issue #2452: the `quota` read of what Tower's quota readers hold: each harness's state and next
 * try, and each account's key, whether it is the current one, when it was read and its windows,
 * bounded. The current account comes first, so a bound leaves it out last. An account's label and
 * plan and a harness's reason are never read.
 */
export function projectQuota(generatedAt: string, quota: readonly MachineHarnessQuota[]): Extract<PeerReadResult, { read: 'quota' }> {
  const raw: PeerQuotaRead = {
    generatedAt,
    harnesses: quota.map((h) => ({
      harness: h.harness,
      state: h.state,
      nextTryAt: h.nextTryAt,
      accounts: [...h.accounts]
        .sort((a, b) => Number(b.current) - Number(a.current))
        .map((a) => ({
          accountKey: a.accountKey ?? null,
          current: a.current,
          asOf: a.asOf,
          groups: a.groups.map((g) => ({
            name: g.name,
            windows: g.windows.map((w) => ({ label: w.label, usedPercent: w.usedPercent, resetsAt: w.resetsAt })),
          })),
        })),
    })),
  };
  const { object, unlisted } = boundRead('quota', raw);
  return { read: 'quota', unlisted, quota: object };
}

/** One read of this Tower, built from its sources now, narrowed to one workspace when given. */
export async function buildRead(sources: PeerReadSources, read: PeerReadName, workspacePath: string | null): Promise<PeerReadResult> {
  return (await buildProjection(sources, read, workspacePath)).result;
}

/** A read as this Tower builds it to answer a peer: the projection, and what paging it needs besides. */
export interface ReadProjection {
  result: PeerReadResult;
  /**
   * `decisions` only: each listed workspace's file version (the SHA-256 the local read computes), by
   * the workspace's path as the read gives it; null where no file was read. Empty for the other reads.
   */
  fileVersions: ReadonlyMap<string, string | null>;
}

/** One read of this Tower and its decisions file versions, built from its sources now, narrowed to one workspace when given. */
export async function buildProjection(sources: PeerReadSources, read: PeerReadName, workspacePath: string | null): Promise<ReadProjection> {
  switch (read) {
    case 'machine':
      return { result: projectMachine(await sources.machine(), workspacePath), fileVersions: new Map() };
    case 'agents': {
      const report = await sources.agents();
      // Issue #2449: a stopped workspace's terminals are not judged (#2156); it has no agents to list.
      const running = report.workspaces.filter((w) => w.running && within(w.path, workspacePath)).map((w) => w.path);
      const stuck = await sources.stuck(running);
      if (stuck.length !== running.length) throw new Error(`reads: the Stuck items came for ${stuck.length} workspaces, not the ${running.length} asked about`);
      // Keyed by the report's own path strings, so two workspaces never share an entry.
      const byPath = new Map(running.map((path, i) => [path, stuck[i]] as const));
      return { result: projectAgents(report, workspacePath, byPath), fileVersions: new Map() };
    }
    case 'decisions': {
      const report = await sources.decisions();
      const listed = report.workspaces.filter((w) => within(w.path, workspacePath));
      const fileVersions = new Map(listed.map((w) => [cleanString('path', w.path), w.open?.version ?? null] as const));
      // Issue #2449: the decisions read covers running workspaces only (#2156), and so does the log read.
      const records = sources.attentionLog(listed.map((w) => w.path), ownWordsSince(report.generatedAt));
      if (records.length !== listed.length) throw new Error(`reads: the Attention log came for ${records.length} workspaces, not the ${listed.length} asked about`);
      const log = new Map(listed.map((w, i) => [w.path, records[i]] as const));
      const followups = sources.followups?.(listed.map((w) => w.path));
      return { result: projectDecisions(report, workspacePath, log, followups), fileVersions };
    }
    case 'quota': {
      // Machine-wide: it has no workspaces to narrow to.
      const { generatedAt, quota } = await sources.quota();
      return { result: projectQuota(generatedAt, quota), fileVersions: new Map() };
    }
  }
}

// ===========================================================================
// Pages: the receiving Tower (Spec 2125 section 6, "Pages")
// ===========================================================================

/** How long a cursor is good for after its page was made: far beyond any read the query limit lets finish. */
export const READ_CURSOR_TTL_MS = 10 * 60_000;

const CURSOR_FORMAT = 1;
const CURSOR_HASH_BYTES = 16;
const CURSOR_FILTER_HASH_BYTES = 8;
const CURSOR_TAG_BYTES = 16;
const CURSOR_PATH_PREFIX_BYTES = 96;
const CURSOR_NAME_PREFIX_BYTES = 48;
// `quota` is one page and has no cursor; its code is held so no other read takes it.
const CURSOR_READ_CODES: Readonly<Record<PeerReadName, number>> = { machine: 0, agents: 1, decisions: 2, quota: 3 };
const CURSOR_INNER_CODES = { none: 0, architect: 1, builder: 2, item: 3, followup: 4 } as const;

/** An entry inside a workspace: an architect or builder by its order key, or a decision item by its position. */
type NamedInnerKind = 'architect' | 'builder' | 'followup';
type InnerKey = { kind: NamedInnerKind; name: string } | { kind: 'item'; position: number };

/** An entry inside a workspace, with the list of the workspace that holds it. */
interface InnerEntry {
  list: 'agents' | 'architects' | 'builders' | 'items' | 'followups';
  key: InnerKey;
  value: unknown;
}

type Json = Record<string, unknown>;
type WorkspaceJson = Json & { path: string };

/** Where a cursor says the read stopped: after a whole workspace, or after one entry inside it. */
export interface CursorPosition {
  /** The last workspace sent: the SHA-256 of its path (16 bytes) and the path's first 96 bytes. */
  workspace: { hash: Buffer; prefix: Buffer };
  /** The last entry sent inside it; null when the workspace was sent whole. */
  inner:
    | null
    | { kind: NamedInnerKind; hash: Buffer; prefix: Buffer }
    /** A decision item: its position, and the first 16 bytes of the SHA-256 of its file's version. */
    | { kind: 'item'; position: number; version: Buffer };
}

export type CursorCheck = { ok: true; position: CursorPosition } | { ok: false; detail: string };

const utf8Bytes = (text: string): Buffer => Buffer.from(text, 'utf8');
const jsonBytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value), 'utf8');

function hashOf(text: string, bytes: number = CURSOR_HASH_BYTES): Buffer {
  return createHash('sha256').update(text, 'utf8').digest().subarray(0, bytes);
}

/** The read's `workspace` filter as the cursor keeps it: none and a name hash apart. */
function filterHash(workspace: string | null): Buffer {
  return hashOf(workspace === null ? '\u0000' : `\u0001${workspace}`, CURSOR_FILTER_HASH_BYTES);
}

/**
 * A cursor record's tag, for the Tower the cursor was made for. The asking Tower's id is signed
 * with the record, not stored in it, so a cursor is refused from any Tower but the one that was
 * answered: it cannot be passed between peers, and its length does not change.
 */
function cursorTag(record: Buffer, key: Buffer, asker: string): Buffer {
  const askerBytes = utf8Bytes(asker);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(askerBytes.length);
  return createHmac('sha256', key).update(length).update(askerBytes).update(record).digest().subarray(0, CURSOR_TAG_BYTES);
}

/** A length byte and the first `max` bytes of `text`. */
function prefixField(text: string, max: number): Buffer {
  const prefix = utf8Bytes(text).subarray(0, max);
  return Buffer.concat([Buffer.from([prefix.length]), prefix]);
}

/** The cursor of the page after one that ended at `last`, made `now` for the Tower `asker`. */
function encodeCursor(
  read: PeerReadName,
  workspace: string | null,
  last: { path: string; inner: InnerKey | null; fileVersion: string | null },
  key: Buffer,
  now: number,
  asker: string,
): string {
  const issued = Math.floor(now / 1000);
  if (!Number.isSafeInteger(issued) || issued < 0 || issued > 0xffff_ffff) throw new Error(`reads: a cursor cannot carry the time ${now}`);
  const time = Buffer.alloc(4);
  time.writeUInt32BE(issued);
  const fields = [
    Buffer.from([CURSOR_FORMAT, CURSOR_READ_CODES[read]]),
    filterHash(workspace),
    time,
    hashOf(last.path),
    prefixField(last.path, CURSOR_PATH_PREFIX_BYTES),
  ];
  const inner = last.inner;
  if (inner === null) {
    fields.push(Buffer.from([CURSOR_INNER_CODES.none]));
  } else if (inner.kind === 'item') {
    if (last.fileVersion === null) throw new Error('reads: a decision item has no file version for its cursor');
    const position = Buffer.alloc(4);
    position.writeUInt32BE(inner.position);
    fields.push(Buffer.from([CURSOR_INNER_CODES.item]), position, hashOf(last.fileVersion));
  } else {
    fields.push(Buffer.from([CURSOR_INNER_CODES[inner.kind]]), hashOf(inner.name), prefixField(inner.name, CURSOR_NAME_PREFIX_BYTES));
  }
  const record = Buffer.concat(fields);
  const text = Buffer.concat([record, cursorTag(record, key, asker)]).toString('base64url');
  if (text.length > PEER_READ_MAX_CURSOR_CHARS) throw new Error(`reads: a cursor of ${text.length} characters is over the limit`);
  return text;
}

/** Reads a cursor's record field by field; past its end, throws. */
class CursorReader {
  private at = 0;
  constructor(private readonly bytes: Buffer) {}
  take(length: number): Buffer {
    if (this.at + length > this.bytes.length) throw new RangeError('cursor record too short');
    const out = this.bytes.subarray(this.at, this.at + length);
    this.at += length;
    return out;
  }
  byte(): number {
    return this.take(1)[0];
  }
  prefix(max: number): Buffer {
    const length = this.byte();
    if (length > max) throw new RangeError('cursor prefix too long');
    return this.take(length);
  }
  get done(): boolean {
    return this.at === this.bytes.length;
  }
}

const CURSOR_NOT_MADE_HERE = 'The page cursor is not one this Tower made: ask for the read again';
const CURSOR_OTHER_READ = 'The page cursor was made for another read or another workspace: ask for the read again';
const CURSOR_STALE = `The page cursor is more than ${READ_CURSOR_TTL_MS / 60_000} minutes old: ask for the read again`;

/**
 * A page cursor read back (Spec 2125 section 6): its tag verified under this Tower's key for the
 * asking Tower, then its record parsed, then held to the query: the same read and `workspace` filter, and made at most
 * {@link READ_CURSOR_TTL_MS} from `now`. Anything else is refused, with a `detail` for the asker;
 * the query is refused `malformed`.
 */
export function openCursor(
  text: string,
  query: { read: PeerReadName; workspace: string | null; key: Buffer; now: number; asker: string },
): CursorCheck {
  const bytes = Buffer.from(text, 'base64url');
  if (bytes.toString('base64url') !== text || bytes.length <= CURSOR_TAG_BYTES) return { ok: false, detail: CURSOR_NOT_MADE_HERE };
  const record = bytes.subarray(0, bytes.length - CURSOR_TAG_BYTES);
  if (!timingSafeEqual(cursorTag(record, query.key, query.asker), bytes.subarray(bytes.length - CURSOR_TAG_BYTES))) {
    return { ok: false, detail: CURSOR_NOT_MADE_HERE };
  }
  let parsed: { read: number; filter: Buffer; issued: number; position: CursorPosition };
  try {
    parsed = parseCursorRecord(record);
  } catch {
    return { ok: false, detail: CURSOR_NOT_MADE_HERE };
  }
  if (parsed.read !== CURSOR_READ_CODES[query.read] || !parsed.filter.equals(filterHash(query.workspace))) return { ok: false, detail: CURSOR_OTHER_READ };
  const inner = parsed.position.inner;
  if (inner !== null && (inner.kind === 'item' || inner.kind === 'followup') !== (query.read === 'decisions')) return { ok: false, detail: CURSOR_NOT_MADE_HERE };
  if (Math.abs(query.now - parsed.issued * 1000) > READ_CURSOR_TTL_MS) return { ok: false, detail: CURSOR_STALE };
  return { ok: true, position: parsed.position };
}

function parseCursorRecord(record: Buffer): { read: number; filter: Buffer; issued: number; position: CursorPosition } {
  const reader = new CursorReader(record);
  if (reader.byte() !== CURSOR_FORMAT) throw new RangeError('cursor format');
  const read = reader.byte();
  const filter = reader.take(CURSOR_FILTER_HASH_BYTES);
  const issued = reader.take(4).readUInt32BE();
  const workspace = { hash: reader.take(CURSOR_HASH_BYTES), prefix: reader.prefix(CURSOR_PATH_PREFIX_BYTES) };
  const code = reader.byte();
  let inner: CursorPosition['inner'];
  switch (code) {
    case CURSOR_INNER_CODES.none:
      inner = null;
      break;
    case CURSOR_INNER_CODES.item:
      inner = { kind: 'item', position: reader.take(4).readUInt32BE(), version: reader.take(CURSOR_HASH_BYTES) };
      break;
    case CURSOR_INNER_CODES.architect:
    case CURSOR_INNER_CODES.builder:
    case CURSOR_INNER_CODES.followup:
      inner = {
        kind: code === CURSOR_INNER_CODES.architect ? 'architect' : code === CURSOR_INNER_CODES.builder ? 'builder' : 'followup',
        hash: reader.take(CURSOR_HASH_BYTES),
        prefix: reader.prefix(CURSOR_NAME_PREFIX_BYTES),
      };
      break;
    default:
      throw new RangeError('cursor inner kind');
  }
  if (!reader.done) throw new RangeError('cursor record too long');
  return { read, filter, issued, position: { workspace, inner } };
}

/** Each read's lists inside a workspace, in the order its entries come. */
const INNER_LISTS: Readonly<Record<PeerReadName, ReadonlyArray<InnerEntry['list']>>> = {
  machine: ['agents'],
  agents: ['architects', 'builders'],
  decisions: ['items', 'followups'],
  quota: [],
};

/** The entries inside one workspace of a read, in order. */
function innerEntries(read: PeerReadName, workspace: WorkspaceJson): InnerEntry[] {
  switch (read) {
    case 'machine':
      return (workspace.agents as PeerMachineAgent[]).map((agent) => ({ list: 'agents', key: { kind: agent.kind, name: machineAgentKey(agent) }, value: agent }));
    case 'agents':
      return [
        ...(workspace.architects as Array<{ name: string }>).map((a): InnerEntry => ({ list: 'architects', key: { kind: 'architect', name: a.name }, value: a })),
        ...(workspace.builders as Array<{ id: string }>).map((b): InnerEntry => ({ list: 'builders', key: { kind: 'builder', name: b.id }, value: b })),
      ];
    case 'decisions': {
      const items = workspace.items as unknown[] | null;
      const followups = (workspace.followups as PeerDecisionFollowup[] | undefined) ?? [];
      return [
        ...(items ?? []).map((item, position): InnerEntry => ({ list: 'items', key: { kind: 'item', position }, value: item })),
        ...followups.map((followup): InnerEntry => ({ list: 'followups', key: { kind: 'followup', name: followup.id }, value: followup })),
      ];
    }
    case 'quota':
      return [];
  }
}

/** A workspace with its inner lists emptied (a list that is null stays null), to fill with some of its entries. */
function emptied(read: PeerReadName, workspace: WorkspaceJson): WorkspaceJson {
  const out: WorkspaceJson = { ...workspace };
  for (const list of INNER_LISTS[read]) if (out[list] !== undefined) out[list] = out[list] === null ? null : [];
  return out;
}

const INNER_KIND_RANK = { architect: 0, builder: 1, item: 2, followup: 3 } as const;
const MAIN = utf8Bytes('main');

/**
 * Does `entry` come at or after the gone entry a cursor names by its kind and prefix? In the order
 * of the workspace's entries: architects (`main` first, then by name), then builders by id.
 */
function atOrAfter(entry: InnerKey, gone: { kind: NamedInnerKind; prefix: Buffer }): boolean {
  if (entry.kind === 'item') return false;
  if (entry.kind !== gone.kind) return INNER_KIND_RANK[entry.kind] > INNER_KIND_RANK[gone.kind];
  const name = utf8Bytes(entry.name);
  if (entry.kind === 'architect') {
    if (gone.prefix.equals(MAIN)) return true;
    if (name.equals(MAIN)) return false;
  }
  return Buffer.compare(name, gone.prefix) >= 0;
}

/** Where a page starts: a workspace's index, and when it continues or restarts that workspace, its entries to send. */
interface PageStart {
  index: number;
  partial: { entries: InnerEntry[]; mark: 'continued' | 'restarted' } | null;
}

/**
 * Where the page after `position` starts, in the order of this moment. The entries are found by
 * their hash. A workspace that is gone resumes at the first whose path is not less than the stored
 * prefix, in byte order: none still here is skipped, and one sharing the prefix may be sent again.
 * An entry inside a workspace resumes the same way, by its order key. A decisions file whose version
 * differs from the cursor's restarts that workspace's items from the first.
 */
function pageStart(projection: ReadProjection, workspaces: readonly WorkspaceJson[], position: CursorPosition | null): PageStart {
  if (position === null) return { index: 0, partial: null };
  const read = projection.result.read;
  const found = workspaces.findIndex((w) => hashOf(w.path).equals(position.workspace.hash));
  if (found === -1) {
    const index = workspaces.findIndex((w) => Buffer.compare(utf8Bytes(w.path), position.workspace.prefix) >= 0);
    return { index: index === -1 ? workspaces.length : index, partial: null };
  }
  const inner = position.inner;
  if (inner === null) return { index: found + 1, partial: null };
  const workspace = workspaces[found];
  const entries = innerEntries(read, workspace);
  if (inner.kind === 'item') {
    const version = projection.fileVersions.get(workspace.path) ?? null;
    if (version === null || !hashOf(version).equals(inner.version)) return { index: found, partial: { entries, mark: 'restarted' } };
    return { index: found, partial: { entries: entries.slice(inner.position + 1), mark: 'continued' } };
  }
  const at = entries.findIndex((e) => e.key.kind === inner.kind && hashOf(e.key.name).equals(inner.hash));
  const from = at !== -1 ? at + 1 : entries.findIndex((e) => atOrAfter(e.key, inner));
  return { index: found, partial: { entries: from === -1 ? [] : entries.slice(from), mark: 'continued' } };
}

/**
 * The `machine` read's per-workspace entries outside `workspaces`: its memory by workspace and each
 * volume's workspace paths. Each goes on the page that first carries its workspace.
 */
interface MachineExtras {
  memory: Array<{ workspace: string }>;
  volumes: string[][];
}

/** Each workspace's entries outside `workspaces`, by its key. Throws for an entry that names no workspace of the read. */
function machineExtrasByWorkspace(object: Json, workspaces: readonly WorkspaceJson[]): Map<string, MachineExtras> {
  const volumes = object.volumes as Array<{ workspaces: string[] }>;
  const extras = new Map<string, MachineExtras>(workspaces.map((w) => [workspaceKey(w.path), { memory: [], volumes: volumes.map(() => []) }]));
  const of = (path: string): MachineExtras => {
    const found = extras.get(workspaceKey(path));
    if (found === undefined) throw new Error("reads: a per-workspace entry of the machine read names a workspace the read does not list");
    return found;
  };
  for (const entry of (object.memory as { byWorkspace: Array<{ workspace: string }> | null }).byWorkspace ?? []) of(entry.workspace).memory.push(entry);
  volumes.forEach((volume, k) => volume.workspaces.forEach((path) => of(path).volumes[k].push(path)));
  return extras;
}

/** A read this Tower cannot cut into pages: an entry and the machine-wide fields together outgrow one answer. Its message quotes no value. */
export class ReadUnpageable extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReadUnpageable';
  }
}

/** One page of a read, as the receiving Tower answers it, and its JSON as measured against the cap. */
export interface ReadPageAnswer {
  page: PeerReadPage;
  json: string;
}

/**
 * The page of `projection` that starts after `position` (the first page when null): as many whole
 * entries as fit under 65 536 bytes, in order (Spec 2125 section 6). The workspaces are the entries;
 * inside a workspace, its agents (`machine`), its architects then builders (`agents`), or its items
 * (`decisions`). A workspace whose entries do not all fit is split, the page ending inside it, and
 * the next page continues it marked `continued: true`. The `machine` read's machine-wide fields are
 * on every page, its per-workspace lists hold only that page's workspaces. A page that is not the
 * last carries `next`, a cursor naming its last entry, signed with `key` for the Tower `asker` and made `now`.
 *
 * Throws when a single entry and the machine-wide fields do not fit one answer, which section 6's
 * bounds do not allow: a page must make progress.
 */
export function pageRead(
  projection: ReadProjection,
  options: { workspace: string | null; position: CursorPosition | null; key: Buffer; now: number; asker: string },
): ReadPageAnswer {
  const { result } = projection;
  const read = result.read;
  if (read === 'quota') return wholePage(result);
  const object = (result as unknown as Record<PeerReadName, Json>)[read];
  const workspaces = object.workspaces as WorkspaceJson[];
  const start = pageStart(projection, workspaces, options.position);
  const isMachine = read === 'machine';
  const memoryKnown = isMachine && (object.memory as { byWorkspace: unknown }).byWorkspace !== null;

  // The page as it fills: its workspaces and, for `machine`, its per-workspace entries elsewhere.
  const placed: WorkspaceJson[] = [];
  const memory: unknown[] = [];
  const volumes: string[][] = isMachine ? (object.volumes as unknown[]).map(() => []) : [];
  const pageObject = (): Json => {
    const out: Json = { ...object, workspaces: placed };
    if (isMachine) {
      out.memory = { ...(object.memory as Json), byWorkspace: memoryKnown ? memory : null };
      out.volumes = (object.volumes as Json[]).map((v, k) => ({ ...v, workspaces: volumes[k] }));
    }
    return out;
  };
  const envelope = (next: string | null): PeerReadPage =>
    ({ v: PEER_PROTOCOL_VERSION, outcome: 'answered', next, read, unlisted: result.unlisted, [read]: pageObject() }) as unknown as PeerReadPage;

  // The room left once the envelope, the machine-wide fields and the longest cursor are in.
  let room = PEER_MAX_ANSWER_BYTES - utf8Bytes(readPageJson(envelope('A'.repeat(PEER_READ_MAX_CURSOR_CHARS)))).length;
  const commaIf = (count: number) => (count > 0 ? 1 : 0);
  const extrasCost = (extras: MachineExtras): number =>
    extras.memory.reduce((sum, m, i) => sum + jsonBytes(m) + commaIf(memory.length + i), 0) +
    extras.volumes.reduce((sum, paths, k) => sum + paths.reduce((inner, p, i) => inner + jsonBytes(p) + commaIf(volumes[k].length + i), 0), 0);
  const addExtras = (extras: MachineExtras) => {
    memory.push(...extras.memory);
    extras.volumes.forEach((paths, k) => volumes[k].push(...paths));
  };
  const extrasOf = isMachine ? machineExtrasByWorkspace(object, workspaces) : null;
  if (room < 0) throw new ReadUnpageable(`reads: the ${read} read's fields outside its workspaces do not fit one answer`);

  let lastWhole: string | null = null;
  let next: { path: string; inner: InnerKey | null; fileVersion: string | null } | null = null;
  for (let index = start.index; index < workspaces.length; index++) {
    const workspace = workspaces[index];
    const partial = index === start.index ? start.partial : null;
    const entries = partial?.entries ?? innerEntries(read, workspace);
    const shell = emptied(read, workspace);
    if (partial !== null) shell[partial.mark] = true;
    // A continued workspace's entries elsewhere went with it on the page before.
    const extras = extrasOf === null || partial?.mark === 'continued' ? null : (extrasOf.get(workspaceKey(workspace.path)) as MachineExtras);

    let cost = jsonBytes(shell) + commaIf(placed.length) + (extras === null ? 0 : extrasCost(extras));
    const counts = new Map<InnerEntry['list'], number>();
    let fit = 0;
    for (const entry of entries) {
      const entryCost = jsonBytes(entry.value) + commaIf(counts.get(entry.list) ?? 0);
      if (cost + entryCost > room) break;
      cost += entryCost;
      counts.set(entry.list, (counts.get(entry.list) ?? 0) + 1);
      fit++;
    }
    const whole = fit === entries.length && cost <= room;
    if (!whole && fit === 0) {
      if (placed.length === 0) throw new ReadUnpageable(`reads: one entry of the ${read} read does not fit an answer with the machine-wide fields`);
      next = { path: lastWhole as string, inner: null, fileVersion: null };
      break;
    }
    for (const entry of entries.slice(0, fit)) (shell[entry.list] as unknown[]).push(entry.value);
    placed.push(shell);
    if (extras !== null) addExtras(extras);
    room -= cost;
    if (!whole) {
      next = { path: workspace.path, inner: entries[fit - 1].key, fileVersion: projection.fileVersions.get(workspace.path) ?? null };
      break;
    }
    lastWhole = workspace.path;
  }

  const page = envelope(next === null ? null : encodeCursor(read, options.workspace, next, options.key, options.now, options.asker));
  const json = readPageJson(page);
  const bytes = utf8Bytes(json).length;
  if (bytes > PEER_MAX_ANSWER_BYTES) throw new ReadUnpageable(`reads: a page of the ${read} read came to ${bytes} bytes, over the cap`);
  return { page, json };
}

/**
 * Issue #2452: a read with no workspaces (`quota`) as its one page, whole, with no cursor. Its bounds
 * keep it within one answer; one that is not throws, as any page over the cap does.
 */
function wholePage(result: PeerReadResult): ReadPageAnswer {
  const page = { v: PEER_PROTOCOL_VERSION, outcome: 'answered', next: null, ...result } as PeerReadPage;
  const json = readPageJson(page);
  const bytes = utf8Bytes(json).length;
  if (bytes > PEER_MAX_ANSWER_BYTES) throw new ReadUnpageable(`reads: the ${result.read} read came to ${bytes} bytes, over the cap`);
  return { page, json };
}

// ===========================================================================
// The asking Tower: checking a page
// ===========================================================================

export type ReadPageCheck<Read extends PeerReadName> =
  | { ok: true; object: PeerReadObjects[Read] }
  /** The first field that did not fit, as a path (`agents.workspaces[2].builders[0].phase`); never its value. */
  | { ok: false; field: string };

type Checked = { ok: true; value: unknown } | { ok: false; field: string };

function check(rule: PeerReadRule, value: unknown, at: string): Checked {
  if (value === null) return rule.nullable ? { ok: true, value: null } : { ok: false, field: at };
  switch (rule.kind) {
    case 'object': {
      if (!isPlainObject(value)) return { ok: false, field: at };
      const out: Record<string, unknown> = {};
      for (const [field, fieldRule] of Object.entries(rule.fields)) {
        if (value[field] === undefined) {
          if (fieldRule.optional) continue;
          return { ok: false, field: `${at}.${field}` };
        }
        const checked = check(fieldRule, value[field], `${at}.${field}`);
        if (!checked.ok) return checked;
        out[field] = checked.value;
      }
      // Fields this Tower does not know are dropped: they are never printed or passed on.
      return { ok: true, value: out };
    }
    case 'list': {
      if (!Array.isArray(value) || (rule.max !== undefined && value.length > rule.max)) return { ok: false, field: at };
      const out: unknown[] = [];
      for (const [index, entry] of value.entries()) {
        const checked = check(rule.of, entry, `${at}[${index}]`);
        if (!checked.ok) return checked;
        out.push(checked.value);
      }
      return { ok: true, value: out };
    }
    default:
      return fitsLeaf(rule, value) ? { ok: true, value } : { ok: false, field: at };
  }
}

/**
 * A page's read object, as the asking Tower takes it (Spec 2125 section 7): every listed field
 * present with its type and within its bound, `continued` and `restarted` booleans where present,
 * and no string holding an excluded code point. The first field that does not fit refuses the
 * whole object, named by its path and never by its value. Fields not listed are dropped.
 */
export function validateReadPage<Read extends PeerReadName>(read: Read, object: unknown): ReadPageCheck<Read> {
  const checked = check(PEER_READ_RULES[read], object, read);
  return checked.ok ? { ok: true, object: checked.value as PeerReadObjects[Read] } : checked;
}

// ===========================================================================
// Pages: the asking Tower joins them (Spec 2125 section 6, "Pages")
// ===========================================================================

/** Each inner entry's key for the join: architect name, builder id, a machine read's agent by its kind and order key. */
function joinKeyOf(list: InnerEntry['list'], entry: unknown): string {
  switch (list) {
    case 'agents': {
      const agent = entry as PeerMachineAgent;
      return `${agent.kind}\u0000${machineAgentKey(agent)}`;
    }
    case 'architects':
      return (entry as { name: string }).name;
    case 'builders':
    case 'followups':
      return (entry as { id: string }).id;
    case 'items':
      throw new Error('reads: decision items join by position, not by key');
  }
}

/** `held` with `more` after it, an entry of `more` replacing one of `held` with the same key. */
function mergeKeyed<T>(held: readonly T[], more: readonly T[], keyOf: (entry: T) => string): T[] {
  const out = [...held];
  const at = new Map(out.map((entry, index) => [keyOf(entry), index] as const));
  for (const entry of more) {
    const key = keyOf(entry);
    const index = at.get(key);
    if (index === undefined) {
      at.set(key, out.length);
      out.push(entry);
    } else {
      out[index] = entry;
    }
  }
  return out;
}

/**
 * A workspace marked `continued`, its entries added to the one held. Architects, builders and a
 * machine read's agents are keyed, and a repeat replaces the earlier one. Decision items come after
 * the held ones in position: a continued page holds the items after the last one sent, from one
 * version of the file (another version restarts the workspace instead).
 */
function appendInner(read: PeerReadName, held: WorkspaceJson, more: WorkspaceJson): WorkspaceJson {
  const out: WorkspaceJson = { ...held };
  for (const list of INNER_LISTS[read]) {
    if (held[list] === undefined && more[list] === undefined) continue;
    const before = held[list] as unknown[] | null;
    const after = more[list] as unknown[] | null;
    if (list === 'items') out[list] = before === null ? after : after === null ? before : [...before, ...after];
    else out[list] = mergeKeyed(before ?? [], after ?? [], (entry) => joinKeyOf(list, entry));
  }
  return out;
}

/** The lists of a joined read put in section 6's order, which the pages keep when the Tower did not change between them. */
function orderJoined(read: PeerReadName, object: Json): void {
  byPath(object.workspaces as WorkspaceJson[]);
  for (const workspace of object.workspaces as WorkspaceJson[]) {
    if (read === 'machine') (workspace.agents as PeerMachineAgent[]).sort(machineAgentOrder);
    if (read === 'agents') {
      (workspace.architects as Array<{ name: string }>).sort((a, b) => architectOrder(a.name, b.name));
      (workspace.builders as Array<{ id: string }>).sort((a, b) => byteOrder(a.id, b.id));
    }
    if (read === 'decisions') {
      (workspace.followups as PeerDecisionFollowup[] | undefined)?.sort((a, b) => byteOrder(a.id, b.id));
    }
  }
  if (read === 'machine') {
    ((object.memory as Json).byWorkspace as Array<{ workspace: string }> | null)?.sort((a, b) => byteOrder(a.workspace, b.workspace));
    for (const volume of object.volumes as Array<{ workspaces: string[] }>) volume.workspaces.sort(byteOrder);
  }
}

/**
 * The pages of one read, checked, joined into one result (Spec 2125 section 6), by four rules:
 *
 * 1. A workspace marked `continued` appends its entries to the one held.
 * 2. A workspace marked `restarted` replaces the one held.
 * 3. A workspace that arrives again with neither mark replaces the one held: a page that resumed
 *    after a workspace that was gone may send again one sharing its path's prefix, never doubled.
 * 4. Entries inside a workspace are keyed (architect name, builder id, a machine read's agent by its
 *    kind and order key, a decision item by its position), and a repeat replaces the earlier one.
 *
 * The machine-wide values (a `machine` read's own fields and its volumes, `generatedAt`, `unlisted`)
 * are the first page's; the per-workspace lists are joined from every page, keyed by path. The marks
 * are not kept: joined, the read has the shape of one read whole.
 */
export function joinReadPages(read: PeerReadName, pages: readonly PeerReadResult[]): PeerReadResult {
  if (pages.length === 0) throw new Error('reads: no page to join');
  if (read === 'quota') {
    // Issue #2452: one page, which the contract holds an answer to (its `next` is null).
    if (pages.length !== 1 || pages[0].read !== read) throw new Error('reads: the quota read is one page');
    return pages[0];
  }
  const objects = pages.map((page) => {
    if (page.read !== read) throw new Error(`reads: a page of the ${page.read} read cannot join the ${read} read`);
    return (page as unknown as Record<PeerReadName, Json>)[read];
  });

  const held: WorkspaceJson[] = [];
  const heldAt = new Map<string, number>();
  for (const object of objects) {
    for (const workspace of object.workspaces as WorkspaceJson[]) {
      const { continued, restarted: _restarted, ...bare } = workspace;
      const index = heldAt.get(bare.path);
      if (index === undefined) {
        heldAt.set(bare.path, held.length);
        held.push(bare as WorkspaceJson);
      } else {
        held[index] = continued === true ? appendInner(read, held[index], bare as WorkspaceJson) : (bare as WorkspaceJson);
      }
    }
  }

  const first = objects[0];
  const joined: Json = { ...first, workspaces: held };
  if (read === 'machine') {
    const firstMemory = first.memory as Json & { byWorkspace: Array<{ workspace: string }> | null };
    joined.memory = {
      ...firstMemory,
      byWorkspace:
        firstMemory.byWorkspace === null
          ? null
          : objects.reduce<Array<{ workspace: string }>>(
              (all, object) => mergeKeyed(all, ((object.memory as Json).byWorkspace as Array<{ workspace: string }> | null) ?? [], (m) => m.workspace),
              [],
            ),
    };
    type Volume = Json & { path: string; workspaces: string[] };
    const volumes = objects.reduce<Volume[]>(
      (all, object) =>
        mergeKeyed(all, object.volumes as Volume[], (v) => v.path).map((volume) => {
          const earlier = all.find((v) => v.path === volume.path);
          // The first page's volume, with every page's workspaces on it.
          return earlier === undefined ? { ...volume } : { ...earlier, workspaces: [...new Set([...earlier.workspaces, ...volume.workspaces])] };
        }),
      [],
    );
    joined.volumes = volumes;
  }
  orderJoined(read, joined);
  return { read, unlisted: pages[0].unlisted, [read]: joined } as unknown as PeerReadResult;
}
