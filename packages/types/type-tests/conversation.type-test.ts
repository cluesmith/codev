/**
 * Compile-time guard for the conversation view's wire contract (Spec 2136, R13).
 *
 * Never executed or shipped; checked by `check-types:tests` (see
 * canvas-command.type-test.ts for why it lives outside `src/`).
 *
 * What it protects: the stream's events are one union told apart by `type`, so a page that
 * switches on `type` gets each event's own fields, and a new event type breaks the exhaustive map
 * below until it is handled. A lifecycle report without `record` (an older reporter) still compiles.
 */

import type {
  AgentLifecycleEvent,
  ConversationEntry,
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

export { describeEvent, entryKind, frozenWithoutPlace, newerReport, recordedWithPlace, settingEvent, settingPayload };
