/**
 * Codex's format check (Spec 2410, R9.3): Codex records, and a capture of what Codev's reporter posted, checked
 * against every item of R9.1 that is relied on, with pass, fail or not checked for each and Codex's version.
 *
 * It reads with Tower's own functions (the head, the allowlist, the location, the probe's parsers), so it
 * checks what the view relies on and not a copy of it. `scripts/codex-format-check.mjs` runs it in the
 * real-session check (R13); its tests run on fixtures; it is never run in CI against Codex. Its report names
 * kinds, fields, counts, line numbers, session ids and paths: never a record's text.
 */

import { realpathSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { helpListsNoDaemon, parseCodexFeatures } from '../../../../utils/codex-probe.js';
import { RECEIVED_REPORT_MARKER } from '../../../agent-state/route.js';
import type { HarnessHeadResult } from '../types.js';
import { allowCodexLine } from './allowlist.js';
import type { CodexHead } from './head.js';
import { readCodexHead } from './head.js';
import { acceptCodexRecord } from './location.js';

/** One record to check: where it is and its text. */
export interface CodexRecordInput {
  path: string;
  text: string;
}

export interface CodexFormatCheckInput {
  records: readonly CodexRecordInput[];
  /** The Codex home the records and the reported paths must be in. */
  codexHome?: string;
  /** Tower's log, run with `CODEV_DEBUG` (its "Lifecycle report received" lines), or one report per line as JSON. */
  posts?: string;
  /** What `codex features list` printed. */
  features?: string;
  /** What `codex --help` printed. */
  help?: string;
  /** Codev's trust mark (`codex-trust-mark.json`), as text. */
  mark?: string;
}

export type CodexFormatOutcome = 'pass' | 'fail' | 'not-checked';

/** R9.1's items, in its order. */
export type CodexFormatItemId =
  | 'location'
  | 'envelope'
  | 'head'
  | 'lines'
  | 'legacy-tools'
  | 'hooks'
  | 'own-environment'
  | 'trust'
  | 'session-end'
  | 'features'
  | 'no-daemon';

export interface CodexFormatItem {
  id: CodexFormatItemId;
  /** What is relied on, as R9.1 says it. */
  relied: string;
  outcome: CodexFormatOutcome;
  detail: string;
}

export interface CodexFormatReport {
  /** Every `cli_version` the records' heads name, in order first seen. */
  versions: string[];
  items: CodexFormatItem[];
  /** No item failed. */
  passed: boolean;
}

/** The events every reporting session sends in a turn with a tool step (R4.2). */
const EXPECTED_EVENTS = ['session-started', 'turn-started', 'tool-activity', 'turn-ended'] as const;
/** A kind's name as it may appear in the report: Codex's tags, never text. */
const KIND_NAME = /^[A-Za-z0-9_.:-]{1,64}$/;
/** Line numbers shown per finding before the rest are counted. */
const SHOWN = 5;

type Raw = Record<string, unknown>;

function isObject(value: unknown): value is Raw {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The path as the file system resolves it, else as given: paths are compared by this key. */
function key(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
}

function shown(found: readonly string[]): string {
  return found.length <= SHOWN ? found.join(', ') : `${found.slice(0, SHOWN).join(', ')} and ${found.length - SHOWN} more`;
}

function kindName(name: unknown): string {
  return typeof name === 'string' && KIND_NAME.test(name) ? name : '(unnamed)';
}

function counted(counts: ReadonlyMap<string, number>): string {
  return [...counts].map(([name, count]) => `${name} ×${count}`).join(', ');
}

function bump(counts: Map<string, number>, name: string): void {
  counts.set(name, (counts.get(name) ?? 0) + 1);
}

// --- the records ---

interface RecordLine {
  /** 1-based, as an editor counts. */
  number: number;
  /** Byte offset in the file: the line's entries' ids (R6.8). */
  offset: number;
  /** The line parsed, or null when it is not a JSON object. */
  raw: Raw | null;
}

interface ReadRecord {
  path: string;
  name: string;
  lines: RecordLine[];
  /** The head's `payload.id`, when it names one. */
  headSession: string | undefined;
  head: HarnessHeadResult;
}

function parseLine(text: string): Raw | null {
  try {
    const value = JSON.parse(text) as unknown;
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}

function readRecord(record: CodexRecordInput, reportedSession: string | undefined): ReadRecord {
  const lines: RecordLine[] = [];
  let offset = 0;
  record.text.split('\n').forEach((line, index) => {
    const text = line.endsWith('\r') ? line.slice(0, -1) : line;
    if (text.trim() !== '') lines.push({ number: index + 1, offset, raw: parseLine(text) });
    offset += Buffer.byteLength(line, 'utf8') + 1;
  });
  const first = lines[0]?.raw ?? undefined;
  const payload = isObject(first) && isObject(first.payload) ? first.payload : undefined;
  const headSession = typeof payload?.id === 'string' ? payload.id : undefined;
  // The session the reporter named for this file when there is one (so another session's head fails), else the
  // head's own.
  const head = readCodexHead(first, reportedSession ?? headSession ?? '');
  return { path: record.path, name: basename(record.path), lines, headSession, head };
}

function fitHead(record: ReadRecord): CodexHead | undefined {
  return 'head' in record.head ? (record.head.head as CodexHead) : undefined;
}

// --- the reports ---

interface Report {
  agent: string;
  sessionId: string;
  event: string;
  at: number;
  record: string | undefined;
}

function agentKey(agent: unknown): string | undefined {
  if (!isObject(agent)) return undefined;
  if (agent.kind === 'builder' && typeof agent.worktreePath === 'string') return `builder at ${agent.worktreePath}`;
  if (agent.kind === 'architect' && typeof agent.workspacePath === 'string' && typeof agent.name === 'string') {
    return `architect '${agent.name}' of ${agent.workspacePath}`;
  }
  if (agent.kind === 'machine-manager') return 'the Machine Manager';
  return undefined;
}

/** The reports in a capture: Tower's debug lines, or a report per line as JSON. Lines of neither are skipped. */
export function parseReportCapture(text: string): Report[] {
  const reports: Report[] = [];
  for (const line of text.split(/\r?\n/)) {
    const at = line.indexOf(RECEIVED_REPORT_MARKER);
    const json = at >= 0 ? line.slice(at + RECEIVED_REPORT_MARKER.length) : line.trim().startsWith('{') ? line.trim() : undefined;
    if (json === undefined) continue;
    const body = parseLine(json.trim());
    if (body === null || typeof body.event !== 'string' || typeof body.sessionId !== 'string' || typeof body.at !== 'number') continue;
    reports.push({
      agent: agentKey(body.agent) ?? '',
      sessionId: body.sessionId,
      event: body.event,
      at: body.at,
      record: typeof body.record === 'string' ? body.record : undefined,
    });
  }
  return reports;
}

// --- the items ---

type Check = Omit<CodexFormatItem, 'id' | 'relied'>;

const pass = (detail: string): Check => ({ outcome: 'pass', detail });
const fail = (detail: string): Check => ({ outcome: 'fail', detail });
const notChecked = (detail: string): Check => ({ outcome: 'not-checked', detail });

function checkLocation(records: ReadRecord[], reports: Report[] | undefined, home: string | undefined): Check {
  if (home === undefined) return notChecked('no Codex home given');
  if (records.length === 0 && (reports === undefined || reports.every(r => r.record === undefined))) {
    return notChecked('no record and no reported path given');
  }
  const refused: string[] = [];
  for (const record of records) {
    if (record.headSession === undefined) refused.push(`${record.name}: its head names no session`);
    else {
      const accepted = acceptCodexRecord(record.path, record.headSession, home);
      if ('rejected' in accepted) refused.push(`${record.name}: ${accepted.rejected}`);
    }
  }
  const reported = new Map<string, string>();
  for (const report of reports ?? []) if (report.record !== undefined) reported.set(`${report.sessionId}\n${report.record}`, report.sessionId);
  for (const [both, sessionId] of reported) {
    const path = both.slice(sessionId.length + 1);
    const accepted = acceptCodexRecord(path, sessionId, home);
    if ('rejected' in accepted) refused.push(`reported for ${sessionId}: ${basename(path)}: ${accepted.rejected}`);
  }
  if (reports !== undefined) {
    const named = new Set([...reported.keys()].map(both => key(both.slice(both.indexOf('\n') + 1))));
    for (const record of records) if (!named.has(key(record.path))) refused.push(`${record.name}: no report names it`);
  }
  if (refused.length > 0) return fail(shown(refused));
  return pass(`${records.length} record(s) and ${reported.size} reported path(s) are rollout files of their session in ${home}'s sessions/YYYY/MM/DD`);
}

function checkEnvelope(records: ReadRecord[]): Check {
  if (records.length === 0) return notChecked('no record given');
  const bad: string[] = [];
  let lines = 0;
  for (const record of records) {
    for (const line of record.lines) {
      lines += 1;
      if (line.raw === null) bad.push(`${record.name}:${line.number} is not a JSON object`);
      else if (typeof line.raw.type !== 'string' || !isObject(line.raw.payload)) bad.push(`${record.name}:${line.number} lacks type or payload`);
    }
  }
  if (bad.length > 0) return fail(shown(bad));
  return pass(`${lines} line(s), each a JSON object with type and payload`);
}

function checkHead(records: ReadRecord[]): Check {
  if (records.length === 0) return notChecked('no record given');
  const bad: string[] = [];
  const read: string[] = [];
  for (const record of records) {
    if ('misfit' in record.head) bad.push(`${record.name}: ${record.head.misfit}`);
    else {
      const head = record.head.head as CodexHead;
      if (head.version === undefined) bad.push(`${record.name}: its head names no cli_version`);
      else read.push(`${record.name}: ${head.mode}, Codex ${head.version}`);
    }
  }
  if (bad.length > 0) return fail(shown(bad));
  return pass(shown(read));
}

function checkLines(records: ReadRecord[]): Check {
  const readable = records.filter(record => fitHead(record) !== undefined);
  if (readable.length === 0) return notChecked(records.length === 0 ? 'no record given' : 'no record has a head that fits');
  const misfits: string[] = [];
  const dropped = new Map<string, number>();
  const skippedKinds = new Map<string, number>();
  let passed = 0;
  for (const record of readable) {
    const head = fitHead(record);
    for (const line of record.lines) {
      if (line.raw === null) continue;
      const result = allowCodexLine(line.raw, line.offset, head);
      if ('misfit' in result) misfits.push(`${record.name}:${line.number}: ${result.misfit}`);
      else if ('drop' in result) {
        bump(dropped, result.drop);
        const payload = isObject(line.raw.payload) ? line.raw.payload : {};
        if (result.drop === 'line-type') bump(skippedKinds, kindName(line.raw.type));
        else if (result.drop === 'event-type') bump(skippedKinds, `event_msg:${kindName(payload.type)}`);
        else if (result.drop === 'item-kind') bump(skippedKinds, `item:${kindName(isObject(payload.item) ? payload.item.type : undefined)}`);
      } else passed += 1;
    }
  }
  const skipped = skippedKinds.size === 0 ? '' : `; kinds skipped: ${counted(skippedKinds)}`;
  const summary = `${passed} line(s) passed, dropped: ${dropped.size === 0 ? 'none' : counted(dropped)}${skipped}`;
  if (misfits.length > 0) return fail(`${shown(misfits)} (${summary})`);
  return pass(summary);
}

/** The card a legacy call is drawn as, by the allowlist's answer. */
function cardOf(raw: Raw, offset: number, head: CodexHead): string | undefined {
  const result = allowCodexLine(raw, offset, head);
  const entry = 'entry' in result ? result.entry : undefined;
  if (entry === undefined || entry.type !== 'assistant') return undefined;
  const block = entry.message.content[0];
  return block !== undefined && block.type === 'tool_use' ? block.name.replace(/^codex\./, '') : undefined;
}

function checkLegacyTools(records: ReadRecord[]): Check {
  const legacy = records.filter(record => fitHead(record)?.mode === 'legacy');
  if (legacy.length === 0) return notChecked('no legacy record given (a paginated record names no tool)');
  const cards = new Map<string, number>();
  const unknown: string[] = [];
  for (const record of legacy) {
    const head = fitHead(record) as CodexHead;
    for (const line of record.lines) {
      const raw = line.raw;
      if (raw === null || raw.type !== 'response_item' || !isObject(raw.payload)) continue;
      const kind = raw.payload.type;
      if (kind !== 'function_call' && kind !== 'custom_tool_call' && kind !== 'local_shell_call') continue;
      const name = kind === 'local_shell_call' ? 'local_shell_call' : kindName(raw.payload.name);
      const card = cardOf(raw, line.offset, head);
      if (card === undefined) continue;
      bump(cards, `${name}→${card}`);
      if (card === 'tool' && /shell|exec|patch|plan/i.test(name)) unknown.push(`${record.name}:${line.number}: ${name} drawn as a tool by name`);
    }
  }
  if (cards.size === 0) return notChecked('no tool call in the legacy record(s)');
  if (unknown.length > 0) return fail(`${shown(unknown)} (${counted(cards)})`);
  return pass(counted(cards));
}

function sessionsOf(records: ReadRecord[]): string[] {
  return records.map(record => record.headSession).filter((id): id is string => id !== undefined);
}

/**
 * The reports checked: those of the given records' sessions when records are given (another harness's agent,
 * such as a Claude Code Machine Manager on the same Tower, reports too), else every one.
 */
function reportsChecked(records: ReadRecord[], reports: Report[]): Report[] {
  if (records.length === 0) return reports;
  const sessions = new Set(sessionsOf(records));
  return reports.filter(report => sessions.has(report.sessionId));
}

/**
 * Whether a record holds a tool call, as the allowlist reads it. A record whose head does not fit counts as
 * holding one, so what cannot be read keeps the stricter rule (its head fails on its own item).
 */
function holdsToolCall(record: ReadRecord): boolean {
  const head = fitHead(record);
  if (head === undefined) return true;
  return record.lines.some(line => {
    if (line.raw === null) return false;
    const result = allowCodexLine(line.raw, line.offset, head);
    // A paginated tool item is read as its call and its result together (`entries`); a legacy call alone.
    const entries = 'entry' in result ? [result.entry] : 'entries' in result ? result.entries : [];
    return entries.some(entry => entry.type === 'assistant' && entry.message.content.some(block => block.type === 'tool_use'));
  });
}

function checkHooks(records: ReadRecord[], reports: Report[] | undefined): Check {
  if (reports === undefined) return notChecked("no capture of the reporter's posts given");
  if (reports.length === 0) return fail('the capture holds no report');
  const events = new Map<string, Set<string>>();
  for (const report of reportsChecked(records, reports)) {
    let seen = events.get(report.sessionId);
    if (seen === undefined) events.set(report.sessionId, (seen = new Set()));
    seen.add(report.event);
  }
  // A session that called no tool has none to report (R13: a plain question, a new conversation). With records
  // given, tool-activity is asked of a session only when one of its records holds a tool call.
  const tooled = new Set(records.filter(holdsToolCall).map(record => record.headSession));
  const asksTools = (sessionId: string) => records.length === 0 || tooled.has(sessionId);
  const missing: string[] = [];
  for (const sessionId of sessionsOf(records)) if (!events.has(sessionId)) missing.push(`${sessionId}: its record's session reported nothing`);
  let toolless = 0;
  for (const [sessionId, seen] of events) {
    if (!asksTools(sessionId)) toolless += 1;
    const lacking = EXPECTED_EVENTS.filter(event => !seen.has(event) && (event !== 'tool-activity' || asksTools(sessionId)));
    if (lacking.length > 0) missing.push(`${sessionId} lacks ${lacking.join(', ')}`);
  }
  if (missing.length > 0) return fail(shown(missing));
  const asked = [...events.values()].filter(seen => seen.has('needs-input')).length;
  const unasked = toolless === 0 ? '' : ` (tool-activity not asked of ${toolless}: no tool call in its record)`;
  return pass(`${events.size} session(s), each reported ${EXPECTED_EVENTS.join(', ')}${unasked}; needs-input in ${asked}`);
}

function checkOwnEnvironment(records: ReadRecord[], reports: Report[] | undefined): Check {
  if (reports === undefined) return notChecked("no capture of the reporter's posts given");
  if (reports.length === 0) return fail('the capture holds no report');
  const agents = new Map<string, Set<string>>();
  for (const report of reportsChecked(records, reports)) {
    let named = agents.get(report.sessionId);
    if (named === undefined) agents.set(report.sessionId, (named = new Set()));
    named.add(report.agent);
  }
  const bad: string[] = [];
  for (const [sessionId, named] of agents) {
    if (named.has('')) bad.push(`${sessionId}: a report names no agent`);
    else if (named.size > 1) bad.push(`${sessionId}: reports name ${named.size} agents`);
  }
  if (agents.size === 0) return fail("no report names a given record's session");
  if (bad.length > 0) return fail(shown(bad));
  const distinct = new Set([...agents.values()].flatMap(named => [...named])).size;
  return pass(`${agents.size} session(s) from ${distinct} agent(s); each session's reports name one agent, its own`);
}

function checkSessionEnd(records: ReadRecord[], reports: Report[] | undefined, mark: string | undefined, home: string | undefined): Check {
  const absent = [mark === undefined && 'the trust mark', reports === undefined && "the reporter's posts", home === undefined && 'the Codex home'].filter(Boolean);
  if (absent.length > 0) return notChecked(`not given: ${absent.join(', ')}`);
  let entry: unknown;
  try {
    const parsed = JSON.parse(mark as string) as unknown;
    entry = isObject(parsed) && isObject(parsed.homes) ? parsed.homes[resolve(home as string)] : undefined;
  } catch {
    return fail('the trust mark is not JSON');
  }
  if (!isObject(entry) || typeof entry.at !== 'number' || typeof entry.declarations !== 'string') return fail('the trust mark has no entry for this Codex home');
  const checked = reportsChecked(records, reports as Report[]);
  if (checked.length === 0) return fail("the capture holds no report of a given record's session");
  const last = Math.max(...checked.map(report => report.at));
  if (entry.at <= last) return fail('the mark was last written before the last report: SessionEnd did not run, or an agent had not exited');
  return pass(`the mark (declarations ${entry.declarations.slice(0, 8)}…) was written after the last report`);
}

function checkFeatures(text: string | undefined): Check {
  if (text === undefined) return notChecked('no output of `codex features list` given');
  const rows = parseCodexFeatures(text);
  if (rows === null) return fail('no row recognised');
  if (!rows.has('hooks')) return fail(`${rows.size} row(s), none named hooks`);
  const daemon = rows.has('daemon_auto_start') ? `, daemon_auto_start ${String(rows.get('daemon_auto_start'))}` : ', no daemon_auto_start row';
  return pass(`${rows.size} row(s): hooks ${String(rows.get('hooks'))}${daemon}`);
}

function checkNoDaemon(text: string | undefined): Check {
  if (text === undefined) return notChecked('no output of `codex --help` given');
  return helpListsNoDaemon(text) ? pass('listed') : fail('not listed');
}

/** Check Codex's format against R9.1. Pure but for resolving the paths it compares. */
export function checkCodexFormat(input: CodexFormatCheckInput): CodexFormatReport {
  const reports = input.posts === undefined ? undefined : parseReportCapture(input.posts);
  const reportedSession = new Map<string, string>();
  for (const report of reports ?? []) if (report.record !== undefined) reportedSession.set(key(report.record), report.sessionId);
  const records = input.records.map(record => readRecord(record, reportedSession.get(key(record.path))));
  const versions = [...new Set(records.map(record => fitHead(record)?.version).filter((v): v is string => v !== undefined))];
  const item = (id: CodexFormatItemId, relied: string, check: Check): CodexFormatItem => ({ id, relied, ...check });
  const items: CodexFormatItem[] = [
    item('location', "the record's location and names", checkLocation(records, reports, input.codexHome)),
    item('envelope', 'the line envelope', checkEnvelope(records)),
    item('head', 'the head (id, history_mode, cli_version)', checkHead(records)),
    item('lines', 'the lines, kinds and fields of R6', checkLines(records)),
    item('legacy-tools', "the shell, patch and plan tools' names in legacy records", checkLegacyTools(records)),
    item('hooks', 'hooks given by -c, honoured', checkHooks(records, reports)),
    item('own-environment', 'hooks run under --no-daemon with the launch environment', checkOwnEnvironment(records, reports)),
    item('trust', 'trust kept per declaration, a trusted hook raising no review', notChecked("seen on Codex's screen in the real-session check, not in a file")),
    item('session-end', 'SessionEnd run at shutdown', checkSessionEnd(records, reports, input.mark, input.codexHome)),
    item('features', "codex features list's rows", checkFeatures(input.features)),
    item('no-daemon', '--no-daemon in codex --help', checkNoDaemon(input.help)),
  ];
  return { versions, items, passed: items.every(entry => entry.outcome !== 'fail') };
}
