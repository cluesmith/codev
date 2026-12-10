/**
 * The page refuses a pasted image over the paste limit before sending it (#2161), and the
 * terminal's notice says why. Tower's route would refuse it with 413 anyway; through the cloud
 * tunnel an over-limit body still arriving fast can cost the tunnel session on older Node lines.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { PASTE_IMAGE_MAX_BYTES } from '@cluesmith/codev-types';
import { uploadPasteImage } from '../src/lib/api.js';
import { PasteImageTooLargeError, pasteImageFailureNotice } from '../src/lib/paste-image.js';

const MiB = 1024 * 1024;

// localStorage mock for jsdom (same pattern as the other web tests); the key lookup reads it.
const storageMap = new Map<string, string>();
Object.defineProperty(window, 'localStorage', {
  value: {
    getItem: (key: string) => storageMap.get(key) ?? null,
    setItem: (key: string, value: string) => storageMap.set(key, value),
    removeItem: (key: string) => storageMap.delete(key),
    clear: () => storageMap.clear(),
    get length() { return storageMap.size; },
    key: (index: number) => [...storageMap.keys()][index] ?? null,
  },
  writable: true,
});

function towerStoring(): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ path: '/scratch/codev-paste/paste-1.png' }), { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('uploadPasteImage and the paste limit', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('makes no request for an image over the limit and throws PasteImageTooLargeError', async () => {
    const fetchMock = towerStoring();

    const upload = uploadPasteImage(new Blob([new Uint8Array(PASTE_IMAGE_MAX_BYTES + 1)], { type: 'image/png' }));

    await expect(upload).rejects.toBeInstanceOf(PasteImageTooLargeError);
    await expect(upload).rejects.toThrow('Image too large: 10.0 MB, and the limit is 10 MB');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('makes one request for an image exactly at the limit', async () => {
    const fetchMock = towerStoring();

    const { path } = await uploadPasteImage(new Blob([new Uint8Array(PASTE_IMAGE_MAX_BYTES)], { type: 'image/png' }));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain('api/paste-image');
    expect(path).toBe('/scratch/codev-paste/paste-1.png');
  });

  it('the terminal notice names the size and the limit for an over-limit image, and stays generic otherwise', () => {
    expect(pasteImageFailureNotice(new PasteImageTooLargeError(12 * MiB))).toContain('[Image too large: 12.0 MB, and the limit is 10 MB]');
    expect(pasteImageFailureNotice(new Error('Image upload failed: 500'))).toContain('[Image upload failed]');
  });
});
