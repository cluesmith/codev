/**
 * The three reads of a Tower (Spec 2125 section 6), both halves in one module so they cannot drift:
 *
 * - **The receiving Tower's projection.** {@link projectMachine}, {@link projectAgents} and
 *   {@link projectDecisions} fill section 6's fields one by one from the local reads, then bound
 *   every value by {@link PEER_READ_RULES} and put the entries in their order. The same projection
 *   answers this Tower's own `GET /api/peer/read` and a peer, so the two shapes are one.
 * - **The asking Tower's check.** {@link validateReadPage} reads a page's object against the same
 *   rules, refusing the whole of it at the first field that does not fit.
 *
 * Bounding (the receiving side), by field rule:
 * - every string loses the excluded code points (the list contract section 5 gives for
 *   `fromOwnerEmail`) and any lone surrogate; a question or ruling over 1 000 code points is cut to
 *   999 and ends in "…"; a time is written as its UTC instant;
 * - a value that still does not fit its bound is dropped: a nullable one becomes null; any other
 *   leaves out the nearest entry of a list that holds it (an agent, a builder, an item, a volume);
 *   a workspace or volume left out, by this or by the 16-volume limit, is counted in `unlisted`.
 *   A machine-wide value with nothing to leave out of (the Codev version, say) fails the read: it
 *   is never sent outside its bound.
 *
 * Ordering: workspaces by path, in byte order; architects `main` first, then by name; builders by
 * id; a machine read's agents architects first, then builders; decision items in file order.
 */

import {
  PEER_READ_CUT_MARK,
  PEER_READ_INSTANT_PATTERN,
  PEER_READ_RULES,
  PEER_READ_STRING_BOUNDS,
  type MachineAgentsReport,
  type MachineDecisionsReport,
  type MachineStatus,
  type PeerAgentsRead,
  type PeerAgentState,
  type PeerDecisionsRead,
  type PeerMachineAgent,
  type PeerMachineRead,
  type PeerReadName,
  type PeerReadObjects,
  type PeerReadResult,
  type PeerReadRule,
  type PeerReadStringKind,
  type ServedAgentState,
} from '@cluesmith/codev-types';
import { isSameWorkspace } from '../utils/workspace-address.js';
import { holdsExcludedCodePoint, withoutExcludedCodePoints } from './contract.js';

/** What the reads are built from: the local machine reads, as the `/api/machine*` routes make them. */
export interface PeerReadSources {
  machine(): Promise<MachineStatus>;
  /** The agents read without the IDE's availability, which no read carries. */
  agents(): Promise<Pick<MachineAgentsReport, 'generatedAt' | 'workspaces'>>;
  decisions(): Promise<MachineDecisionsReport>;
  /**
   * The workspace a read's `workspace` names here, as a message's address would find it: a running
   * one first, then one on record. `null` when none answers to the name.
   */
  workspaceNamed(name: string): string | null;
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
  if (kind === 'question' || kind === 'ruling') return cutText(clean, PEER_READ_STRING_BOUNDS[kind].max);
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

function machineAgentOrder(a: PeerMachineAgent, b: PeerMachineAgent): number {
  if (a.kind !== b.kind) return a.kind === 'architect' ? -1 : 1;
  return a.kind === 'architect' ? architectOrder(a.name, b.name) : byteOrder(a.id, b.id);
}

// ===========================================================================
// The projections
// ===========================================================================

/** Is `path` the workspace a read was narrowed to? Compared by workspace key. Every one when not narrowed. */
function within(path: string, workspacePath: string | null): boolean {
  return workspacePath === null || isSameWorkspace(path, workspacePath);
}

function agentStateOf(state: ServedAgentState | null): PeerAgentState | null {
  return state === null ? null : { state: state.state, since: state.since };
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

/** The `agents` read of `report`: section 6's fields, bounded and ordered, narrowed to one workspace when given. */
export function projectAgents(
  report: Pick<MachineAgentsReport, 'generatedAt' | 'workspaces'>,
  workspacePath: string | null = null,
): PeerReadResult {
  const raw: PeerAgentsRead = {
    generatedAt: report.generatedAt,
    workspaces: report.workspaces
      .filter((w) => within(w.path, workspacePath))
      .map((w) => ({
        path: w.path,
        name: w.name,
        running: w.running,
        unreadable: w.error !== null,
        architects: w.architects.map((a) => ({ name: a.name, agentState: agentStateOf(a.agentState) })),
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
        })),
      })),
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
 * The `decisions` read of `report`: each workspace the local read covers, and every item of its
 * `## Open` section with its question, ruling and asked time only; bounded, items in file order.
 */
export function projectDecisions(report: MachineDecisionsReport, workspacePath: string | null = null): PeerReadResult {
  const raw: PeerDecisionsRead = {
    generatedAt: report.generatedAt,
    workspaces: report.workspaces
      .filter((w) => within(w.path, workspacePath))
      .map((w) => ({
        path: w.path,
        name: w.name,
        hasFile: w.hasFile,
        items:
          w.open === null
            ? null
            : w.open.items.map((item) => ({
                id: item.id,
                question: item.question,
                currentRuling: item.currentRuling,
                askedAt: item.stamp?.instant ?? null,
              })),
      })),
  };
  const { object, unlisted } = boundRead('decisions', raw);
  byPath(object.workspaces);
  return { read: 'decisions', unlisted, decisions: object };
}

/** One read of this Tower, built from its sources now, narrowed to one workspace when given. */
export async function buildRead(sources: PeerReadSources, read: PeerReadName, workspacePath: string | null): Promise<PeerReadResult> {
  switch (read) {
    case 'machine':
      return projectMachine(await sources.machine(), workspacePath);
    case 'agents':
      return projectAgents(await sources.agents(), workspacePath);
    case 'decisions':
      return projectDecisions(await sources.decisions(), workspacePath);
  }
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
