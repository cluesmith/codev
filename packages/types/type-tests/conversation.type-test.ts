/**
 * Compile-time guard for the conversation view's wire contract (Spec 2136, R13).
 *
 * Never executed or shipped; checked by `check-types:tests` (see
 * canvas-command.type-test.ts for why it lives outside `src/`).
 *
 * What it protects: the stream's events are one union told apart by `type`, so a page that
 * switches on `type` gets each event's own fields, and a new event type breaks the exhaustive map
 * below until it is handled. A lifecycle report without `record` (an older reporter) still compiles.
 * The same holds for the codes a request to explain a command is refused with (Spec 2289, R2.2).
 */

import type {
  AgentLifecycleEvent,
  ConversationEntry,
  ConversationExplainError,
  ConversationExplainErrorCode,
  ConversationHelloEvent,
  ConversationStreamEvent,
  ConversationViewSettingPayload,
  SSEEventType,
} from '../src/index.js';

function describeEvent(event: ConversationStreamEvent): string {
  switch (event.type) {
    case 'hello':
      return event.supported ? `protocol ${event.protocol}` : event.reason ?? 'unsupported';
    case 'session':
      return event.recordFound ? event.sessionId ?? '' : 'no record';
    case 'entries':
      return `${event.entries.length} from ${event.earliest ?? event.cursor}`;
    case 'reset':
      return event.reason;
    case 'state':
      return event.activity ?? 'unknown';
    case 'live':
      return event.mode === 'text' ? event.text ?? '' : String(event.elapsedMs);
    case 'live-end':
      // A card never recorded always says where it stays (R6.9); a recorded one names nothing.
      return event.reason === 'not-recorded' ? event.after ?? 'before every entry' : event.reason;
    case 'misfit':
      return `${event.reason} on ${event.version}`;
    case 'ping':
      return 'ping';
    default: {
      const unhandled: never = event;
      return unhandled;
    }
  }
}

function entryKind(entry: ConversationEntry): string {
  switch (entry.type) {
    case 'user':
      return entry.origin?.kind ?? 'human';
    case 'assistant':
      return entry.message.id ?? entry.uuid;
    case 'system':
      return entry.subtype;
    case 'queue-operation':
      return entry.operation;
    default: {
      const unhandled: never = entry;
      return unhandled;
    }
  }
}

declare const identity: AgentLifecycleEvent['agent'];
const olderReport: AgentLifecycleEvent = { agent: identity, sessionId: 's', event: 'turn-started', at: 1 };
const newerReport: AgentLifecycleEvent = { ...olderReport, record: '/home/x/.claude/projects/p/s.jsonl' };

// @ts-expect-error A card never recorded must say where it stays.
const frozenWithoutPlace: ConversationStreamEvent = { type: 'live-end', id: 'c', reason: 'not-recorded' };
// @ts-expect-error A recorded card names no place.
const recordedWithPlace: ConversationStreamEvent = { type: 'live-end', id: 'c', reason: 'recorded', after: null };

const settingEvent: SSEEventType = 'conversation-view-setting';
const settingPayload: ConversationViewSettingPayload = { conversationView: 'off' };

// R2.3: an older Tower's `hello` has no flag; a newer one sends it only as true.
const helloWithout: ConversationHelloEvent = { type: 'hello', protocol: 1, supported: true, verified: true };
const helloWith: ConversationHelloEvent = { ...helloWithout, explainCommands: true };
// @ts-expect-error Not offered is the flag's absence, never false.
const helloFalse: ConversationHelloEvent = { ...helloWithout, explainCommands: false };

// R2.2: every code, each with its status. A new code breaks this map until it is handled.
const explainStatuses: Record<ConversationExplainErrorCode, number> = {
  METHOD_NOT_ALLOWED: 405,
  SETTING_OFF: 403,
  NOT_CONFIGURED: 403,
  CONFIG_INVALID: 500,
  INVALID_BODY: 400,
  COMMAND_TOO_LONG: 413,
  LOOKS_SECRET: 422,
  BUSY: 503,
  PROVIDER_REFUSED: 502,
  PROVIDER_UNREACHABLE: 502,
  PROVIDER_TIMEOUT: 504,
  ANSWER_UNUSABLE: 502,
};

function explainDetail(refusal: ConversationExplainError): string {
  if (refusal.error === 'CONFIG_INVALID') return refusal.setting;
  if (refusal.error === 'PROVIDER_REFUSED') return String(refusal.providerStatus);
  return refusal.error;
}
// @ts-expect-error A configuration that is not usable always says which setting.
const invalidWithoutSetting: ConversationExplainError = { error: 'CONFIG_INVALID' };
// @ts-expect-error A provider's refusal always says its status.
const refusedWithoutStatus: ConversationExplainError = { error: 'PROVIDER_REFUSED' };

export {
  describeEvent,
  entryKind,
  explainDetail,
  explainStatuses,
  frozenWithoutPlace,
  helloFalse,
  helloWith,
  invalidWithoutSetting,
  newerReport,
  recordedWithPlace,
  refusedWithoutStatus,
  settingEvent,
  settingPayload,
};
