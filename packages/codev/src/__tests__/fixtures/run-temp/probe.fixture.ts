/**
 * The probe behind `bugfix-2293-run-temp.test.ts`: a test that leaves a folder in the temp directory,
 * says where, and then ends the way `CODEV_PROBE_ENDING` says. `.fixture.ts`, so no suite picks it up.
 */
import { it } from 'vitest';
import { mkdtempSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const ending = process.env.CODEV_PROBE_ENDING;

it('leaves a folder behind', { timeout: ending === 'interrupted' ? 60_000 : 1_000 }, async () => {
  const left = mkdtempSync(join(tmpdir(), 'probe-left-'));
  writeFileSync(join(left, 'file'), 'x');
  const record = process.env.CODEV_PROBE_RECORD!;
  writeFileSync(`${record}.part`, JSON.stringify({ runTemp: tmpdir(), left, sandbox: dirname(process.env.CODEV_CLAUDE_BIN!) }));
  renameSync(`${record}.part`, record);

  if (ending === 'pass') return;
  if (ending === 'fail') throw new Error('the probe fails');
  if (ending === 'worker killed') process.kill(process.pid, 'SIGKILL');
  // The run is over once its main process is gone: this worker does not outlive it.
  process.once('disconnect', () => process.exit());
  await new Promise(() => {});
});
