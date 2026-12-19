/**
 * Issue #2443: the Attention surface keeps each page's own colours and type unless its root opts in to the
 * issue's palette (`data-attention-palette="warm"`), which no host sets today. All the stylesheet does by
 * default is ring what has the focus, in the page's own focus colour.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const SRC = join(here, '../src');
const ATTENTION_CSS = readFileSync(join(SRC, 'attention.css'), 'utf8');
const OPT_IN = '[data-attention-palette="warm"]';

/** Each rule of a flat stylesheet (no nesting, no at-rules): its selector and its declarations. */
function rules(css: string): { selector: string; body: string }[] {
  const flat = css.replace(/\/\*[\s\S]*?\*\//g, '');
  return [...flat.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selector: m[1].trim(), body: m[2].trim() }));
}

/** A selector list's selectors, split at its own commas, not those inside `:is(…)`. */
function selectors(list: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  [...list].forEach((char, index) => {
    if (char === '(') depth += 1;
    else if (char === ')') depth -= 1;
    else if (char === ',' && depth === 0) {
      parts.push(list.slice(start, index).trim());
      start = index + 1;
    }
  });
  return [...parts, list.slice(start).trim()];
}

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(tsx?|html)$/.test(name) ? [path] : [];
  });
}

describe('Issue #2443: the Attention palette is opt-in', () => {
  it('sets nothing on the surface by default but the focus ring, in the page\'s own focus colour', () => {
    const always = rules(ATTENTION_CSS).filter((rule) => selectors(rule.selector).some((part) => !part.includes(OPT_IN)));
    expect(always).toEqual([
      { selector: '.codev-attention :focus-visible:not(.xterm-helper-textarea)', body: 'outline: 2px solid var(--codev-wv-focus, #3b82f6);\n  outline-offset: 2px;' },
    ]);
  });

  it('keeps the palette, its type and its row fixes under the opt-in', () => {
    const optIn = rules(ATTENTION_CSS).filter((rule) => rule.selector.includes(OPT_IN));
    const root = optIn.find((rule) => rule.selector === `.codev-attention${OPT_IN}`);
    expect(root?.body).toContain('--attention-turn: #f3c18c;');
    expect(root?.body).toContain('--codev-wv-font-size-md: 15px;');
    expect(optIn.map((rule) => rule.selector)).toContain(`.codev-machine.codev-attention${OPT_IN} .codev-machine-icon`);
  });

  it('is set by no host here: no page of the web app opts in', () => {
    const setting = sources(SRC).filter((path) => readFileSync(path, 'utf8').includes('data-attention-palette'));
    expect(setting).toEqual([]);
  });
});
