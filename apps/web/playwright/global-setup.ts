import { chromium, type FullConfig } from '@playwright/test';

/**
 * One load of each fixture page before any test (#2381). Vite compiles a page the first time it is
 * asked for it, and on a fresh checkout also pre-bundles the page's dependencies first; without this,
 * that first compile ran inside the first test to open each page, whose waits are set for a page Vite
 * has already compiled. A page's `load` event waits for its whole static module graph, so `goto` alone
 * has Vite compile all of it. `ConversationView`, lazy in `AgentPane`, is static in `conversation.html`.
 * Playwright starts the webServer before global setup, so the pages are served here.
 */

const FIXTURE_PAGES = ['terminal.html', 'conversation-pane.html', 'conversation.html', 'machine-tree.html'];

/** How long Vite's first compile may take: Playwright's own default bound on starting the webServer. */
const FIRST_COMPILE_MS = 60_000;

export default async function globalSetup(config: FullConfig): Promise<void> {
  const baseURL = config.projects[0]?.use.baseURL;
  if (!baseURL) throw new Error('global setup: playwright.config.ts sets no baseURL');
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(FIRST_COMPILE_MS);
    for (const fixture of FIXTURE_PAGES) {
      const response = await page.goto(new URL(`/playwright/fixture/${fixture}`, baseURL).href);
      if (!response?.ok()) throw new Error(`global setup: ${fixture} answered ${response?.status() ?? 'nothing'}`);
    }
  } finally {
    await browser.close();
  }
}
