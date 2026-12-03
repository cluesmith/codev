/**
 * Spec 2045 (R13a): whether an answer from Tower's two site reads is the contract the Site view's
 * models rely on, down to each row. An answer that is not is a failed read ("not in the expected
 * form"), shown as any failed read is; it never reaches a model, so a bad entry cannot throw inside
 * the view. Every field a model reads is checked, and nothing it does not.
 */

import type { SiteAgentsReport, SiteDecisionsReport } from '@cluesmith/codev-types';

type Check = (value: unknown) => boolean;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const isString: Check = (value) => typeof value === 'string';
const isBoolean: Check = (value) => typeof value === 'boolean';
const isNumber: Check = (value) => typeof value === 'number' && Number.isFinite(value);
const nullOr = (check: Check): Check => (value) => value === null || check(value);
const oneOf = (...allowed: string[]): Check => (value) => typeof value === 'string' && allowed.includes(value);
const arrayOf = (check: Check): Check => (value) => Array.isArray(value) && value.every(check);

/** A record whose listed fields each pass their check (absent fields are `undefined`). */
function shape(fields: Record<string, Check>): Check {
  return (value) => isRecord(value) && Object.entries(fields).every(([name, check]) => check(value[name]));
}

const isNeedsInput = shape({
  kind: oneOf('permission', 'question', 'other'),
  tool: (v) => v === undefined || isString(v),
  summary: (v) => v === undefined || isString(v),
});

const isServedAgentState = shape({
  state: oneOf('working', 'needs-input', 'idle', 'blocked', 'dead'),
  since: isString,
  alive: nullOr(isBoolean),
  activity: nullOr(oneOf('working', 'needs-input', 'idle')),
  activityAt: nullOr(isString),
  backgroundWork: isBoolean,
  needsInput: (v) => v === undefined || isNeedsInput(v),
});

const isArchitectRow = shape({
  name: isString,
  tabId: isString,
  agentState: nullOr(isServedAgentState),
  lastDataAt: nullOr(isString),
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

const isDecisionItem = shape({
  id: isString,
  stamp: nullOr(shape({ raw: isString, instant: nullOr(isString) })),
  question: isString,
  bodyMarkdown: isString,
  options: arrayOf(shape({ word: isString, description: isString, recommended: isBoolean })),
  currentRuling: isString,
  qa: Array.isArray,
  fingerprint: isString,
  problems: arrayOf(isString),
  writable: isBoolean,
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
    problems: arrayOf(oneOf('open-missing', 'open-multiple', 'ruled-multiple')),
  })),
  reason: nullOr(isString),
});

const isDecisionsReport = shape({
  generatedAt: isString,
  workspaces: arrayOf(isDecisionsWorkspace),
});

export function isSiteAgentsReport(body: unknown): body is SiteAgentsReport {
  return isAgentsReport(body);
}

export function isSiteDecisionsReport(body: unknown): body is SiteDecisionsReport {
  return isDecisionsReport(body);
}
