/**
 * The agent's recorded text as markdown (Spec 2136, R5.4): CommonMark plus tables and fenced code.
 *
 * Deliberately NOT `@cluesmith/codev-artifact-canvas`'s `renderMarkdown`, although apps/web depends on
 * that package: it turns raw HTML on on purpose (#1042, with DOMPurify as its only guard) and stamps the
 * canvas's review attributes, while R5.4 forbids interpreting raw HTML. Do not merge the two.
 *
 * The rules, each enforced here and tested:
 * - raw HTML in the text is shown as text (`html: false`), never interpreted;
 * - a link opens only for `http`, `https` and `mailto`, in a new tab without opener access; any other
 *   destination (`javascript:`, `data:`, a relative path) is shown as the text that was written;
 * - an image is drawn as a link to its source, never loaded;
 * - bare URLs are not turned into links (`linkify` off: it would make `build.sh` a link to a host);
 * - nothing needs `eval` (R12.3).
 *
 * A single line break inside a paragraph is kept as a break (`breaks`, which CommonMark allows a
 * renderer to choose): the terminal shows each line the agent wrote, messages are written in lines,
 * and the live card's plain text (R6) gives way to this without its lines joining up.
 *
 * The HTML markdown-it writes then passes DOMPurify with a list of the tags and attributes markdown
 * writes and nothing else, a second guard, and a last pass fixes every link's target and scheme.
 */

import MarkdownIt from 'markdown-it';
import DOMPurify from 'dompurify';

/** The schemes a link may open (R5.4). */
const LINK_SCHEME = /^(https?:|mailto:)/i;

export function isAllowedLink(href: string): boolean {
  return LINK_SCHEME.test(href.trim());
}

const md = new MarkdownIt({ html: false, linkify: false, typographer: false, breaks: true });
// A destination that fails this is left as the text written (markdown-it's own rule for an invalid link).
md.validateLink = isAllowedLink;

md.renderer.rules.link_open = (tokens, index, options, _env, self) => {
  tokens[index].attrSet('target', '_blank');
  tokens[index].attrSet('rel', 'noopener noreferrer');
  return self.renderToken(tokens, index, options);
};

// An image is a link to its source, named by its alt text; nothing is fetched.
md.renderer.rules.image = (tokens, index) => {
  const token = tokens[index];
  const src = token.attrGet('src') ?? '';
  const alt = token.children === null ? token.content : md.renderer.renderInlineAsText(token.children, md.options, {});
  const label = md.utils.escapeHtml(`Image: ${alt === '' ? src : alt}`);
  return `<a href="${md.utils.escapeHtml(src)}" target="_blank" rel="noopener noreferrer" class="cv-md-image">${label}</a>`;
};

// A fenced or indented code block scrolls sideways in its own box, so it takes keyboard focus.
const fence = md.renderer.rules.fence!;
md.renderer.rules.fence = (tokens, index, options, env, self) =>
  fence(tokens, index, options, env, self).replace(/^<pre>/, '<pre tabindex="0">');
const codeBlock = md.renderer.rules.code_block!;
md.renderer.rules.code_block = (tokens, index, options, env, self) =>
  codeBlock(tokens, index, options, env, self).replace(/^<pre>/, '<pre tabindex="0">');

// A table scrolls sideways in its own box too.
md.renderer.rules.table_open = () => '<div class="cv-md-table" tabindex="0"><table>\n';
md.renderer.rules.table_close = () => '</table></div>\n';

/** What may leave the sanitizer: what the rules above write, and nothing else. */
const ALLOWED = {
  ALLOWED_TAGS: [
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'br', 'hr', 'em', 'strong', 's', 'code', 'pre', 'blockquote',
    'ul', 'ol', 'li', 'a', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'div',
  ],
  ALLOWED_ATTR: ['href', 'target', 'rel', 'class', 'start', 'align', 'tabindex'],
  ALLOW_DATA_ATTR: false,
};

/** A table cell's alignment as markdown-it writes it (`style="text-align:right"`). */
const CELL_ALIGN = /^\s*text-align\s*:\s*(left|center|right)\s*;?\s*$/i;

/** The classes the rules above write; any other is dropped. */
function keptClasses(element: Element): string[] {
  const names = [...element.classList];
  switch (element.localName) {
    case 'code':
      return names.filter(name => /^language-[\w-]+$/.test(name));
    case 'a':
      return names.filter(name => name === 'cv-md-image');
    case 'div':
      return names.filter(name => name === 'cv-md-table');
    default:
      return [];
  }
}

/** The text as sanitized HTML, ready to set as an element's content. */
export function renderMarkdown(text: string): string {
  return sanitizeRendered(md.render(text));
}

/** Markers that open a block (a heading, a list item, a quote), as a closed line drops them. */
const BLOCK_MARKERS = /^(?:\s{0,3}(?:#{1,6}\s+|[-*+]\s+|\d{1,9}[.)]\s+|>\s?))+/;

/**
 * One line of markdown as the plain text it reads as: a closed reply's line (R5.14) shows "Summary",
 * not "## Summary", and "First line", not "**First** line".
 */
export function markdownLineText(line: string): string {
  const inline = line.replace(BLOCK_MARKERS, '');
  const template = document.createElement('template');
  template.innerHTML = md.renderInline(inline);
  return (template.content.textContent ?? '').trim();
}

/**
 * The second guard over markdown-it's HTML: only the tags and attributes it writes, only the classes
 * the rules above write, and every link opening only an allowed scheme in a new tab without opener
 * access. `style` never survives (it would break a content policy without `unsafe-inline`), so a
 * cell's alignment moves to `align` first. Parsed in an inert template, so nothing loads. Exported
 * for its tests, which hand it HTML markdown-it would never write.
 */
export function sanitizeRendered(html: string): string {
  const template = document.createElement('template');
  template.innerHTML = html;
  for (const cell of template.content.querySelectorAll('th[style], td[style]')) {
    const align = CELL_ALIGN.exec(cell.getAttribute('style') ?? '')?.[1];
    if (align !== undefined) cell.setAttribute('align', align.toLowerCase());
  }
  const clean = DOMPurify.sanitize(template.innerHTML, { ...ALLOWED, RETURN_DOM_FRAGMENT: true });
  for (const element of clean.querySelectorAll('[class]')) {
    const kept = keptClasses(element);
    if (kept.length > 0) element.className = kept.join(' ');
    else element.removeAttribute('class');
  }
  for (const anchor of clean.querySelectorAll('a')) {
    const href = anchor.getAttribute('href') ?? '';
    if (!isAllowedLink(href)) {
      anchor.replaceWith(document.createTextNode(anchor.textContent ?? ''));
      continue;
    }
    anchor.setAttribute('target', '_blank');
    anchor.setAttribute('rel', 'noopener noreferrer');
  }
  const holder = document.createElement('div');
  holder.append(clean);
  return holder.innerHTML;
}
