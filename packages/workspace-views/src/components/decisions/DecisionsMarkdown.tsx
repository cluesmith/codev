import { useCallback, useLayoutEffect, useMemo, useRef } from 'react';
import type { MouseEvent } from 'react';
import DOMPurify from 'dompurify';
import { renderMarkdown } from '@cluesmith/codev-artifact-canvas';
import type { DecisionsViewHost } from '../../host.js';
import { useHost } from './HostContext.js';

const EXTERNAL_LINK_RE = /^https?:\/\//i;
const SVG_TYPE = 'image/svg+xml';
/** How a workspace SVG's source begins: {@link readAsDataUrl}'s URL of its bytes. */
const SVG_DATA_URL_PREFIX = `data:${SVG_TYPE};`;

/** Whether a type is SVG's, with or without parameters such as a charset: an SVG must never be missed. */
function isSvgType(type: string): boolean {
  return type.split(';')[0].trim().toLowerCase() === SVG_TYPE;
}

/**
 * One handler for every link and image the markdown renders, since item bodies are injected HTML:
 * an http(s) link goes to the host's `openExternal`, any other link is inert, an image (outside a
 * link) that has loaded goes to the host's `showImage`, and the page never navigates away. It sits
 * on the markdown itself, so the rule holds wherever a card is shown (the Decisions view, or the
 * Tower page's Machine list).
 */
function handleLinkClick(host: DecisionsViewHost, event: MouseEvent<HTMLDivElement>) {
  if (!(event.target instanceof Element)) return;
  const anchor = event.target.closest('a');
  if (!anchor) {
    if (event.target instanceof HTMLImageElement) {
      // An image still loading has no source yet; a workspace image shows from its object URL,
      // or an SVG from its data: URL.
      const src = event.target.getAttribute('src') ?? '';
      if (EXTERNAL_LINK_RE.test(src) || src.startsWith('blob:') || src.startsWith(SVG_DATA_URL_PREFIX)) {
        host.showImage?.({ src, alt: event.target.alt });
      }
    }
    return;
  }
  // The view decides every link (host.ts, Links): the page never follows one, and the click stops
  // here so a webview's own link handling does not open it a second time.
  event.preventDefault();
  event.stopPropagation();
  const href = anchor.getAttribute('href')?.trim() ?? '';
  if (EXTERNAL_LINK_RE.test(href)) host.openExternal?.(href);
}

/** Where an image the browser must not load itself keeps its source until the tab loads it. */
const PARKED_SRC = 'data-decisions-src';
const URL_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;
/** The longest source a not-loaded note shows; a `data:` URL can run to megabytes. */
const MAX_SHOWN_SOURCE = 200;

/**
 * What a decision item may hold: what markdown writes, and nothing else. The renderer's own
 * sanitizer pass keeps far more (`<style>`, SVG, media, `style` attributes), any of which could
 * restyle the page or make the browser fetch a URL by itself; this second pass names what is
 * allowed rather than what is not, so `<img src>` is the only attribute left that fetches, and the
 * image rule below is the whole rule (R19a). DOMPurify still refuses dangerous URLs in `href`/`src`.
 * Elements outside the list are dropped with their text kept, except those whose text is never
 * content (`<style>`, `<svg>`, `<script>`, media, …), which go whole.
 */
const ITEM_HTML = {
  ALLOWED_TAGS: [
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'br', 'hr', 'em', 'strong', 's', 'del', 'code', 'pre',
    'blockquote', 'ul', 'ol', 'li', 'a', 'img', 'table', 'caption', 'thead', 'tbody', 'tfoot', 'tr',
    'th', 'td', 'details', 'summary', 'kbd', 'sub', 'sup', 'span', 'div',
  ],
  // `tabindex`: markdown makes blocks and a fenced code block focusable, so a wide line scrolls by
  // keyboard. `start`: a list that begins at 3. `align`: a table column's alignment (see below).
  ALLOWED_ATTR: ['href', 'src', 'alt', 'title', 'class', 'colspan', 'rowspan', 'align', 'start', 'tabindex'],
  ALLOW_DATA_ATTR: false,
};

/**
 * The one class markdown writes: a fenced code block's language (`language-ts`), on `<code>`. Any
 * other class is dropped, so an item cannot take one of the page's own (a fixed, full-screen
 * dialog backdrop, say) and dress up as the page.
 */
const LANGUAGE_CLASS_RE = /^language-/;

/** A table cell's alignment as markdown writes it (`|--:|` → `style="text-align:right"`). */
const CELL_ALIGN_RE = /^\s*text-align\s*:\s*(left|center|right)\s*;?\s*$/i;

/**
 * #2155: what rendering item markdown without a DOM throws (a server render). The DOM is what parses
 * and sanitizes the markdown, so without one there is nothing safe to show: never the markdown
 * unsanitized (DOMPurify returns its input unchanged where it has no DOM), and never an empty card
 * that looks loaded. Importing the views needs no DOM; only rendering does.
 */
const BROWSER_ONLY =
  'workspace-views: the views render only in a browser: they need its DOM to sanitize item markdown, ' +
  'and there is none here (a server render?). Mount them on the client: in a server-rendering ' +
  'framework, from a client component that is not rendered on the server.';

/**
 * The item markdown as HTML, through {@link ITEM_HTML}, with every image source that is not an
 * http(s) URL parked in {@link PARKED_SRC}: the browser would resolve a workspace path against the
 * page's own URL, which does not serve workspace files (the host's `image` does), and must not show
 * a `data:` image at all. An http(s) image loads as the browser would (#1938): on the local page
 * that fetches the third-party URL; under Codev Cloud the page's `img-src 'self'` refuses it.
 * Parsed in inert documents, so nothing loads before the source is parked.
 */
function decisionsHtml(source: string): string {
  if (typeof DOMParser === 'undefined') throw new Error(BROWSER_ONLY);
  const rendered = new DOMParser().parseFromString(renderMarkdown(source), 'text/html');
  // Alignment survives the pass as `align`, since no `style` attribute does.
  for (const cell of rendered.body.querySelectorAll('th[style], td[style]')) {
    const align = CELL_ALIGN_RE.exec(cell.getAttribute('style') ?? '')?.[1];
    if (align) cell.setAttribute('align', align.toLowerCase());
  }
  const page = new DOMParser().parseFromString(DOMPurify.sanitize(rendered.body.innerHTML, ITEM_HTML), 'text/html');
  for (const element of page.body.querySelectorAll('[class]')) {
    const kept = element.localName === 'code' ? [...element.classList].filter(name => LANGUAGE_CLASS_RE.test(name)) : [];
    if (kept.length > 0) element.className = kept.join(' ');
    else element.removeAttribute('class');
  }
  for (const image of page.querySelectorAll('img')) {
    const src = image.getAttribute('src')?.trim() ?? '';
    if (EXTERNAL_LINK_RE.test(src)) continue;
    image.removeAttribute('src');
    image.setAttribute(PARKED_SRC, src);
  }
  return page.body.innerHTML;
}

/** The workspace path an image source names, or null for a URL of any other kind. */
function workspaceImagePath(src: string): string | null {
  if (src === '' || src.startsWith('//') || URL_SCHEME_RE.test(src)) return null;
  try {
    // The source is a URL reference: a `?query` or `#fragment` is not part of the file name, and the
    // renderer percent-encodes the rest (`my shot.png` → `my%20shot.png`), so the file is the decoded path.
    return decodeURIComponent(src.replace(/[?#].*$/s, ''));
  } catch {
    return null;
  }
}

/**
 * The `data:` URL of a workspace SVG's bytes, which the view shows it from instead of an object URL
 * (#2084). An object URL belongs to the page's origin, so the SVG opened from it as a page ("Open
 * image in new tab") would run its scripts as the page: on the dashboard, Tower's origin, which
 * holds Tower's key. A `data:` URL opens in an origin of its own, and no page can open one.
 */
function readAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error ?? new Error('The image could not be read.'));
    reader.readAsDataURL(blob);
  });
}

/** Put a note in place of an image that was not loaded: its alt text and its source as written. */
function showNotLoaded(image: HTMLImageElement, source: string, reason: string) {
  const note = document.createElement('span');
  note.className = 'decisions-image-missing';
  note.title = reason;
  const label = document.createElement('span');
  label.className = 'decisions-image-missing-label';
  label.textContent = 'Image not loaded';
  const path = document.createElement('code');
  path.textContent = source.length > MAX_SHOWN_SOURCE ? `${source.slice(0, MAX_SHOWN_SOURCE)}…` : source;
  note.append(label, image.alt ? ` ${image.alt} ` : ' ', path);
  image.replaceWith(note);
}

/**
 * The shared markdown renderer, with the view's rules applied to what it renders. An http(s) link
 * opens in a new tab and any other link loses its `href`, so the rule also holds for a
 * middle-click, the context menu or the keyboard. An http(s) image loads as the browser would, and
 * one it refuses becomes a note; any
 * other image source is a workspace path the host's `image` loads and the view shows as an object
 * URL, revoked when the markdown changes or leaves (an SVG as a `data:` URL, see
 * {@link readAsDataUrl}), or it is a note saying the image was not loaded.
 */
export function DecisionsMarkdown({ source }: { source: string }) {
  const host = useHost();
  const ref = useRef<HTMLDivElement>(null);
  // One object per source: React 19 compares this prop by identity and re-sets the HTML whenever
  // it changes, which would wipe what the effect below did while the effect does not run again.
  const markup = useMemo(() => ({ __html: decisionsHtml(source) }), [source]);
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    for (const anchor of root.querySelectorAll('a')) {
      const href = anchor.getAttribute('href')?.trim() ?? '';
      if (EXTERNAL_LINK_RE.test(href)) {
        anchor.target = '_blank';
        anchor.rel = 'noopener noreferrer';
      } else {
        anchor.removeAttribute('href');
      }
    }
    const controller = new AbortController();
    const objectUrls: string[] = [];
    // An http(s) image the browser refuses (mixed content, a 401 or 404, not an image) is a note,
    // not a broken image. Its error is queued as a task, so a listener added here, in the commit
    // that inserted it, does not miss it.
    for (const image of root.querySelectorAll<HTMLImageElement>(`img:not([${PARKED_SRC}])`)) {
      const src = image.getAttribute('src') ?? '';
      if (!EXTERNAL_LINK_RE.test(src)) continue;
      image.addEventListener('error', () => showNotLoaded(image, src, 'The browser could not load this image from its address.'), { once: true, signal: controller.signal });
    }
    for (const image of root.querySelectorAll<HTMLImageElement>(`img[${PARKED_SRC}]`)) {
      const written = image.getAttribute(PARKED_SRC) ?? '';
      const path = workspaceImagePath(written);
      if (path === null) {
        showNotLoaded(image, written, 'Only an http(s) URL or a path in the workspace is shown.');
        continue;
      }
      void host.image(path, controller.signal).then(async result => {
        if (controller.signal.aborted) return;
        if (result.kind === 'not-loaded') {
          showNotLoaded(image, path, result.message);
          return;
        }
        let url: string;
        if (isSvgType(result.blob.type)) {
          try {
            url = await readAsDataUrl(result.blob);
          } catch {
            if (!controller.signal.aborted) showNotLoaded(image, path, 'The view could not read this image.');
            return;
          }
          if (controller.signal.aborted) return;
        } else {
          url = URL.createObjectURL(result.blob);
          objectUrls.push(url);
        }
        // A file that is not an image and a page whose content policy refuses `blob:` images both
        // land here; the browser does not say which, so the tooltip claims neither.
        image.addEventListener('error', () => showNotLoaded(image, path, 'The browser did not show this image.'), { once: true });
        image.src = url;
      });
    }
    return () => {
      controller.abort();
      for (const url of objectUrls) URL.revokeObjectURL(url);
    };
  }, [markup, host]);
  const onClick = useCallback((event: MouseEvent<HTMLDivElement>) => handleLinkClick(host, event), [host]);
  return (
    <div ref={ref} className="decisions-markdown" onClick={onClick}>
      <div className="codev-artifact-canvas-rendered" dangerouslySetInnerHTML={markup} />
    </div>
  );
}
