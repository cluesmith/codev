/**
 * Spec 2045 (R20): every text colour the Machine panel uses has a contrast of at least 4.5:1 against
 * each background it can sit on, computed from the colours in `machine.css` itself.
 *
 * `machine.css` keeps its colours as tokens on `.codev-machine` (its header states the rules this test
 * holds it to):
 * - text tokens (`--machine-fg*`, `--machine-link`, `--machine-accent`, `--machine-working`, `--machine-attention`,
 *   `--machine-error`) against every surface token (`--machine-bg-*`) but the two tints;
 * - each tint against the one status colour it carries; `--machine-on-accent` against the accents;
 * - every `color` in machine.css is a text token, every `background` a surface, but for a state
 *   glyph's fill (a shape with no text, in a text colour);
 * - the shared Decisions card's colours (`--codev-wv-*`, read by workspace-views/styles.css, and
 *   the markdown renderer's, which that stylesheet maps to them) are mapped onto these tokens, so the
 *   card is held to the same pairs.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const MACHINE_CSS = join(here, '../../src/machine/machine.css');
const CARD_CSS = join(here, '../../../../packages/workspace-views/src/styles.css');

const MIN_CONTRAST = 4.5;

function withoutComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

/** Each rule's selector and declarations, at-rules' inner rules included. */
function rules(css: string): Array<{ selector: string; declarations: Array<[string, string]> }> {
  const out: Array<{ selector: string; declarations: Array<[string, string]> }> = [];
  for (const match of withoutComments(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = match[1].trim();
    const declarations = match[2]
      .split(';')
      .map((d) => d.trim())
      .filter((d) => d.includes(':'))
      .map((d) => [d.slice(0, d.indexOf(':')).trim(), d.slice(d.indexOf(':') + 1).trim()] as [string, string]);
    out.push({ selector, declarations });
  }
  return out;
}

const machineRules = rules(readFileSync(MACHINE_CSS, 'utf8'));
const rootRule = machineRules.find((r) => r.selector === '.codev-machine');
if (!rootRule) throw new Error('machine.css has no .codev-machine rule');
const tokens = new Map(rootRule.declarations.filter(([name]) => name.startsWith('--')));

const TEXT = [...tokens.keys()].filter((name) => /^--machine-(fg(-[a-z]+)?|link|accent|working|attention|error)$/.test(name));
const TINTS: Record<string, string[]> = { '--machine-bg-notice': ['--machine-attention'], '--machine-bg-error': ['--machine-error'] };
const SURFACES = [...tokens.keys()].filter((name) => /^--machine-bg(-[a-z]+)?$/.test(name) && !(name in TINTS));
const ACCENTS: Record<string, string[]> = { '--machine-accent': ['--machine-on-accent'], '--machine-accent-hover': ['--machine-on-accent'] };

function hex(name: string): string {
  const value = tokens.get(name);
  if (!value || !/^#[0-9a-f]{6}$/i.test(value)) throw new Error(`${name} is not a #rrggbb colour in machine.css: ${value}`);
  return value;
}

function luminance(colour: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(colour.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** The token a `var(--x)` names, or null for anything else. */
function varName(value: string): string | null {
  return /^var\((--[\w-]+)\)$/.exec(value.trim())?.[1] ?? null;
}

describe('Spec 2045 R20: the Machine panel\'s text contrast', () => {
  it('finds the palette', () => {
    expect(TEXT.length).toBeGreaterThanOrEqual(7);
    expect(SURFACES.length).toBeGreaterThanOrEqual(6);
  });

  const pairs = [
    ...TEXT.flatMap((text) => SURFACES.map((surface) => [text, surface] as const)),
    ...Object.entries({ ...TINTS, ...ACCENTS }).flatMap(([surface, texts]) => texts.map((text) => [text, surface] as const)),
  ];
  it.each(pairs)('%s on %s is at least 4.5:1', (text, surface) => {
    expect(contrast(hex(text), hex(surface))).toBeGreaterThanOrEqual(MIN_CONTRAST);
  });

  it('colours every text in machine.css with a text token, and every background with a surface', () => {
    const textOk = new Set(TEXT);
    const surfaceOk = new Set([...SURFACES, ...Object.keys(TINTS), ...Object.keys(ACCENTS)]);
    const bad: string[] = [];
    for (const rule of machineRules) {
      if (rule === rootRule) continue;
      for (const [property, value] of rule.declarations) {
        if (property === 'color' && !['inherit', 'currentColor'].includes(value) && !textOk.has(varName(value) ?? '')) {
          bad.push(`${rule.selector} { color: ${value} }`);
        }
        const glyphFill = /\.codev-machine-glyph--[a-z]+$/.test(rule.selector) && textOk.has(varName(value) ?? '');
        if (/^background(-color)?$/.test(property) && !['none', 'transparent'].includes(value) && !surfaceOk.has(varName(value) ?? '') && !glyphFill) {
          bad.push(`${rule.selector} { ${property}: ${value} }`);
        }
      }
    }
    expect(bad).toEqual([]);
  });

  it('maps every colour the shared Decisions card reads onto the palette, text to text and backgrounds to surfaces', () => {
    const cardRules = rules(readFileSync(CARD_CSS, 'utf8')).filter((r) => r.selector.includes('decisions'));
    const textTokens = new Set<string>();
    const backgroundTokens = new Set<string>();
    for (const rule of cardRules) {
      for (const [property, value] of rule.declarations) {
        const token = /var\((--codev-wv-[\w-]+)/.exec(value)?.[1];
        if (!token) continue;
        // The markdown renderer's text colours, mapped by the card's stylesheet to card tokens.
        if (property === 'color' || /^--codev-canvas-(foreground|muted|code-foreground|link)$/.test(property)) textTokens.add(token);
        if (/^background(-color)?$/.test(property) || property === '--codev-canvas-code-background') backgroundTokens.add(token);
      }
    }
    expect(textTokens.size).toBeGreaterThan(5);
    const mapped = (token: string) => varName(tokens.get(token) ?? '');
    const unmappedText = [...textTokens].filter((t) => {
      const target = mapped(t);
      return target === null || !(TEXT.includes(target) || target === '--machine-on-accent');
    });
    const unmappedBackground = [...backgroundTokens].filter((t) => {
      const target = mapped(t);
      return target === null || !(SURFACES.includes(target) || target in TINTS || target in ACCENTS);
    });
    expect(unmappedText).toEqual([]);
    expect(unmappedBackground).toEqual([]);
    // The one text the card puts on the accent is its Submit button's.
    expect(mapped('--codev-wv-on-accent')).toBe('--machine-on-accent');
  });
});
