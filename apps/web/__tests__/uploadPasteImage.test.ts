/**
 * The page refuses a pasted image over the paste limit before sending it (#2161), and the
 * terminal's notice says why. Tower's route would refuse it with 413 anyway; through the cloud
 * tunnel an over-limit body still arriving fast can cost the tunnel session on older Node lines.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { NOT_ATTACHABLE, PASTE_IMAGE_MAX_BYTES } from '@cluesmith/codev-types';
import { uploadPasteImage } from '../src/lib/api.js';
import { PasteImageTooLargeError, PasteImageUploadError, pasteImageFailureNotice } from '../src/lib/paste-image.js';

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
    await expect(upload).rejects.toThrow('Image too large: 10.1 MB, and the limit is 10 MB');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses oversized documents before upload and names them as files in the terminal', async () => {
    const fetchMock = towerStoring();
    const pdf = new Blob([new Uint8Array(PASTE_IMAGE_MAX_BYTES + 1)], { type: 'application/pdf' });
    const err = await uploadPasteImage(pdf).catch((error: unknown) => error);
    expect(pasteImageFailureNotice(err)).toContain('[File too large: 10.1 MB, and the limit is 10 MB]');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('makes one request for an image exactly at the limit', async () => {
    const fetchMock = towerStoring();

    const { path } = await uploadPasteImage(new Blob([new Uint8Array(PASTE_IMAGE_MAX_BYTES)], { type: 'image/png' }));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain('api/paste-image');
    expect(path).toBe('/scratch/codev-paste/paste-1.png');
  });

  it("goes to the page's own route, or, given a workspace's base, to that workspace's route (Issue #2401)", async () => {
    const fetchMock = towerStoring();

    await uploadPasteImage(new Blob(['png'], { type: 'image/png' }));
    await uploadPasteImage(new Blob(['png'], { type: 'image/png' }), undefined, '/t/other/workspace/abc/');

    expect(String(fetchMock.mock.calls[0][0])).not.toContain('/t/other/');
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/api\/paste-image$/);
    expect(String(fetchMock.mock.calls[1][0])).toBe('/t/other/workspace/abc/api/paste-image');
  });

  it('Issue #2460: given the file\'s name, sends it encoded in the query, for Tower to check a text file by and keep it under; none for an image without one', async () => {
    const fetchMock = towerStoring();

    await uploadPasteImage(new Blob(['%PDF-'], { type: 'application/pdf' }), undefined, '/t/other/workspace/abc/', 'Q3 report & notes?.pdf');
    await uploadPasteImage(new Blob(['png'], { type: 'image/png' }), undefined, '/t/other/workspace/abc/');

    expect(String(fetchMock.mock.calls[0][0])).toBe('/t/other/workspace/abc/api/paste-image?name=Q3%20report%20%26%20notes%3F.pdf');
    expect(String(fetchMock.mock.calls[1][0])).toBe('/t/other/workspace/abc/api/paste-image');
  });

  it('the terminal notice names the size and the limit for an over-limit image, and stays generic otherwise', () => {
    expect(pasteImageFailureNotice(new PasteImageTooLargeError(12 * MiB))).toContain('[Image too large: 12.0 MB, and the limit is 10 MB]');
    expect(pasteImageFailureNotice(new Error('Image upload failed: 500'))).toContain('[Image upload failed]');
  });
});

describe('uploadPasteImage and Tower\'s refusals (Spec 2337 R1.2)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('throws PasteImageUploadError with Tower\'s reason, and the terminal notice says it', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: NOT_ATTACHABLE }), { status: 415 })));

    const upload = uploadPasteImage(new Blob(['plain text'], { type: 'image/png' }));

    await expect(upload).rejects.toBeInstanceOf(PasteImageUploadError);
    const err = await upload.catch((caught: unknown) => caught) as PasteImageUploadError;
    expect(err.status).toBe(415);
    expect(err.reason).toBe(NOT_ATTACHABLE);
    expect(pasteImageFailureNotice(err)).toContain(`[Image upload failed: ${NOT_ATTACHABLE}]`);
  });

  it('a refusal with no reason in its answer stays generic in the notice', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('Bad Gateway', { status: 502 })));

    const err = await uploadPasteImage(new Blob([new Uint8Array(8)], { type: 'image/png' })).catch((caught: unknown) => caught) as PasteImageUploadError;

    expect(err).toBeInstanceOf(PasteImageUploadError);
    expect(err.reason).toBeNull();
    expect(err.message).toBe('Image upload failed: 502');
    expect(pasteImageFailureNotice(err)).toContain('[Image upload failed]');
  });

  it('passes the signal on, so removing an image while it uploads aborts its request', async () => {
    const fetchMock = towerStoring();
    const controller = new AbortController();

    await uploadPasteImage(new Blob([new Uint8Array(8)], { type: 'image/png' }), controller.signal);

    expect((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].signal).toBe(controller.signal);
  });
});
