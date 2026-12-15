/**
 * Spec 2337 plan phase 4: a line's images in the conversation (R5.1, R5.2, R6), in the whole view: the
 * box attaches and sends on a real line channel, and the record comes through a real feed. The upload
 * route and the terminal's connection are stand-ins. The browser half is plan phase 6.
 */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationBlock, ConversationEntry } from '@cluesmith/codev-types';
import { TerminalLink, type LinkFrame } from '../../src/components/terminalLink.js';
import ConversationView from '../../src/conversation/ConversationView.js';
import { ConversationFeed } from '../../src/conversation/streams.js';
import { image, prompt, queue, resetFixtures, text, user } from './fixtures.js';

let feed: ConversationFeed;

vi.mock('../../src/conversation/streams.js', async original => ({
  ...(await original<typeof import('../../src/conversation/streams.js')>()),
  conversationStreams: () => ({ acquire: () => feed, release: () => {}, show: () => {}, hide: () => {} }),
}));

vi.mock('../../src/lib/api.js', async original => ({
  ...(await original<typeof import('../../src/lib/api.js')>()),
  uploadPasteImage: async (file: File) => ({ path: `/p/${file.name}` }),
}));

let link: TerminalLink;
let sent: LinkFrame[];
/** The object URLs not revoked, each with the name of its file. */
const urls = new Map<string, string>();
let made = 0;

function newFeed(sessionId: string, entries: ConversationEntry[] = []): ConversationFeed {
  const created = new ConversationFeed('t1', { now: () => Date.now(), fetchEarlier: () => Promise.reject(new Error('not used')) });
  created.handle({ type: 'hello', protocol: 1, supported: true, verified: true });
  session(created, sessionId, entries);
  return created;
}

function session(of: ConversationFeed, sessionId: string, entries: ConversationEntry[] = []): void {
  of.handle({ type: 'session', sessionId, recordFound: true });
  of.handle({ type: 'entries', sessionId, entries, cursor: 'c', initial: true, hasEarlier: false });
}

/** The record gains these entries. */
function record(...entries: ConversationEntry[]): void {
  act(() => void feed.handle({ type: 'entries', sessionId: 's1', entries, cursor: 'c', initial: false, hasEarlier: false }));
}

function working(activity: 'working' | 'idle'): void {
  act(() => void feed.handle({ type: 'state', activity, since: null, needsInput: null }));
}

function answer(type: string, payload: Record<string, unknown> = {}): void {
  act(() => link.receive({ type, payload }));
}

function mount() {
  const view = render(
    <ConversationView
      terminalId="t1"
      tabId="tab"
      pane="left"
      shown
      terminalShown={false}
      onSwitch={() => {}}
      onHandedBack={() => {}}
      link={link}
    />,
  );
  answer('input-ready', { images: true });
  answer('pong');
  return view;
}

const box = () => screen.getByRole('textbox', { name: 'Type to the agent' }) as HTMLTextAreaElement;
const prompts = () => [...document.querySelectorAll<HTMLElement>('.cv-list > article[data-kind="prompt"]')];

/** What a prompt draws: its thumbnails (name, file), its notes, its text and its small word. */
function shape(row: HTMLElement) {
  return {
    images: [...row.querySelectorAll('img')].map(img => [img.getAttribute('alt'), urls.get(img.getAttribute('src') ?? '')]),
    notes: [...row.querySelectorAll('.cv-terminal-note > span')].map(note => note.textContent),
    text: [...row.querySelectorAll('.cv-prompt-text')].map(part => part.textContent),
    word: row.querySelector('.cv-sent-word-text')?.textContent ?? null,
  };
}

const attached = () => [...document.querySelectorAll('.cv-attachment-thumb')].map(img => urls.get(img.getAttribute('src') ?? ''));

/** Attach these images, type the text, and press Send. */
async function send(line: string, ...names: string[]): Promise<void> {
  await act(async () => {
    fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: names.map(name => new File([name], name, { type: 'image/png' })) } });
  });
  act(() => {
    if (line !== '') fireEvent.change(box(), { target: { value: line } });
  });
  act(() => {
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  });
}

/** A prompt as Claude Code records one with images: its text, then the images. */
function withImages(value: string, images: number): ConversationEntry {
  const blocks: ConversationBlock[] = [text(value), ...Array.from({ length: images }, () => image)];
  return user(blocks, { origin: { kind: 'human' } });
}

const TWO = [['Image 1 of 2', 'a.png'], ['Image 2 of 2', 'b.png']];

beforeEach(() => {
  resetFixtures();
  urls.clear();
  made = 0;
  URL.createObjectURL = vi.fn((file: Blob) => {
    made += 1;
    urls.set(`blob:test/${made}`, (file as File).name);
    return `blob:test/${made}`;
  });
  URL.revokeObjectURL = vi.fn((url: string) => void urls.delete(url));
  link = new TerminalLink();
  sent = [];
  link.lend({ send: frame => (sent.push(frame), true), reconnect: () => {} }, 'open');
  feed = newFeed('s1', [prompt('earlier')]);
});

afterEach(() => cleanup());

describe('a line with images, from sent to recorded (R5.1, R5.2, R6.3)', () => {
  it('its thumbnails stand above its text from Sending to Sent, and stay when the recorded prompt replaces it', async () => {
    mount();
    await send('look at these', 'a.png', 'b.png');
    expect(sent.filter(frame => frame.type === 'line').map(frame => frame.payload)).toEqual([
      { id: 1, text: 'look at these', attachments: ['/p/a.png', '/p/b.png'] },
    ]);
    expect(shape(prompts()[1])).toEqual({ images: TWO, notes: [], text: ['look at these'], word: 'Sending…' });
    const row = prompts()[1];
    expect(row.querySelector('img')!.compareDocumentPosition(row.querySelector('.cv-prompt-text')!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);

    answer('line-result', { id: 1, status: 'written' });
    expect(shape(prompts()[1])).toEqual({ images: TWO, notes: [], text: ['look at these'], word: 'Sent' });

    record(withImages('[Image #5] [Image #6] look at these', 2));
    expect(prompts()).toHaveLength(2);
    expect(prompts()[1].dataset.itemId).toMatch(/^entry:/u);
    expect(shape(prompts()[1])).toEqual({ images: TWO, notes: [], text: ['look at these'], word: 'Sent' });
  });

  it('a line of images alone is drawn, and taken by its prompt', async () => {
    mount();
    await send('', 'a.png', 'b.png');
    expect(shape(prompts()[1])).toEqual({ images: TWO, notes: [], text: [], word: 'Sending…' });
    answer('line-result', { id: 1, status: 'written' });
    record(withImages('[Image #5] [Image #6]', 2));
    expect(prompts()).toHaveLength(2);
    expect(shape(prompts()[1])).toEqual({ images: TWO, notes: [], text: [], word: 'Sent' });
  });

  it('queued, it is drawn once, with its thumbnails and "Queued", not as the record\'s placeholders', async () => {
    mount();
    await send('and this', 'a.png', 'b.png');
    answer('line-result', { id: 1, status: 'written' });
    record(queue('enqueue', '[Image #9] [Image #10] and this'));
    expect(shape(prompts()[1])).toEqual({ images: TWO, notes: [], text: ['and this'], word: 'Queued' });
    expect(document.querySelector('.cv-list')!.textContent).not.toContain('[Image #');
    record(queue('dequeue'), withImages('[Image #9] [Image #10] and this', 2));
    expect(prompts()).toHaveLength(2);
    expect(shape(prompts()[1])).toEqual({ images: TWO, notes: [], text: ['and this'], word: 'Sent' });
  });

  it('a prompt that is not its line takes neither its place nor its images', async () => {
    mount();
    await send('look', 'a.png', 'b.png');
    answer('line-result', { id: 1, status: 'written' });
    record(withImages('[Image #5] look', 1));
    expect(prompts().slice(1).map(shape)).toEqual([
      { images: [], notes: ['Image 1: shown only in the terminal.'], text: ['look'], word: null },
      { images: TWO, notes: [], text: ['look'], word: 'Sent' },
    ]);
  });
});

describe('a prompt whose images the page does not hold (R6.4)', () => {
  it('after a reload, the page\'s own: a numbered note for each, above its text, no placeholder', async () => {
    const recorded = withImages('[Image #5] [Image #6] look at these', 2);
    const first = mount();
    await send('look at these', 'a.png', 'b.png');
    answer('line-result', { id: 1, status: 'written' });
    record(recorded);
    expect(shape(prompts()[1]).images).toEqual(TWO);
    first.unmount();
    feed = newFeed('s1', [recorded]);
    mount();
    const [row] = prompts();
    expect(shape(row)).toEqual({
      images: [],
      notes: ['Image 1: shown only in the terminal.', 'Image 2: shown only in the terminal.'],
      text: ['look at these'],
      word: null,
    });
    expect(row.querySelector('.cv-terminal-note')!.compareDocumentPosition(row.querySelector('.cv-prompt-text')!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });
});

describe('the images\' object URLs, the view\'s from the send on', () => {
  it('a refused line\'s go when it comes back; the box draws its own', async () => {
    mount();
    await send('look', 'a.png', 'b.png');
    answer('line-result', { id: 1, status: 'busy' });
    expect(prompts()).toHaveLength(1);
    expect(attached()).toEqual(['a.png', 'b.png']);
    expect([...urls.values()]).toEqual(['a.png', 'b.png']);
  });

  it('a line stopped after its prompt was recorded is handed back, and its prompt still draws its images', async () => {
    mount();
    working('working');
    await send('stop me', 'a.png', 'b.png');
    answer('line-result', { id: 1, status: 'written' });
    record(withImages('[Image #5] [Image #6] stop me', 2));
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    });
    answer('key-result', { id: 1, status: 'written' });
    answer('key-result', { id: 1, status: 'written', composerBusy: true, handedBack: true });
    expect(box().value).toBe('stop me');
    expect(attached()).toEqual(['a.png', 'b.png']);
    expect(shape(prompts()[1]).images).toEqual(TWO);
  });

  it('a line whose fate is not known comes back, and its prompt, recorded after all, draws its images', async () => {
    mount();
    await send('lost?', 'a.png', 'b.png');
    act(() => link.report('waiting'));
    expect(attached()).toEqual(['a.png', 'b.png']);
    record(withImages('[Image #5] [Image #6] lost?', 2));
    expect(shape(prompts()[1])).toEqual({ images: TWO, notes: [], text: ['lost?'], word: 'Sent' });
  });

  it('a new session releases those of the prompts and lines it leaves behind', async () => {
    mount();
    await send('one', 'a.png');
    answer('line-result', { id: 1, status: 'written' });
    record(withImages('[Image #1] one', 1));
    await send('two', 'b.png');
    answer('line-result', { id: 2, status: 'written' });
    expect([...urls.values()]).toEqual(['a.png', 'b.png']);
    act(() => session(feed, 's2'));
    expect(prompts()).toHaveLength(0);
    expect(urls.size).toBe(0);
  });

  it('unmounting releases every one: the box\'s, a sent line\'s, a recorded prompt\'s', async () => {
    const view = mount();
    await send('one', 'a.png');
    answer('line-result', { id: 1, status: 'written' });
    record(withImages('[Image #1] one', 1));
    await send('two', 'b.png');
    await act(async () => {
      fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [new File(['c'], 'c.png', { type: 'image/png' })] } });
    });
    expect([...urls.values()]).toEqual(['a.png', 'b.png', 'c.png']);
    view.unmount();
    expect(urls.size).toBe(0);
  });
});
