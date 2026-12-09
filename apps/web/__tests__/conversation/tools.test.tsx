/**
 * Spec 2136, phase 6: each item and tool renderer's closed and open form (R5.2, R5.5, R5.12), the
 * size rule, and the marks for what Tower cut (R4.3).
 */

import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, within } from '@testing-library/react';
import type { ConversationEntry, ConversationResultPart } from '@cluesmith/codev-types';
import { ConversationList } from '../../src/conversation/ConversationList';
import { initialFold, setPosition, toggle, type FoldPosition } from '../../src/conversation/model/fold';
import { buildConversation } from '../../src/conversation/model/items';
import { readRange } from '../../src/conversation/tools/Files';
import type { ConversationPrefs } from '../../src/conversation/usePrefs';
import {
  assistant,
  builderFrame,
  pasted,
  prompt,
  resetFixtures,
  text,
  toolResult,
  toolUse,
  user,
} from './fixtures';

function Harness({ entries, position }: { entries: ConversationEntry[]; position: FoldPosition }) {
  const [fold, setFold] = useState(() => initialFold(position));
  const prefs: ConversationPrefs = {
    hideMessages: false,
    setHideMessages: () => {},
    fold,
    setFoldPosition: next => setFold(state => setPosition(state, next)),
    toggleItem: item => setFold(state => toggle(state, item)),
  };
  return <ConversationList model={buildConversation(entries)} newSession={null} prefs={prefs} />;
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

const lines = (count: number, trailing = ''): string => Array.from({ length: count }, (_, i) => `line ${i + 1}`).join('\n') + trailing;

beforeEach(() => resetFixtures());
afterEach(() => cleanup());

describe('a tool call closed (R5.5)', () => {
  it.each([
    ['Bash', { command: 'npm test\n--watch', description: 'Run' }, 'npm test'],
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

  it('Bash: the description, the command and the output; an error result labelled', () => {
    const row = drawCall(call('t1', 'Bash', { command: 'npm test', description: 'Run the tests' }, 'FAIL', true));
    expect(row.textContent).toContain('Run the tests');
    expect(row.textContent).toContain('npm test');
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
    expect([...row.querySelectorAll('.cv-options li')].map(item => item.textContent)).toEqual(['Yes — Keep', 'No']);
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
    expect(row.textContent).toContain('before');
    expect(row.textContent).toContain('An image: shown only in the terminal.');
    expect(row.textContent).toContain('Hidden: it held text Tower does not pass.');
    expect(row.textContent).toContain('Shown only in the terminal.');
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

  it('applies to a diff', () => {
    const row = drawCall(call('t1', 'Write', { file_path: '/x', content: lines(30) }, 'ok'));
    expect(within(row).getByRole('button', { name: 'Show all (10 more lines)' })).toBeTruthy();
    cleanup();
    const edit = drawCall(call('t2', 'Edit', { file_path: '/x', old_string: '', new_string: lines(22) }, 'ok'));
    expect(edit.querySelectorAll('.cv-diff span')).toHaveLength(20);
    expect(within(edit).getByRole('button', { name: 'Show all (2 more lines)' })).toBeTruthy();
  });
});

describe('what Tower cut is marked beside the value (R4.3)', () => {
  it('marks a cut input string and a cut result', () => {
    const entries: ConversationEntry[] = [
      assistant('m1', [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'echo …' }, cuts: [{ path: ['command'], cut: 2048 }] }]),
      user([{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: 'out', cut: 100 }] }]),
    ];
    const row = drawCall(entries);
    const marks = [...row.querySelectorAll('.cv-cut')].map(mark => mark.textContent);
    expect(marks).toEqual([
      'Cut here: 2.0 KB more not sent; the terminal has the rest.',
      'Cut here: 100 bytes more not sent; the terminal has the rest.',
    ]);
  });

  it('marks a cut in an edit\'s old or new text, and lists a generic tool\'s cuts by path', () => {
    const edit = drawCall([assistant('m1', [{ type: 'tool_use', id: 't1', name: 'Edit', input: { file_path: '/a', old_string: 'a', new_string: 'b' }, cuts: [{ path: ['new_string'], cut: 70000 }] }])]);
    expect(edit.textContent).toContain('The new text:');
    expect(edit.textContent).toContain('68.4 KB more not sent');
    cleanup();
    const generic = drawCall([assistant('m2', [{ type: 'tool_use', id: 't2', name: 'mcp__x__y', input: { items: ['a'] }, cuts: [{ path: ['items', 0], cut: 5 }] }])]);
    expect(generic.textContent).toContain('input.items.0');
    expect(generic.textContent).toContain('5 bytes more not sent');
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
