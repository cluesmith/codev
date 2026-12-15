/**
 * #1697 on a real spawn, POSIX (the e2e suite; needs `pnpm build`). The scenario, shared with the
 * native Windows file, is in `bugfix-1697-real-spawn.ts`.
 */

import { describe } from 'vitest';
import { defineRealSpawnSuite } from './bugfix-1697-real-spawn.js';

describe.skipIf(process.platform === 'win32')('#1697: a real shellper takes its launch from standard input (POSIX)', () => {
  defineRealSpawnSuite();
});
