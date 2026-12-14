import '../../scripts/test-run-temp.mjs'; // first: this run's temp folder (#2293)
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
