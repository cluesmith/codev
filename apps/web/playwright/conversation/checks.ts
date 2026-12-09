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

/** The view's controls, by their names. */
export function control(page: Page, name: 'Default' | 'Expand all' | 'Collapse all' | 'Hide messages'): Locator {
  return page.locator('.cv-controls').getByRole('button', { name, exact: true });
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

/** WCAG's contrast ratio of a text colour on a background, each blended over the one below it. */
export function contrastRatio(text: Rgba, background: Rgba, page: Rgba): number {
  const bg = blend(background, page);
  const fg = blend(text, bg);
  const [light, dark] = [luminance(fg), luminance(bg)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

/**
 * Every text colour drawn in a row against the row's background: the row's own and each visible
 * descendant's that has text of its own.
 */
export async function textColours(row: Locator): Promise<{ background: string; colours: string[] }> {
  return row.evaluate(element => {
    const colours = new Set<string>([getComputedStyle(element).color]);
    for (const child of element.querySelectorAll('*')) {
      const ownText = [...child.childNodes].some(node => node.nodeType === Node.TEXT_NODE && (node.textContent ?? '').trim() !== '');
      const box = child.getBoundingClientRect();
      if (ownText && box.width > 0 && box.height > 0) colours.add(getComputedStyle(child).color);
    }
    return { background: getComputedStyle(element).backgroundColor, colours: [...colours] };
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
