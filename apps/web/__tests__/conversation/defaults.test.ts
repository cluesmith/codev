/**
 * Spec 2136, phase 5: R5.14's table as data, and each kind's closed line.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { KIND_DEFAULTS, bashDescription, closedLine, closedLineText, thoughtLabel, type FoldKind } from '../../src/conversation/model/defaults';
import { buildConversation, layoutConversation, type ConversationItem } from '../../src/conversation/model/items';
import {
  SHOW_ALL,
  advance,
  assistant,
  builderFrame,
  everyKindSession,
  prompt,
  resetFixtures,
  system,
  taskNotificationText,
  text,
  toolResult,
  toolUse,
  user,
} from './fixtures';

beforeEach(() => resetFixtures());

/**
 * R5.14, transcribed: each kind, open by default, can close. (Two rows of the spec's table hold
 * two kinds each: an ask and a "waiting in the terminal" card are `ask`; an API error and
 * "Interrupted" are two kinds; the last row's five are five kinds.)
 */
const R5_14: Array<[FoldKind, boolean, boolean]> = [
  ['prompt', true, false],
  ['text', true, true],
  ['ask', true, false],
  ['live', true, false],
  ['api-error', true, false],
  ['interrupted', true, false],
  ['question', true, true],
  ['plan', true, true],
  ['message', false, true],
  ['sent-message', false, true],
  ['tool', false, true],
  ['thought', false, true],
  ['compacted', false, true],
  ['subagent', false, true],
  ['slash', false, true],
  ['queued', true, false],
  ['session', true, false],
  ['time', true, false],
  ['startup', true, false],
  ['terminal-only', true, false],
  // Not a row of R5.14: Issue #2258's "N steps hidden" marker, a one-line row like a time line.
  ['hidden', true, false],
];

describe('the defaults table (R5.14)', () => {
  it('matches the spec row by row, and holds no other kind', () => {
    for (const [kind, open, canClose] of R5_14) {
      expect(KIND_DEFAULTS[kind], kind).toMatchObject({ kind, open, canClose });
      expect(KIND_DEFAULTS[kind].closed === 'never', kind).toBe(!canClose);
    }
    expect(Object.keys(KIND_DEFAULTS).sort()).toEqual(R5_14.map(([kind]) => kind).sort());
  });

  it('has a row for every kind the model draws', () => {
    const first = prompt('one');
    advance(11 * 60 * 1000);
    const items = buildConversation([first, ...everyKindSession()]).items;
    const { rows } = layoutConversation(items, { alsoShow: SHOW_ALL, opened: new Set(), newSession: 's2' });
    for (const row of rows) expect(KIND_DEFAULTS[row.kind], row.kind).toBeDefined();
    expect(new Set(rows.map(row => row.kind))).toEqual(new Set([...items.map(item => item.kind), 'session', 'time']));
  });
});

function lineOf(items: ConversationItem[], kind: ConversationItem['kind'], index = 0): string | null {
  const line = closedLine(items.filter(item => item.kind === kind)[index]);
  return line === null ? null : closedLineText(line);
}

describe('closed lines', () => {
  const items = (): ConversationItem[] => buildConversation(everyKindSession()).items;

  it('shows a tool with its primary argument, and marks an error so a failure is never hidden', () => {
    const list = items();
    expect(lineOf(list, 'tool', 0)).toBe('Read: /repo/build.sh');
    // The session's Bash call has a description: it heads the line (Issue #2335).
    expect(lineOf(list, 'tool', 2)).toBe('Bash: Run the tests');
    expect(closedLine(list.filter(item => item.kind === 'tool')[2])?.error).toBe(true);
    expect(closedLine(list.filter(item => item.kind === 'tool')[0])?.error).toBe(false);
  });

  describe('a Bash call is headed by its description, else by its command (Issue #2335)', () => {
    const bash = (input: Record<string, unknown>, cuts: { path: string[]; cut: number }[] = []): ConversationItem =>
      buildConversation([assistant('m1', [{ type: 'tool_use', id: 'b1', name: 'Bash', input, cuts }])]).items[0];

    it('with a description: "Bash: <description>", in plain words', () => {
      const item = bash({ command: 'npm test -- --watch', description: 'Run the tests' });
      expect(closedLine(item)).toEqual({ label: 'Bash', detail: 'Run the tests', words: true, error: false });
      expect(closedLineText(closedLine(item)!)).toBe('Bash: Run the tests');
    });

    it('a long description stays one line closed: its first', () => {
      expect(closedLine(bash({ command: 'ls', description: '\nList the files\nin the build folder' }))?.detail).toBe('List the files');
    });

    it.each([
      ['no description', { command: 'npm test\n--watch' }],
      ['an empty description', { command: 'npm test\n--watch', description: '' }],
      ['a blank description', { command: 'npm test\n--watch', description: ' \n ' }],
      ['a description that is not text', { command: 'npm test\n--watch', description: 7 }],
    ])('with %s: today\'s heading, "Bash" and the command\'s first line', (_name, input) => {
      const item = bash(input);
      expect(bashDescription(item)).toBeNull();
      expect(closedLine(item)).toEqual({ label: 'Bash', detail: 'npm test', error: false });
    });

    it('a description Tower cut still heads the line, as far as it was sent', () => {
      const item = bash({ command: 'make', description: 'Build the site and …' }, [{ path: ['description'], cut: 900 }]);
      expect(closedLineText(closedLine(item)!)).toBe('Bash: Build the site and …');
    });

    it('only a Bash call: another tool\'s description is not its heading', () => {
      const item = buildConversation([assistant('m1', [toolUse('w1', 'Monitor', { command: 'tail -f app.log', description: 'the log' })])]).items[0];
      expect(closedLineText(closedLine(item)!)).toBe('Monitor: tail -f app.log');
    });
  });

  it('shows messages by sender, recipient and verdict, and a notification by its summary', () => {
    const list = items();
    expect(lineOf(list, 'message', 0)).toBe('From builder-x: Phase 2 is ready.');
    expect(lineOf(list, 'message', 1)).toBe('Background build finished');
    expect(lineOf(list, 'sent-message')).toBe('To architect: Phase 2 ready for review · delivered');
  });

  it('marks a failed send, and names a message held with its reason', () => {
    const failed = buildConversation([
      assistant('m1', [toolUse('s1', 'Bash', { command: 'afx send nobody "x"' })]),
      user([toolResult('s1', '[error] Unknown builder: nobody', true)]),
    ]).items[0];
    expect(closedLine(failed)).toEqual({ label: 'To nobody', detail: 'x', verdict: 'failed', keepLabel: true, error: true });
    const broadcast = buildConversation([
      assistant('m1', [toolUse('s3', 'Bash', { command: 'afx send --all "stop"' })]),
      user([toolResult('s3', '[ok] Delivered to 2 builder(s): b1, b2\n[error] Failed for 1 builder(s): b3')]),
    ]).items[0];
    expect(closedLine(broadcast)).toEqual({ label: 'To all builders', detail: 'stop', verdict: '2 delivered, 1 failed', keepLabel: true, error: true });
    const fromFile = buildConversation([assistant('m1', [toolUse('s2', 'Bash', { command: 'afx send architect --message-file /tmp/m.txt' })])]).items[0];
    expect(closedLine(fromFile)).toEqual({ label: 'To architect', detail: '(from /tmp/m.txt)', keepLabel: true, error: false });
  });

  it('heads an entry carrying several messages by its first, and says how many more', () => {
    const [frameFirst] = buildConversation([
      user([text(`${builderFrame('b1', 'architect', 'one')}\n${taskNotificationText('done')}`)], { origin: { kind: 'human' } }),
    ]).items;
    expect(closedLine(frameFirst)).toEqual({ label: 'From b1', detail: 'one (and 1 more)', keepLabel: true, error: false });
    const [notificationFirst] = buildConversation([
      user([text(`${taskNotificationText('done')}\n${builderFrame('b1', 'architect', 'one')}`)], { origin: { kind: 'human' } }),
    ]).items;
    expect(closedLine(notificationFirst)).toEqual({ label: 'done (and 1 more)', detail: '', error: false });
  });

  it('shows the other closable kinds as R5.14 says', () => {
    const list = items();
    expect(lineOf(list, 'text')).toBe('I will read it first.');
    expect(lineOf(list, 'question')).toBe('AskUserQuestion: Keep the old flag?');
    expect(lineOf(list, 'plan')).toBe('Plan');
    expect(lineOf(list, 'thought')).toBe('Thought for 4 s');
    expect(lineOf(list, 'compacted')).toBe('Compacted');
    expect(lineOf(list, 'subagent')).toBe('Find the flaky test: Done');
    expect(lineOf(list, 'slash')).toBe('/clear');
  });

  it('shows a sub-agent as running until its result, and a slash command\'s arguments', () => {
    const [agent, slash] = buildConversation([
      assistant('m1', [toolUse('a1', 'Agent', {})]),
      system('local_command', { content: '<command-name>/model</command-name>\n<command-args>opus</command-args>' }),
      system('local_command', { content: '<local-command-stderr>no</local-command-stderr>' }),
    ]).items;
    expect(closedLine(agent)).toEqual({ label: 'Sub-agent', detail: 'Running', error: false });
    expect(closedLine(slash)).toEqual({ label: '/model opus', detail: '', error: true });
    const [outputOnly] = buildConversation([system('local_command', { content: '<local-command-stdout>ok</local-command-stdout>' })]).items;
    expect(closedLine(outputOnly)).toEqual({ label: 'Command output', detail: '', error: false });
  });

  it('has no closed line for a kind that never closes', () => {
    const list = items();
    for (const kind of ['prompt', 'api-error', 'interrupted', 'terminal-only', 'queued'] as const) {
      expect(lineOf(list, kind), kind).toBeNull();
    }
  });

  it('words a thought\'s duration', () => {
    expect(thoughtLabel(null)).toBe('Thought');
    expect(thoughtLabel(300)).toBe('Thought for less than 1 s');
    expect(thoughtLabel(1499)).toBe('Thought for 1 s');
    expect(thoughtLabel(61_000)).toBe('Thought for 61 s');
  });
});
