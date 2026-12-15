/**
 * Spec 2136, phase 6: each item and tool renderer's closed and open form (R5.2, R5.5, R5.12), the
 * size rule, and the marks for what Tower cut (R4.3).
 */

import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, within } from '@testing-library/react';
import type { ConversationEntry, ConversationResultPart } from '@cluesmith/codev-types';
import { ConversationList } from '../../src/conversation/ConversationList';
import { Foldable } from '../../src/conversation/Foldable';
import { TerminalNote } from '../../src/conversation/OpenTerminal';
import { initialFold, setPosition, toggle, type FoldPosition } from '../../src/conversation/model/fold';
import { buildConversation } from '../../src/conversation/model/items';
import { formatBytes } from '../../src/conversation/time';
import { readRange } from '../../src/conversation/tools/Files';
import type { ConversationPrefs } from '../../src/conversation/usePrefs';
import {
  SHOW_ALL,
  assistant,
  builderFrame,
  image,
  pasted,
  prompt,
  resetFixtures,
  system,
  text,
  toolResult,
  toolUse,
  unknown,
  user,
  withheld,
} from './fixtures';

/** What the harness's Open terminal buttons call. */
let openTerminal = vi.fn();

function Harness({ entries, position }: { entries: ConversationEntry[]; position: FoldPosition }) {
  const [fold, setFold] = useState(() => initialFold(position));
  const prefs: ConversationPrefs = {
    // Every kind drawn: these tests are about how each one draws.
    alsoShow: SHOW_ALL,
    setAlsoShow: () => {},
    opened: new Set(),
    openRun: () => {},
    fold,
    setFoldPosition: next => setFold(state => setPosition(state, next)),
    toggleItem: item => setFold(state => toggle(state, item)),
  };
  return <ConversationList model={buildConversation(entries)} newSession={null} prefs={prefs} openTerminal={openTerminal} />;
}

/** Draw the entries; `expanded` opens every item that can close. */
function draw(entries: ConversationEntry[], position: FoldPosition = 'default') {
  return render(<Harness entries={entries} position={position} />);
}

/** The rows the list draws, each scoped for queries. */
function rows(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>('.cv-list > article')];
}

function call(id: string, name: string, input: unknown, output: string | ConversationResultPart[] | null, isError = false): ConversationEntry[] {
  const entries: ConversationEntry[] = [assistant(`m-${id}`, [toolUse(id, name, input)])];
  if (output === null) return entries;
  if (typeof output === 'string') entries.push(user([toolResult(id, output, isError)]));
  else entries.push(user([{ type: 'tool_result', tool_use_id: id, ...(isError ? { is_error: true } : {}), content: output }]));
  return entries;
}

/** The one row drawn for a single call. */
function drawCall(entries: ConversationEntry[], position: FoldPosition = 'expanded'): HTMLElement {
  const { container } = draw(entries, position);
  const drawn = rows(container);
  expect(drawn).toHaveLength(1);
  return drawn[0];
}

/** The text of each note beside an Open terminal button in a row. */
function notes(row: HTMLElement): string[] {
  return [...row.querySelectorAll('.cv-terminal-note > span')].map(note => note.textContent ?? '');
}

/** The text of each cut mark in a row. */
function cutMarks(row: HTMLElement): string[] {
  return [...row.querySelectorAll('.cv-cut > span')].map(mark => mark.textContent ?? '');
}

const lines = (count: number, trailing = ''): string => Array.from({ length: count }, (_, i) => `line ${i + 1}`).join('\n') + trailing;

beforeEach(() => {
  resetFixtures();
  openTerminal = vi.fn();
});
afterEach(() => cleanup());

describe('a Bash call is headed "Bash: <description>", the command second (Issue #2335)', () => {
  const heading = (row: HTMLElement) => ({
    label: row.querySelector('.cv-toggle .cv-line-label')?.textContent ?? null,
    detail: row.querySelector('.cv-toggle .cv-line-detail')?.textContent ?? null,
  });

  it('closed: the description, and nothing of the command', () => {
    const row = drawCall(call('t1', 'Bash', { command: 'npm test -- --watch', description: 'Run the tests' }, 'ok'), 'default');
    expect(heading(row)).toEqual({ label: 'Bash', detail: 'Run the tests' });
    expect(row.querySelector('.cv-toggle .cv-line-detail')?.classList.contains('cv-line-words')).toBe(true);
    expect(row.textContent).not.toContain('npm test');
    expect(row.getAttribute('aria-label')).toMatch(/^Bash: Run the tests, /);
  });

  it('opened: the same heading, then the command; no Description field', () => {
    const row = drawCall(call('t1', 'Bash', { command: 'npm test -- --watch', description: 'Run the tests' }, 'PASS'));
    expect(within(row).getByRole('button', { expanded: true })).toBeTruthy();
    expect(heading(row)).toEqual({ label: 'Bash', detail: 'Run the tests' });
    expect([...row.querySelectorAll('.cv-body .cv-field-label')].map(label => label.textContent)).toEqual(['Command', 'Output']);
    expect(row.querySelector('.cv-body')?.textContent).not.toContain('Run the tests');
    expect(row.querySelector('.cv-body .cv-pre')?.textContent).toBe('npm test -- --watch');
    expect(row.getAttribute('aria-label')).toMatch(/^Bash: Run the tests, /);
  });

  it('a long description: one line closed, whole opened', () => {
    const description = 'Build the site\nand copy it to the staging server';
    const closed = drawCall(call('t1', 'Bash', { command: 'make deploy', description }, 'ok'), 'default');
    expect(heading(closed).detail).toBe('Build the site');
    const toggle = within(closed).getByRole('button');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(heading(closed).detail).toBe(description);
    expect(closed.querySelector('.cv-toggle .cv-line-detail')?.classList.contains('cv-line-whole')).toBe(true);
    fireEvent.click(toggle);
    expect(heading(closed).detail).toBe('Build the site');
    expect(closed.getAttribute('aria-label')).toMatch(/^Bash: Build the site, /);
  });

  it('a description of many lines is shown whole in the opened heading, not under the size rule', () => {
    const row = drawCall(call('t1', 'Bash', { command: 'true', description: lines(21) }, 'ok'));
    expect(heading(row).detail).toBe(lines(21));
    expect(within(row).queryByRole('button', { name: /^Show all/ })).toBeNull();
  });

  it.each([
    ['no description', { command: 'npm test\n--watch' }],
    ['an empty description', { command: 'npm test\n--watch', description: '' }],
    ['a blank description', { command: 'npm test\n--watch', description: '  ' }],
  ])('with %s: today\'s heading, "Bash" and the command\'s first line, closed and opened', (_name, input) => {
    const row = drawCall(call('t1', 'Bash', input, 'ok'), 'default');
    expect(heading(row)).toEqual({ label: 'Bash', detail: 'npm test' });
    expect(row.querySelector('.cv-toggle .cv-line-detail')?.classList.contains('cv-line-words')).toBe(false);
    expect(row.getAttribute('aria-label')).toMatch(/^Tool call: Bash, /);
    fireEvent.click(within(row).getByRole('button'));
    expect(heading(row)).toEqual({ label: 'Bash', detail: 'npm test' });
    expect([...row.querySelectorAll('.cv-body .cv-field-label')].map(label => label.textContent)).toEqual(['Command', 'Output']);
  });

  it('a description Tower cut heads the call as sent, and its mark comes first in the opened body', () => {
    const row = drawCall([
      assistant('m1', [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'make', description: 'Build the site and …' }, cuts: [{ path: ['description'], cut: 900 }] }]),
      user([toolResult('t1', 'ok')]),
    ]);
    expect(heading(row)).toEqual({ label: 'Bash', detail: 'Build the site and …' });
    expect(cutMarks(row)).toEqual(['Cut here: 900 bytes more in the terminal.']);
    expect(row.querySelector('.cv-body')?.firstElementChild?.classList.contains('cv-cut')).toBe(true);
  });
});

describe('a tool call closed (R5.5)', () => {
  it.each([
    ['Bash', { command: 'npm test\n--watch' }, 'npm test'],
    ['Edit', { file_path: '/a.ts', old_string: 'x', new_string: 'y' }, '/a.ts'],
    ['Read', { file_path: '/b.ts' }, '/b.ts'],
    ['Grep', { pattern: 'TODO' }, 'TODO'],
    ['WebFetch', { url: 'https://x.test', prompt: 'p' }, 'https://x.test'],
    ['WebSearch', { query: 'q' }, 'q'],
    ['mcp__thing__do', { prompt: 'do it' }, 'do it'],
  ])('%s: the tool and its primary argument, first line only', (name, input, detail) => {
    const row = drawCall(call('t1', name, input, 'ok'), 'default');
    const button = within(row).getByRole('button');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(row.querySelector('.cv-line-label')?.textContent).toBe(name);
    expect(row.querySelector('.cv-line-detail')?.textContent).toBe(detail);
    expect(row.querySelector('.cv-body')).toBeNull();
    expect(row.getAttribute('aria-label')).toMatch(new RegExp(`^Tool call: ${name}, `));
  });

  it('marks a failed call on its line', () => {
    const row = drawCall(call('t1', 'Bash', { command: 'false' }, 'boom', true), 'default');
    expect(row.querySelector('.cv-toggle')?.classList.contains('cv-error')).toBe(true);
    expect(row.querySelector('.cv-error-mark')?.textContent).toBe('Error');
  });

  it('opens and closes on a click, reporting its state', () => {
    const row = drawCall(call('t1', 'Bash', { command: 'ls' }, 'a\nb'), 'default');
    const button = within(row).getByRole('button');
    fireEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(button.getAttribute('aria-controls')).toBe(row.querySelector('.cv-body')?.id);
    fireEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(row.querySelector('.cv-body')).toBeNull();
  });
});

describe('each renderer opened (R5.5)', () => {
  it('Edit: the path and a diff', () => {
    const row = drawCall(call('t1', 'Edit', { file_path: '/a.ts', old_string: 'keep\nold', new_string: 'keep\nnew' }, 'Updated'));
    expect(row.textContent).toContain('/a.ts');
    expect([...row.querySelectorAll('.cv-diff span')].map(span => span.textContent)).toEqual(['  keep\n', '- old\n', '+ new\n']);
    expect(row.querySelector('.cv-diff-removed')?.textContent).toBe('- old\n');
  });

  it('MultiEdit: one diff per edit', () => {
    const row = drawCall(call('t1', 'MultiEdit', { file_path: '/a.ts', edits: [{ old_string: 'a', new_string: 'b' }, { old_string: 'c', new_string: 'd' }] }, 'ok'));
    expect(row.querySelectorAll('.cv-diff')).toHaveLength(2);
    expect(row.textContent).toContain('Edit 1 of 2');
    expect(row.textContent).toContain('Edit 2 of 2');
  });

  it('Write: the path and the content', () => {
    const row = drawCall(call('t1', 'Write', { file_path: '/n.txt', content: 'one\ntwo' }, 'Created'));
    expect(row.textContent).toContain('/n.txt');
    expect(row.querySelector('.cv-pre')?.textContent).toBe('one\ntwo');
  });

  it('Bash: the command and the output; an error result labelled', () => {
    const row = drawCall(call('t1', 'Bash', { command: 'npm test', description: 'Run the tests' }, 'FAIL', true));
    expect(row.querySelector('.cv-body .cv-pre')?.textContent).toBe('npm test');
    expect(row.textContent).toContain('Output: error');
    expect(row.querySelector('.cv-result-error')?.textContent).toContain('FAIL');
  });

  it('Read: the path, the range and the content', () => {
    const row = drawCall(call('t1', 'Read', { file_path: '/b.sh', offset: 5, limit: 10 }, '     5\techo'));
    expect(row.textContent).toContain('/b.sh');
    expect(row.textContent).toContain('Lines 5–14');
    expect(row.textContent).toContain('echo');
  });

  it('readRange words every combination', () => {
    expect(readRange(null, null)).toBe('The whole file');
    expect(readRange(10, null)).toBe('From line 10');
    expect(readRange(null, 40)).toBe('Lines 1–40');
    expect(readRange(10, 1)).toBe('Lines 10–10');
  });

  it('Grep and Glob: the pattern, where, and the result', () => {
    const grep = drawCall(call('t1', 'Grep', { pattern: 'TODO', path: '/src', glob: '*.ts' }, 'a.ts:1'));
    expect(grep.textContent).toContain('TODO');
    expect(grep.textContent).toContain('/src');
    expect(grep.textContent).toContain('*.ts');
    cleanup();
    const glob = drawCall(call('t2', 'Glob', { pattern: '**/*.md' }, 'README.md'));
    expect(glob.textContent).toContain('the working directory');
    expect(glob.textContent).toContain('README.md');
  });

  it('TodoWrite: each item with its state in words', () => {
    const row = drawCall(call('t1', 'TodoWrite', { todos: [
      { content: 'A', status: 'completed' },
      { content: 'B', status: 'in_progress' },
      { content: 'C', status: 'pending' },
      { content: 'D', status: 'odd' },
    ] }, 'ok'));
    expect([...row.querySelectorAll('.cv-todo')].map(item => item.textContent)).toEqual(['●A(done)', '◐B(in progress)', '○C(to do)', '?D(odd)']);
    // The result is shown when it succeeds too, not only as an error.
    expect(row.querySelector('.cv-result')?.textContent).toBe('ok');
  });

  it('a sub-agent\'s description is drawn whole when opened, not only its first line', () => {
    const row = drawCall(call('t1', 'Task', { description: 'Find the flaky test\nin the build suite', prompt: 'Look' }, 'Found'));
    expect(row.textContent).toContain('in the build suite');
  });

  it('an empty answer is "No output.", not an empty field', () => {
    const row = drawCall(call('t1', 'AskUserQuestion', { questions: [{ question: 'Which?', options: [] }] }, []));
    expect(row.textContent).toContain('No output.');
  });

  it('AskUserQuestion: an answer holding more than whole text keeps its parts', () => {
    const row = drawCall(call('t1', 'AskUserQuestion', { questions: [{ question: 'Which?', options: [] }] }, [
      { type: 'text', text: 'This one' },
      { type: 'image' },
    ]));
    expect(row.textContent).toContain('This one');
    expect(notes(row)).toEqual(['An image: shown only in the terminal.']);
  });

  it('WebFetch: an allowed URL is a link to a new tab; any other is text', () => {
    const fetch = drawCall(call('t1', 'WebFetch', { url: 'https://x.test/p', prompt: 'Summarise' }, 'Summary'));
    const link = within(fetch).getByRole('link', { name: 'https://x.test/p' });
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    expect(fetch.textContent).toContain('Summarise');
    cleanup();
    const odd = drawCall(call('t2', 'WebFetch', { url: 'javascript:alert(1)' }, 'no'));
    expect(odd.querySelector('a')).toBeNull();
    expect(odd.textContent).toContain('javascript:alert(1)');
  });

  it('WebSearch: the query and the result', () => {
    const row = drawCall(call('t1', 'WebSearch', { query: 'vite' }, 'Result one'));
    expect(row.textContent).toContain('vite');
    expect(row.textContent).toContain('Result one');
  });

  it('AskUserQuestion: open by default, the questions, options and the answer', () => {
    const row = drawCall(call('t1', 'AskUserQuestion', { questions: [{ question: 'Keep it?', header: 'Keep', options: [{ label: 'Yes', description: 'Keep' }, { label: 'No' }] }] }, '"Keep it?"="Yes"'), 'default');
    expect(row.getAttribute('data-kind')).toBe('question');
    expect(within(row).getByRole('button').getAttribute('aria-expanded')).toBe('true');
    expect(row.textContent).toContain('Keep it?');
    expect([...row.querySelectorAll('.cv-options li')].map(item => [
      item.querySelector('.cv-option-label')?.textContent,
      item.querySelector('.cv-option-description')?.textContent ?? null,
    ])).toEqual([['Yes', 'Keep'], ['No', null]]);
    expect(row.textContent).toContain('"Keep it?"="Yes"');
    cleanup();
    expect(drawCall(call('t2', 'AskUserQuestion', { questions: [] }, null)).textContent).toContain('Not answered yet.');
  });

  it('ExitPlanMode: open by default, the plan as markdown', () => {
    const row = drawCall(call('t1', 'ExitPlanMode', { plan: '# Plan\n- one' }, 'Approved'), 'default');
    expect(row.getAttribute('data-kind')).toBe('plan');
    expect(row.querySelector('.cv-line-label')?.textContent).toBe('Plan');
    expect(row.querySelector('.cv-md h1')?.textContent).toBe('Plan');
    expect(row.querySelector('.cv-md li')?.textContent).toBe('one');
  });

  it('a sub-agent: its description, Running until its result, then the result as markdown', () => {
    const running = drawCall(call('t1', 'Task', { description: 'Find it', prompt: 'Look', subagent_type: 'Explore' }, null), 'default');
    expect(running.querySelector('.cv-line-label')?.textContent).toBe('Find it');
    expect(running.querySelector('.cv-line-detail')?.textContent).toBe('Running');
    fireEvent.click(within(running).getByRole('button'));
    expect(running.textContent).toContain('Running.');
    expect(running.textContent).toContain('Explore');
    cleanup();
    const done = drawCall(call('t2', 'Agent', { description: 'Find it', prompt: 'Look' }, '## Found\nIn a.ts'));
    expect(done.querySelector('.cv-line-detail')?.textContent).toBe('Done');
    expect(done.querySelector('.cv-md h2')?.textContent).toBe('Found');
  });

  it('any other tool: its name, argument, input and result', () => {
    const row = drawCall(call('t1', 'mcp__x__y', { query: 'q1', depth: 2 }, 'answer'));
    expect(row.textContent).toContain('mcp__x__y');
    expect(row.textContent).toContain('q1');
    expect(row.textContent).toContain('"depth": 2');
    expect(row.textContent).toContain('answer');
  });

  it('a call with no result yet, and a result with no parts', () => {
    expect(drawCall(call('t1', 'Bash', { command: 'sleep 9' }, null)).textContent).toContain('No result yet.');
    cleanup();
    expect(drawCall(call('t2', 'Bash', { command: 'true' }, [])).textContent).toContain('No output.');
  });

  it('result parts the page cannot show are named, never dropped', () => {
    const row = drawCall(call('t1', 'mcp__x__shot', {}, [
      { type: 'text', text: 'before' },
      { type: 'image' },
      { type: 'withheld', reason: 'system-reminder' },
      { type: 'unknown' },
    ]));
    expect(notes(row)).toEqual([
      'An image: shown only in the terminal.',
      'Hidden: this text holds a Claude Code reminder that could not be separated safely.',
      'Shown only in the terminal.',
    ]);
    expect(row.textContent).toContain('before');
    expect(within(row).getAllByRole('button', { name: 'Open terminal' })).toHaveLength(3);
  });
});

describe('the size rule (R5.5)', () => {
  function output(row: HTMLElement): string {
    return row.querySelector('.cv-result .cv-pre')?.textContent ?? '';
  }

  it('shows 20 of 21 lines and "Show all (1 more line)", then all of them', () => {
    const row = drawCall(call('t1', 'Bash', { command: 'seq 21' }, lines(21)));
    expect(output(row)).toBe(lines(20));
    const showAll = within(row).getByRole('button', { name: 'Show all (1 more line)' });
    fireEvent.click(showAll);
    expect(output(row)).toBe(lines(21));
    expect(within(row).queryByRole('button', { name: /^Show all/ })).toBeNull();
  });

  it('shows 20 lines whole, and a closing line break is not a line', () => {
    const row = drawCall(call('t1', 'Bash', { command: 'seq 20' }, lines(20, '\n')));
    expect(output(row)).toBe(lines(20));
    expect(within(row).queryByRole('button', { name: /^Show all/ })).toBeNull();
  });

  it('counts the lines it holds back', () => {
    const row = drawCall(call('t1', 'Bash', { command: 'seq 25' }, lines(25)));
    expect(within(row).getByRole('button', { name: 'Show all (5 more lines)' })).toBeTruthy();
  });

  it.each([
    ['a question', call('t1', 'AskUserQuestion', { questions: [{ question: lines(21), options: [] }] }, 'ok')],
    ['an answer', call('t1', 'AskUserQuestion', { questions: [{ question: 'Which?', options: [] }] }, lines(21))],
    ['a plan', call('t1', 'ExitPlanMode', { plan: lines(21) }, 'Approved')],
    ['what WebFetch asked of the page', call('t1', 'WebFetch', { url: 'https://x.test', prompt: lines(21) }, 'ok')],
    ['a sub-agent\'s result', call('t1', 'Task', { description: 'Look', prompt: 'p' }, lines(21))],
    ['a WebSearch query', call('t1', 'WebSearch', { query: lines(21) }, 'ok')],
    ['a search pattern', call('t1', 'Grep', { pattern: lines(21) }, 'ok')],
    ['an option\'s description', call('t1', 'AskUserQuestion', { questions: [{ question: 'Q', options: [{ label: 'A', description: lines(21) }] }] }, 'ok')],
    ['a todo\'s text', call('t1', 'TodoWrite', { todos: [{ content: lines(21), status: 'pending' }] }, 'ok')],
  ])('applies to %s', (_name, entries) => {
    const row = drawCall(entries);
    expect(row.textContent).not.toContain('line 21');
    fireEvent.click(within(row).getByRole('button', { name: 'Show all (1 more line)' }));
    expect(row.textContent).toContain('line 21');
  });

  it.each([
    ['options', call('t1', 'AskUserQuestion', { questions: [{ question: 'Q', options: Array.from({ length: 21 }, (_, i) => ({ label: `line ${i + 1}` })) }] }, 'ok'), '.cv-options li'],
    ['todos', call('t1', 'TodoWrite', { todos: Array.from({ length: 21 }, (_, i) => ({ content: `line ${i + 1}`, status: 'pending' })) }, 'ok'), '.cv-todo'],
  ])('applies to a list of %s, each item a line', (_name, entries, selector) => {
    const row = drawCall(entries);
    expect(row.querySelectorAll(selector)).toHaveLength(20);
    fireEvent.click(within(row).getByRole('button', { name: 'Show all (1 more line)' }));
    expect(row.querySelectorAll(selector)).toHaveLength(21);
  });

  it('applies to a diff', () => {
    const row = drawCall(call('t1', 'Write', { file_path: '/x', content: lines(30) }, 'ok'));
    expect(within(row).getByRole('button', { name: 'Show all (10 more lines)' })).toBeTruthy();
    cleanup();
    const edit = drawCall(call('t2', 'Edit', { file_path: '/x', old_string: '', new_string: lines(22) }, 'ok'));
    expect(edit.querySelectorAll('.cv-diff span')).toHaveLength(20);
    expect(within(edit).getByRole('button', { name: 'Show all (2 more lines)' })).toBeTruthy();
  });
});

/** Every string in an input, by its path. */
function stringPaths(value: unknown, path: (string | number)[] = []): (string | number)[][] {
  if (typeof value === 'string') return [path];
  if (Array.isArray(value)) return value.flatMap((entry, index) => stringPaths(entry, [...path, index]));
  if (typeof value === 'object' && value !== null) return Object.entries(value).flatMap(([key, entry]) => stringPaths(entry, [...path, key]));
  return [];
}

/** Each tool with every field it takes, so a cut can be put on each. */
const FULL_INPUTS: Array<[string, Record<string, unknown>]> = [
  ['Edit', { file_path: '/a', old_string: 'a', new_string: 'b', replace_all: false }],
  ['MultiEdit', { file_path: '/a', edits: [{ old_string: 'a', new_string: 'b' }, { old_string: 'c', new_string: 'd' }] }],
  ['Write', { file_path: '/a', content: 'x' }],
  ['Bash', { command: 'npm test', description: 'Run', timeout: 1000 }],
  ['Read', { file_path: '/a', offset: 1, limit: 2, pages: '1-2' }],
  ['Grep', { pattern: 'x', path: '/a', glob: '*.ts', output_mode: 'content', type: 'ts' }],
  ['Glob', { pattern: '*.ts', path: '/a' }],
  ['TodoWrite', { todos: [{ content: 'A', status: 'pending', activeForm: 'Doing A' }, { content: 'B', status: 'completed', activeForm: 'Doing B' }] }],
  ['WebFetch', { url: 'https://x.test', prompt: 'p' }],
  ['WebSearch', { query: 'q', allowed_domains: ['x.test'] }],
  ['Task', { description: 'Look', prompt: 'p', subagent_type: 'Explore' }],
  ['AskUserQuestion', { questions: [{ question: 'Q', header: 'H', options: [{ label: 'A', description: 'a' }, { label: 'B', description: 'b' }], multiSelect: false }] }],
  ['ExitPlanMode', { plan: '# Plan' }],
  ['mcp__x__y', { a: 'b', nested: { c: ['d'] } }],
];

/** Shapes Claude Code does not write, where a renderer must not claim a field it does not draw. */
const ODD_INPUTS: Array<[string, Record<string, unknown>]> = [
  ['Edit', { file_path: '/a', old_string: 'a', new_string: 'b', edits: [{ old_string: 'c', new_string: 'd' }] }],
  ['MultiEdit', { file_path: '/a', old_string: 'a', new_string: 'b', edits: [{ old_string: 'c', new_string: 'd' }] }],
  ['Glob', { pattern: '*.ts', path: '/a', glob: '*.md' }],
];

/** Replaces the string at `path` in a copy of `input`. */
function withValue(input: Record<string, unknown>, path: readonly (string | number)[], value: string): Record<string, unknown> {
  const copy = structuredClone(input);
  let at: Record<string | number, unknown> = copy;
  for (const key of path.slice(0, -1)) at = at[key] as Record<string | number, unknown>;
  at[path[path.length - 1]] = value;
  return copy;
}

describe('every cut in a call\'s input is marked, exactly once (R4.3)', () => {
  const cases = [...FULL_INPUTS, ...ODD_INPUTS].flatMap(([name, input]) => stringPaths(input).map(path => [name, path.join('.'), input, path] as const));

  it.each(cases)('%s, cut at %s', (name, _label, input, path) => {
    const entries: ConversationEntry[] = [
      assistant('m1', [{ type: 'tool_use', id: 't1', name, input, cuts: [{ path, cut: 5 }] }]),
      user([toolResult('t1', 'ok')]),
    ];
    const row = drawCall(entries);
    expect(cutMarks(row)).toEqual(['Cut here: 5 bytes more in the terminal.']);
  });

  it('a cut `afx send` command is drawn as the Bash call it is, with its cut', () => {
    const row = drawCall([
      assistant('m1', [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'afx send architect "Ready"' }, cuts: [{ path: ['command'], cut: 9 }] }]),
      user([toolResult('t1', '[ok] Message delivered to architect (5 bytes)')]),
    ]);
    expect(row.dataset.kind).toBe('tool');
    expect(cutMarks(row)).toEqual(['Cut here: 9 bytes more in the terminal.']);
  });
});

describe('the size rule holds for every field a tool draws (R5.5)', () => {
  // The generic tool draws its input as JSON, where a string's line breaks are written `\n`: a
  // 21-line string is one line of the JSON, which keeps the size rule as a whole.
  // A Bash call's description is its opened heading, shown whole (Issue #2335), not a field under the rule.
  const cases = FULL_INPUTS.filter(([name]) => !name.startsWith('mcp__'))
    .flatMap(([name, input]) => stringPaths(input).map(path => [name, path.join('.'), input, path] as const))
    .filter(([name, label]) => !(name === 'Bash' && label === 'description'));

  it.each(cases)('%s, %s of 21 lines', (name, _label, input, path) => {
    const row = drawCall(call('t1', name, withValue(input, path, lines(21)), 'ok'));
    expect(row.textContent).not.toContain('line 21');
  });
});

describe('what Tower cut is marked beside the value (R4.3)', () => {
  it('marks a cut input string and a cut result', () => {
    const entries: ConversationEntry[] = [
      assistant('m1', [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'echo …' }, cuts: [{ path: ['command'], cut: 2048 }] }]),
      user([{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: 'out', cut: 100 }] }]),
    ];
    const row = drawCall(entries);
    expect(notes(row)).toEqual([
      'Cut here: 2.0 KB more in the terminal.',
      'Cut here: 100 bytes more in the terminal.',
    ]);
    const buttons = within(row).getAllByRole('button', { name: 'Open terminal' });
    expect(buttons).toHaveLength(2);
    fireEvent.click(buttons[1]);
    expect(openTerminal).toHaveBeenCalledTimes(1);
  });

  it('marks a cut in an edit\'s old or new text, and lists a generic tool\'s cuts by path', () => {
    const edit = drawCall([assistant('m1', [{ type: 'tool_use', id: 't1', name: 'Edit', input: { file_path: '/a', old_string: 'a', new_string: 'b' }, cuts: [{ path: ['new_string'], cut: 70000 }] }])]);
    expect(edit.textContent).toContain('The new text:');
    expect(edit.textContent).toContain('Cut here: 70.0 KB more in the terminal.');
    cleanup();
    const generic = drawCall([assistant('m2', [{ type: 'tool_use', id: 't2', name: 'mcp__x__y', input: { items: ['a'] }, cuts: [{ path: ['items', 0], cut: 5 }] }])]);
    expect(generic.textContent).toContain('input.items.0');
    expect(generic.textContent).toContain('Cut here: 5 bytes more in the terminal.');
  });

  it('marks a cut question header under it, a cut option label after it and a cut todo state beside it', () => {
    const question = drawCall([
      assistant('m1', [{
        type: 'tool_use',
        id: 't1',
        name: 'AskUserQuestion',
        input: { questions: [{ question: 'Q', header: 'H', options: [{ label: 'A', description: 'a' }, { label: 'B', description: 'b' }], multiSelect: false }] },
        cuts: [{ path: ['questions', 0, 'header'], cut: 7 }, { path: ['questions', 0, 'options', 1, 'label'], cut: 9 }],
      }]),
      user([toolResult('t1', 'A')]),
    ]);
    const header = question.querySelector('.cv-field-label')!;
    expect(header.textContent).toBe('H');
    expect(header.nextElementSibling?.matches('.cv-cut')).toBe(true);
    expect(header.nextElementSibling?.querySelector('span')?.textContent).toBe('Cut here: 7 bytes more in the terminal.');
    const label = [...question.querySelectorAll('.cv-option-label')].find(span => span.textContent === 'B')!;
    expect(label.nextElementSibling?.matches('.cv-cut')).toBe(true);
    expect(label.nextElementSibling?.querySelector('span')?.textContent).toBe('Cut here: 9 bytes more in the terminal.');
    expect(cutMarks(question)).toHaveLength(2);

    const todo = drawCall([
      assistant('m2', [{
        type: 'tool_use',
        id: 't2',
        name: 'TodoWrite',
        input: { todos: [{ content: 'A', status: 'pending' }, { content: 'B', status: 'odd' }] },
        cuts: [{ path: ['todos', 1, 'status'], cut: 5 }],
      }]),
      user([toolResult('t2', 'ok')]),
    ]);
    const state = todo.querySelectorAll('.cv-todo-state')[1];
    expect(state.querySelector('.cv-plain')?.textContent).toBe('odd');
    expect(state.querySelector('.cv-cut > span')?.textContent).toBe('Cut here: 5 bytes more in the terminal.');
    expect(cutMarks(todo)).toHaveLength(1);
  });

  it('writes a size in decimal units, as its KB and MB say', () => {
    expect([1, 999, 1000, 2048, 999_949, 999_950, 1_234_567].map(formatBytes)).toEqual([
      '1 byte', '999 bytes', '1.0 KB', '2.0 KB', '999.9 KB', '1.0 MB', '1.2 MB',
    ]);
  });
});

describe('what only the terminal has says so, with Open terminal (R4.4, R11.2)', () => {
  it('a block of the reply the view cannot draw, an image, a withheld text', () => {
    const { container } = draw([assistant('m1', [unknown]), assistant('m2', [image]), assistant('m3', [withheld])]);
    expect(rows(container).map(row => notes(row)[0])).toEqual([
      'A part of the reply the view cannot draw: shown only in the terminal.',
      'An image: shown only in the terminal.',
      'Hidden: this text holds a Claude Code reminder that could not be separated safely.',
    ]);
    const buttons = within(container).getAllByRole('button', { name: 'Open terminal' });
    expect(buttons).toHaveLength(3);
    fireEvent.click(buttons[0]);
    expect(openTerminal).toHaveBeenCalledTimes(1);
  });

  it('a line of the record too large for Tower to read, which has no time', () => {
    // As Tower sends it (`tooLargeEntry`), between two entries that do have one.
    const tooLarge: ConversationEntry = {
      type: 'assistant', uuid: 'too-large-4096', timestamp: '',
      message: { role: 'assistant', content: [{ type: 'unknown', reason: 'too-large' }] },
    };
    const { container } = draw([user([text('Before')]), tooLarge, user([text('After')])]);
    const drawn = rows(container);
    expect(drawn).toHaveLength(3);
    expect(notes(drawn[1])).toEqual(['Too large to show here: shown only in the terminal.']);
    expect(drawn[1].getAttribute('title')).toBeNull();
    fireEvent.click(within(drawn[1]).getByRole('button', { name: 'Open terminal' }));
    expect(openTerminal).toHaveBeenCalledTimes(1);
  });

  it('a slash command\'s withheld output, and a summary with a withheld part keeps the rest', () => {
    const { container } = draw([
      user([text('<command-name>/status</command-name>')], { origin: { kind: 'human' } }),
      system('local_command', { withheld: 'system-reminder' }),
      system('compact_boundary'),
      user([text('Summary: tidy the build.'), withheld], { isCompactSummary: true }),
    ], 'expanded');
    const [slash, compacted] = rows(container);
    expect(notes(slash)).toEqual(['Hidden: this text holds a Claude Code reminder that could not be separated safely.']);
    expect(compacted.textContent).toContain('Summary: tidy the build.');
    expect(notes(compacted)).toEqual(['Part of this text is hidden: it holds a Claude Code reminder that could not be separated safely.']);
    expect(within(container).getAllByRole('button', { name: 'Open terminal' })).toHaveLength(2);
  });

  it('a message\'s part the page cannot show', () => {
    const { container } = draw([user([text(pasted(builderFrame('b1', 'architect', 'Look'))), image], { origin: { kind: 'human' } })], 'expanded');
    const [row] = rows(container);
    expect(notes(row)).toEqual(['An image: shown only in the terminal.']);
    expect(within(row).getByRole('button', { name: 'Open terminal' })).toBeTruthy();
  });
});

describe('drawn outside the list, a part fails loudly', () => {
  // React reports a render error through console.error as well as throwing it.
  beforeEach(() => vi.spyOn(console, 'error').mockImplementation(() => {}));
  afterEach(() => vi.restoreAllMocks());

  it('Open terminal without the host\'s switch', () => {
    expect(() => render(<TerminalNote text="Cut here" />)).toThrow('Open terminal drawn outside a ConversationList');
  });

  it('a foldable item without the fold state', () => {
    const item = buildConversation([prompt('Hello')]).items[0];
    expect(() => render(<Foldable item={item} summary="Hello">{() => null}</Foldable>)).toThrow('Foldable used outside a FoldContext');
  });
});

describe('the person, the agent and messages (R5.2, R5.8, R5.12)', () => {
  it('a prompt: open, the person\'s look, named "You, <time>"', () => {
    const { container } = draw([prompt('Hello there')]);
    const [row] = rows(container);
    expect(row.classList.contains('cv-look-prompt')).toBe(true);
    expect(row.getAttribute('aria-label')).toMatch(/^You, \d\d:\d\d( [AP]M)?$/);
    expect(row.getAttribute('title')).not.toBe('');
    expect(row.querySelector('button')).toBeNull();
    expect(row.textContent).toBe('Hello there');
  });

  it('a prompt of whitespace alone draws nothing', () => {
    const { container } = draw([prompt('   \n  ')]);
    expect(rows(container)).toHaveLength(0);
  });

  it('a message pasted with the person\'s own text is drawn inside the prompt, closed, with a message\'s look', () => {
    const { container } = draw([prompt(`Look at this:\n${pasted(builderFrame('builder-x', 'architect', 'Ready.\nMore.'))}`)]);
    const [row] = rows(container);
    expect(row.getAttribute('data-kind')).toBe('prompt');
    const inner = row.querySelector('.cv-inner-message')!;
    expect(inner.classList.contains('cv-look-message')).toBe(true);
    const button = within(inner as HTMLElement).getByRole('button');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(button.textContent).toContain('From builder-x: Ready.');
    fireEvent.click(button);
    expect(inner.textContent).toContain('More.');
  });

  it('an `afx` message recorded as the person\'s typing has a message\'s look and name', () => {
    const { container } = draw([user([text(pasted(builderFrame('builder-x', 'architect', 'Ready.\nMore.')))], { origin: { kind: 'human' } })]);
    const [row] = rows(container);
    expect(row.classList.contains('cv-look-message')).toBe(true);
    expect(row.getAttribute('aria-label')).toMatch(/^Message from builder-x, /);
    const button = within(row).getByRole('button');
    expect(button.textContent).toContain('From builder-x');
    expect(button.textContent).toContain('Ready.');
    fireEvent.click(button);
    // Opened: the heading on the line, the whole message below it, its sender not named twice.
    expect(button.textContent).not.toContain('Ready.');
    const body = row.querySelector('.cv-body')!;
    expect(body.textContent).toContain('More.');
    expect(body.textContent).not.toContain('From builder-x');
    expect(body.querySelector('.cv-message-heading')?.textContent).toMatch(/^To architect, /);
  });

  it('a task notification opens to its fields, by name, and keeps any text around them', () => {
    const notification = '<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n<summary>Build done</summary>\n<output-file>/tmp/out.txt</output-file>\nTrailing words\n</task-notification>';
    const { container } = draw([user([text(notification)], { origin: { kind: 'task-notification' } })], 'expanded');
    const [row] = rows(container);
    expect(row.getAttribute('aria-label')).toMatch(/^Task notification: Build done, /);
    const fields = [...row.querySelectorAll('.cv-fields-row')].map(field => [field.querySelector('dt')?.textContent, field.querySelector('dd')?.textContent]);
    expect(fields).toEqual([['Task id', 'b1'], ['Status', 'completed'], ['Output file', '/tmp/out.txt']]);
    expect(row.textContent).toContain('Trailing words');
    expect(row.textContent).not.toContain('<task-id>');
  });

  it('text after a task notification\'s fields is kept as written, a tag-shaped piece of it too', () => {
    const notification = '<task-notification>\n<task-id>b1</task-id>\n<summary>Done</summary>\nIt printed <b>bold</b> and <i>x</i>.\n</task-notification>';
    const { container } = draw([user([text(notification)], { origin: { kind: 'task-notification' } })], 'expanded');
    const [row] = rows(container);
    expect([...row.querySelectorAll('.cv-fields-row dt')].map(name => name.textContent)).toEqual(['Task id']);
    expect(row.textContent).toContain('It printed <b>bold</b> and <i>x</i>.');
  });

  it('the agent\'s own `afx send`: to whom, the first line and Tower\'s verdict; opened, the whole message', () => {
    const { container } = draw([
      assistant('m1', [toolUse('s1', 'Bash', { command: 'afx send architect "Ready\nAll green."' })]),
      user([toolResult('s1', '[ok] Message delivered to architect (16 bytes)')]),
    ]);
    const [row] = rows(container);
    expect(row.getAttribute('data-kind')).toBe('sent-message');
    expect(row.classList.contains('cv-look-message')).toBe(true);
    expect(row.getAttribute('aria-label')).toMatch(/^Message to architect, /);
    const button = within(row).getByRole('button');
    expect(button.textContent).toContain('To architect');
    expect(button.textContent).toContain('Ready · delivered');
    fireEvent.click(button);
    expect(button.textContent).toContain('To architect · delivered');
    expect(row.querySelector('.cv-body')?.textContent).toContain('All green.');
  });

  it('a send whose answer the page cannot read shows what `afx send` printed', () => {
    const { container } = draw([
      assistant('m1', [toolUse('s1', 'Bash', { command: 'afx send architect "x"' })]),
      user([toolResult('s1', 'something new')]),
    ], 'expanded');
    expect(rows(container)[0].textContent).toContain('something new');
  });

  it('the agent\'s reply: open, markdown, named "Claude"; its control closes it to its first line', () => {
    const { container } = draw([assistant('m1', [text('**First** line\n\nSecond paragraph')])]);
    const [row] = rows(container);
    expect(row.classList.contains('cv-look-agent')).toBe(true);
    expect(row.getAttribute('aria-label')).toMatch(/^Claude, /);
    expect(row.querySelector('.cv-md strong')?.textContent).toBe('First');
    const button = within(row).getByRole('button', { name: 'Close this reply' });
    expect(button.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(button);
    const closed = within(row).getByRole('button');
    expect(closed.getAttribute('aria-expanded')).toBe('false');
    // Its first line as it reads, without the markdown's marks.
    expect(closed.textContent).toContain('First line');
    expect(closed.textContent).not.toContain('**');
    expect(row.textContent).not.toContain('Second paragraph');
  });

  it('a closed reply whose first line is a heading shows the heading\'s words', () => {
    const { container } = draw([assistant('m1', [text('## Summary\n\nBody')])], 'collapsed');
    expect(rows(container)[0].querySelector('.cv-line-label')?.textContent).toBe('Summary');
  });

  it('an API error stays open with the error look', () => {
    const { container } = draw([assistant('m1', [text('API Error: 529')], { isApiErrorMessage: true })]);
    const [row] = rows(container);
    expect(row.classList.contains('cv-look-error')).toBe(true);
    expect(row.querySelector('button')).toBeNull();
    expect(row.textContent).toBe('API Error: 529');
  });
});
