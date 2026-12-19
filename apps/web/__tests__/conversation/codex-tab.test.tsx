/**
 * Spec 2410, plan phase 3: a Codex tab's view (R7, R8.2, R9.2, R9.4), in the whole view over a real feed
 * given the entries Tower builds from a Codex record (SC-PAGE-1 to SC-PAGE-3, component half), and the page
 * half of SC-REC-3 on the item model. The browser half is `playwright/conversation/codex.scenarios.ts`.
 *
 * Spec 2414, plan phase 4: the box on a Codex tab (R1, R2, R3.4, R3.7, R7.2; SC1, SC7, SC11), on a real line
 * channel over a stand-in for the terminal's connection; and every word of the box naming the program.
 *
 * Spec 2414, plan phase 5: a line stopped before Codex recorded it comes back into the box of the page that
 * sent it (R5.4, SC4), on the captured early-stop timeline, with two pages on the agent.
 */

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CONVERSATION_HARNESSES, NOT_ATTACHABLE, conversationHarness, type ConversationEntry, type ConversationReporterCase } from '@cluesmith/codev-types';
import { TerminalLink, type LinkFrame } from '../../src/components/terminalLink.js';
import { MisfitBanner } from '../../src/conversation/cards/MisfitBanner.js';
import ConversationView from '../../src/conversation/ConversationView.js';
import {
  differsNotice,
  pastedStays,
  putEffect,
  putText,
  stillThereText,
  takeEffect,
  toHistoryText,
  unreadableText,
} from '../../src/conversation/input/drafts.js';
import { keyNotice, returnedNotice } from '../../src/conversation/input/notices.js';
import { cannotTellWord, notTakenWord } from '../../src/conversation/input/pending.js';
import { buildConversation } from '../../src/conversation/model/items.js';
import { earlyEntries, earlyTurnStarts } from './fixtures/codex-early.js';
import { CLAUDE_STARTUP_TEXT, CLAUDE_WORDS, CODEX_STARTUP_TEXTS, CODEX_WORDS, PROGRAM_WORDS, programWords } from '../../src/conversation/program.js';
import { writeAlsoShow, writeFoldPosition } from '../../src/conversation/storage.js';
import { ConversationFeed } from '../../src/conversation/streams.js';

let feed: ConversationFeed;
let earlier: ConversationEntry[] = [];

vi.mock('../../src/conversation/streams.js', async original => ({
  ...(await original<typeof import('../../src/conversation/streams.js')>()),
  conversationStreams: () => ({ acquire: () => feed, release: () => {}, show: () => {}, hide: () => {} }),
}));

vi.mock('../../src/lib/api.js', async original => ({
  ...(await original<typeof import('../../src/lib/api.js')>()),
  uploadPasteImage: async (file: File) => ({ path: `/p/${file.name}` }),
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

/** The view for a tab of `harness`; null: a view not told its harness. With `link`, it has the box (Spec 2141). */
function view(harness: string | null, link: TerminalLink | undefined, shown = true) {
  return (
    <ConversationView
      terminalId="t1"
      tabId="tab"
      pane="left"
      shown={shown}
      terminalShown={!shown}
      onSwitch={mode => switched.push(mode)}
      onHandedBack={() => {}}
      {...(link === undefined ? {} : { link })}
      {...(harness === null ? {} : { harness })}
    />
  );
}

function mount(harness: string | null = 'codex', link?: TerminalLink) {
  return render(view(harness, link));
}

const rows = () => [...document.querySelectorAll<HTMLElement>('.cv-list > article')];
const row = (kind: string, n = 0) => rows().filter(each => each.dataset.kind === kind)[n];
const lineOf = (article: HTMLElement) => article.querySelector('.cv-toggle')?.textContent ?? '';

function state(activity: 'working' | 'needs-input' | 'idle', needsInput: { kind?: string; tool?: string; summary?: string } | null = null): void {
  act(() => void feed.handle({ type: 'state', activity, since: Date.now(), needsInput }));
}

/** A stand-in for the terminal's connection, lent to the view: the frames it carried, and Tower's answers. */
class Terminal {
  readonly link = new TerminalLink();
  readonly sent: LinkFrame[] = [];

  constructor() {
    this.link.lend({ send: frame => (this.sent.push(frame), true), reconnect: () => {} }, 'open');
  }

  /** Tower answers the box's hello as for a Codex agent (Spec 2414, R8.1); a take on entering finds its box empty. */
  async ready(): Promise<void> {
    this.answer('input-ready', { images: true, drafts: true });
    await this.answerDraft('empty');
  }

  answer(type: string, payload: Record<string, unknown> = {}): void {
    act(() => this.link.receive({ type, payload }));
  }

  /** An answer the box awaits (a key's, a draft's): its promise settles inside the act. */
  async settle(type: string, payload: Record<string, unknown>): Promise<void> {
    await act(async () => this.link.receive({ type, payload }));
  }

  /** Answer the newest draft frame. */
  async answerDraft(status: string, text?: string): Promise<void> {
    const frame = this.frames('draft').at(-1);
    if (frame !== undefined) await this.settle('draft-result', { id: frame.id, status, ...(text === undefined ? {} : { text }) });
  }

  frames(type: string): Array<Record<string, unknown>> {
    return this.sent.filter(frame => frame.type === type).map(frame => frame.payload as Record<string, unknown>);
  }
}

/** The record gains these entries. */
function record(...entries: ConversationEntry[]): void {
  act(() => void feed.handle({ type: 'entries', sessionId: 's1', entries, cursor: 'c', initial: false, hasEarlier: false }));
}

const prompts = () => [...document.querySelectorAll<HTMLElement>('.cv-list > article[data-kind="prompt"]')];
const box = () => screen.getByRole('textbox', { name: 'Type to the agent' }) as HTMLTextAreaElement;
const stopButton = () => screen.getByRole('button', { name: 'Stop' });
const notice = () => document.querySelector<HTMLElement>('.cv-input-notice');
const noticeText = () => notice()?.querySelector('.cv-input-notice-text')?.textContent ?? null;
const noticeButtons = () => [...(notice()?.querySelectorAll('button') ?? [])].map(button => button.textContent);

function type(value: string): void {
  act(() => {
    fireEvent.change(box(), { target: { value } });
  });
}

function send(value: string): void {
  type(value);
  act(() => {
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  });
}

beforeEach(() => {
  window.localStorage.clear();
  earlier = [];
  switched = [];
});

afterEach(() => cleanup());

describe('the harness table and the words (R2.3, R7.8)', () => {
  it("Codex's row: it takes input (Spec 2414, R2.1), its asks in the terminal, no live card; every row has the view's words", () => {
    expect(conversationHarness('codex')).toEqual({ id: 'codex', name: 'Codex', capabilities: { input: true, asks: 'terminal', live: false } });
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

  it('the box, Send, Stop while working, attach; no typing line (Spec 2414, SC1)', async () => {
    const terminal = new Terminal();
    mount('codex', terminal.link);
    await terminal.ready();
    expect(document.querySelector('.cv-terminal-typing')).toBeNull();
    expect(document.body.textContent).not.toContain('takes typing in its terminal');
    expect(box()).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Send' }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('button', { name: 'Attach a file' }).hasAttribute('disabled')).toBe(false);
    // Stop: on while the served state is working, off while Codex waits on an approval or is idle (R5.3).
    state('working');
    expect(stopButton().hasAttribute('disabled')).toBe(false);
    state('needs-input', { kind: 'permission', tool: 'Bash' });
    expect(stopButton().hasAttribute('disabled')).toBe(true);
    state('idle');
    expect(stopButton().hasAttribute('disabled')).toBe(true);
    type('Run the tests');
    expect(screen.getByRole('button', { name: 'Send' }).hasAttribute('disabled')).toBe(false);
    expect(switched).toEqual([]);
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
  it('needs-input shows the waiting card naming the tool, with its Open terminal, the way to the approval (Spec 2414); it goes when the state changes', async () => {
    feed = newFeed(SESSION);
    const terminal = new Terminal();
    mount('codex', terminal.link);
    await terminal.ready();
    state('needs-input', { kind: 'permission', tool: 'Bash', summary: 'rm -rf build' });
    const card = row('ask');
    expect(card.getAttribute('aria-label')).toBe('Codex is asking in the terminal');
    expect(card.querySelector('.cv-card-text')?.textContent).toBe('Codex is asking in the terminal: Bash rm -rf build');
    // With the box in place of the typing line, the card carries its own Open terminal again.
    expect(within(card).getAllByRole('button', { name: 'Open terminal' })).toHaveLength(1);
    expect(document.querySelector('.cv-terminal-typing')).toBeNull();
    fireEvent.click(within(card).getByRole('button', { name: 'Open terminal' }));
    expect(switched).toEqual(['terminal']);
    state('working');
    expect(row('ask')).toBeUndefined();
  });

  it.each([
    ['launched', "No conversation yet. If Codex is asking something in the terminal, answer it there. The conversation shows here from Codex's first prompt."],
    ['not-set-up', "If Codex is asking something in the terminal, answer it there. Codev's reporter is not set up for Codex, so this agent's conversation does not show here. Run afx codex-view once in a terminal and trust it in Codex. Agents started after that show their conversation."],
    ['set-up-since', "If Codex is asking something in the terminal, answer it there. This agent was started before Codev's reporter was set up, so its conversation does not show here. Agents started from now on show theirs."],
  ] as const)('with no record, case %s: the start-up card says only its own text, with its Open terminal, the screen\'s one (R7.6)', async (reporter, text) => {
    feed = newFeed(null, undefined, reporter);
    const terminal = new Terminal();
    mount('codex', terminal.link);
    await terminal.ready();
    const card = row('startup');
    expect(card.querySelector('.cv-card-text')?.textContent).toBe(text);
    expect(CODEX_STARTUP_TEXTS[reporter]).toBe(text);
    expect(screen.getAllByRole('button', { name: 'Open terminal' })).toEqual([within(card).getByRole('button', { name: 'Open terminal' })]);
    expect(document.querySelector('.cv-terminal-typing')).toBeNull();
  });

  it('with no case named, the card asks for the setup', () => {
    feed = newFeed(null);
    mount();
    expect(row('startup').querySelector('.cv-card-text')?.textContent).toBe(CODEX_STARTUP_TEXTS['not-set-up']);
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
    expect(row('text').getAttribute('aria-label')).toContain('Codex');
    expect(document.querySelector('.cv-terminal-typing')).toBeNull();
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

describe('the box on a Codex tab (Spec 2414: R1, R2, R3.4, R3.7, R7.2; SC7, SC11)', () => {
  let terminal: Terminal;
  let rerender: (ui: ReactElement) => void;

  beforeEach(async () => {
    URL.createObjectURL = vi.fn(() => 'blob:test/image');
    URL.revokeObjectURL = vi.fn();
    feed = newFeed(SESSION);
    terminal = new Terminal();
    rerender = mount('codex', terminal.link).rerender;
    await terminal.ready();
  });

  it("a line goes on the terminal's connection as written, and the view stays on its tab", () => {
    send('Run the tests');
    expect(terminal.frames('line')).toEqual([{ id: 1, text: 'Run the tests' }]);
    terminal.answer('line-result', { id: 1, status: 'written' });
    expect(box().value).toBe('');
    expect(notice()).toBeNull();
    expect(switched).toEqual([]);
  });

  it("/model and /status are sent, not refused: Claude Code's menu commands are not Codex's (R3.4)", () => {
    send('/model');
    terminal.answer('line-result', { id: 1, status: 'written' });
    send('/status');
    terminal.answer('line-result', { id: 2, status: 'written' });
    expect(terminal.frames('line').map(frame => frame.text)).toEqual(['/model', '/status']);
    expect(notice()).toBeNull();
  });

  it("Codex's box holds text: the line comes back, the notice names Codex with Clear it; Clear it with the cursor above the last row names Codex too; no button switches the tab", async () => {
    send('Run the tests');
    terminal.answer('line-result', { id: 1, status: 'composer-busy' });
    expect(box().value).toBe('Run the tests');
    expect(noticeText()).toBe("Not sent: Codex's input box holds text. Your text is back in the box.");
    expect(noticeButtons()).toEqual(['Clear it', 'Open terminal', '×']);
    // The refused line asks what Codex's box holds (Issue #2260): text it cannot read whole leaves the notice as it is.
    await terminal.answerDraft('unreadable');
    act(() => {
      fireEvent.click(within(notice()!).getByRole('button', { name: 'Clear it' }));
    });
    expect(terminal.frames('key')).toEqual([{ id: 1, key: 'clear-composer' }]);
    await terminal.settle('key-result', { id: 1, status: 'not-ready', refusal: 'caret-not-at-end' });
    expect(noticeText()).toBe("Not cleared: the cursor in Codex's input box is not at its end.");
    expect(noticeButtons()).toEqual(['Open terminal', '×']);
    act(() => {
      fireEvent.click(within(notice()!).getByRole('button', { name: 'Dismiss' }));
    });
    expect(notice()).toBeNull();
    expect(switched).toEqual([]);
  });

  it('Codex showing something else (a panel a command opened, an approval): not-ready names Codex, with Open terminal', () => {
    send('/model');
    terminal.answer('line-result', { id: 1, status: 'written' });
    send('Use the faster model');
    terminal.answer('line-result', { id: 2, status: 'not-ready' });
    expect(noticeText()).toBe('Not sent: Codex is showing something in the terminal. Your text is back in the box.');
    expect(noticeButtons()).toEqual(['Open terminal', '×']);
    fireEvent.click(within(notice()!).getByRole('button', { name: 'Open terminal' }));
    expect(switched).toEqual(['terminal']);
  });

  it('an image Codex did not take: the line and its image come back, the notice names Codex; a type not on the list is refused in the sentence true for both agents (Issue #2460)', async () => {
    const picker = () => document.querySelector<HTMLInputElement>('input[type="file"]')!;
    await act(async () => {
      fireEvent.change(picker(), { target: { files: [new File(['a'], 'a.png', { type: 'image/png' }), new File(['h'], 'photo.heic', { type: 'image/heic' })] } });
    });
    expect(noticeText()).toBe(`photo.heic: ${NOT_ATTACHABLE.charAt(0).toLowerCase()}${NOT_ATTACHABLE.slice(1)}.`);
    expect(noticeText()).not.toContain('Claude');
    send('What is in this picture?');
    expect(terminal.frames('line')).toEqual([{ id: 1, text: 'What is in this picture?', attachments: ['/p/a.png'] }]);
    terminal.answer('line-result', { id: 1, status: 'image-not-attached' });
    expect(noticeText()).toBe('Not sent: Codex did not take an image. Its input box holds what was written. Your line and its images are back in the box.');
    expect(noticeButtons()).toEqual(['Clear it', 'Open terminal', '×']);
    expect(box().value).toBe('What is in this picture?');
    expect(document.querySelectorAll('.cv-attachment-thumb')).toHaveLength(1);
  });

  it('a PDF and a text file on a Codex tab are attached and go with the line, as on Claude Code (Issue #2460); Tower writes them as "Attached: <path>" (codex-line.test.ts)', async () => {
    const picker = () => document.querySelector<HTMLInputElement>('input[type="file"]')!;
    await act(async () => {
      fireEvent.change(picker(), { target: { files: [new File(['%PDF-1.7'], 'paper.pdf', { type: 'application/pdf' }), new File(['# Notes'], 'notes.md', { type: '' })] } });
    });
    expect(notice()).toBeNull();
    send('Read these');
    expect(terminal.frames('line')).toEqual([{ id: 1, text: 'Read these', attachments: ['/p/paper.pdf', '/p/notes.md'] }]);
    terminal.answer('line-result', { id: 1, status: 'written' });
    expect(box().value).toBe('');
    expect(notice()).toBeNull();
  });

  it('Stop sends Esc while Codex works; its refusal names Codex; the view stays on its tab (R5, SC11)', async () => {
    state('working');
    act(() => {
      fireEvent.click(stopButton());
    });
    expect(terminal.frames('key')).toEqual([{ id: 1, key: 'escape' }]);
    await terminal.settle('key-result', { id: 1, status: 'not-ready', refusal: 'not-working' });
    expect(noticeText()).toBe('Not stopped: Codex is not working.');
    // Esc in the empty box stops as Stop does.
    act(() => {
      fireEvent.keyDown(box(), { key: 'Escape' });
    });
    expect(terminal.frames('key')).toEqual([{ id: 1, key: 'escape' }, { id: 2, key: 'escape' }]);
    await terminal.settle('key-result', { id: 2, status: 'written' });
    expect(switched).toEqual([]);
  });

  it("a draft of 1,200 characters stays in the page on a flip, in Codex's words; one of 900 is put (R7.2)", async () => {
    const flip = (shown: boolean) => rerender(view('codex', terminal.link, shown));
    type('x'.repeat(1_200));
    flip(false);
    expect(terminal.frames('draft').filter(frame => frame.op === 'put')).toEqual([]);
    expect(noticeText()).toBe("Your draft stayed here: Codex's input box would show it only as a placeholder.");
    expect(box().value).toBe('x'.repeat(1_200));

    flip(true);
    await terminal.answerDraft('empty');
    type('y'.repeat(900));
    flip(false);
    expect(terminal.frames('draft').at(-1)).toMatchObject({ op: 'put', text: 'y'.repeat(900) });
    await terminal.answerDraft('put');
    expect(noticeText()).toBe("Your draft is in Codex's input box.");
    expect(box().value).toBe('');
    expect(switched).toEqual([]);
  });

  it('the pasted note is never shown: Codex records the text itself (R2.2)', () => {
    type('one\tcolumn\tper field');
    expect(document.querySelector('.cv-input-note')).toBeNull();
    expect(document.body.textContent).not.toContain('pasted text');
  });

  it("a sent line is matched by its text alone: Codex never records a paste's placeholder (R3.7)", () => {
    const words = () => prompts().map(prompt => prompt.querySelector('.cv-sent-word-text')?.textContent ?? null);
    send('one\tcolumn\tper field');
    terminal.answer('line-result', { id: 1, status: 'written' });
    expect(words()).toEqual([null, 'Sent']);
    // Claude Code's placeholder for a paste would be this line on a Claude Code tab; on Codex's it is someone else's prompt.
    record(user('codex:20', 20, [text('[Pasted text #1 +1 lines]')]));
    expect(words()).toEqual([null, null, 'Sent']);
    record(user('codex:21', 21, [text('one\tcolumn\tper field')]));
    expect(words()).toEqual([null, null, 'Sent']);
    expect(prompts().at(-1)?.textContent).toContain('one');
  });
});

describe('a line stopped before Codex recorded it comes back (Spec 2414: R5.4, SC4)', () => {
  const [TURN_1] = earlyTurnStarts();
  const [INTERRUPT] = earlyEntries();

  /** The served state, with the reporter's turn start. */
  function served(activity: 'working' | 'idle', turnStart: number | null): void {
    act(() => void feed.handle({ type: 'state', activity, since: Date.now(), turnStart, needsInput: null }));
  }

  /** A page on the agent: its own view, over its own terminal connection. */
  async function page(): Promise<{ terminal: Terminal; in: ReturnType<typeof within>; container: HTMLElement }> {
    const terminal = new Terminal();
    const { container } = render(view('codex', terminal.link));
    await terminal.ready();
    return { terminal, in: within(container), container };
  }

  const boxOf = (on: ReturnType<typeof within>) => on.getByRole('textbox', { name: 'Type to the agent' }) as HTMLTextAreaElement;
  const noticeOf = (on: ReturnType<typeof within>) => on.queryByText(/./, { selector: '.cv-input-notice-text' })?.textContent ?? null;
  const sentWords = (on: ReturnType<typeof within>) => on.queryAllByText(/./, { selector: '.cv-sent-word-text' }).map((each: HTMLElement) => each.textContent);

  beforeEach(() => {
    URL.createObjectURL = vi.fn(() => 'blob:test/image');
    URL.revokeObjectURL = vi.fn();
    // The early session's first turn: nothing recorded before it.
    feed = newFeed([]);
  });

  it("the page that sent it gets its text and image back, the notice naming Codex; the other page's box stays empty", async () => {
    const first = await page();
    const second = await page();
    served('idle', null);

    const picker = first.container.querySelector<HTMLInputElement>('input[type="file"]')!;
    await act(async () => {
      fireEvent.change(picker, { target: { files: [new File(['a'], 'a.png', { type: 'image/png' })] } });
    });
    act(() => {
      fireEvent.change(boxOf(first.in), { target: { value: 'Run the tests' } });
    });
    act(() => {
      fireEvent.click(first.in.getByRole('button', { name: 'Send' }));
    });
    expect(first.terminal.frames('line')).toEqual([{ id: 1, text: 'Run the tests', attachments: ['/p/a.png'] }]);
    first.terminal.answer('line-result', { id: 1, status: 'written' });
    expect(sentWords(first.in)).toEqual(['Sent']);

    // The turn starts; the page's Stop goes before Codex records the prompt.
    served('working', TURN_1!);
    act(() => {
      fireEvent.click(first.in.getByRole('button', { name: 'Stop' }));
    });
    await first.terminal.settle('key-result', { id: 1, status: 'written' });
    record(INTERRUPT!);
    // Still working: not yet.
    expect(boxOf(first.in).value).toBe('');
    served('idle', null);

    expect(boxOf(first.in).value).toBe('Run the tests');
    expect(first.container.querySelectorAll('.cv-attachment-thumb')).toHaveLength(1);
    expect(second.container.querySelectorAll('.cv-attachment-thumb')).toHaveLength(0);
    expect(noticeOf(first.in)).toBe('Stopped before Codex took it. Your line and its images are back in the box.');
    expect(sentWords(first.in)).toEqual([]);
    expect(boxOf(second.in).value).toBe('');
    expect(noticeOf(second.in)).toBeNull();
    expect(switched).toEqual([]);

    // It came back once: the record changing again gives nothing more.
    act(() => {
      fireEvent.change(boxOf(first.in), { target: { value: '' } });
    });
    record({ uuid: 'codex:20', timestamp: new Date(TURN_1! + 5_000).toISOString(), type: 'system', subtype: 'compact_boundary' });
    expect(boxOf(first.in).value).toBe('');
  });

  it("a Stop from the terminal gives it back too; its prompt shown later is the record's, and the box's text is the person's", async () => {
    const only = await page();
    served('idle', null);
    act(() => {
      fireEvent.change(boxOf(only.in), { target: { value: 'Run the tests' } });
    });
    act(() => {
      fireEvent.click(only.in.getByRole('button', { name: 'Send' }));
    });
    only.terminal.answer('line-result', { id: 1, status: 'written' });
    served('working', TURN_1!);
    record(INTERRUPT!);
    served('idle', null);
    expect(only.terminal.frames('key')).toEqual([]);
    expect(boxOf(only.in).value).toBe('Run the tests');
    expect(noticeOf(only.in)).toBe('Stopped before Codex took it. Your text is back in the box.');

    record({ ...user('codex:21', 0, [text('Run the tests')]), timestamp: new Date(TURN_1! + 5_000).toISOString() });
    expect(sentWords(only.in)).toEqual([]);
    expect(prompts().at(-1)?.textContent).toContain('Run the tests');
    expect(boxOf(only.in).value).toBe('Run the tests');
  });

  it('a line written while Codex worked (a steer) stays as sent when the turn is stopped', async () => {
    const only = await page();
    served('working', TURN_1!);
    act(() => {
      fireEvent.change(boxOf(only.in), { target: { value: 'Also run the lint' } });
    });
    act(() => {
      fireEvent.click(only.in.getByRole('button', { name: 'Send' }));
    });
    only.terminal.answer('line-result', { id: 1, status: 'written' });
    served('working', TURN_1! + 300);
    record(INTERRUPT!);
    served('idle', null);
    expect(boxOf(only.in).value).toBe('');
    expect(noticeOf(only.in)).toBeNull();
    expect(sentWords(only.in)).toEqual(['Sent']);
  });
});

describe('a Claude Code tab keeps its own rules (SC8)', () => {
  it('the pasted note, and a bare menu command refused', async () => {
    feed = newFeed(SESSION);
    const terminal = new Terminal();
    mount('claude', terminal.link);
    await terminal.ready();
    type('one\tcolumn\tper field');
    expect(document.querySelector('.cv-input-note')?.textContent).toBe('Reaches Claude Code as pasted text');
    send('/model');
    expect(terminal.frames('line')).toEqual([]);
    expect(noticeText()).toBe('This opens a menu in the terminal.');
  });
});

describe("every word of the box names the tab's program (SC7, SC8)", () => {
  // Each function of the box's words that names the program, and its text for Claude Code as it was before
  // Spec 2414. A Codex tab's is the same text naming Codex.
  const words: Array<[string, (program: string) => string | null | undefined, string]> = [
    ['unreadableText', unreadableText, "Claude Code's input box holds text this view cannot show."],
    ['stillThereText', stillThereText, "Claude Code's input box still holds this draft too: it could not be emptied there."],
    ['putText', putText, "Your draft is in Claude Code's input box."],
    ['toHistoryText', toHistoryText, "Claude Code's draft is in your typing history: press Up in an empty box for it."],
    ['differsNotice', program => differsNotice('theirs', program).text, "Claude Code's input box holds other text: “theirs”."],
    ['pastedStays', program => pastedStays(program).text, "Your draft stayed here: Claude Code's input box would show it only as a placeholder."],
    ['takeEffect, kept and not emptied', program => {
      const notice = takeEffect({ status: 'not-cleared', text: 'theirs' }, 'mine', 'mine', program, 'theirs').notice;
      return typeof notice === 'object' ? notice.text : undefined;
    }, "Claude Code's input box still holds its other text: “theirs”. It could not be emptied there."],
    ['takeEffect, refused', program => {
      const notice = takeEffect({ status: 'not-ready' }, 'mine', 'theirs', program).notice;
      return typeof notice === 'object' ? notice.text : undefined;
    }, 'Not done: Claude Code is showing something in the terminal. Try again.'],
    ['putEffect, other text', program => putEffect({ status: 'differs', text: 't' }, 'mine', program).notice?.text, "Your draft stayed here: Claude Code's input box holds other text."],
    ['putEffect, refused', program => putEffect({ status: 'not-ready' }, 'mine', program).notice?.text, 'Your draft stayed here: Claude Code is showing something in the terminal.'],
    ['putEffect, dropped', program => putEffect({ status: 'dropped' }, 'mine', program).notice?.text, "Part of your draft may be in Claude Code's input box too. All of it is still here."],
    ['putEffect, unknown', program => putEffect({ status: 'unknown' }, 'mine', program).notice?.text, "The connection dropped: your draft may be in Claude Code's input box too. It is still here."],
    ['returnedNotice, composer-busy', program => returnedNotice('composer-busy', 'box', 0, program).text, "Not sent: Claude Code's input box holds text. Your text is back in the box."],
    ['returnedNotice, not-ready', program => returnedNotice('not-ready', 'box', 0, program).text, 'Not sent: Claude Code is showing something in the terminal. Your text is back in the box.'],
    ['returnedNotice, dropped', program => returnedNotice('dropped', 'box', 0, program).text, "Not sent whole: the terminal stopped taking input partway, so part of it may be in Claude Code's input box. Your text is back in the box."],
    ['returnedNotice, dropped with images', program => returnedNotice('dropped', 'box', 0, program, 'text-and-images').text, "Not sent whole: part of it may be in Claude Code's input box. Your line and its images are back in the box."],
    ['returnedNotice, image-not-attached', program => returnedNotice('image-not-attached', 'box', 0, program, 'images').text, 'Not sent: Claude Code did not take an image. Its input box holds what was written. Its images are back in the box.'],
    ['keyNotice, not-working', program => keyNotice('escape', { status: 'not-ready', refusal: 'not-working' }, program)?.text, 'Not stopped: Claude Code is not working.'],
    ['keyNotice, box-holds-text', program => keyNotice('escape', { status: 'not-ready', refusal: 'box-holds-text' }, program)?.text, "Not stopped: Claude Code's input box holds text, so the terminal does not show whether it is working."],
    ['keyNotice, box-empty', program => keyNotice('clear-composer', { status: 'not-ready', refusal: 'box-empty' }, program)?.text, "Claude Code's input box is already empty."],
    ['keyNotice, not-the-line', program => keyNotice('enter', { status: 'not-ready', refusal: 'not-the-line' }, program)?.text, "Not pressed: Claude Code's input box does not hold this line."],
    ['keyNotice, no-box', program => keyNotice('escape', { status: 'not-ready', refusal: 'no-box' }, program)?.text, 'Not stopped: Claude Code is showing something in the terminal.'],
    ['keyNotice, caret-not-at-end', program => keyNotice('clear-composer', { status: 'not-ready', refusal: 'caret-not-at-end' }, program)?.text, "Not cleared: the cursor in Claude Code's input box is not at its end."],
    ['notTakenWord', notTakenWord, 'Claude Code has not taken this line yet'],
    ['cannotTellWord', cannotTellWord, 'The view cannot tell whether Claude Code took this line'],
  ];

  it.each(words)('%s: Claude Code\'s text as before; on a Codex tab it names Codex and never Claude Code', (_name, said, claude) => {
    expect(said('Claude Code')).toBe(claude);
    const codex = said('Codex');
    expect(codex).toBe(claude.replaceAll('Claude Code', 'Codex'));
    expect(codex).toContain('Codex');
    expect(codex).not.toContain('Claude');
  });

  it("the program's own rules: the pasted note, the draft that stays, the paste match and the menu commands (R2.2, R3.4, R3.7, R7.2)", () => {
    const tabbed = 'one\tcolumn';
    expect(CLAUDE_WORDS.pastedNote(tabbed)).toBe('Reaches Claude Code as pasted text');
    expect(CLAUDE_WORDS.pastedNote('plain')).toBeNull();
    expect(CODEX_WORDS.pastedNote(tabbed)).toBeNull();
    expect(CODEX_WORDS.pastedNote('x'.repeat(5_000))).toBeNull();

    expect(CODEX_WORDS.staysAsPlaceholder('x'.repeat(1_000))).toBe(false);
    expect(CODEX_WORDS.staysAsPlaceholder('x'.repeat(1_001))).toBe(true);
    expect(CODEX_WORDS.staysAsPlaceholder(tabbed)).toBe(false);
    expect(CLAUDE_WORDS.staysAsPlaceholder('x'.repeat(1_200))).toBe(false);
    expect(CLAUDE_WORDS.staysAsPlaceholder(tabbed)).toBe(true);

    expect(CLAUDE_WORDS.matchesAsPaste(tabbed)).toBe(true);
    expect(CODEX_WORDS.matchesAsPaste(tabbed)).toBe(false);
    expect(CODEX_WORDS.matchesAsPaste('x'.repeat(5_000))).toBe(false);

    expect(CLAUDE_WORDS.menuCommand('/model')).toBe('/model');
    for (const command of ['/model', '/status', '/config', '/resume']) expect(CODEX_WORDS.menuCommand(command)).toBeNull();
  });
});
