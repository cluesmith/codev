import { chromium, type FullConfig } from '@playwright/test';

/**
 * One load of the fixture page before any test (#2381). Vite compiles a page the first time it is
 * asked for it, and on a fresh checkout also pre-bundles the page's dependencies first; without this,
 * that first compile ran inside the first test of each worker, whose waits are set for a page Vite has
 * already compiled. Playwright starts the webServer before global setup, so the page is served here.
 */

/** How long Vite's first compile may take: Playwright's own default bound on starting the webServer. */
const FIRST_COMPILE_MS = 60_000;

export default async function globalSetup(config: FullConfig): Promise<void> {
  const baseURL = config.projects[0]?.use.baseURL;
  if (!baseURL) throw new Error('global setup: playwright.config.ts sets no baseURL');
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.setDefaultTimeout(FIRST_COMPILE_MS);
    try {
      await page.goto(new URL('/?fixture=columns&mode=horizontal', baseURL).href);
      await page.locator('.codev-artifact-canvas-body h1', { hasText: 'Columns fixture' }).waitFor();
    } catch (error) {
      const errors = pageErrors.length ? `\nPage errors:\n${pageErrors.join('\n')}` : '';
      throw new Error(`global setup: the fixture page did not render its heading: ${(error as Error).message}${errors}`);
    }
  } finally {
    await browser.close();
  }
}
