/**
 * Spec 2136: invented conversation entries, as Tower passes them (the allowlisted shapes of
 * `@cluesmith/codev-types`), for the page's unit tests and its browser scenarios
 * (`playwright/conversation/*.scenarios.ts`). Nothing here is copied from a real record.
 */

import type {
  ConversationAssistantEntry,
  ConversationBlock,
  ConversationEntry,
  ConversationQueueEntry,
  ConversationResultPart,
  ConversationSystemEntry,
  ConversationUserEntry,
} from '@cluesmith/codev-types';
import { SHOW_GROUPS, type AlsoShow } from '../../src/conversation/model/alsoShow.js';
import { STORAGE_PREFIX } from '../../src/conversation/storage.js';

/** View options' "Also show" with every box ticked (Issue #2258): every kind drawn. */
export const SHOW_ALL: AlsoShow = { tools: true, thinking: true, messages: true, compaction: true };

/**
 * The view's storage on a device that ticked every "Also show" box (Issue #2258), as key and value: the
 * browser scenarios written before those boxes existed draw every kind, so their devices start from it.
 */
export const SHOW_ALL_STORAGE: ReadonlyArray<{ name: string; value: string }> = SHOW_GROUPS.map(group => ({
  name: `${STORAGE_PREFIX}show.${group}`,
  value: 'true',
}));

let sequence = 0;
let clock = Date.parse('2026-12-09T10:00:00.000Z');

/** Start ids and times again, so a fixture reads the same in every test. */
export function resetFixtures(): void {
  sequence = 0;
  clock = Date.parse('2026-12-09T10:00:00.000Z');
}

/** Move the fixtures' clock on, so the next entry is this much later. */
export function advance(ms: number): void {
  clock += ms;
}

function base(): { uuid: string; timestamp: string } {
  sequence += 1;
  clock += 1000;
  return { uuid: `u${sequence}`, timestamp: new Date(clock).toISOString() };
}

export const text = (value: string): ConversationBlock => ({ type: 'text', text: value });
export const thinking: ConversationBlock = { type: 'thinking' };
export const image: ConversationBlock = { type: 'image' };
export const unknown: ConversationBlock = { type: 'unknown' };
export const withheld: ConversationBlock = { type: 'withheld', reason: 'system-reminder' };

export function toolUse(id: string, name: string, input: unknown): ConversationBlock {
  return { type: 'tool_use', id, name, input };
}

export function toolResult(id: string, output: string, isError = false): ConversationBlock {
  const content: ConversationResultPart[] = [{ type: 'text', text: output }];
  return { type: 'tool_result', tool_use_id: id, ...(isError ? { is_error: true } : {}), content };
}

export function user(content: ConversationBlock[], extra: Partial<ConversationUserEntry> = {}): ConversationUserEntry {
  return { ...base(), type: 'user', message: { role: 'user', content }, ...extra };
}

/** The person's typed prompt, as Claude Code records it (`origin.kind: human`). */
export function prompt(value: string, extra: Partial<ConversationUserEntry> = {}): ConversationUserEntry {
  return user([text(value)], { origin: { kind: 'human' }, ...extra });
}

export function assistant(
  messageId: string | undefined,
  content: ConversationBlock[],
  extra: Partial<ConversationAssistantEntry> = {},
): ConversationAssistantEntry {
  return {
    ...base(),
    type: 'assistant',
    message: { ...(messageId === undefined ? {} : { id: messageId }), role: 'assistant', content },
    ...extra,
  };
}

export function system(subtype: ConversationSystemEntry['subtype'], extra: Partial<ConversationSystemEntry> = {}): ConversationSystemEntry {
  return { ...base(), type: 'system', subtype, ...extra };
}

export function queue(operation: ConversationQueueEntry['operation'], content?: string): ConversationQueueEntry {
  return { ...base(), type: 'queue-operation', operation, ...(content === undefined ? {} : { content }) };
}

/** Tower's frame for a message from a builder (`formatBuilderMessage`). */
export function builderFrame(from: string, to: string, body: string): string {
  return `### [BUILDER ${from} MESSAGE → ${to} | 2026-12-09T10:00:00.000Z] ###\n${body}\n###############################`;
}

/** Tower's frame for an architect's instruction to a builder, with the reply line. */
export function architectFrame(to: string, body: string, name?: string): string {
  const label = name === undefined ? 'ARCHITECT' : `ARCHITECT:${name}`;
  return `### [${label} INSTRUCTION → ${to} | 2026-12-09T10:00:00.000Z] ###\n${body}\n###############################  (reply: afx send architect "…")`;
}

/** Text as Claude Code records a paste. */
export function pasted(value: string, id = '7'): string {
  return `<pasted_content id="${id}">${value}</pasted_content id="${id}">`;
}

export function taskNotificationText(summary: string, status = 'completed'): string {
  return `<task-notification>\n<task-id>b1</task-id>\n<status>${status}</status>\n<summary>${summary}</summary>\n</task-notification>`;
}

/**
 * One session touching every kind the model makes from entries (R5.1), in a plausible order.
 * The fixture every agreement test runs over.
 */
export function everyKindSession(): ConversationEntry[] {
  return [
    prompt('Please tidy the build script and tell me what changed.'),
    assistant('m1', [thinking], { thinkingDurationMs: 4200 }),
    assistant('m1', [text('I will read it first.')]),
    assistant('m1', [toolUse('t1', 'Read', { file_path: '/repo/build.sh', offset: 1, limit: 40 })]),
    user([toolResult('t1', '#!/bin/sh\necho build')]),
    assistant('m2', [toolUse('t2', 'Edit', { file_path: '/repo/build.sh', old_string: 'echo build', new_string: 'echo tidy' })]),
    user([toolResult('t2', 'Edited')]),
    assistant('m3', [toolUse('t3', 'Bash', { command: 'npm test', description: 'Run the tests' })]),
    user([toolResult('t3', 'FAIL 1 test', true)]),
    user([text(pasted(builderFrame('builder-x', 'architect', 'Phase 2 is ready.\nDetails follow.')))], { origin: { kind: 'human' } }),
    user([text(taskNotificationText('Background build finished'))], { origin: { kind: 'task-notification' } }),
    assistant('m4', [toolUse('t4', 'Bash', { command: 'afx send architect "Phase 2 ready for review"' })]),
    user([toolResult('t4', '[ok] Message delivered to architect (24 bytes)')]),
    assistant('m5', [toolUse('t5', 'Task', { description: 'Find the flaky test', prompt: 'Look for it' })]),
    user([toolResult('t5', 'Found it in build.test.ts')]),
    assistant('m6', [toolUse('t6', 'AskUserQuestion', { questions: [{ question: 'Keep the old flag?', options: [] }] })]),
    user([toolResult('t6', 'User answered: yes')]),
    assistant('m7', [toolUse('t7', 'ExitPlanMode', { plan: '# Plan\n- one\n- two' })]),
    user([toolResult('t7', 'Approved')]),
    user([text('<command-name>/clear</command-name>\n<command-message>clear</command-message>\n<command-args></command-args>')], { origin: { kind: 'human' } }),
    system('local_command', { content: '<local-command-stdout>Cleared.</local-command-stdout>' }),
    system('compact_boundary'),
    user([text('This session is being continued from a previous conversation. Summary: tidy the build.')], { isCompactSummary: true }),
    user([text('[Request interrupted by user]')]),
    user([text('[Request interrupted by user for tool use]')]),
    assistant('m8', [text('API Error: 529 overloaded')], { isApiErrorMessage: true }),
    assistant('m9', [unknown]),
    assistant('m9', [image]),
    system('turn_duration', { durationMs: 12000 }),
    queue('enqueue', 'and also update the README'),
  ];
}
