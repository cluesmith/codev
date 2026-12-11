/**
 * Issue #2219: test Towers that start at once each get a port of their own, and `startTower`
 * returns only for the Tower it started.
 *
 * It used to take the first port from 14100 up that nothing answered on, and then return once
 * anything answered there. Test files starting together picked the same port; one Tower bound it,
 * and the other file's test went on to talk to that Tower: 401 (its key is another's), or
 * connection refused once the first file stopped it.
 *
 * Each Tower here has a key of its own, as each test file's does: files run in separate processes,
 * each with its own sandboxed `local-key`.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { TOWER_KEY_HEADER } from '@cluesmith/codev-types';
import { startTower, type TowerHandle } from './helpers/tower-test-utils.js';

const towers: TowerHandle[] = [];
const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(towers.splice(0).map((tower) => tower.stop()));
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A Tower with a key no other Tower here has. */
async function startKeyedTower(port?: number): Promise<{ port: number; key: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'codev-2219-'));
  dirs.push(dir);
  const key = randomBytes(32).toString('hex');
  writeFileSync(join(dir, 'local-key'), key, { mode: 0o600 });
  const tower = await startTower(port, { CODEV_AGENT_FARM_DIR: dir });
  towers.push(tower);
  return { port: tower.port, key };
}

async function statusWith(port: number, key: string): Promise<number> {
  const res = await fetch(`http://127.0.0.1:${port}/api/terminals`, { headers: { [TOWER_KEY_HEADER]: key } });
  await res.text();
  return res.status;
}

describe('test Towers never share a port (#2219)', () => {
  it('several started at once get distinct ports, and each accepts its own key and no other', async () => {
    // Settled, not raced: a start that fails must not leave the others coming up after teardown.
    const starts = await Promise.allSettled(Array.from({ length: 4 }, () => startKeyedTower()));
    const started = starts.map((start) => {
      if (start.status === 'rejected') throw start.reason;
      return start.value;
    });

    expect(new Set(started.map((tower) => tower.port)).size).toBe(started.length);
    for (const { port } of started) {
      const statuses = await Promise.all(started.map(({ key }) => statusWith(port, key)));
      expect(statuses, `port ${port}, asked with each Tower's key in turn`).toEqual(
        started.map((tower) => (tower.port === port ? 200 : 401)),
      );
    }
  }, 120_000);

  it('a port another Tower holds fails the start, saying so, and leaves that Tower alone', async () => {
    const first = await startKeyedTower();

    await expect(startKeyedTower(first.port)).rejects.toThrow(
      new RegExp(`started for port ${first.port} exited \\(code 1\\) before it was listening`),
    );
    expect(await statusWith(first.port, first.key)).toBe(200);
  }, 120_000);

  it('a Tower that refuses the key of the one started fails the start, saying so', async () => {
    // CODEV_TOWER_KEY outranks the key file, so this Tower answers as another test's would.
    const start = startTower(undefined, { CODEV_TOWER_KEY: randomBytes(32).toString('hex') });
    // Should it start after all, teardown stops it.
    start.then((tower) => towers.push(tower), () => {});
    await expect(start).rejects.toThrow(
      /The Tower answering on port \d+ refused the key of the Tower this test started there: it is another Tower/,
    );
  }, 120_000);
});
