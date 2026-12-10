/**
 * Issue #2149: OSC 52 clipboard writes from a program that tracks the mouse (a harness's
 * full-screen renderer) reach the browser's clipboard; reads are never answered.
 */
import { describe, it, expect, vi } from 'vitest';
import { handleOsc52, nativeSelectKey, OSC52_MAX_BYTES, paneIsSeen } from '../src/lib/osc52.js';

const b64 = (text: string) => Buffer.from(text, 'utf-8').toString('base64');

function context(overrides: Partial<Parameters<typeof handleOsc52>[1]> = {}) {
  const writeText = vi.fn(async (_text: string) => {});
  return { writeText, ctx: { seen: true, writeText, selectKey: 'Shift' as const, ...overrides } };
}

describe('handleOsc52 (#2149)', () => {
  it('puts a clipboard (c) write on the clipboard, decoded as UTF-8, and says Copied', async () => {
    const { writeText, ctx } = context();
    expect(await handleOsc52(`c;${b64('selected text — ünïcode')}`, ctx)).toBe('Copied');
    expect(writeText).toHaveBeenCalledWith('selected text — ünïcode');
  });

  it('never answers a read request', async () => {
    const { writeText, ctx } = context();
    expect(await handleOsc52('c;?', ctx)).toBeNull();
    expect(writeText).not.toHaveBeenCalled();
  });

  it('ignores every selection but c', async () => {
    const { writeText, ctx } = context();
    for (const selection of ['p', 's', '0', 'cp', '']) {
      expect(await handleOsc52(`${selection};${b64('x')}`, ctx)).toBeNull();
    }
    expect(writeText).not.toHaveBeenCalled();
  });

  it('drops a write printed in a pane the person is not looking at, saying nothing', async () => {
    const { writeText, ctx } = context({ seen: false });
    expect(await handleOsc52(`c;${b64('x')}`, ctx)).toBeNull();
    expect(writeText).not.toHaveBeenCalled();
  });

  it('drops a selection over 1 MiB whole, with a note: nothing of it is written, never a cut-down part', async () => {
    const { writeText, ctx } = context();
    expect(await handleOsc52(`c;${b64('a'.repeat(OSC52_MAX_BYTES + 1))}`, ctx)).toBe('Not copied: the selection is larger than 1 MiB');
    // Over the cap by bytes, not characters: 2-byte characters past 1 MiB.
    expect(await handleOsc52(`c;${b64('ü'.repeat(OSC52_MAX_BYTES / 2 + 1))}`, ctx)).toBe('Not copied: the selection is larger than 1 MiB');
    expect(writeText).not.toHaveBeenCalled();
    // Exactly 1 MiB is copied, whole.
    expect(await handleOsc52(`c;${b64('a'.repeat(OSC52_MAX_BYTES))}`, ctx)).toBe('Copied');
    expect(writeText).toHaveBeenCalledTimes(1);
    expect((writeText.mock.calls[0][0] as string).length).toBe(OSC52_MAX_BYTES);
  });

  it('writes plain text only: a selection holding a control character is dropped whole, with a note', async () => {
    const { writeText, ctx } = context();
    const dropped = 'Not copied: the selection holds control characters';
    // An escape sequence (here, the end of a bracketed paste and a command), a NUL, DEL, and a C1 CSI.
    for (const text of ['ls\x1b[201~rm -rf ~\r', 'a\x00b', 'a\x7fb', 'a\x9b2Jb']) {
      expect(await handleOsc52(`c;${b64(text)}`, ctx)).toBe(dropped);
    }
    expect(writeText).not.toHaveBeenCalled();
    // Tab, line feed and carriage return are plain text, and are kept as they are.
    expect(await handleOsc52(`c;${b64('one\ttwo\r\nthree\n')}`, ctx)).toBe('Copied');
    expect(writeText).toHaveBeenCalledWith('one\ttwo\r\nthree\n');
  });

  it('says how to select with the browser when the browser refuses the write, or has no clipboard', async () => {
    const refused = context({ writeText: vi.fn(async () => { throw new DOMException('Document is not focused.', 'NotAllowedError'); }), selectKey: 'Option' });
    expect(await handleOsc52(`c;${b64('x')}`, refused.ctx)).toBe('Could not copy: hold Option and drag to select with the browser instead');
    const none = context({ writeText: null });
    expect(await handleOsc52(`c;${b64('x')}`, none.ctx)).toBe('Could not copy: hold Shift and drag to select with the browser instead');
  });

  it('ignores an empty or malformed payload', async () => {
    const { writeText, ctx } = context();
    expect(await handleOsc52('c;', ctx)).toBeNull();
    expect(await handleOsc52('c;not base64!', ctx)).toBeNull();
    expect(await handleOsc52(`c;${btoa('\xff\xfe')}`, ctx)).toBeNull();
    expect(await handleOsc52('no separator', ctx)).toBeNull();
    expect(writeText).not.toHaveBeenCalled();
  });

  it('the key that selects with the browser follows xterm: Option on macOS, Shift elsewhere', () => {
    expect(nativeSelectKey('MacIntel')).toBe('Option');
    expect(nativeSelectKey('Win32')).toBe('Shift');
    expect(nativeSelectKey('Linux x86_64')).toBe('Shift');
  });
});

describe('paneIsSeen: only the pane the person is looking at may write (#2149)', () => {
  function pane(): { wrapper: HTMLElement; pane: HTMLElement; input: HTMLTextAreaElement } {
    document.body.innerHTML = '';
    const wrapper = document.createElement('div');
    const el = document.createElement('div');
    const input = document.createElement('textarea');
    el.appendChild(input);
    wrapper.appendChild(el);
    document.body.appendChild(wrapper);
    input.focus();
    return { wrapper, pane: el, input };
  }

  it('is seen when the page is shown and focused, the pane holds focus and nothing hides it', () => {
    const { pane: el } = pane();
    expect(paneIsSeen(el)).toBe(true);
  });

  it('is not seen in a background tab (an ancestor is display: none), even holding focus', () => {
    const { wrapper, pane: el } = pane();
    wrapper.style.display = 'none';
    expect(paneIsSeen(el)).toBe(false);
    wrapper.style.display = '';
    el.style.visibility = 'hidden';
    expect(paneIsSeen(el)).toBe(false);
  });

  it('is not seen when focus is elsewhere, or there is no pane', () => {
    const { pane: el } = pane();
    const other = document.createElement('input');
    document.body.appendChild(other);
    other.focus();
    expect(paneIsSeen(el)).toBe(false);
    expect(paneIsSeen(null)).toBe(false);
  });

  it('is not seen while the page is hidden or the window lacks focus', () => {
    const { pane: el } = pane();
    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    expect(paneIsSeen(el)).toBe(false);
    hidden.mockRestore();
    const unfocused = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    expect(paneIsSeen(el)).toBe(false);
    unfocused.mockRestore();
    expect(paneIsSeen(el)).toBe(true);
  });
});
