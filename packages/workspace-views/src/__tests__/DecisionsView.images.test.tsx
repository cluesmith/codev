/**
 * #1938: images in decision items. A workspace path is loaded through the host's `image` and shown
 * as an object URL, revoked on cleanup; an http(s) URL is left to the browser; anything else, and
 * any refusal, shows a note in place of the image. The browser itself never requests a workspace
 * path. Clicking a loaded image hands it to the host's `showImage`.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react';
import type { DecisionItem, DecisionsDocument } from '@cluesmith/codev-types';
import type { DecisionImageResult } from '../host.js';
import type { DecisionsState } from '../hooks/useDecisions.js';

const mockUseDecisions = vi.fn<(isActive: boolean) => { state: DecisionsState; applyDocument: () => void }>();
vi.mock('../hooks/useDecisions.js', () => ({
  useDecisions: (_read: unknown, isActive: boolean) => mockUseDecisions(isActive),
}));

import { DecisionsView } from '../components/DecisionsView.js';
import { fakeDecisionsHost } from './fakeHost.js';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

function makeDocument(item: Partial<DecisionItem>, ruledMarkdown = ''): DecisionsDocument {
  return {
    path: 'codev/state/pending-decisions.md',
    version: 'v1',
    items: [{
      id: 'web-4',
      stamp: null,
      question: 'Compact or stacked?',
      bodyMarkdown: '',
      options: [],
      currentRuling: '',
      qa: [],
      fingerprint: 'fp-web-4',
      problems: [],
      writable: true,
      ...item,
    }],
    ruledMarkdown,
    problems: [],
  };
}

let host = fakeDecisionsHost();

function show(item: Partial<DecisionItem>, ruledMarkdown = '') {
  mockUseDecisions.mockReturnValue({ state: { status: 'ready', document: makeDocument(item, ruledMarkdown) }, applyDocument: () => {} });
  return render(<DecisionsView host={host} isActive />);
}

function imageResult(): DecisionImageResult {
  return { kind: 'image', blob: new Blob([PNG], { type: 'image/png' }) };
}

/** The `path` each image load asked the host for, in order. */
function requestedPaths(): string[] {
  return host.image.mock.calls.map(([path]) => path);
}

let createObjectURL: ReturnType<typeof vi.fn<(blob: Blob) => string>>;
let revokeObjectURL: ReturnType<typeof vi.fn<(url: string) => void>>;
let nextUrl: number;

beforeEach(() => {
  host = fakeDecisionsHost();
  host.image.mockImplementation(async () => imageResult());
  nextUrl = 0;
  createObjectURL = vi.fn(() => `blob:http://dashboard.test/${++nextUrl}`);
  revokeObjectURL = vi.fn();
  // jsdom has no object URLs.
  Object.assign(URL, { createObjectURL, revokeObjectURL });
});

afterEach(() => {
  cleanup();
  mockUseDecisions.mockReset();
  vi.restoreAllMocks();
});

describe('DecisionsView images (#1938)', () => {
  it('loads a workspace image through the host and shows it from an object URL', async () => {
    let respond!: (result: DecisionImageResult) => void;
    host.image.mockReturnValueOnce(new Promise(resolve => { respond = resolve; }));
    show({ bodyMarkdown: '![Compact layout](decision-assets/web-4-compact.png)' });

    // Until it loads, the browser has no source to request against the page's URL.
    const image = screen.getByRole('img', { name: 'Compact layout' });
    expect(image).not.toHaveAttribute('src');
    expect(requestedPaths()).toEqual(['decision-assets/web-4-compact.png']);

    respond(imageResult());
    await waitFor(() => expect(image).toHaveAttribute('src', 'blob:http://dashboard.test/1'));
    expect(createObjectURL).toHaveBeenCalledOnce();
  });

  it('sends a `/`-rooted path as written, and a percent-encoded name decoded', async () => {
    show({ bodyMarkdown: '![one](/docs/stacked.svg) ![two](<decision-assets/my shot.png>)' });
    await waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(2));
    expect(requestedPaths()).toEqual(['/docs/stacked.svg', 'decision-assets/my shot.png']);
  });

  it('fetches the file a source names, without its ?query or #fragment', async () => {
    show({ bodyMarkdown: '![cached](shot.png?v=2) ![anchored](diagram.svg#part)' });
    await waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(2));
    expect(requestedPaths()).toEqual(['shot.png', 'diagram.svg']);
  });

  it('drops srcset, which would make the browser load a candidate itself', async () => {
    const { container } = show({
      bodyMarkdown: '<img alt="raw" src="a.png" srcset="a.png 1x, a@2x.png 2x"> <img alt="web" src="https://example.com/x.png" srcset="local.png 2x">',
    });
    expect(container.querySelectorAll('img[srcset]')).toHaveLength(0);
    expect(screen.getByRole('img', { name: 'web' })).toHaveAttribute('src', 'https://example.com/x.png');
    await waitFor(() => expect(screen.getByRole('img', { name: 'raw' })).toHaveAttribute('src', 'blob:http://dashboard.test/1'));
    expect(requestedPaths()).toEqual(['a.png']);
  });

  it('loads images in the body, the question-and-answer thread and the ruled section', async () => {
    show(
      {
        bodyMarkdown: '![body](a.png)',
        qa: [{ kind: 'answer', name: 'Web', time: '7:00 am', markdown: 'Like this: ![answer](b.png)' }],
      },
      '- **web-3** · ruled `keep` ![ruled](c.png)',
    );
    await waitFor(() => expect(requestedPaths()).toEqual(['a.png', 'b.png', 'c.png']));
  });

  it('shows a refused image as not loaded: its alt text and its path, with the reason', async () => {
    const reason = 'The image ../../outside.png is outside the workspace, so it was not read.';
    host.image.mockResolvedValueOnce({ kind: 'not-loaded', message: reason });
    const { container } = show({ bodyMarkdown: '![Escape](../../outside.png)' });

    const note = await screen.findByText('Image not loaded');
    expect(note.parentElement).toHaveTextContent('Image not loaded Escape ../../outside.png');
    expect(note.parentElement).toHaveAttribute('title', reason);
    expect(container.querySelector('img')).toBeNull();
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it('shows the reason the host gives for an image it could not load', async () => {
    host.image.mockResolvedValueOnce({ kind: 'not-loaded', message: 'Could not reach Tower: Failed to fetch' });
    show({ bodyMarkdown: '![Shot](shot.png)' });
    const note = await screen.findByText('Image not loaded');
    expect(note.parentElement).toHaveAttribute('title', 'Could not reach Tower: Failed to fetch');
  });

  it('shows a file the browser cannot decode as not loaded, not as a broken image', async () => {
    show({ bodyMarkdown: '![Corrupt](corrupt.png)' });
    const image = screen.getByRole('img', { name: 'Corrupt' });
    await waitFor(() => expect(image).toHaveAttribute('src'));
    fireEvent.error(image);
    expect(screen.getByText('Image not loaded').parentElement).toHaveTextContent('Corrupt corrupt.png');
    expect(screen.queryByRole('img', { name: 'Corrupt' })).toBeNull();
  });

  it('never loads a data: URL, another scheme or a protocol-relative URL', () => {
    const { container } = show({
      bodyMarkdown: '![inline](data:image/png;base64,iVBORw0KGgo=) ![ftp](ftp://example.com/x.png) ![relative](//example.com/x.png)',
    });
    expect(host.image).not.toHaveBeenCalled();
    expect(container.querySelector('img')).toBeNull();
    const notes = screen.getAllByText('Image not loaded').map(label => label.parentElement?.textContent);
    expect(notes).toEqual([
      'Image not loaded inline data:image/png;base64,iVBORw0KGgo=',
      'Image not loaded ftp ftp://example.com/x.png',
      'Image not loaded relative //example.com/x.png',
    ]);
  });

  /**
   * Everything left in the rendered markup that names one of the test's `leak-` files: attribute
   * values, and text (a `<style>` element's sheet is text).
   */
  function leaks(container: HTMLElement): string[] {
    const attributes = Array.from(container.querySelectorAll('*')).flatMap(element =>
      element.getAttributeNames()
        .map(name => `${element.localName} ${name}="${element.getAttribute(name)}"`)
        .filter(attribute => attribute.includes('leak-')));
    const text: string[] = [];
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.textContent?.includes('leak-')) text.push(`${node.parentElement?.localName} text "${node.textContent}"`);
    }
    return [...attributes, ...text];
  }

  // The sanitizer keeps each of these, and each would make the browser fetch the URL itself, outside
  // the workspace image route (R19a). One case per element kind.
  it.each([
    ['a <picture> <source srcset>', '<picture><source srcset="leak-srcset.png"><img alt="pictured" src="shot.png"></picture>'],
    ['a <picture> <source src>', '<picture><source src="leak-source.png" type="image/png"><img alt="pictured" src="shot.png"></picture>'],
    ['<video poster> and <video src>', '<video poster="leak-poster.png" src="leak-video.mp4"></video>'],
    ['a <video> <source src>', '<video><source src="leak-video-source.mp4"></video>'],
    ['<audio src>', '<audio src="leak-audio.mp3"></audio>'],
    ['<track src>', '<video><track src="leak-track.vtt"></video>'],
    ['<table background>', '<table background="leak-table.png"><tr><td>cell</td></tr></table>'],
    ['SVG <image href>', '<svg><image href="leak-svg.png"></image></svg>'],
    ['SVG <image xlink:href>', '<svg><image xlink:href="leak-xlink.png"></image></svg>'],
    ['<input type="image" src>', '<input type="image" src="leak-input.png" alt="input">'],
    ['a style with url()', '<div style="background-image: url(leak-url.png)">a</div>'],
    ['a style that spells url() with a CSS escape', '<div style="background: \\75 rl(leak-escaped.png)">b</div>'],
    // A <style> element is kept by the sanitizer unless it opens the item, so each follows a line of text.
    ['a <style> element', 'Text.\n\n<style>body { background: url(leak-style.png) }</style>'],
    ['a <style> element\'s @import', 'Text.\n\n<div><style>@import url(leak-import.css);</style></div>'],
    ['an SVG <style> element', 'Text.\n\n<svg><style>circle { fill: url(leak-svg-style.png) }</style></svg>'],
    ['SVG fill naming another file', '<svg><rect fill="url(leak-fill.svg#p)"></rect></svg>'],
    ['SVG filter naming another file', '<svg><rect filter="url(leak-filter.svg#f)"></rect></svg>'],
    ['SVG mask naming another file', '<svg><rect mask="url(leak-mask.svg#m)"></rect></svg>'],
    ['SVG clip-path naming another file', '<svg><rect clip-path="url(leak-clip.svg#c)"></rect></svg>'],
    ['SVG marker-start naming another file', '<svg><path marker-start="url(leak-marker.svg#k)"></path></svg>'],
    ['an SVG value spelling url() with a CSS escape', '<svg><rect fill="\\75 rl(leak-svg-escaped.svg#p)"></rect></svg>'],
    ['SVG <feImage href>', '<svg><filter id="f"><feImage href="leak-feimage.png"></feImage></filter></svg>'],
  ])('fetches nothing %s names', (_kind, html) => {
    const { container } = show({ bodyMarkdown: html });
    expect(leaks(container)).toEqual([]);
  });

  it('leaves no <style> element to restyle the page, HTML\'s or SVG\'s', () => {
    const { container } = show({ bodyMarkdown: 'Text.\n\n<style>body { color: red }</style>\n\n<svg><style>rect { fill: red }</style></svg>' });
    expect(container.querySelectorAll('style')).toHaveLength(0);
    expect(screen.getByText('Text.')).toBeInTheDocument();
  });

  it('loads a <picture>\'s own <img> through the host, its sources dropped', async () => {
    const { container } = show({
      bodyMarkdown: '<picture><source srcset="leak-srcset.png"><source src="leak-source.png"><img alt="pictured" src="shot.png"></picture>',
    });
    expect(leaks(container)).toEqual([]);
    await waitFor(() => expect(screen.getByRole('img', { name: 'pictured' })).toHaveAttribute('src', 'blob:http://dashboard.test/1'));
    expect(requestedPaths()).toEqual(['shot.png']);
  });

  describe('the allow list (R19a): what markdown writes, and nothing else', () => {
    it('keeps a table column\'s alignment as align, and no style attribute at all', () => {
      const { container } = show({
        bodyMarkdown: [
          '<p style="color: red">styled</p>',
          '',
          '| left | middle | right |',
          '|:-----|:------:|------:|',
          '| 1    | 2      | 3     |',
        ].join('\n'),
      });
      expect(container.querySelectorAll('[style]')).toHaveLength(0);
      expect(screen.getByText('styled')).toBeInTheDocument();
      expect(screen.getByRole('columnheader', { name: 'left' })).toHaveAttribute('align', 'left');
      expect(screen.getByRole('columnheader', { name: 'middle' })).toHaveAttribute('align', 'center');
      expect(screen.getByRole('columnheader', { name: 'right' })).toHaveAttribute('align', 'right');
      expect(screen.getByRole('cell', { name: '3' })).toHaveAttribute('align', 'right');
    });

    it('drops an unknown element and an unknown attribute, keeping the text', () => {
      const { container } = show({
        bodyMarkdown: '<p id="machine-hatch" data-x="1" foo="bar" class="kept">para <custom-tag foo="bar">custom text</custom-tag> <marquee>moving text</marquee></p>',
      });
      const para = screen.getByText(/^para/);
      expect(para.getAttributeNames()).toEqual([]);
      expect(para).toHaveTextContent('para custom text moving text');
      const markdown = container.querySelector('.decisions-markdown');
      expect(markdown).not.toBeNull();
      expect(markdown!.querySelector('custom-tag, marquee, [id], [data-x], [foo]')).toBeNull();
    });

    it('keeps only the class markdown writes, a code block\'s language, so an item cannot dress up as the page', () => {
      const { container } = show({
        bodyMarkdown: [
          '<div class="confirm-dialog-backdrop">a fake dialog</div>',
          '',
          '<p><code class="language-ts confirm-dialog">x</code> <span class="language-ts">y</span></p>',
          '',
          '```c++',
          'int x;',
          '```',
        ].join('\n'),
      });
      const markdown = container.querySelector('.decisions-markdown')!;
      expect(screen.getByText('a fake dialog')).not.toHaveAttribute('class');
      expect(screen.getByText('x')).toHaveAttribute('class', 'language-ts');
      expect(screen.getByText('y')).not.toHaveAttribute('class');
      expect(markdown.querySelector('pre code')).toHaveAttribute('class', 'language-c++');
      // The item's own HTML sits inside the renderer's wrapper, which is the card's, not the item's.
      expect(markdown.querySelector('.codev-artifact-canvas-rendered')!.querySelectorAll('[class]')).toHaveLength(2);
    });

    it('keeps everything markdown writes', () => {
      const { container } = show({
        bodyMarkdown: [
          '# h1', '## h2', '### h3', '#### h4', '##### h5', '###### h6',
          '',
          'A *soft* and **strong** line with ~~gone~~ and `code`,  ',
          'broken here.',
          '',
          '---',
          '',
          '> quoted',
          '',
          '- one',
          '  - nested',
          '',
          '3. three',
          '4. four',
          '',
          '[a link](https://example.com/page "Link title") and ![remote](https://example.com/x.png "Image title")',
          '',
          '```ts',
          'const wide = 1;',
          '```',
          '',
          '| a | b |',
          '|---|--:|',
          '| 1 | 2 |',
          '',
          '<details><summary>More</summary><div><span>inside</span> <kbd>Ctrl</kbd> H<sub>2</sub>O x<sup>2</sup> <del>old</del></div></details>',
        ].join('\n'),
      });
      for (const level of [1, 2, 3, 4, 5, 6]) {
        expect(screen.getByRole('heading', { level, name: `h${level}` })).toBeInTheDocument();
      }
      for (const tag of ['em', 's', 'strong', 'code', 'br', 'hr', 'blockquote', 'ul', 'li', 'pre', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'details', 'summary', 'div', 'span', 'kbd', 'sub', 'sup', 'del']) {
        expect(container.querySelector(tag), tag).not.toBeNull();
      }
      expect(container.querySelector('ul ul li')).toHaveTextContent('nested');
      expect(container.querySelector('ol')).toHaveAttribute('start', '3');
      const link = screen.getByRole('link', { name: 'a link' });
      expect(link).toHaveAttribute('href', 'https://example.com/page');
      expect(link).toHaveAttribute('title', 'Link title');
      const image = screen.getByRole('img', { name: 'remote' });
      expect(image).toHaveAttribute('src', 'https://example.com/x.png');
      expect(image).toHaveAttribute('title', 'Image title');
      const code = container.querySelector('pre code');
      expect(code).toHaveClass('language-ts');
      // A wide code block stays scrollable by keyboard, and blocks stay focusable, as markdown makes them.
      expect(code).toHaveAttribute('tabindex', '0');
      expect(container.querySelector('pre')).toHaveAttribute('tabindex', '0');
      expect(screen.getByRole('columnheader', { name: 'b' })).toHaveAttribute('align', 'right');
      // The canvas's own row hooks are not part of a decision card.
      expect(container.querySelector('[data-line], [data-row]')).toBeNull();
    });
  });

  it('leaves an http(s) image to the browser, as before', () => {
    show({ bodyMarkdown: '![remote](https://example.com/shot.png)' });
    expect(screen.getByRole('img', { name: 'remote' })).toHaveAttribute('src', 'https://example.com/shot.png');
    expect(host.image).not.toHaveBeenCalled();
  });

  it('shows an http(s) image the browser refuses as not loaded, not as a broken image', () => {
    // Mixed content inside an https IDE, a Tower URL answering 401 without the key, a 404 (spec 1963).
    show({ bodyMarkdown: '![remote](https://example.com/gone.png) ![kept](https://example.com/ok.png)' });
    fireEvent.error(screen.getByRole('img', { name: 'remote' }));
    const note = screen.getByText('Image not loaded').parentElement;
    expect(note).toHaveTextContent('Image not loaded remote https://example.com/gone.png');
    expect(note).toHaveAttribute('title', 'The browser could not load this image from its address.');
    expect(screen.queryByRole('img', { name: 'remote' })).toBeNull();
    expect(screen.getByRole('img', { name: 'kept' })).toHaveAttribute('src', 'https://example.com/ok.png');
    expect(host.image).not.toHaveBeenCalled();
  });

  it('stops listening for a remote image\'s error once the markdown changes', () => {
    const { rerender } = show({ bodyMarkdown: '![first](https://example.com/one.png)' });
    const first = screen.getByRole('img', { name: 'first' });
    const parent = first.parentElement!;
    mockUseDecisions.mockReturnValue({ state: { status: 'ready', document: makeDocument({ bodyMarkdown: '![second](https://example.com/two.png)' }) }, applyDocument: () => {} });
    rerender(<DecisionsView host={host} isActive />);
    expect(first.isConnected).toBe(false);
    // A late error on the old, detached image finds no listener: it is not replaced by a note.
    fireEvent.error(first);
    expect(first.parentElement).toBe(parent);
    expect(screen.getByRole('img', { name: 'second' })).toBeInTheDocument();
  });

  it('revokes the object URL when the markdown changes and when the card goes', async () => {
    const { rerender, unmount } = show({ bodyMarkdown: '![first](first.png)' });
    await waitFor(() => expect(screen.getByRole('img', { name: 'first' })).toHaveAttribute('src', 'blob:http://dashboard.test/1'));

    mockUseDecisions.mockReturnValue({ state: { status: 'ready', document: makeDocument({ bodyMarkdown: '![second](second.png)' }) }, applyDocument: () => {} });
    rerender(<DecisionsView host={host} isActive />);
    expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:http://dashboard.test/1');
    await waitFor(() => expect(screen.getByRole('img', { name: 'second' })).toHaveAttribute('src', 'blob:http://dashboard.test/2'));

    unmount();
    expect(revokeObjectURL).toHaveBeenLastCalledWith('blob:http://dashboard.test/2');
    expect(revokeObjectURL).toHaveBeenCalledTimes(2);
  });

  it('keeps the loaded image, and the link rule, through a re-render with the same markdown', async () => {
    const bodyMarkdown = '![same](same.png) [guide](codev/guide.md)';
    const { rerender } = show({ bodyMarkdown });
    const image = screen.getByRole('img', { name: 'same' });
    await waitFor(() => expect(image).toHaveAttribute('src', 'blob:http://dashboard.test/1'));

    // A fresh document with the same item, as each poll or a draft keystroke re-renders the card.
    mockUseDecisions.mockReturnValue({ state: { status: 'ready', document: makeDocument({ bodyMarkdown }) }, applyDocument: () => {} });
    rerender(<DecisionsView host={host} isActive />);
    expect(screen.getByRole('img', { name: 'same' })).toHaveAttribute('src', 'blob:http://dashboard.test/1');
    expect(screen.getByText('guide').closest('a')).not.toHaveAttribute('href');
    expect(host.image).toHaveBeenCalledOnce();
    expect(revokeObjectURL).not.toHaveBeenCalled();
  });

  it('abandons a load still in flight when the card goes, and ignores its late reply', async () => {
    let respond!: (result: DecisionImageResult) => void;
    host.image.mockReturnValueOnce(new Promise(resolve => { respond = resolve; }));
    const { unmount } = show({ bodyMarkdown: '![slow](slow.png)' });
    const signal = host.image.mock.calls[0][1];
    unmount();
    expect(signal.aborted).toBe(true);
    respond(imageResult());
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  describe('clicking an image', () => {
    it('hands a loaded workspace image to the host to show full size', async () => {
      show({ bodyMarkdown: '![Stacked](stacked.svg)' });
      const image = screen.getByRole('img', { name: 'Stacked' });
      await waitFor(() => expect(image).toHaveAttribute('src', 'blob:http://dashboard.test/1'));

      fireEvent.click(image);
      expect(host.showImage).toHaveBeenCalledExactlyOnceWith({ src: 'blob:http://dashboard.test/1', alt: 'Stacked' });
    });

    it('hands an http(s) image to the host as it is', () => {
      show({ bodyMarkdown: '![remote](https://example.com/shot.png)' });
      fireEvent.click(screen.getByRole('img', { name: 'remote' }));
      expect(host.showImage).toHaveBeenCalledExactlyOnceWith({ src: 'https://example.com/shot.png', alt: 'remote' });
    });

    it('follows the link around an image instead', () => {
      show({ bodyMarkdown: '[![remote](https://example.com/shot.png)](https://example.com/page)' });
      fireEvent.click(screen.getByRole('img', { name: 'remote' }));
      expect(host.openExternal).toHaveBeenCalledExactlyOnceWith('https://example.com/page');
      expect(host.showImage).not.toHaveBeenCalled();
    });

    it('does nothing for an image still loading', () => {
      host.image.mockReturnValueOnce(new Promise(() => {}));
      show({ bodyMarkdown: '![pending](pending.png)' });
      fireEvent.click(screen.getByRole('img', { name: 'pending' }));
      expect(host.showImage).not.toHaveBeenCalled();
    });
  });

  // #2084: an object URL is of the page's origin, so an SVG opened from one as a page ("Open image
  // in new tab") would run its scripts as the dashboard. A data: URL opens in an origin of its own.
  describe('an SVG (#2084)', () => {
    const SVG = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';
    const SVG_DATA_URL = `data:image/svg+xml;base64,${btoa(SVG)}`;

    beforeEach(() => {
      host.image.mockImplementation(async () => ({ kind: 'image', blob: new Blob([SVG], { type: 'image/svg+xml' }) }));
    });

    it('shows a workspace SVG from a data: URL, never an object URL, and shows it full size from there', async () => {
      show({ bodyMarkdown: '![Stacked](stacked.svg)' });
      const image = screen.getByRole('img', { name: 'Stacked' });
      await waitFor(() => expect(image).toHaveAttribute('src', SVG_DATA_URL));
      expect(createObjectURL).not.toHaveBeenCalled();

      fireEvent.click(image);
      expect(host.showImage).toHaveBeenCalledExactlyOnceWith({ src: SVG_DATA_URL, alt: 'Stacked' });
      cleanup();
      expect(revokeObjectURL).not.toHaveBeenCalled();
    });

    it('treats an SVG type with parameters as an SVG too', async () => {
      host.image.mockImplementation(async () => ({ kind: 'image', blob: new Blob([SVG], { type: 'Image/SVG+XML; charset=utf-8' }) }));
      show({ bodyMarkdown: '![Stacked](stacked.svg)' });
      const image = screen.getByRole('img', { name: 'Stacked' });
      await waitFor(() => expect(image.getAttribute('src')).toMatch(/^data:image\/svg\+xml;/));
      expect(createObjectURL).not.toHaveBeenCalled();
      fireEvent.click(image);
      expect(host.showImage).toHaveBeenCalledOnce();
    });

    it('shows a note when the SVG cannot be read', async () => {
      vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(function (this: FileReader) {
        queueMicrotask(() => this.onerror?.(new ProgressEvent('error') as ProgressEvent<FileReader>));
      });
      show({ bodyMarkdown: '![Stacked](stacked.svg)' });
      const note = await screen.findByText('Image not loaded');
      expect(note.parentElement).toHaveAttribute('title', 'The view could not read this image.');
      expect(screen.queryByRole('img', { name: 'Stacked' })).toBeNull();
    });
  });
});
