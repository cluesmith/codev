/**
 * Issue #2149: OSC 52 clipboard writes from a program that tracks the mouse (a harness's
 * full-screen renderer) reach the browser's clipboard; reads are never answered.
 */
import { describe, it, expect, vi } from 'vitest';
import { handleOsc52, nativeSelectKey, OSC52_MAX_BYTES } from '../src/lib/osc52.js';

const b64 = (text: string) => Buffer.from(text, 'utf-8').toString('base64');

function context(overrides: Partial<Parameters<typeof handleOsc52>[1]> = {}) {
  const writeText = vi.fn(async (_text: string) => {});
  return { writeText, ctx: { focused: true, writeText, selectKey: 'Shift' as const, ...overrides } };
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

  it('ignores a write printed in a pane without focus', async () => {
    const { writeText, ctx } = context({ focused: false });
    expect(await handleOsc52(`c;${b64('x')}`, ctx)).toBeNull();
    expect(writeText).not.toHaveBeenCalled();
  });

  it('refuses a selection over 1 MiB, with a note', async () => {
    const { writeText, ctx } = context();
    expect(await handleOsc52(`c;${b64('a'.repeat(OSC52_MAX_BYTES + 1))}`, ctx)).toBe('Not copied: the selection is larger than 1 MiB');
    expect(writeText).not.toHaveBeenCalled();
    // Exactly 1 MiB is copied.
    expect(await handleOsc52(`c;${b64('a'.repeat(OSC52_MAX_BYTES))}`, ctx)).toBe('Copied');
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
