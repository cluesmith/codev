/**
 * The probe run for `agent-farm-guard.test.ts`: the real harness (`vitest-setup.ts`) around one
 * probe test, with `leaky-setup.ts` ahead of it when `CODEV_GUARD_PROBE_LEAK=1`.
 */
import '../../../../../../scripts/test-run-temp.mjs';
import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

const here = (path: string): string => fileURLToPath(new URL(path, import.meta.url));
const leak = process.env.CODEV_GUARD_PROBE_LEAK === '1';

export default defineConfig({
  test: {
    root: here('../../../..'),
    include: ['src/__tests__/fixtures/agent-farm-guard/probe.fixture.ts'],
    setupFiles: [...(leak ? [here('./leaky-setup.ts')] : []), here('../../../../vitest-setup.ts')],
    pool: 'forks',
  },
});
