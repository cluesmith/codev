/** What the conversation scenarios measure in the page (Spec 2136): items by kind, geometry, contrast. */

import { expect, type Locator, type Page } from '@playwright/test';

/** The list's top-level rows. */
export function rows(page: Page): Locator {
  return page.locator('.cv-list > article');
}

/** The top-level rows of one kind (`data-kind`). */
export function rowsOf(page: Page, kind: string): Locator {
  return page.locator(`.cv-list > article[data-kind="${kind}"]`);
}

/** A row's own fold control: not one of a message carried inside it. */
export function toggleOf(row: Locator): Locator {
  return row.locator(':scope > .cv-foldable > .cv-toggle');
}

/** The view's options, opened when closed: the controls are in them (plan phase 7). */
export async function openOptions(page: Page): Promise<void> {
  const options = page.getByRole('button', { name: 'View options', exact: true });
  if ((await options.getAttribute('aria-expanded')) !== 'true') await options.click();
}

/** The view's fold controls, by their names. */
export async function control(page: Page, name: 'Default' | 'Expand all' | 'Collapse all'): Promise<Locator> {
  await openOptions(page);
  return page.locator('.cv-controls').getByRole('button', { name, exact: true });
}

/** View options' "Also show" boxes, in the menu's order (Issue #2258). */
export const ALSO_SHOW = ['Tool calls', 'Thinking', 'Messages between agents', 'Compaction notes'] as const;

/** One of the "Also show" boxes. */
export async function alsoShowBox(page: Page, name: (typeof ALSO_SHOW)[number]): Promise<Locator> {
  await openOptions(page);
  return page.getByRole('group', { name: 'Also show' }).getByRole('checkbox', { name, exact: true });
}

/**
 * The device forgets its "Also show" choices, which the drivers' devices start with (all ticked), and
 * the page loads again: what a first visit shows. `reload` is the driver's.
 */
export async function firstVisit(page: Page, reload: () => Promise<void>): Promise<void> {
  await page.evaluate(() => {
    for (const key of Object.keys(window.localStorage)) {
      if (/^codev\.conversationView\.v1\.(show\.|hideMessages$)/.test(key)) window.localStorage.removeItem(key);
    }
  });
  await reload();
}

/** The "N steps hidden" lines, in order. */
export function hiddenRuns(page: Page): Locator {
  return rowsOf(page, 'hidden');
}

/** The words of these "N steps hidden" lines, in order: their text without the closed triangle before it. */
export function runWords(lines: Locator): Promise<string[]> {
  return lines.locator('.cv-hidden-run').evaluateAll(buttons => buttons.map(button => [...button.childNodes]
    .filter(node => node.nodeType === Node.TEXT_NODE)
    .map(node => node.textContent ?? '')
    .join('')
    .trim()));
}

/** A row's closed line is drawn on one line. */
export async function expectOneLine(row: Locator): Promise<void> {
  const summary = toggleOf(row).locator('.cv-summary');
  const { height, lineHeight } = await summary.evaluate(element => ({
    height: element.getBoundingClientRect().height,
    lineHeight: parseFloat(getComputedStyle(element).lineHeight),
  }));
  expect(height).toBeLessThan(lineHeight * 1.5);
}

// --- Colour ---

export interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

export function parseColor(css: string): Rgba {
  const match = /rgba?\(([^)]+)\)/.exec(css);
  if (match === null) throw new Error(`not an rgb() colour: ${css}`);
  const [r, g, b, a = '1'] = match[1].split(/[\s,/]+/).filter(Boolean);
  return { r: Number(r), g: Number(g), b: Number(b), a: Number(a) };
}

function blend(top: Rgba, under: Rgba): Rgba {
  const a = top.a;
  return { r: top.r * a + under.r * (1 - a), g: top.g * a + under.g * (1 - a), b: top.b * a + under.b * (1 - a), a: 1 };
}

function luminance({ r, g, b }: Rgba): number {
  const channel = (value: number): number => {
    const v = value / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/**
 * WCAG's contrast ratio of a text colour on the backgrounds under it: `backgrounds` from the text's
 * own box outward, each blended over the next and the last over the page's.
 */
export function contrastRatio(text: Rgba, backgrounds: readonly Rgba[], page: Rgba): number {
  const bg = backgrounds.reduceRight<Rgba>((under, layer) => blend(layer, under), page);
  const fg = blend(text, bg);
  const [light, dark] = [luminance(fg), luminance(bg)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

/** A text colour and the backgrounds under it, from its own box out to the row's (transparent ones left out). */
export interface TextOnBackground {
  colour: string;
  backgrounds: string[];
}

/**
 * A row's background, and every text it draws with what is under that text: each visible element
 * with text of its own, against its own background (a code block's, a button's) and its ancestors'
 * up to the row's.
 */
export async function textColours(row: Locator): Promise<{ background: string; texts: TextOnBackground[] }> {
  return row.evaluate(element => {
    const seen = new Map<string, { colour: string; backgrounds: string[] }>();
    const transparent = (colour: string): boolean => colour === 'transparent' || /rgba\([^)]*,\s*0\)$/.test(colour);
    const backgroundsOf = (start: Element): string[] => {
      const layers: string[] = [];
      for (let at: Element | null = start; at !== null; at = at === element ? null : at.parentElement) {
        const colour = getComputedStyle(at).backgroundColor;
        if (!transparent(colour)) layers.push(colour);
      }
      return layers;
    };
    for (const node of [element, ...element.querySelectorAll('*')]) {
      const ownText = [...node.childNodes].some(child => child.nodeType === Node.TEXT_NODE && (child.textContent ?? '').trim() !== '');
      const box = node.getBoundingClientRect();
      if (!ownText || box.width === 0 || box.height === 0) continue;
      const text = { colour: getComputedStyle(node).color, backgrounds: backgroundsOf(node) };
      seen.set(`${text.colour}|${text.backgrounds.join('|')}`, text);
    }
    return { background: getComputedStyle(element).backgroundColor, texts: [...seen.values()] };
  });
}

/** No sideways scrolling of the page or of the conversation's own scroll box (R14.4). */
export async function expectNoSidewaysScroll(page: Page): Promise<void> {
  const widths = await page.evaluate(() => {
    const scroll = document.querySelector('.cv-scroll');
    return {
      page: document.documentElement.scrollWidth,
      viewport: window.innerWidth,
      box: scroll?.scrollWidth ?? 0,
      boxClient: scroll?.clientWidth ?? 0,
    };
  });
  expect(widths.page).toBeLessThanOrEqual(widths.viewport);
  expect(widths.box).toBeLessThanOrEqual(widths.boxClient);
}
