/**
 * Setup for the unit suite (`vitest.config.ts`): a test that signals a process it did not start
 * fails, and the signal is not sent (Issue #2221). See `src/__tests__/helpers/signal-guard.ts`.
 *
 * Not in the e2e configs: their tests stop Towers and shellpers through several generations of
 * processes, some already reparented, and refusing such a signal would leave one running.
 */

import { afterAll, afterEach } from 'vitest';
import { failOnForeignSignal, installSignalGuard } from './src/__tests__/helpers/signal-guard.js';

const guard = installSignalGuard();

// Registered before any hook of the test file's, so they run after all of them.
afterEach(() => failOnForeignSignal(guard));
afterAll(() => failOnForeignSignal(guard));
