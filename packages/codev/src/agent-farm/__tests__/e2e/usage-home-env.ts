/**
 * Spec 2093 (R11): every Tower a browser suite starts reads the owner's usage from a fixture home,
 * never the real one.
 *
 * A browser-suite Tower is not "under test" (`isUnderTest()` is `VITEST`, `CODEV_TEST_ISOLATION` or
 * `NODE_ENV=test`, and the Playwright configs set none of them for their Towers), so without
 * `CODEV_TOWER_USAGE_HOME` it would read the real Claude credential (on macOS from the Keychain,
 * whatever `HOME` says), call Claude's usage endpoint and run agy whenever its Overview is open.
 * Set to an empty directory, it finds nothing there, calls no endpoint (no loopback stub is named)
 * and runs no agy (none is pinned, and there is no signed-in verdict).
 *
 * `spec-2093-playwright-isolation.test.ts` reads each Playwright config and fails if a Tower
 * webServer goes without it.
 */

import fs from 'node:fs';

export const USAGE_HOME_ENV = 'CODEV_TOWER_USAGE_HOME';

/** `dir`, made if needed and refused if anything is in it, as a Tower's `CODEV_TOWER_USAGE_HOME`. */
export function emptyUsageHome(dir: string): { [USAGE_HOME_ENV]: string } {
  fs.mkdirSync(dir, { recursive: true });
  const entries = fs.readdirSync(dir);
  if (entries.length > 0) {
    throw new Error(`The browser suites' empty usage home is not empty (${entries.join(', ')}): ${dir}`);
  }
  return { [USAGE_HOME_ENV]: dir };
}
