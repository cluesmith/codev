/** The probe run for `signal-guard.test.ts`: the unit suite's signal guard around the probe tests. */
import '../../../../../../scripts/test-run-temp.mjs';
import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

const here = (path: string): string => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  test: {
    root: here('../../../..'),
    include: ['src/__tests__/fixtures/signal-guard/probe.fixture.ts'],
    setupFiles: [here('../../../../vitest-signal-guard.ts')],
    pool: 'forks',
    testTimeout: 30_000,
  },
});
