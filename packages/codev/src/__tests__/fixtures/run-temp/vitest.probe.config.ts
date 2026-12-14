/** The probe run for `bugfix-2293-run-temp.test.ts`: the unit suite's temp folder and setup file. */
import '../../../../../../scripts/test-run-temp.mjs';
import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

const here = (path: string): string => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  test: {
    root: here('../../../..'),
    include: ['src/__tests__/fixtures/run-temp/probe.fixture.ts'],
    setupFiles: [here('../../../../vitest-setup.ts')],
    pool: 'forks',
  },
});
