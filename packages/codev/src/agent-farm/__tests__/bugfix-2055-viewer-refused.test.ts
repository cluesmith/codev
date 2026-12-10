// @vitest-environment jsdom
/**
 * Bugfix #2055: the annotation viewer's PDF frame and its honest wording for refused content.
 *
 * - The PDF is shown in a frame from an object URL typed `application/pdf` whatever type the answer
 *   carried, as the `<embed type="application/pdf">` it replaced showed only a PDF: a frame shows a
 *   document of the blob's type, in the viewer's origin, Tower's.
 * - A viewer's file the browser refused under the page's content policy says so, never that the
 *   file may be corrupted, whichever of the violation and the element's error comes first. A
 *   violation for anything else on the page leaves the viewers alone.
 * - The PDF viewer's header links, Open in new tab and Download, point at the blob the frame shows
 *   once it is fetched, Download under the file's name; a PDF that cannot be fetched says so and
 *   offers neither.
 *
 * The code under test is the template's own, cut from open.html. The browser end to end, under
 * Codev Cloud's policy, is `e2e/bugfix-2055-viewers-through-prefix.test.ts`.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const html = readFileSync(resolve(import.meta.dirname, '../../../templates/open.html'), 'utf-8');

const REFUSED = 'The browser did not show this file.';
const CORRUPTED = 'Failed to load image. The file may be corrupted.';

/** The template's script between two markers, run with `args`, returning `names`. */
function cut<T>(from: string, to: string, args: Record<string, unknown>, names: string[]): T {
  const start = html.indexOf(from);
  const end = html.indexOf(to, start);
  expect(start, `open.html holds ${from}`).toBeGreaterThan(-1);
  expect(end, `open.html holds ${to} after it`).toBeGreaterThan(start);
  return new Function(...Object.keys(args), `${html.slice(start, end)}\nreturn { ${names.join(', ')} };`)(...Object.values(args)) as T;
}

type Viewer = HTMLElement & { src: string; __refused?: boolean };
type ShowViewerError = (el: Viewer, errorEl: HTMLElement, text: string) => void;

/**
 * The template's refusal handling: its document-level violation listener and `showViewerError`.
 * Cut and run once, so the shared document holds one listener, as the page does.
 */
let refusalHandling: { showViewerError: ShowViewerError } | undefined;
function viewerScript(): { showViewerError: ShowViewerError } {
  refusalHandling ??= cut("    // A viewer's file the browser refused", '    // State', {}, ['showViewerError']);
  return refusalHandling;
}

beforeEach(() => {
  // The three viewers' markup, from the image viewer's to the first script after it.
  const start = html.indexOf('<!-- Image viewer mode -->');
  document.body.innerHTML = html.slice(start, html.indexOf('<script', start));
  let next = 0;
  // jsdom has no object URLs.
  Object.assign(URL, { createObjectURL: vi.fn(() => `blob:http://localhost:4100/${++next}`), revokeObjectURL: vi.fn() });
});

/** A content policy violation as the browser reports one: the directive, and the blocked URL. */
function violation(effectiveDirective: string, blockedURI: string): void {
  document.dispatchEvent(Object.assign(new Event('securitypolicyviolation'), { effectiveDirective, blockedURI }));
}

describe('Bugfix #2055: the PDF frame', () => {
  it('is a frame, and shows its blob typed application/pdf whatever the answer said', async () => {
    const frame = document.getElementById('pdf-display') as Viewer;
    expect(frame.tagName).toBe('IFRAME');
    const fetchStub = async () => ({ ok: true, status: 200, blob: async () => new Blob(['<script>1</script>'], { type: 'text/html' }) });
    const { loadMedia } = cut<{ loadMedia: (el: Viewer, path: string, type?: string) => Promise<void> }>(
      'function setMediaSrc(', 'function revokeAllMediaUrls(', { fetch: fetchStub, authHeaders: () => ({}) }, ['loadMedia'],
    );
    await loadMedia(frame, 'api/pdf', 'application/pdf');
    const made = vi.mocked(URL.createObjectURL).mock.calls[0][0] as Blob;
    expect(made.type).toBe('application/pdf');
    expect(frame.getAttribute('src')).toBe('blob:http://localhost:4100/1');
  });
});

describe('Bugfix #2055: a refused viewer says the browser did not show the file', () => {
  it('the violation before the element\'s error, or after it: the refusal is what it says', () => {
    const { showViewerError } = viewerScript();
    const img = document.getElementById('image-display') as Viewer;
    const error = document.getElementById('image-error')!;

    img.setAttribute('src', 'blob:http://localhost:4100/1');
    violation('img-src', 'blob');
    showViewerError(img, error, CORRUPTED);
    expect(error.textContent).toBe(REFUSED);
    expect(error.style.display).toBe('block');
    expect(img.style.display).toBe('none');

    const video = document.getElementById('video-display') as Viewer;
    const videoError = document.getElementById('video-error')!;
    video.setAttribute('src', 'blob:http://localhost:4100/2');
    showViewerError(video, videoError, 'Failed to load video.');
    expect(videoError.textContent).toBe('Failed to load video.');
    violation('media-src', 'blob');
    expect(videoError.textContent).toBe(REFUSED);
    expect(video.style.display).toBe('none');
  });

  it('a refused PDF frame says so, though a frame fires no error', () => {
    viewerScript();
    const frame = document.getElementById('pdf-display') as Viewer;
    frame.setAttribute('src', 'blob:http://localhost:4100/3');
    violation('frame-src', 'blob');
    // The PDF's header links still get it out.
    expect(document.getElementById('pdf-error')!.textContent).toBe(`${REFUSED} Open it in a new tab or download it with the links above.`);
    expect(frame.style.display).toBe('none');
  });

  it('a violation for anything else leaves the viewers alone', () => {
    const { showViewerError } = viewerScript();
    const img = document.getElementById('image-display') as Viewer;
    const error = document.getElementById('image-error')!;
    img.setAttribute('src', 'data:image/svg+xml;base64,PHN2Zy8+');
    violation('img-src', 'https://example.com');
    violation('script-src', 'data');
    violation('img-src', 'blob');
    expect(error.textContent).toBe('');
    expect(img.__refused).toBeUndefined();
    showViewerError(img, error, CORRUPTED);
    expect(error.textContent).toBe(CORRUPTED);

    // A viewer with no file yet: nothing of the page's is its.
    const frame = document.getElementById('pdf-display') as Viewer;
    const shown = frame.style.display;
    violation('frame-src', 'blob');
    expect(document.getElementById('pdf-error')!.textContent).toBe('');
    expect(frame.style.display).toBe(shown);
  });
});

type Answer = { ok: boolean; status: number; blob: () => Promise<Blob> };

/** The template's `initPdf` and its loader, over the page's header and viewers, fetching with `respond`. */
function viewerInitPdf(respond: () => Promise<Answer>, filePath: string): (fileSize: number) => void {
  const start = html.indexOf('<div class="header">');
  document.body.innerHTML = html.slice(start, html.indexOf('<script', html.indexOf('<!-- Image viewer mode -->')));
  const { showViewerError } = viewerScript();
  const { loadMedia } = cut<{ loadMedia: unknown }>(
    'function setMediaSrc(', 'function revokeAllMediaUrls(', { fetch: respond, authHeaders: () => ({}) }, ['loadMedia'],
  );
  const { initPdf } = cut<{ initPdf: (fileSize: number) => void }>(
    '    function initPdf(', '    // Update image info display',
    { loadMedia, showViewerError, filePath, formatFileSize: (bytes: number) => `${bytes} B` }, ['initPdf'],
  );
  return initPdf;
}

const PDF_ANSWER = async (): Promise<Answer> => ({ ok: true, status: 200, blob: async () => new Blob(['%PDF-1.4'], { type: 'application/pdf' }) });

describe("Bugfix #2055: the PDF viewer's links out of the frame", () => {
  it("point at the blob the frame shows once it is fetched, with one fetch, Download under the file's name", async () => {
    const respond = vi.fn(PDF_ANSWER);
    viewerInitPdf(respond, '/work/acme/reports/quarterly-figures.pdf')(628);
    const frame = document.getElementById('pdf-display') as Viewer;
    const open = document.getElementById('pdfOpenLink') as HTMLAnchorElement;
    const download = document.getElementById('pdfDownloadLink') as HTMLAnchorElement;
    expect(open.style.display, 'hidden until the PDF is fetched').toBe('none');
    await vi.waitFor(() => expect(open.style.display).toBe(''));
    expect(download.style.display).toBe('');
    expect(frame.getAttribute('src')).toBe('blob:http://localhost:4100/1');
    expect(open.getAttribute('href')).toBe(frame.getAttribute('src'));
    expect(download.getAttribute('href')).toBe(frame.getAttribute('src'));
    expect(open.target).toBe('_blank');
    expect(open.rel).toBe('noopener');
    expect(download.download).toBe('quarterly-figures.pdf');
    expect(respond).toHaveBeenCalledOnce();
  });

  it("names a download from a Windows path too", async () => {
    viewerInitPdf(PDF_ANSWER, 'C:\\work\\acme\\quarterly-figures.pdf')(628);
    await vi.waitFor(() => expect(document.getElementById('pdfDownloadLink')!.style.display).toBe(''));
    expect((document.getElementById('pdfDownloadLink') as HTMLAnchorElement).download).toBe('quarterly-figures.pdf');
  });

  it('a PDF that cannot be fetched says it failed to load, and offers no link', async () => {
    viewerInitPdf(async () => ({ ok: false, status: 500, blob: async () => new Blob() }), '/work/acme/quarterly-figures.pdf')(628);
    const error = document.getElementById('pdf-error')!;
    await vi.waitFor(() => expect(error.textContent).toBe('Failed to load PDF.'));
    expect(error.style.display).toBe('block');
    expect(document.getElementById('pdf-display')!.style.display).toBe('none');
    expect(document.getElementById('pdfOpenLink')!.style.display).toBe('none');
    expect(document.getElementById('pdfDownloadLink')!.style.display).toBe('none');
  });
});
