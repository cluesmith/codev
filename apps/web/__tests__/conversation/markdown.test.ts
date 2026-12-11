/**
 * Spec 2136, phase 6: the agent's text as markdown, and each of R5.4's safety rules.
 */

import { describe, expect, it } from 'vitest';
import { isAllowedLink, markdownLineText, renderMarkdown, sanitizeRendered } from '../../src/conversation/markdown';

function draw(text: string): HTMLDivElement {
  const holder = document.createElement('div');
  holder.innerHTML = renderMarkdown(text);
  return holder;
}

describe('markdown: what is drawn', () => {
  it('draws headings, lists, block quotes, emphasis, inline code and rules', () => {
    const html = draw('# One\n## Two\n\n- a\n- b\n\n1. c\n\n> quoted\n\n*em* **strong** `code`\n\n---');
    expect(html.querySelector('h1')?.textContent).toBe('One');
    expect(html.querySelector('h2')?.textContent).toBe('Two');
    expect([...html.querySelectorAll('ul > li')].map(li => li.textContent)).toEqual(['a', 'b']);
    expect(html.querySelector('ol > li')?.textContent).toBe('c');
    expect(html.querySelector('blockquote')?.textContent?.trim()).toBe('quoted');
    expect(html.querySelector('em')?.textContent).toBe('em');
    expect(html.querySelector('strong')?.textContent).toBe('strong');
    expect(html.querySelector('p > code')?.textContent).toBe('code');
    expect(html.querySelector('hr')).not.toBeNull();
  });

  it('draws a fenced code block as code in its own focusable box, keeping its language class', () => {
    const html = draw('```ts\nconst x = 1;\n```\n\n    indented');
    const [fenced, indented] = html.querySelectorAll('pre');
    expect(fenced.getAttribute('tabindex')).toBe('0');
    expect(fenced.querySelector('code')?.className).toBe('language-ts');
    expect(fenced.textContent).toBe('const x = 1;\n');
    expect(indented.getAttribute('tabindex')).toBe('0');
  });

  it('draws a table in its own focusable box, alignment as `align`, and no `style` anywhere', () => {
    const html = draw('| a | b |\n|---|--:|\n| 1 | 2 |');
    const box = html.querySelector('div.cv-md-table');
    expect(box?.getAttribute('tabindex')).toBe('0');
    expect(box?.querySelector('table th')?.textContent).toBe('a');
    expect([...html.querySelectorAll('td')].map(td => td.getAttribute('align'))).toEqual([null, 'right']);
    expect(html.querySelector('[style]')).toBeNull();
  });
});

describe('markdown: line breaks and closed lines', () => {
  it('keeps a single line break inside a paragraph as a break', () => {
    const html = draw('first line\nsecond line');
    expect(html.querySelectorAll('p')).toHaveLength(1);
    expect(html.querySelector('p br')).not.toBeNull();
  });

  it.each([
    ['## Summary', 'Summary'],
    ['- **First** item', 'First item'],
    ['1. Step `one`', 'Step one'],
    ['> quoted [link](https://x.test)', 'quoted link'],
    ['Plain <b>tag</b>', 'Plain <b>tag</b>'],
    ['![chart](https://x.test/c.png)', 'Image: chart'],
  ])('reads %s as %s on a closed line', (line, expected) => {
    expect(markdownLineText(line)).toBe(expected);
  });
});

describe('markdown: raw HTML is text (R5.4)', () => {
  it('shows tags as text and interprets none', () => {
    const html = draw('Raw <b>bold</b> <script>alert(1)</script> <img src="https://x.test/a.png" onerror="alert(1)">\n\n<div onclick="x()">block</div>');
    expect(html.querySelector('b, script, img, [onclick], [onerror]')).toBeNull();
    expect(html.textContent).toContain('<b>bold</b>');
    expect(html.textContent).toContain('<script>alert(1)</script>');
    expect(html.textContent).toContain('<div onclick="x()">block</div>');
  });
});

describe('markdown: links (R5.4)', () => {
  it.each(['https://example.test/a', 'http://example.test/b', 'mailto:someone@example.test'])('links %s, in a new tab without opener access', href => {
    const anchor = draw(`[go](${href})`).querySelector('a');
    expect(anchor?.getAttribute('href')).toBe(href);
    expect(anchor?.getAttribute('target')).toBe('_blank');
    expect(anchor?.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it.each([
    'javascript:alert(1)',
    'JAVASCRIPT:alert(1)',
    'java&#115;cript:alert(1)',
    'vbscript:msgbox(1)',
    'data:text/html,<b>x</b>',
    'file:///etc/passwd',
    'relative/path.md',
    '/rooted/path',
    '#fragment',
  ])('shows [text](%s) as the text written, not a link', href => {
    const html = draw(`[go](${href})`);
    expect(html.querySelector('a')).toBeNull();
    expect(html.textContent).toContain('[go](');
  });

  it('links an autolink only for an allowed scheme', () => {
    expect(draw('<https://example.test>').querySelector('a')?.getAttribute('href')).toBe('https://example.test');
    expect(draw('<javascript:alert(1)>').querySelector('a')).toBeNull();
  });

  it('makes no link of a bare URL or a file name', () => {
    expect(draw('see https://example.test and build.sh').querySelector('a')).toBeNull();
  });

  it('isAllowedLink admits http, https and mailto only', () => {
    expect(['https://a', 'http://a', 'mailto:a', ' HTTPS://a'].every(isAllowedLink)).toBe(true);
    expect(['javascript:a', 'data:a', 'ftp://a', 'a.md', ''].some(isAllowedLink)).toBe(false);
  });
});

describe('markdown: images (R5.4)', () => {
  it('draws an image as a link to its source, named by its alt text, and loads nothing', () => {
    const html = draw('![a chart](https://images.example.test/chart.png "Title")');
    expect(html.querySelector('img')).toBeNull();
    const anchor = html.querySelector('a.cv-md-image');
    expect(anchor?.getAttribute('href')).toBe('https://images.example.test/chart.png');
    expect(anchor?.textContent).toBe('Image: a chart');
    expect(anchor?.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('names an image with no alt text by its source', () => {
    expect(draw('![](https://images.example.test/x.png)').querySelector('a')?.textContent).toBe('Image: https://images.example.test/x.png');
  });

  it('shows an image with a scheme a link may not open as text', () => {
    const html = draw('![x](data:image/png;base64,AAAA) ![y](javascript:alert(1))');
    expect(html.querySelector('a, img')).toBeNull();
    expect(html.textContent).toContain('![x](data:image/png;base64,AAAA)');
  });
});

describe('the second guard over the HTML', () => {
  function clean(html: string): HTMLDivElement {
    const holder = document.createElement('div');
    holder.innerHTML = sanitizeRendered(html);
    return holder;
  }

  it('drops tags markdown does not write, with their dangerous content', () => {
    const html = clean('<p>ok</p><img src="https://x.test/a.png"><script>alert(1)</script><style>body{}</style><iframe src="https://x.test"></iframe><svg><circle/></svg><form><input></form>');
    expect(html.querySelector('img, script, style, iframe, svg, form, input')).toBeNull();
    expect(html.querySelector('p')?.textContent).toBe('ok');
  });

  it('drops attributes markdown does not write', () => {
    const html = clean('<p onclick="x()" style="color:red" id="page" data-x="1">ok</p>');
    const paragraph = html.querySelector('p')!;
    expect([...paragraph.attributes].map(attribute => attribute.name)).toEqual([]);
  });

  it('turns a link whose scheme may not open into its text, and fixes every link\'s target', () => {
    const html = clean('<a href="javascript:alert(1)">bad</a> <a href="https://ok.test" target="_self">good</a> <a>none</a>');
    expect([...html.querySelectorAll('a')].map(anchor => anchor.getAttribute('href'))).toEqual(['https://ok.test']);
    const good = html.querySelector('a')!;
    expect(good.getAttribute('target')).toBe('_blank');
    expect(good.getAttribute('rel')).toBe('noopener noreferrer');
    expect(html.textContent).toContain('bad');
    expect(html.textContent).toContain('none');
  });

  it('keeps only the classes the renderer writes', () => {
    const html = clean('<pre><code class="language-ts evil">x</code></pre><div class="cv-md-table cv-item"><table><tr><td class="x">1</td></tr></table></div><p class="cv-item">p</p>');
    expect(html.querySelector('code')?.className).toBe('language-ts');
    expect(html.querySelector('div')?.className).toBe('cv-md-table');
    expect(html.querySelector('td')?.hasAttribute('class')).toBe(false);
    expect(html.querySelector('p')?.hasAttribute('class')).toBe(false);
  });
});
