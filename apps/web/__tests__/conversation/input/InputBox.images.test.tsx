/**
 * Spec 2337 plan phase 3: the box attaches, uploads and sends images (R3, R5.3–R5.6, R5.8), on a real
 * line channel over a fake terminal connection, with the upload route mocked. The browser half (a real
 * clipboard, a real picker, phone width) is plan phase 6.
 */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useSyncExternalStore } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NOT_ATTACHABLE } from '@cluesmith/codev-types';
import { TerminalLink, type LinkFrame } from '../../../src/components/terminalLink.js';
import { InputBox } from '../../../src/conversation/input/InputBox.js';
import { TypingHistory, type InputStorage } from '../../../src/conversation/input/history.js';
import { LineChannel } from '../../../src/conversation/input/lineChannel.js';
import { PasteImageUploadError } from '../../../src/lib/paste-image.js';

/** Each upload the box asked for, to answer as the test chooses. */
interface Upload {
  blob: Blob;
  signal: AbortSignal | undefined;
  /** The base of the route it went to (Issue #2401); undefined for the page's own. */
  base?: string;
  /** The file's own name, sent with it (Issue #2460). */
  name?: string;
  resolve(answer: { path: string }): void;
  reject(err: unknown): void;
}

const uploads: Upload[] = [];

vi.mock('../../../src/lib/api.js', () => ({
  uploadPasteImage: (blob: Blob, signal?: AbortSignal, base?: string, name?: string) =>
    new Promise((resolve, reject) => {
      uploads.push({ blob, signal, base, name, resolve, reject });
    }),
}));

/** A terminal's connection as the channel's link sees it: what was sent on it. */
class FakeConnection {
  readonly link = new TerminalLink();
  readonly sent: LinkFrame[] = [];

  constructor() {
    this.link.lend({
      send: frame => {
        this.sent.push(frame);
        return true;
      },
      reconnect: () => {},
    }, 'open');
  }

  answer(type: string, payload: Record<string, unknown> = {}): void {
    act(() => this.link.receive({ type, payload }));
  }

  /** The connection drops and opens again: a new hello, which a new `input-ready` answers. */
  reconnect(): void {
    act(() => {
      this.link.report('waiting');
      this.link.report('open');
    });
  }

  /** Tower answers the hello, its `input-ready` saying `payload`. */
  ready(payload: Record<string, unknown>): void {
    this.answer('input-ready', payload);
    this.answer('pong');
  }

  lines(): Array<Record<string, unknown>> {
    return this.sent.filter(frame => frame.type === 'line').map(frame => frame.payload);
  }

  drafts(): Array<Record<string, unknown>> {
    return this.sent.filter(frame => frame.type === 'draft').map(frame => frame.payload);
  }
}

/** Storage in memory, to read back exactly what the box kept on the device. */
function memoryStorage(): InputStorage & { values(): string[] } {
  const map = new Map<string, string>();
  return {
    getItem: key => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: key => void map.delete(key),
    key: index => [...map.keys()][index] ?? null,
    get length() {
      return map.size;
    },
    values: () => [...map.values()],
  };
}

interface HarnessProps {
  channel: LineChannel;
  history: TypingHistory;
  shown?: boolean;
  terminalShown?: boolean;
  working?: boolean;
  uploadBase?: string;
}

function Harness({ channel, history, shown = true, terminalShown = false, working = false, uploadBase }: HarnessProps) {
  const lines = useSyncExternalStore(channel.subscribe, channel.snapshot);
  return (
    <InputBox
      channel={channel}
      lines={lines}
      working={working}
      shown={shown}
      terminalShown={terminalShown}
      onSent={() => {}}
      seen={new Set()}
      openTerminal={() => {}}
      history={history}
      {...(uploadBase === undefined ? {} : { uploadBase })}
    />
  );
}

let connection: FakeConnection;
let channel: LineChannel;
let storage: ReturnType<typeof memoryStorage>;
let history: TypingHistory;
let urls: number;
const revoked: string[] = [];

const png = (name: string, bytes = 'png') => new File([bytes], name, { type: 'image/png' });

function mount(props: Partial<HarnessProps> = {}) {
  return render(<Harness channel={channel} history={history} {...props} />);
}

const box = () => screen.getByRole('textbox', { name: 'Type to the agent' }) as HTMLTextAreaElement;
const sendButton = () => screen.getByRole('button', { name: 'Send' });
const attachButton = () => screen.getByRole('button', { name: 'Attach a file' });
const picker = () => document.querySelector('input[type="file"]') as HTMLInputElement;
const thumbnails = () => screen.queryAllByRole('img').map(img => [img.getAttribute('alt'), img.getAttribute('title')]);
const notice = () => document.querySelector('.cv-input-notice-text')?.textContent ?? null;

/** Images picked with the attach button. */
function pick(...files: File[]): void {
  act(() => {
    fireEvent.change(picker(), { target: { files } });
  });
}

/** The upload `index` answered with `path` (or refused). */
async function uploaded(index: number, path: string): Promise<void> {
  await act(async () => uploads[index]!.resolve({ path }));
}

function type(text: string): void {
  act(() => {
    fireEvent.change(box(), { target: { value: text } });
  });
}

function send(): void {
  act(() => {
    fireEvent.click(sendButton());
  });
}

beforeEach(() => {
  uploads.length = 0;
  revoked.length = 0;
  urls = 0;
  URL.createObjectURL = vi.fn(() => `blob:test/${++urls}`);
  URL.revokeObjectURL = vi.fn((url: string) => void revoked.push(url));
  connection = new FakeConnection();
  channel = new LineChannel(connection.link);
  storage = memoryStorage();
  history = new TypingHistory('codev:input:test|ws|tab', storage, () => Date.now());
});

afterEach(() => {
  cleanup();
  channel.dispose();
});

describe('attaching and uploading (R3.2, R3.4–R3.6, R3.9)', () => {
  it("uploads to the page's own route, or, given a workspace's base, to that workspace's Tower (Issue #2401)", () => {
    mount();
    connection.ready({ images: true });
    pick(png('a.png'));
    expect(uploads.map(u => u.base)).toEqual([undefined]);
    cleanup();
    mount({ uploadBase: '/t/other/workspace/abc/' });
    connection.ready({ images: true });
    pick(png('b.png'));
    expect(uploads.map(u => u.base)).toEqual([undefined, '/t/other/workspace/abc/']);
  });

  it('picked images upload at once; Send waits, saying why, until every one is uploaded; then one line names their paths', async () => {
    mount();
    connection.ready({ images: true });
    pick(png('a.png', 'a'), png('b.png', 'b'));
    expect(uploads.map(u => (u.blob as File).name)).toEqual(['a.png', 'b.png']);
    expect(thumbnails()).toEqual([['Image 1 of 2', 'a.png'], ['Image 2 of 2', 'b.png']]);
    expect(screen.getAllByText('Uploading')).toHaveLength(2);
    expect(sendButton()).toBeDisabled();
    expect(sendButton()).toHaveAccessibleDescription('An image is still uploading');
    await uploaded(0, '/state/paste-images/a.png');
    expect(sendButton()).toBeDisabled();
    await uploaded(1, '/state/paste-images/b.png');
    expect(sendButton()).toBeEnabled();
    // Its title alone: nothing keeps it from going.
    expect(sendButton()).toHaveAccessibleDescription('Send');
    type('what are these?');
    send();
    expect(connection.lines()).toEqual([{ id: 1, text: 'what are these?', attachments: ['/state/paste-images/a.png', '/state/paste-images/b.png'] }]);
    // The box empties, text and images; the images' object URLs are the sent line's now.
    expect(box().value).toBe('');
    expect(thumbnails()).toEqual([]);
    expect(revoked).toEqual([]);
  });

  it('names nameless PDF files and distinguishes their remove buttons', () => {
    mount();
    connection.ready({ images: true });
    const pdf = () => new File(['%PDF-1.7'], '', { type: 'application/pdf' });
    pick(pdf(), pdf());
    expect(uploads.map(u => u.name)).toEqual(['file', 'file']);
    expect(screen.getByRole('button', { name: 'Remove file (1 of 2)' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove file (2 of 2)' })).toBeInTheDocument();
  });

  it('a PDF and a text file (Issue #2460): each its name and size in the strip, never drawn, uploaded with its name, and sent with the image', async () => {
    mount();
    connection.ready({ images: true });
    const paper = new File(['%PDF-1.7 invented'], 'paper.pdf', { type: 'application/pdf' });
    const notes = new File(['# Notes\n'], 'notes.md', { type: '' });
    pick(png('a.png'), paper, notes);
    // A document with its name, for Tower's check; the image by its bytes alone, as before.
    expect(uploads.map(u => u.name)).toEqual([undefined, 'paper.pdf', 'notes.md']);
    // Only the image is drawn.
    expect(thumbnails()).toEqual([['Image 1 of 1', 'a.png']]);
    const strip = screen.getByRole('list', { name: 'Attached files' });
    expect(strip.querySelectorAll('.cv-attachment-file-name')).toHaveLength(2);
    expect(strip).toHaveTextContent('paper.pdf17 B');
    expect(strip).toHaveTextContent('notes.md8 B');
    expect(sendButton()).toHaveAccessibleDescription('A file is still uploading');
    expect(screen.getByRole('button', { name: 'Remove paper.pdf' })).toBeInTheDocument();
    await uploaded(0, '/state/paste-images/paste-0f8fad5b-d9cb-469f-a165-70867728950e.png');
    await uploaded(1, '/state/paste-images/paste-1f8fad5b-d9cb-469f-a165-70867728950e-paper.pdf');
    await uploaded(2, '/state/paste-images/paste-2f8fad5b-d9cb-469f-a165-70867728950e-notes.md');
    type('read these');
    send();
    expect(connection.lines()).toEqual([{
      id: 1,
      text: 'read these',
      attachments: [
        '/state/paste-images/paste-0f8fad5b-d9cb-469f-a165-70867728950e.png',
        '/state/paste-images/paste-1f8fad5b-d9cb-469f-a165-70867728950e-paper.pdf',
        '/state/paste-images/paste-2f8fad5b-d9cb-469f-a165-70867728950e-notes.md',
      ],
    }]);
  });

  it('a line of images alone: Enter sends it, with the text \'\'', async () => {
    mount();
    connection.ready({ images: true });
    pick(png('a.png'));
    await uploaded(0, '/p/a.png');
    act(() => {
      fireEvent.keyDown(box(), { key: 'Enter' });
    });
    expect(connection.lines()).toEqual([{ id: 1, text: '', attachments: ['/p/a.png'] }]);
  });

  it('a HEIC and an 11 MiB PNG are refused in place, the others attached', () => {
    mount();
    connection.ready({ images: true });
    const big = new File(['x'], 'big.png', { type: 'image/png' });
    Object.defineProperty(big, 'size', { value: 11 * 1024 * 1024 });
    pick(new File(['x'], 'photo.heic', { type: 'image/heic' }), big, png('ok.png'));
    expect(thumbnails()).toEqual([['Image 1 of 1', 'ok.png']]);
    expect(uploads).toHaveLength(1);
    expect(notice()).toBe('photo.heic: only images (PNG, JPEG, GIF, WebP), PDFs and text files (TXT, Markdown, CSV, JSON, log) can be attached; not Word, Excel or other office files. big.png: Image too large: 11.0 MB, and the limit is 10 MB.');
  });

  it('a fifth image is not attached, and named', () => {
    mount();
    connection.ready({ images: true });
    pick(...Array.from({ length: 5 }, (_, i) => png(`photo-${i + 1}.jpg`)));
    expect(thumbnails()).toHaveLength(4);
    expect(notice()).toBe('photo-5.jpg not attached: at most 4 images in one line.');
  });

  it('removing an image while it uploads abandons its request and revokes its object URL; its late answer changes nothing', async () => {
    mount();
    connection.ready({ images: true });
    pick(png('a.png'), png('b.png'));
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Remove image 1 of 2' }));
    });
    expect(uploads[0]!.signal?.aborted).toBe(true);
    expect(uploads[1]!.signal?.aborted).toBe(false);
    expect(revoked).toEqual(['blob:test/1']);
    expect(thumbnails()).toEqual([['Image 1 of 1', 'b.png']]);
    await uploaded(0, '/p/a.png');
    expect(thumbnails()).toEqual([['Image 1 of 1', 'b.png']]);
  });

  it('a refused upload: Not uploaded, Tower\'s reason, Try again; Send waits; Try again uploads the page\'s copy again', async () => {
    mount();
    connection.ready({ images: true });
    const file = png('a.png');
    pick(file);
    await act(async () => uploads[0]!.reject(new PasteImageUploadError(415, NOT_ATTACHABLE)));
    expect(screen.getByText(`Not uploaded: ${NOT_ATTACHABLE}`)).toBeInTheDocument();
    expect(sendButton()).toHaveAccessibleDescription('An image was not uploaded: try again or remove it');
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Try again: image 1 of 1' }));
    });
    expect(uploads).toHaveLength(2);
    expect(uploads[1]!.blob).toBe(file);
    expect(screen.getByText('Uploading')).toBeInTheDocument();
    await uploaded(1, '/p/a.png');
    expect(sendButton()).toBeEnabled();
  });

  it('a network failure says it did not reach Tower', async () => {
    mount();
    connection.ready({ images: true });
    pick(png('a.png'));
    await act(async () => uploads[0]!.reject(new TypeError('Failed to fetch')));
    expect(screen.getByText('Not uploaded: it did not reach Tower')).toBeInTheDocument();
  });

  it('unmounting abandons the uploads and revokes its images\' object URLs; a sent line\'s are the view\'s', async () => {
    const view = mount();
    connection.ready({ images: true });
    pick(png('a.png'));
    await uploaded(0, '/p/a.png');
    send();
    pick(png('b.png'));
    view.unmount();
    expect(uploads[1]!.signal?.aborted).toBe(true);
    expect(revoked).toEqual(['blob:test/2']);
  });
});

describe('paste and drop (R3.1, R3.3)', () => {
  it('a paste holding an image attaches it, and its plain text goes in at the caret', () => {
    mount();
    connection.ready({ images: true });
    type('ab');
    box().setSelectionRange(1, 1);
    const shot = png('image.png');
    let notPrevented = true;
    act(() => {
      notPrevented = fireEvent.paste(box(), {
        clipboardData: { items: [{ kind: 'file', type: 'image/png', getAsFile: () => shot }], getData: () => 'XY' },
      });
    });
    expect(notPrevented).toBe(false);
    expect(box().value).toBe('aXYb');
    expect(uploads.map(u => u.blob)).toEqual([shot]);
  });

  it('a paste holding no image is the browser\'s own', () => {
    mount();
    connection.ready({ images: true });
    let notPrevented = false;
    act(() => {
      notPrevented = fireEvent.paste(box(), { clipboardData: { items: [{ kind: 'string', type: 'text/plain', getAsFile: () => null }], getData: () => 'text' } });
    });
    expect(notPrevented).toBe(true);
    expect(uploads).toEqual([]);
  });

  it('files dropped on the box are attached, a text file as well as an image (Issue #2460); a drop of no file is the browser\'s', () => {
    mount();
    connection.ready({ images: true });
    const container = document.querySelector('.cv-input')!;
    const image = png('drop.png');
    const notes = new File(['t'], 'a.txt', { type: 'text/plain' });
    let notPrevented = true;
    act(() => {
      notPrevented = fireEvent.drop(container, { dataTransfer: { files: [image], types: ['Files'] } });
    });
    expect(notPrevented).toBe(false);
    expect(uploads.map(u => u.blob)).toEqual([image]);
    act(() => {
      notPrevented = fireEvent.drop(container, { dataTransfer: { files: [notes], types: ['Files'] } });
    });
    expect(notPrevented).toBe(false);
    expect(uploads.map(u => u.blob)).toEqual([image, notes]);
    act(() => {
      notPrevented = fireEvent.drop(container, { dataTransfer: { files: [], types: ['text/plain'] } });
    });
    expect(notPrevented).toBe(true);
    expect(uploads).toHaveLength(2);
  });
});

describe('where images cannot go (R3.8)', () => {
  it('before any answer the button is disabled, connecting; a pasted image is not attached and the notice says so', () => {
    mount();
    expect(attachButton()).toBeDisabled();
    expect(attachButton()).toHaveAccessibleDescription('Connecting');
    act(() => {
      fireEvent.paste(box(), { clipboardData: { items: [{ kind: 'file', type: 'image/png', getAsFile: () => png('p.png') }], getData: () => '' } });
    });
    expect(uploads).toEqual([]);
    expect(notice()).toBe('Not attached: connecting. Try again in a moment.');
  });

  it('an older Tower\'s answer: disabled, update Tower; an agent that cannot take images: said so; images: true enables it', () => {
    mount();
    connection.ready({});
    expect(attachButton()).toHaveAccessibleDescription('This Tower cannot take images yet: update Tower');
    connection.reconnect();
    // A new connection that has not answered: the last answer stands.
    expect(attachButton()).toHaveAccessibleDescription('This Tower cannot take images yet: update Tower');
    connection.ready({ drafts: true });
    expect(attachButton()).toHaveAccessibleDescription('This agent cannot take images');
    connection.reconnect();
    connection.ready({ images: true });
    expect(attachButton()).toBeEnabled();
    expect(attachButton()).toHaveAccessibleDescription('Attach a file');
  });
});

describe('a command, and the limit (R3.5, R3.7, R5.3)', () => {
  it('a command with images is refused in place, its text and images kept, nothing sent', async () => {
    mount();
    connection.ready({ images: true });
    pick(png('a.png'));
    await uploaded(0, '/p/a.png');
    type('/compact keep the images');
    send();
    expect(connection.lines()).toEqual([]);
    expect(notice()).toBe('A command cannot carry images: nothing was sent.');
    expect(box().value).toBe('/compact keep the images');
    expect(thumbnails()).toHaveLength(1);
  });

  it('a line of two coming back to a box holding three makes five, in order; the limit said, Send waiting until one is removed', async () => {
    mount();
    connection.ready({ images: true });
    pick(png('line-1.png'), png('line-2.png'));
    await uploaded(0, '/p/l1.png');
    await uploaded(1, '/p/l2.png');
    send();
    pick(png('box-1.png'), png('box-2.png'), png('box-3.png'));
    for (const index of [2, 3, 4]) await uploaded(index, `/p/b${index}.png`);
    connection.answer('line-result', { id: 1, status: 'busy' });
    expect(thumbnails().map(([, name]) => name)).toEqual(['box-1.png', 'box-2.png', 'box-3.png', 'line-1.png', 'line-2.png']);
    expect(screen.getByText('5 images attached: at most 4 go in one line. Remove 1 to send.')).toBeInTheDocument();
    expect(sendButton()).toBeDisabled();
    expect(sendButton()).toHaveAccessibleDescription('At most 4 images go in one line: remove some');
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Remove image 1 of 5' }));
    });
    expect(sendButton()).toBeEnabled();
    send();
    expect(connection.lines().at(-1)).toEqual({ id: 2, text: '', attachments: ['/p/b3.png', '/p/b4.png', '/p/l1.png', '/p/l2.png'] });
  });
});

describe('coming back with its images (R5.3–R5.6)', () => {
  async function sendWith(text: string, ...names: string[]): Promise<void> {
    const first = uploads.length;
    pick(...names.map(name => png(name, name)));
    for (const [offset, name] of names.entries()) await uploaded(first + offset, `/p/${name}`);
    if (text !== '') type(text);
    send();
  }

  it('image-missing: the missing image Not uploaded with Try again, which uploads it again; Send then sends both', async () => {
    mount();
    connection.ready({ images: true });
    await sendWith('look', 'a.png', 'b.png');
    connection.answer('line-result', { id: 1, status: 'image-missing', missing: [1] });
    expect(box().value).toBe('look');
    expect(thumbnails().map(([, name]) => name)).toEqual(['a.png', 'b.png']);
    expect(screen.getByText('Not uploaded: it was no longer on Tower')).toBeInTheDocument();
    expect(notice()).toBe('Not sent: an image was no longer on Tower. Try again on it, then Send. Your line and its images are back in the box.');
    expect(sendButton()).toBeDisabled();
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Try again: image 2 of 2' }));
    });
    expect((uploads.at(-1)!.blob as File).name).toBe('b.png');
    await uploaded(uploads.length - 1, '/p/b-again.png');
    send();
    expect(connection.lines().at(-1)).toEqual({ id: 2, text: 'look', attachments: ['/p/a.png', '/p/b-again.png'] });
  });

  it('image-not-attached and composer-busy bring the line back with its images, each with an object URL of its own', async () => {
    mount();
    connection.ready({ images: true });
    for (const [id, status] of [[1, 'image-not-attached'], [2, 'composer-busy']] as const) {
      await sendWith('', `${status}.png`);
      const madeForLine = `blob:test/${urls}`;
      connection.answer('line-result', { id, status });
      expect(thumbnails().map(([, name]) => name)).toEqual([`${status}.png`]);
      expect(screen.getByRole('img').getAttribute('src')).not.toBe(madeForLine);
      expect(sendButton()).toBeEnabled();
      act(() => {
        fireEvent.click(screen.getByRole('button', { name: 'Remove image 1 of 1' }));
      });
    }
  });

  it('with text in the box, the line\'s text goes to the history and its images to the box', async () => {
    mount();
    connection.ready({ images: true });
    await sendWith('first line', 'a.png');
    type('typed meanwhile');
    connection.answer('line-result', { id: 1, status: 'busy' });
    expect(box().value).toBe('typed meanwhile');
    expect(thumbnails().map(([, name]) => name)).toEqual(['a.png']);
    expect(history.entries().at(-1)).toBe('first line');
    expect(notice()).toMatch(/Its images are back in the box: press ↑ to get its text back\.$/u);
  });

  it('a Stop\'s hand-back brings the line back with its images, from the page\'s copy', async () => {
    mount({ working: true });
    connection.ready({ images: true });
    await sendWith('stop me', 'a.png');
    connection.answer('line-result', { id: 1, status: 'written' });
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    });
    await act(async () => connection.link.receive({ type: 'key-result', payload: { id: 1, status: 'written' } }));
    connection.answer('key-result', { id: 1, status: 'written', composerBusy: true, handedBack: true });
    expect(box().value).toBe('stop me');
    expect(thumbnails()).toEqual([['Image 1 of 1', 'a.png']]);
    // Ready with its path, from the page's copy: Send sends it again on the person's press alone.
    expect(sendButton()).toBeEnabled();
    expect(notice()).toBe("Claude Code's input box holds your stopped line.");
  });
});

describe('Stop cancels this page\'s line while it attaches its images (R4.8, R5.1; SC14)', () => {
  const stopButton = () => screen.getByRole('button', { name: 'Stop' });
  const keys = () => connection.sent.filter(frame => frame.type === 'key').map(frame => [frame.payload.id, frame.payload.key]);

  function pressStop(): void {
    act(() => {
      fireEvent.click(stopButton());
    });
  }

  /** Tower answers the line, then the key, each settled before the next. */
  async function answered(lineStatus: string, keyPayload: Record<string, unknown>): Promise<void> {
    connection.answer('line-result', { id: 1, status: lineStatus });
    await act(async () => connection.link.receive({ type: 'key-result', payload: { id: 1, ...keyPayload } }));
  }

  async function sendImage(text: string): Promise<void> {
    pick(png('a.png'), png('b.png'));
    await uploaded(0, '/p/a.png');
    await uploaded(1, '/p/b.png');
    if (text !== '') type(text);
    send();
  }

  for (const working of [false, true]) {
    it(`with the agent ${working ? 'working' : 'idle'}: pressed once, Stopping until the answer, and the line back with both images, said`, async () => {
      mount({ working });
      connection.ready({ images: true });
      expect(stopButton().hasAttribute('disabled')).toBe(!working);
      await sendImage('not that one');
      expect(stopButton()).toBeEnabled();
      pressStop();
      pressStop();
      expect(keys()).toEqual([[1, 'escape']]);
      expect(stopButton()).toHaveAttribute('aria-busy', 'true');
      connection.answer('line-result', { id: 1, status: 'cancelled' });
      // The line is back; Stop is stopping until the key itself is answered.
      expect(stopButton()).toHaveAttribute('aria-busy', 'true');
      await act(async () => connection.link.receive({ type: 'key-result', payload: { id: 1, status: 'written', cancelled: true } }));
      expect(stopButton()).toHaveAttribute('aria-busy', 'false');
      expect(stopButton().hasAttribute('disabled')).toBe(!working);
      expect(box().value).toBe('not that one');
      expect(thumbnails().map(([, name]) => name)).toEqual(['a.png', 'b.png']);
      expect(notice()).toBe('Not sent: you stopped it. Your line and its images are back in the box.');
      // Nothing is sent again by itself; the person's Send sends it, from the paths already uploaded.
      expect(connection.lines()).toHaveLength(1);
      send();
      expect(connection.lines().at(-1)).toEqual({ id: 2, text: 'not that one', attachments: ['/p/a.png', '/p/b.png'] });
    });
  }

  it('Esc in the empty box is that Stop, the agent idle', async () => {
    mount();
    connection.ready({ images: true });
    act(() => void fireEvent.keyDown(box(), { key: 'Escape' }));
    expect(keys()).toEqual([]);
    await sendImage('');
    act(() => void fireEvent.keyDown(box(), { key: 'Escape' }));
    expect(keys()).toEqual([[1, 'escape']]);
  });

  it('a line without images, and one only waiting behind it, do not enable Stop; nor does the line once written', async () => {
    mount();
    connection.ready({ images: true });
    type('plain');
    send();
    expect(stopButton()).toBeDisabled();
    await sendImage('behind it');
    expect(stopButton()).toBeDisabled();
    connection.answer('line-result', { id: 1, status: 'written' });
    expect(stopButton()).toBeEnabled();
    connection.answer('line-result', { id: 2, status: 'written' });
    expect(stopButton()).toBeDisabled();
  });

  it('Claude Code\'s box not seen empty: the line is back, and Clear it offered', async () => {
    mount();
    connection.ready({ images: true });
    await sendImage('look');
    pressStop();
    await answered('dropped', { status: 'written', cancelled: true });
    expect(stopButton()).toHaveAttribute('aria-busy', 'false');
    expect(notice()).toBe("Not sent whole: part of it may be in Claude Code's input box. Your line and its images are back in the box.");
    expect(screen.getByRole('button', { name: 'Clear it' })).toBeEnabled();
  });

  it('too late, the line written: an ordinary Stop, stopping until the agent\'s state changes', async () => {
    const view = mount();
    connection.ready({ images: true });
    await sendImage('sent');
    pressStop();
    view.rerender(<Harness channel={channel} history={history} working />);
    await answered('written', { status: 'written' });
    expect(stopButton()).toHaveAttribute('aria-busy', 'true');
    view.rerender(<Harness channel={channel} history={history} working={false} />);
    expect(stopButton()).toHaveAttribute('aria-busy', 'false');
    expect(box().value).toBe('');
    expect(notice()).toBeNull();
  });
});

describe('never kept on the device (R3.10), and drafts (R5.8)', () => {
  it('after a line with images, the history and the saved draft hold its text alone', async () => {
    mount();
    connection.ready({ images: true });
    pick(png('a.png'));
    await uploaded(0, '/state/paste-images/a.png');
    type('describe this');
    send();
    pick(png('b.png'));
    await uploaded(1, '/state/paste-images/b.png');
    type('draft with an image');
    act(() => {
      window.dispatchEvent(new Event('pagehide'));
    });
    const kept = storage.values().join('\n');
    expect(kept).toContain('describe this');
    expect(kept).toContain('draft with an image');
    expect(kept).not.toMatch(/blob:|paste-images|a\.png|b\.png/u);
    expect(history.entries()).toEqual(['describe this']);
  });

  it('with images attached, flipping to the terminal does not put the draft there, and says so, still on coming back', async () => {
    const view = mount();
    connection.ready({ drafts: true, images: true });
    expect(channel.movesDrafts).toBe(true);
    pick(png('a.png'));
    await uploaded(0, '/p/a.png');
    type('my draft');
    view.rerender(<Harness channel={channel} history={history} shown={false} terminalShown />);
    expect(connection.drafts().filter(draft => draft.op === 'put')).toEqual([]);
    expect(notice()).toBe('Your draft and its images stay in the conversation view.');
    expect(box().value).toBe('my draft');

    // The view is hidden while that is said. Back in it, the terminal's box is read, and found empty.
    view.rerender(<Harness channel={channel} history={history} shown terminalShown={false} />);
    await emptyTerminal();
    expect(notice()).toBe('Your draft and its images stay in the conversation view.');
    expect(box().value).toBe('my draft');
  });

  it('a draft that would go as a paste stays too, and says so, still on coming back', async () => {
    const view = mount();
    connection.ready({ drafts: true, images: true });
    type('x'.repeat(5_000));
    view.rerender(<Harness channel={channel} history={history} shown={false} terminalShown />);
    expect(connection.drafts().filter(draft => draft.op === 'put')).toEqual([]);
    view.rerender(<Harness channel={channel} history={history} shown terminalShown={false} />);
    await emptyTerminal();
    expect(notice()).toContain("Your draft stayed here: Claude Code's input box would show it only as a placeholder.");
  });
});

/** Tower answers every take so far: Claude Code's box is empty. */
async function emptyTerminal(): Promise<void> {
  const takes = connection.drafts().filter(draft => draft.op === 'take');
  expect(takes.length).toBeGreaterThan(0);
  await act(async () => {
    for (const take of takes) connection.answer('draft-result', { id: take.id, status: 'empty' });
  });
}
