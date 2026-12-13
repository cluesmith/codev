// @vitest-environment node
/**
 * Spec 2045 Phase 6: the pane bundle, built as the release builds it (`vite.pane.config.ts`), in
 * memory.
 *
 * - It is still one script and one stylesheet, with no `eval`, no `Function` constructor, no
 *   `data:` font and nothing from another host (Codev Cloud's CSP; Spec 2041's e2e check reads the
 *   served files the same way).
 * - No rule in its stylesheet can match an element of the Tower page: each requires a class the
 *   page never uses. The page loads the stylesheet whole, so a shared class name would restyle the
 *   page. The page's classes: its own stylesheet's class selectors (every class it sets, dynamic
 *   ones included, is one it styles) and every class written into its markup and scripts. The
 *   page's class rules are held the other way, against the bundle's classes, and no animation
 *   name is shared.
 * - Spec 2245: every custom property its stylesheet reads with no fallback is set in that same
 *   stylesheet, as the host page sets none of them (the conversation view's colours are the
 *   dashboard's index.css's, which the bundle does not load).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import type { Rollup } from 'vite';

const here = dirname(fileURLToPath(import.meta.url));
const WEB = join(here, '../..');
const TOWER_HTML = join(WEB, '../../packages/codev/templates/tower.html');

let files: Array<{ name: string; text: string }> = [];

beforeAll(async () => {
  const result = await build({
    configFile: join(WEB, 'vite.pane.config.ts'),
    root: WEB,
    logLevel: 'silent',
    build: { write: false },
  });
  const outputs = (Array.isArray(result) ? result : [result]) as Rollup.RollupOutput[];
  files = outputs.flatMap((out) => out.output).map((chunk) => ({
    name: chunk.fileName,
    text: chunk.type === 'chunk' ? chunk.code : typeof chunk.source === 'string' ? chunk.source : new TextDecoder().decode(chunk.source),
  }));
}, 120_000);

function file(name: string): string {
  const found = files.find((f) => f.name === name);
  if (!found) throw new Error(`The build has no ${name}: ${files.map((f) => f.name).join(', ')}`);
  return found.text;
}

function withoutComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

/** `list` split at its top-level commas (not those inside parentheses or brackets). */
function splitTop(list: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === ',' && depth === 0) {
      parts.push(list.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(list.slice(start).trim());
  return parts;
}

/** Every complex selector of a stylesheet's rules (not at-rules' preludes, nor keyframe steps). */
export function selectorParts(css: string): string[] {
  const parts: string[] = [];
  for (const match of withoutComments(css).matchAll(/([^{};]+)\{/g)) {
    const selector = match[1].trim().replace(/(["'])(?:\\.|(?!\1).)*\1/g, '""');
    if (selector.startsWith('@')) continue;
    // A keyframe's steps are not selectors.
    parts.push(...splitTop(selector).filter((part) => !/^(from|to|[\d.]+%)$/.test(part)));
  }
  return parts;
}

function closing(text: string, at: number): number {
  const open = text[at];
  const close = open === '(' ? ')' : ']';
  let depth = 0;
  for (let i = at; i < text.length; i++) {
    if (text[i] === open) depth++;
    else if (text[i] === close && --depth === 0) return i;
  }
  throw new Error(`Unbalanced selector: ${text}`);
}

/**
 * Whether `part` can only match an element (or an ancestor) carrying a class outside `classes`:
 * a class it requires (outside any parentheses), or an `:is()`/`:where()` none of whose
 * alternatives can match without one. Classes inside `:not()`, `:has()` and the like require nothing.
 */
export function needsClassOutside(part: string, classes: ReadonlySet<string>): boolean {
  let top = '';
  const groups: string[] = [];
  for (let i = 0; i < part.length; i++) {
    const c = part[i];
    if (c === '[' || c === '(') {
      const end = closing(part, i);
      if (c === '(' && /:(is|where|matches)$/.test(top)) groups.push(part.slice(i + 1, end));
      top += ' ';
      i = end;
      continue;
    }
    top += c;
  }
  for (const cls of top.matchAll(/\.(-?[A-Za-z_][\w-]*)/g)) {
    if (!classes.has(cls[1])) return true;
  }
  return groups.some((group) => splitTop(group).every((alternative) => needsClassOutside(alternative, classes)));
}

/** Every class name a stylesheet's selectors name, anywhere in them. */
export function selectorClasses(css: string): Set<string> {
  const classes = new Set<string>();
  for (const part of selectorParts(css)) {
    for (const cls of part.replace(/\[[^\]]*\]/g, ' ').matchAll(/\.(-?[A-Za-z_][\w-]*)/g)) classes.add(cls[1]);
  }
  return classes;
}

/** Every class the Tower page uses: those its stylesheet styles, and those its markup and scripts write. */
export function pageClasses(html: string): Set<string> {
  const classes = new Set<string>();
  for (const style of html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)) {
    for (const cls of selectorClasses(style[1])) classes.add(cls);
  }
  const contexts = [
    ...[...html.matchAll(/class="([^"]*)"/g)].map((m) => m[1]),
    ...[...html.matchAll(/className\s*\+?=\s*([^;\n]*)/g)].map((m) => m[1]),
    ...[...html.matchAll(/classList\.\w+\(([^)]*)\)/g)].map((m) => m[1]),
  ];
  for (const context of contexts) {
    // Outside `${…}`: the words of the attribute. Inside, and in a script: only quoted literals.
    const literals = [...context.matchAll(/(['"`])([^'"`$]*)\1/g)].map((m) => m[2]);
    const words = context.startsWith('`') || /^['"]/.test(context.trim()) ? literals : [context.replace(/\$\{[^}]*\}/g, ' '), ...literals];
    for (const word of words.join(' ').split(/\s+/)) {
      if (/^-?[A-Za-z_][\w-]*$/.test(word)) classes.add(word);
    }
  }
  return classes;
}

describe('Spec 2045 Phase 6: the pane bundle', () => {
  it('is one script and one stylesheet', () => {
    expect(files.map((f) => f.name).sort()).toEqual(['machine-manager-pane.css', 'machine-manager-pane.js']);
  });

  it('has no eval, no Function constructor, no data: font and nothing from another host', () => {
    const js = file('machine-manager-pane.js');
    const css = file('machine-manager-pane.css');
    expect(js).not.toMatch(/\beval\s*\(/);
    expect(js).not.toMatch(/\bnew\s+Function\b/);
    expect(js).not.toMatch(/[^.\w$]Function\s*\(/);
    expect(css).not.toMatch(/data:[^)]*font/i);
    expect(css).not.toMatch(/@import/);
    // A url() in the stylesheet is relative: nothing from another host.
    for (const url of css.matchAll(/url\(\s*(['"]?)([^)'"]*)\1\s*\)/g)) {
      expect(url[2]).not.toMatch(/^(https?:)?\/\//);
    }
    // The script loads no module beside itself.
    expect(js).not.toMatch(/\bimport\s*\(/);
  });

  it('has no rule that can reach the Tower page, nor the page one that can reach the panel', () => {
    const html = readFileSync(TOWER_HTML, 'utf8');
    const page = pageClasses(html);
    // (Phase 8 removed Home's cards, and their classes with them.)
    expect(page.size).toBeGreaterThan(60);
    // A spot check that the page's classes are found: its tabs, its toasts, its dynamic states, the
    // Machine view's escape hatch.
    for (const cls of ['machine-tab-panel', 'toast', 'peer-row--marked', 'running', 'stopped', 'machine-hatch-list']) expect(page.has(cls)).toBe(true);
    const css = file('machine-manager-pane.css');
    const bundleParts = selectorParts(css);
    expect(bundleParts.length).toBeGreaterThan(300);
    expect(bundleParts.filter((part) => !needsClassOutside(part, page))).toEqual([]);
    // The page's class rules, against every class the bundle's stylesheet names. (Its rules for
    // elements alone, such as `button`, reach the panel by design: the panel sets what it needs.)
    const bundle = selectorClasses(css);
    expect(bundle.has('codev-machine')).toBe(true);
    const pageParts = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].flatMap((style) => selectorParts(style[1]));
    const pageClassParts = pageParts.filter((part) => /\.-?[A-Za-z_]/.test(part.replace(/\[[^\]]*\]/g, ' ')));
    expect(pageClassParts.length).toBeGreaterThan(60);
    expect(pageClassParts.filter((part) => !needsClassOutside(part, bundle))).toEqual([]);
    // Nor an animation of the same name, which would replace the page's.
    const keyframes = (text: string) => new Set([...text.matchAll(/@keyframes\s+([\w-]+)/g)].map((m) => m[1]));
    const pageKeyframes = keyframes(html);
    expect(pageKeyframes.has('pulse')).toBe(true);
    expect([...keyframes(css)].filter((name) => pageKeyframes.has(name))).toEqual([]);
  });

  it('sets every custom property its stylesheet reads with no fallback (Spec 2245)', () => {
    const css = withoutComments(file('machine-manager-pane.css'));
    const set = new Set([...css.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]));
    const read = new Set([...css.matchAll(/var\(\s*(--[\w-]+)\s*\)/g)].map((m) => m[1]));
    // Not vacuous: the pane's, the terminal's and the conversation view's properties are all read.
    for (const name of ['--bg-primary', '--text-secondary', '--conversation-prompt-bg', '--conversation-ask-text']) expect(read.has(name), name).toBe(true);
    expect([...read].filter((name) => !set.has(name)).sort()).toEqual([]);
  });

  it('judges a selector by the classes it requires', () => {
    const page = new Set(['active', 'toast']);
    expect(needsClassOutside('.xterm .composition-view.active', page)).toBe(true);
    expect(needsClassOutside('.toast.active', page)).toBe(false);
    expect(needsClassOutside('button', page)).toBe(false);
    expect(needsClassOutside(':is(.codev-machine-a,.codev-machine-b) p', page)).toBe(true);
    expect(needsClassOutside(':is(.codev-machine-a,.toast) p', page)).toBe(false);
    expect(needsClassOutside('.codev-machine :not(.toast)', page)).toBe(true);
    expect(needsClassOutside(':not(.codev-machine)', page)).toBe(false);
    expect(needsClassOutside('[data-x=".codev-machine"]', page)).toBe(false);
  });
});
