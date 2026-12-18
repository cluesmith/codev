/**
 * Spec 2410, plan phase 3: a Codex tab's view (R7, R8.2, R9.2, R9.4), in the whole view over a real feed
 * given the entries Tower builds from a Codex record (SC-PAGE-1 to SC-PAGE-3, component half), and the page
 * half of SC-REC-3 on the item model. The browser half is `playwright/conversation/codex.scenarios.ts`.
 */

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CONVERSATION_HARNESSES, conversationHarness, type ConversationEntry, type ConversationReporterCase } from '@cluesmith/codev-types';
import { MisfitBanner } from '../../src/conversation/cards/MisfitBanner.js';
import ConversationView from '../../src/conversation/ConversationView.js';
import { buildConversation } from '../../src/conversation/model/items.js';
import { CLAUDE_STARTUP_TEXT, CODEX_STARTUP_TEXTS, PROGRAM_WORDS, programWords } from '../../src/conversation/program.js';
import { writeAlsoShow, writeFoldPosition } from '../../src/conversation/storage.js';
import { ConversationFeed } from '../../src/conversation/streams.js';

let feed: ConversationFeed;
let earlier: ConversationEntry[] = [];

vi.mock('../../src/conversation/streams.js', async original => ({
  ...(await original<typeof import('../../src/conversation/streams.js')>()),
  conversationStreams: () => ({ acquire: () => feed, release: () => {}, show: () => {}, hide: () => {} }),
}));

const at = (n: number) => `2026-12-16T10:00:${String(n).padStart(2, '0')}.000Z`;
const user = (uuid: string, n: number, content: unknown[]) => ({ uuid, timestamp: at(n), type: 'user', message: { role: 'user', content } }) as ConversationEntry;
const assistant = (uuid: string, n: number, content: unknown[]) => ({ uuid, timestamp: at(n), type: 'assistant', message: { role: 'assistant', content } }) as ConversationEntry;
const text = (words: string) => ({ type: 'text', text: words });
const call = (uuid: string, n: number, id: string, name: string, input: unknown) => assistant(uuid, n, [{ type: 'tool_use', id, name, input }]);
const result = (uuid: string, n: number, id: string, output: string[], isError = false) =>
  user(uuid, n, [{ type: 'tool_result', tool_use_id: id, ...(isError ? { is_error: true } : {}), content: output.map(text) }]);
const system = (uuid: string, n: number, subtype: string) => ({ uuid, timestamp: at(n), type: 'system', subtype }) as ConversationEntry;

/** A paginated Codex record's entries, as Tower sends them (the allowlist's output for its fixture). */
const SESSION: ConversationEntry[] = [
  user('codex:1', 2, [text('Fix the failing test'), { type: 'image' }]),
  assistant('codex:2', 3, [{ type: 'thinking' }]),
  assistant('codex:3', 4, [text('Running the **tests** first.')]),
  call('codex:4:call', 5, 'c1', 'codex.command', { command: 'bash -lc npm test', status: 'completed', exit_code: 1 }),
  result('codex:4:result', 5, 'c1', ['1 failing\n'], true),
  call('codex:5:call', 6, 'f1', 'codex.file-change', {
    changes: [{ path: 'src/a.ts', kind: 'update', diff: '@@ -1 +1 @@\n-old line\n+new line\n' }, { path: 'src/new.ts', kind: 'add' }],
    status: 'completed',
  }),
  result('codex:5:result', 6, 'f1', []),
  call('codex:6', 7, 'p1', 'codex.patch', { patch: '*** Begin Patch\n*** Update File: src/b.ts\n-a\n+b\n*** End Patch' }),
  call('codex:7:call', 8, 'm1', 'codex.mcp', { server: 'docs', tool: 'search', arguments: { q: 'hooks' }, status: 'completed' }),
  result('codex:7:result', 8, 'm1', ['3 results']),
  call('codex:8', 9, 'w1', 'codex.web-search', { query: 'codex hooks docs' }),
  call('codex:9', 10, 'l1', 'codex.plan', { text: '1. Read\n2. Fix' }),
  call('codex:10', 11, 't1', 'codex.tool', { name: 'view_image', arguments: { path: 'docs/a.png' } }),
  system('codex:11', 12, 'compact_boundary'),
  system('codex:12', 13, 'interrupted'),
  assistant('codex:13', 14, [text('All green now.')]),
];

function newFeed(entries: ConversationEntry[] | null, version = '0.178.0', reporter?: ConversationReporterCase): ConversationFeed {
  const created = new ConversationFeed('t1', {
    now: () => Date.now(),
    fetchEarlier: async () => ({ kind: 'page', page: { entries: earlier, cursor: 'e', hasEarlier: false } }),
  });
  created.handle({ type: 'hello', protocol: 1, supported: true, verified: false, agent: { kind: 'architect', id: 'main' } });
  if (entries === null) {
    created.handle({ type: 'session', sessionId: 's1', recordFound: false, ...(reporter === undefined ? {} : { reporter }) });
  } else {
    created.handle({ type: 'session', sessionId: 's1', recordFound: true, verified: false, version });
    created.handle({ type: 'entries', sessionId: 's1', entries, cursor: 'c', initial: true, hasEarlier: earlier.length > 0, earliest: 'e0' });
  }
  return created;
}

let switched: string[];

/** The view for a tab of `harness`; null: a view not told its harness. */
function mount(harness: string | null = 'codex') {
  return render(
    <ConversationView
      terminalId="t1"
      tabId="tab"
      pane="left"
      shown
      terminalShown={false}
      onSwitch={mode => switched.push(mode)}
      onHandedBack={() => {}}
      {...(harness === null ? {} : { harness })}
    />,
  );
}

const rows = () => [...document.querySelectorAll<HTMLElement>('.cv-list > article')];
const row = (kind: string, n = 0) => rows().filter(each => each.dataset.kind === kind)[n];
const lineOf = (article: HTMLElement) => article.querySelector('.cv-toggle')?.textContent ?? '';

function state(activity: 'working' | 'needs-input' | 'idle', needsInput: { kind?: string; tool?: string; summary?: string } | null = null): void {
  act(() => void feed.handle({ type: 'state', activity, since: Date.now(), needsInput }));
}

beforeEach(() => {
  window.localStorage.clear();
  earlier = [];
  switched = [];
});

afterEach(() => cleanup());

describe('the harness table and the words (R2.3, R7.8)', () => {
  it("Codex's row: read only, its asks in the terminal, no live card; every row has the view's words", () => {
    expect(conversationHarness('codex')).toEqual({ id: 'codex', name: 'Codex', capabilities: { input: false, asks: 'terminal', live: false } });
    // The table and the words hold the same harnesses: a row the page has no words for would throw at render
    // (AgentPane offers the view by the table), and words for a harness outside it would never be used.
    expect(Object.keys(PROGRAM_WORDS).sort()).toEqual(Object.keys(CONVERSATION_HARNESSES).sort());
    for (const id of Object.keys(CONVERSATION_HARNESSES)) expect(programWords(id).harness).toBe(conversationHarness(id));
    expect(() => programWords('agy')).toThrow();
  });
});

describe('a Codex tab (SC-PAGE-1)', () => {
  beforeEach(() => {
    writeAlsoShow('tools', true);
    writeAlsoShow('thinking', true);
    writeAlsoShow('compaction', true);
    feed = newFeed(SESSION);
  });

  it('draws the conversation: the prompt, thinking, replies as markdown labelled Codex, each step, the compaction, the interrupt', () => {
    mount();
    expect(rows().map(each => each.dataset.kind)).toEqual([
      'prompt', 'thought', 'text', 'tool', 'tool', 'tool', 'tool', 'tool', 'tool', 'tool', 'compacted', 'interrupted', 'text',
    ]);
    expect(row('text').querySelector('strong')?.textContent).toBe('tests');
    expect(row('text').getAttribute('aria-label')).toContain('Codex');
    expect(rows().filter(each => each.dataset.kind === 'tool').map(lineOf)).toEqual([
      expect.stringContaining('Command'),
      expect.stringContaining('File change'),
      expect.stringContaining('Patch'),
      expect.stringContaining('MCP'),
      expect.stringContaining('Web search'),
      expect.stringContaining('Plan'),
      expect.stringContaining('Tool'),
    ]);
    expect(lineOf(row('tool', 0))).toContain('bash -lc npm test');
    expect(lineOf(row('tool', 1))).toContain('src/a.ts (and 1 more)');
    expect(lineOf(row('tool', 2))).toContain('src/b.ts');
    expect(lineOf(row('tool', 3))).toContain('docs.search');
    expect(document.body.textContent).not.toContain('codex.');
  });

  it("opens each step's card: the command with its exit code and output, one diff per file, the patch, the plan, the generic card", () => {
    writeFoldPosition('expanded');
    mount();
    const command = within(row('tool', 0));
    expect(row('tool', 0).querySelector('pre')?.textContent).toBe('bash -lc npm test');
    expect(command.getByText('Exit code')).toBeTruthy();
    expect(command.getByText('Output: error')).toBeTruthy();
    expect(command.getByText('1 failing')).toBeTruthy();

    const change = row('tool', 1);
    expect(within(change).getByText('Changed: src/a.ts')).toBeTruthy();
    expect(within(change).getByText('Added: src/new.ts')).toBeTruthy();
    expect([...change.querySelectorAll('.cv-diff-removed')].map(line => line.textContent)).toEqual(['- old line\n']);
    expect([...change.querySelectorAll('.cv-diff-added')].map(line => line.textContent)).toEqual(['+ new line\n']);

    expect(row('tool', 2).querySelector('pre')?.textContent).toContain('*** Update File: src/b.ts');
    expect(row('tool', 3).querySelector('.cv-field code')?.textContent).toBe('docs.search');
    expect(within(row('tool', 3)).getByText('3 results')).toBeTruthy();
    expect(row('tool', 4).querySelector('.cv-field code')?.textContent).toBe('codex hooks docs');
    expect(row('tool', 5).querySelector('pre')?.textContent).toBe('1. Read\n2. Fix');
    expect(row('tool', 6).querySelector('.cv-field code')?.textContent).toBe('view_image');
    expect(row('thought').textContent).toContain("Codex's thinking is not shown here.");
    expect(row('compacted').textContent).toContain("Codex's summary of the conversation so far is not shown here.");
  });

  it('in the box\'s place, "Codex takes typing in its terminal." with Open terminal: no box, no Stop', () => {
    mount();
    const typing = document.querySelector<HTMLElement>('.cv-terminal-typing')!;
    expect(typing.textContent).toContain('Codex takes typing in its terminal.');
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: /Stop/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
    fireEvent.click(within(typing).getByRole('button', { name: 'Open terminal' }));
    expect(switched).toEqual(['terminal']);
  });

  it('the state line from the reported state; the menu says Codex\'s version is not yet checked', () => {
    mount();
    expect(document.querySelector('.cv-state-line')?.textContent).toBe('State not known yet');
    state('idle');
    expect(document.querySelector('.cv-state-line')?.textContent).toBe('Idle');
    fireEvent.click(screen.getByRole('button', { name: 'View options' }));
    expect(screen.getByText('Not yet checked against Codex 0.178.0')).toBeTruthy();
  });

  it('Collapse all, Expand all and Hide messages work as on any tab', () => {
    writeAlsoShow('messages', true);
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'View options' }));
    fireEvent.click(screen.getByRole('button', { name: 'Expand all' }));
    expect(row('tool', 0).querySelector('.cv-toggle')?.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Collapse all' }));
    expect(row('tool', 0).querySelector('.cv-toggle')?.getAttribute('aria-expanded')).toBe('false');
    expect(row('text', 1).querySelector('.cv-toggle')?.getAttribute('aria-expanded')).toBe('false');
  });
});

describe('a Codex agent asking, and starting (SC-PAGE-2)', () => {
  it('needs-input shows the waiting card naming the tool, without the line\'s Open terminal repeated; it goes when the state changes', () => {
    feed = newFeed(SESSION);
    mount();
    state('needs-input', { kind: 'permission', tool: 'Bash', summary: 'rm -rf build' });
    const card = row('ask');
    expect(card.getAttribute('aria-label')).toBe('Codex is asking in the terminal');
    expect(card.textContent).toBe('Codex is asking in the terminal: Bash rm -rf build');
    // The line in the box's place has Open terminal, always on the screen: the card does not repeat it.
    expect(within(card).queryByRole('button', { name: 'Open terminal' })).toBeNull();
    expect(within(document.querySelector('.cv-terminal-typing') as HTMLElement).getByRole('button', { name: 'Open terminal' })).toBeTruthy();
    state('working');
    expect(row('ask')).toBeUndefined();
  });

  it.each([
    ['launched', "No conversation yet. If Codex is asking something in the terminal, answer it there. The conversation shows here from Codex's first prompt."],
    ['not-set-up', "If Codex is asking something in the terminal, answer it there. Codev's reporter is not set up for Codex, so this agent's conversation does not show here. Run afx codex-view once in a terminal and trust it in Codex. Agents started after that show their conversation."],
    ['set-up-since', "If Codex is asking something in the terminal, answer it there. This agent was started before Codev's reporter was set up, so its conversation does not show here. Agents started from now on show theirs."],
  ] as const)('with no record, case %s: the start-up card says only its own text, and the screen has one Open terminal (R7.6)', (reporter, text) => {
    feed = newFeed(null, undefined, reporter);
    mount();
    const card = row('startup');
    expect(card.textContent).toBe(text);
    expect(CODEX_STARTUP_TEXTS[reporter]).toBe(text);
    expect(within(card).queryByRole('button', { name: 'Open terminal' })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Open terminal' })).toHaveLength(1);
    expect(within(document.querySelector('.cv-terminal-typing') as HTMLElement).getByRole('button', { name: 'Open terminal' })).toBeTruthy();
  });

  it('with no case named, the card asks for the setup', () => {
    feed = newFeed(null);
    mount();
    expect(row('startup').textContent).toBe(CODEX_STARTUP_TEXTS['not-set-up']);
  });
});

describe('the words name the harness; a Claude Code tab is unchanged (SC-PAGE-3)', () => {
  it('the misfit banner', () => {
    render(<MisfitBanner misfit={{ reason: 'x', version: '0.178.0' }} program="Codex" onTryAgain={() => {}} onDismiss={() => {}} />);
    expect(screen.getByRole('alert').textContent).toContain(
      "The conversation view can't read this session: Codex 0.178.0 writes something it doesn't recognise. Showing the terminal.",
    );
    cleanup();
    render(<MisfitBanner misfit={{ reason: 'x', version: '2.1.340' }} program="Claude Code" onTryAgain={() => {}} onDismiss={() => {}} />);
    expect(screen.getByRole('alert').textContent).toContain('Claude Code 2.1.340 writes something');
  });

  it('a Claude Code tab: its start-up card, waiting card, reply label and version note, and its box', () => {
    feed = newFeed(null, '2.1.340');
    mount('claude');
    expect(row('startup').textContent).toContain(CLAUDE_STARTUP_TEXT);
    // Claude Code's card keeps its own Open terminal: it has no line in place of a box.
    expect(within(row('startup')).getByRole('button', { name: 'Open terminal' })).toBeTruthy();
    expect(document.querySelector('.cv-terminal-typing')).toBeNull();
    cleanup();

    feed = newFeed([assistant('a1', 1, [text('hello')])], '2.1.340');
    mount();
    expect(document.querySelector('.cv-terminal-typing')?.textContent).toContain('Codex');
    cleanup();

    // A view not told its harness is Claude Code's, as before Spec 2410.
    feed = newFeed([assistant('a1', 1, [text('hello')])], '2.1.340');
    mount(null);
    expect(row('text').getAttribute('aria-label')).toContain('Claude');
    state('needs-input', { tool: 'Bash' });
    expect(row('ask').getAttribute('aria-label')).toBe('Claude Code is asking in the terminal');
    // Claude Code's card keeps its own Open terminal: it has no line in place of a box.
    expect(within(row('ask')).getByRole('button', { name: 'Open terminal' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'View options' }));
    expect(screen.getByText('Not yet checked against Claude Code 2.1.340')).toBeTruthy();
    expect(document.querySelector('.cv-terminal-typing')).toBeNull();
  });
});

describe("a legacy record's calls and outputs on the page (SC-REC-3, page half)", () => {
  it('a call and its output pair once "Show earlier" brings the call', async () => {
    writeAlsoShow('tools', true);
    writeFoldPosition('expanded');
    earlier = [call('codex:100', 1, 'call_1', 'codex.command', { command: 'ls' })];
    feed = newFeed([result('codex:200', 2, 'call_1', ['a.txt']), assistant('codex:300', 3, [text('Listed.')])]);
    mount();
    expect(rows().map(each => each.dataset.kind)).toEqual(['text']);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Show earlier' }));
    });
    expect(rows().map(each => each.dataset.kind)).toEqual(['tool', 'text']);
    expect(within(row('tool')).getByText('a.txt')).toBeTruthy();
  });

  it('an output whose call is not held draws nothing; a second output for a call replaces the first', () => {
    const orphan = buildConversation([result('codex:1', 1, 'nobody', ['lost'])]).items;
    expect(orphan).toEqual([]);
    const twice = buildConversation([
      call('codex:1', 1, 'c', 'codex.command', { command: 'ls' }),
      result('codex:2', 2, 'c', ['first']),
      result('codex:3', 3, 'c', ['second']),
    ]).items;
    expect(twice).toHaveLength(1);
    expect(twice[0]).toMatchObject({ kind: 'tool', result: { content: [{ type: 'text', text: 'second' }] } });
  });
});
