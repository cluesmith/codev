import { test, expect } from '@playwright/test';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

/**
 * Cold start of the examples page (#2381). On a fresh checkout Vite has no dependency pre-bundle; it
 * makes one from a scan when it starts, and a Playwright worker's browser arrives after that one is
 * done. If the page then imports a dependency the scan missed, Vite bundles again under the page and
 * broadcasts a reload, and a page whose HMR client is not yet connected (a slow runner) keeps modules
 * from both bundles, two copies of React, and never renders: the first test of each worker failed.
 *
 * This runs the examples page on a Vite server of its own with an empty cache folder, lets its first
 * pre-bundle finish, loads the page, and requires that the page needed no second pre-bundle.
 */

const EXAMPLES = fileURLToPath(new URL('../examples', import.meta.url));

/** Inside the test's own 30s, so a pre-bundle that never comes is named as such. */
const FIRST_PRE_BUNDLE_MS = 20_000;

/** Vite's record of the pre-bundle it serves, rewritten each time it bundles again. */
function readPreBundle(metadataFile: string): { browserHash: string; optimized: Record<string, unknown> } {
  return JSON.parse(readFileSync(metadataFile, 'utf8'));
}

test('a cold first load of the examples page is served by Vite\'s first dependency pre-bundle', async ({ page }) => {
  const cacheDir = mkdtempSync(join(tmpdir(), 'canvas-cold-vite-'));
  const server = await createServer({
    root: EXAMPLES,
    configFile: join(EXAMPLES, 'vite.config.ts'),
    cacheDir,
    logLevel: 'silent',
    server: { port: 0 },
  });
  try {
    await server.listen();
    const metadataFile = join(cacheDir, 'deps', '_metadata.json');
    // A Playwright worker's browser arrives once the first pre-bundle is done; so does this page.
    const deadline = Date.now() + FIRST_PRE_BUNDLE_MS;
    while (!existsSync(metadataFile)) {
      if (Date.now() > deadline) throw new Error(`Vite wrote no first pre-bundle (${metadataFile}) within ${FIRST_PRE_BUNDLE_MS}ms`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const first = readPreBundle(metadataFile);

    await page.goto(new URL('/?fixture=columns&mode=horizontal', server.resolvedUrls!.local[0]).href);
    await expect(page.locator('.codev-artifact-canvas-body h1')).toHaveText('Columns fixture');

    const served = readPreBundle(metadataFile);
    expect(Object.keys(served.optimized).sort()).toEqual(Object.keys(first.optimized).sort());
    expect(served.browserHash).toBe(first.browserHash);
  } finally {
    await server.close();
  }
});
