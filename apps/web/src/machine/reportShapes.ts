/**
 * Spec 2045 (R13a), Spec 2093: whether an answer from Tower's machine reads, or the machine reading the
 * page hands the view (`GET /api/machine`), is the contract the Machine view's models rely on, down to each
 * row. An answer that is not is a failed read ("not in the expected form"), shown as any failed read
 * is; it never reaches a model, so a bad entry cannot throw inside the view. Every field a model
 * reads is checked, and nothing it does not.
 */

import type { DecisionFollowup, MachineAgentsReport, MachineDecisionsReport, MachineStatus, MachineUsageReport } from '@cluesmith/codev-types';

type Check = (value: unknown) => boolean;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const isString: Check = (value) => typeof value === 'string';
const isBoolean: Check = (value) => typeof value === 'boolean';
const isNumber: Check = (value) => typeof value === 'number' && Number.isFinite(value);
/** A time the models place on an axis: a string `Date.parse` reads. */
const isTime: Check = (value) => typeof value === 'string' && !Number.isNaN(Date.parse(value));
const nullOr = (check: Check): Check => (value) => value === null || check(value);
const oneOf = (...allowed: string[]): Check => (value) => typeof value === 'string' && allowed.includes(value);
const arrayOf = (check: Check): Check => (value) => Array.isArray(value) && value.every(check);
const optional = (check: Check): Check => (value) => value === undefined || check(value);

/** A record whose listed fields each pass their check (absent fields are `undefined`). */
function shape(fields: Record<string, Check>): Check {
  return (value) => isRecord(value) && Object.entries(fields).every(([name, check]) => check(value[name]));
}

const isNeedsInput = shape({
  kind: oneOf('permission', 'question', 'other', 'dialog'),
  tool: optional(isString),
  summary: optional(isString),
});

const isServedAgentState = shape({
  state: oneOf('working', 'needs-input', 'idle', 'blocked', 'dead'),
  since: isString,
  alive: nullOr(isBoolean),
  activity: nullOr(oneOf('working', 'needs-input', 'idle')),
  activityAt: nullOr(isString),
  backgroundWork: isBoolean,
  needsInput: optional(isNeedsInput),
});

const isArchitectRow = shape({
  name: isString,
  tabId: isString,
  agentState: nullOr(isServedAgentState),
  lastDataAt: nullOr(isString),
  // Issue #2492: its live terminal and harness; absent when none, or from an older Tower.
  terminalId: optional(isString),
  harness: optional(isString),
});

const isBuilderRow = shape({
  id: isString,
  tabId: nullOr(isString),
  issueId: nullOr(isString),
  issueTitle: nullOr(isString),
  phase: isString,
  protocolPhase: isString,
  planPhases: arrayOf(shape({ id: isString, status: isString })),
  blockedGate: nullOr(isString),
  blockedSince: nullOr(isString),
  spawnedByArchitect: nullOr(isString),
  worktreePath: isString,
  pr: nullOr(shape({ number: isNumber, merged: isBoolean, draft: nullOr(isBoolean) })),
  agentState: nullOr(isServedAgentState),
  lastDataAt: nullOr(isString),
  // Spec 2458: the builder's own estimate; absent from a Tower older than it.
  estimate: optional(nullOr(isNumber)),
  // Spec 2492: its timing facts; null when unknown, absent from an older Tower.
  estimateAt: optional(nullOr(isTime)),
  estimateChangedAt: optional(nullOr(isTime)),
  phaseSince: optional(nullOr(isTime)),
  // Issue #2492: its live terminal and harness; absent when none, or from an older Tower.
  terminalId: optional(isString),
  harness: optional(isString),
});

const isAgentsWorkspace = shape({
  path: isString,
  name: isString,
  running: isBoolean,
  lastUsed: nullOr(isString),
  error: nullOr(isString),
  architects: arrayOf(isArchitectRow),
  builders: arrayOf(isBuilderRow),
});

const isAgentsReport = shape({
  generatedAt: isString,
  ide: shape({ available: isBoolean, reason: nullOr(isString) }),
  workspaces: arrayOf(isAgentsWorkspace),
});

const isStamp = shape({
  raw: isString,
  instant: nullOr(isString),
  timeOnly: optional((v) => v === true),
  unconvertedReason: optional(oneOf('unknown-zone', 'nonexistent-time', 'ambiguous-time')),
});

/** What both kinds of entry carry. A Tower older than questions (Spec 2209) gives no instant and no number. */
const QA_ENTRY = { time: isString, instant: optional(isString), markdown: isString, number: optional(isNumber) };

/** One entry of an item's questions and answers: what the person asked, or an architect's answer. */
const isQaEntry: Check = (value) => isRecord(value) && (
  value.kind === 'asked'
    ? shape({ ...QA_ENTRY, answered: isBoolean, to: optional(isString), delivery: optional(isString), deliveryReason: optional(isString) })(value)
    : value.kind === 'answer' && shape({ ...QA_ENTRY, name: isString })(value)
);

const isDecisionItem = shape({
  id: isString,
  stamp: nullOr(isStamp),
  question: isString,
  bodyMarkdown: isString,
  options: arrayOf(shape({ word: isString, description: isString, recommended: isBoolean })),
  currentRuling: isString,
  qa: arrayOf(isQaEntry),
  questionTo: optional(nullOr(isString)),
  // Spec 2209: any text, so that a kind added later reads as unknown rather than refusing the read.
  kind: optional(isString),
  kindWritten: optional(isString),
  fingerprint: isString,
  problems: arrayOf(oneOf('id-missing', 'duplicate-id', 'your-word-missing', 'your-word-multiple')),
  writable: isBoolean,
});

const isDecisionRequest = shape({ id: isString, qa: arrayOf(isQaEntry), waitingOn: oneOf('owner', 'architect'), trackedAt: optional(isString) });
const isFollowup = shape({
  id: isString, architect: isString, title: isString, owes: isString,
  dueAt: nullOr(isTime), openedAt: isTime, latestNewsAt: nullOr(isTime), endedAt: nullOr(isTime),
  posts: arrayOf(shape({ kind: oneOf('news', 'reply'), markdown: isString, at: isTime })),
});

export function isDecisionFollowupList(value: unknown): value is DecisionFollowup[] {
  return arrayOf(isFollowup)(value);
}

/**
 * Spec 2269: a workspace's requests to its `main`; absent from an older Tower's read and another
 * Tower's. A Tower older than Track (Spec 2299) sends no `tracked`.
 */
const isDecisionRequests = shape({
  to: nullOr(isString),
  workspaceName: isString,
  open: arrayOf(isDecisionRequest),
  tracked: optional(arrayOf(isDecisionRequest)),
  followups: optional(isDecisionFollowupList),
});

/** Spec 2294: a stuck terminal. Its kind and cause are any text, so that one added later does not refuse the read. */
const isStuckTerminal = shape({
  id: isString,
  kind: isString,
  agent: isString,
  cause: isString,
  since: isTime,
  why: isString,
  action: isString,
  heldMessages: isNumber,
  tabId: nullOr(isString),
  terminalId: nullOr(isString),
  harness: nullOr(isString),
});

const isDecisionsWorkspace = shape({
  path: isString,
  name: isString,
  hasFile: nullOr(isBoolean),
  filePath: nullOr(isString),
  open: nullOr(shape({
    path: isString,
    version: isString,
    items: arrayOf(isDecisionItem),
    problems: arrayOf(oneOf('open-missing', 'open-multiple', 'ruled-multiple', 'items-outside-open')),
    // Issue #2437: absent from an older Tower, and with no item outside `## Open`.
    outsideOpen: optional(arrayOf(isString)),
  })),
  reason: nullOr(isString),
  requests: optional(isDecisionRequests),
  followups: optional(isDecisionFollowupList),
  // Absent from a Tower older than the stuck terminals.
  stuck: optional(arrayOf(isStuckTerminal)),
  // Issue #2403: `true` or absent (a Tower older than it).
  terminalOverTunnel: optional((value) => value === true),
});

const isDecisionsReport = shape({
  generatedAt: isString,
  workspaces: arrayOf(isDecisionsWorkspace),
  machineManagerStuck: optional(nullOr(isStuckTerminal)),
});

/**
 * What the machine line (`machineLine.ts`) and the decisions counts (`openDecisionCounts`) read. The
 * load and memory are charted from the usage read (Spec 2093), so they are not read from here.
 */
const isMachineReading = shape({
  volumes: arrayOf(shape({ path: isString, free: nullOr(isNumber), total: nullOr(isNumber), reason: nullOr(isString) })),
  codevVersion: isString,
  // #2322: absent from an older Tower's answer.
  codevCommit: optional(isString),
  // `plan` (Spec 2093) may be absent from an older Tower's answer.
  harnesses: arrayOf(shape({
    name: isString, installed: nullOr(isBoolean), signedIn: nullOr(isBoolean), plan: optional(nullOr(isString)), reason: nullOr(isString),
  })),
  workspaces: arrayOf(shape({
    path: isString,
    openDecisions: nullOr(isNumber),
    // Issue #2295: absent from an older Tower's answer.
    openRequests: optional(nullOr(shape({ waiting: isNumber, responding: isNumber }))),
  })),
});

const isQuotaAccount = shape({
  label: nullOr(isString),
  current: isBoolean,
  plan: nullOr(isString),
  asOf: isTime,
  groups: arrayOf(shape({
    name: nullOr(isString),
    windows: arrayOf(shape({ label: isString, usedPercent: nullOr(isNumber), resetsAt: nullOr(isTime) })),
  })),
});

const isHarnessQuota = shape({
  harness: isString,
  state: oneOf('read', 'reading', 'stale', 'refused', 'changed', 'signed-out', 'unavailable', 'unreadable', 'off'),
  reason: nullOr(isString),
  nextTryAt: nullOr(isTime),
  accounts: arrayOf(isQuotaAccount),
  signedInAt: optional(nullOr(isTime)),
});

/**
 * What the Machine charts (`machineCharts.ts`), the Harnesses block (`harnesses.ts`) and the
 * Workspaces table (`overview.ts`) read of the usage read: the load, the owner's quota, and each
 * workspace's tokens and minutes with the tokens' and the time's states.
 */
const isUsageReport = shape({
  generatedAt: isTime,
  load: shape({
    since: nullOr(isTime),
    bucketMinutes: (value) => isNumber(value) && (value as number) > 0,
    cpus: isNumber,
    memoryTotal: isNumber,
    loadReason: nullOr(isString),
    buckets: arrayOf(shape({ at: isTime, loadPeak: nullOr(isNumber), memoryUsedPeak: nullOr(isNumber) })),
    latest: nullOr(shape({ at: isTime, load: nullOr(isNumber), memoryUsed: nullOr(isNumber) })),
  }),
  usage: nullOr(shape({
    quota: arrayOf(isHarnessQuota),
    rows: arrayOf(shape({
      path: nullOr(isString),
      tokens: arrayOf(shape({ harness: isString, input: isNumber, cachedInput: isNumber, output: isNumber })),
      minutes: isNumber,
    })),
    tokens: shape({
      state: oneOf('read', 'reading', 'partial', 'unreadable'),
      asOf: nullOr(isTime),
      sources: arrayOf(shape({ harness: isString, state: oneOf('read', 'reading', 'unreadable', 'not-recorded'), reason: nullOr(isString) })),
    }),
    time: shape({ state: oneOf('read', 'unsaved', 'unreadable'), since: nullOr(isTime), reason: nullOr(isString) }),
  })),
  usageReason: nullOr(isString),
});

export function isMachineStatus(body: unknown): body is MachineStatus {
  return isMachineReading(body);
}

export function isMachineAgentsReport(body: unknown): body is MachineAgentsReport {
  return isAgentsReport(body);
}

export function isMachineDecisionsReport(body: unknown): body is MachineDecisionsReport {
  return isDecisionsReport(body);
}

export function isMachineUsageReport(body: unknown): body is MachineUsageReport {
  return isUsageReport(body);
}
