// @vitest-environment jsdom
/**
 * Bugfix #2084: the annotation viewer shows an SVG from a data: URL, never an object URL.
 *
 * The viewer fetches a file's bytes with Tower's key and shows them from a URL it makes. An object
 * URL belongs to the viewer's origin, Tower's, so an SVG opened from one as a page ("Open image in
 * new tab") ran its scripts as Tower, whatever headers the bytes were served with. A data: URL
 * opens in an origin of its own, and no page can open one.
 *
 * The code under test is the template's own: the viewer's media loader, cut from open.html.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const html = readFileSync(resolve(import.meta.dirname, '../../../templates/open.html'), 'utf-8');

const SVG = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

type LoadMedia = (el: HTMLElement & { src: string }, path: string) => Promise<void>;

/** The template's `loadMedia`, with everything from `setMediaSrc` up to `revokeAllMediaUrls`. */
function viewerLoadMedia(respond: () => Blob): LoadMedia {
  const start = html.indexOf('function setMediaSrc(');
  const end = html.indexOf('function revokeAllMediaUrls(');
  expect(start, 'open.html defines setMediaSrc').toBeGreaterThan(-1);
  expect(end, 'open.html defines revokeAllMediaUrls after it').toBeGreaterThan(start);
  const fetchStub = async () => ({ ok: true, status: 200, blob: async () => respond() });
  return new Function('fetch', 'authHeaders', `${html.slice(start, end)}\nreturn loadMedia;`)(fetchStub, () => ({})) as LoadMedia;
}

let createObjectURL: ReturnType<typeof vi.fn<(blob: Blob) => string>>;
let revokeObjectURL: ReturnType<typeof vi.fn<(url: string) => void>>;

beforeEach(() => {
  let next = 0;
  createObjectURL = vi.fn(() => `blob:http://localhost:4100/${++next}`);
  revokeObjectURL = vi.fn();
  // jsdom has no object URLs.
  Object.assign(URL, { createObjectURL, revokeObjectURL });
});

describe('Bugfix #2084: the annotation viewer never shows an SVG from an object URL', () => {
  it('shows an SVG from a data: URL', async () => {
    const loadMedia = viewerLoadMedia(() => new Blob([SVG], { type: 'image/svg+xml' }));
    const img = document.createElement('img');
    await loadMedia(img, 'api/image');
    expect(img.src).toBe(`data:image/svg+xml;base64,${btoa(SVG)}`);
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it('treats an SVG type with parameters as an SVG too', async () => {
    const loadMedia = viewerLoadMedia(() => new Blob([SVG], { type: 'Image/SVG+XML; charset=utf-8' }));
    const img = document.createElement('img');
    await loadMedia(img, 'api/image');
    expect(img.src).toMatch(/^data:image\/svg\+xml;/);
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it('shows any other image, a video or a PDF from an object URL, as before', async () => {
    for (const [tag, type] of [['img', 'image/png'], ['video', 'video/mp4'], ['iframe', 'application/pdf']]) {
      const loadMedia = viewerLoadMedia(() => new Blob([PNG], { type }));
      const el = document.createElement(tag) as HTMLElement & { src: string };
      await loadMedia(el, 'api/media');
      expect(el.src, type).toMatch(/^blob:http:\/\/localhost:4100\/\d+$/);
    }
    expect(createObjectURL).toHaveBeenCalledTimes(3);
  });

  it('an SVG it cannot read shows the load error, never an object URL', async () => {
    const read = vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(function (this: FileReader) {
      queueMicrotask(() => this.onerror?.(new ProgressEvent('error') as ProgressEvent<FileReader>));
    });
    try {
      const loadMedia = viewerLoadMedia(() => new Blob([SVG], { type: 'image/svg+xml' }));
      const img = document.createElement('img');
      const onerror = vi.fn();
      img.onerror = onerror;
      await loadMedia(img, 'api/image');
      expect(onerror).toHaveBeenCalledOnce();
      expect(img.getAttribute('src')).toBeNull();
      expect(createObjectURL).not.toHaveBeenCalled();
    } finally {
      read.mockRestore();
    }
  });

  it('revokes only object URLs when the image is reloaded', async () => {
    let next: Blob = new Blob([PNG], { type: 'image/png' });
    const loadMedia = viewerLoadMedia(() => next);
    const img = document.createElement('img');
    await loadMedia(img, 'api/image');
    next = new Blob([SVG], { type: 'image/svg+xml' });
    await loadMedia(img, 'api/image');
    expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:http://localhost:4100/1');
    await loadMedia(img, 'api/image');
    expect(revokeObjectURL).toHaveBeenCalledTimes(1);
  });
});
