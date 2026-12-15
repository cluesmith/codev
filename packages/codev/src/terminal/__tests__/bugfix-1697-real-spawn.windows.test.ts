/**
 * #1697 on a real spawn, native Windows only (the on-demand `windows.yml` runs it against the built
 * checkout; it skips everywhere else). The scenario, shared with the POSIX e2e file, is in
 * `bugfix-1697-real-spawn.ts`.
 */

import { describe } from 'vitest';
import { defineRealSpawnSuite } from './bugfix-1697-real-spawn.js';

describe.skipIf(process.platform !== 'win32')('#1697: a real shellper takes its launch from standard input (native Windows)', () => {
  defineRealSpawnSuite();
});
