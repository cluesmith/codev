/**
 * Probe test for `agent-farm-guard.test.ts`, run only through `vitest.probe.config.ts` (its name
 * matches no suite's `include`). Its body writes a marker into the Agent Farm directory codev-core
 * resolved: the marker shows whether the body ran.
 */
import { it } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AGENT_FARM_DIR } from '@cluesmith/codev-core/constants';

it('writes a marker into the Agent Farm directory', () => {
  mkdirSync(AGENT_FARM_DIR, { recursive: true });
  writeFileSync(join(AGENT_FARM_DIR, 'guard-probe-marker'), 'the test body ran');
});
