/**
 * #2322: how `afx status` and `afx tower status` show the running Tower's build, and the line when
 * the installed one is not live.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CodevBuild } from '@cluesmith/codev-types';

const kv = vi.fn();
const warn = vi.fn();
vi.mock('../utils/logger.js', () => ({ logger: { kv, warn } }));

const { readTowerBuild, renderInstalledBuild, renderTowerBuild } = await import('../lib/tower-build.js');
const { version } = await import('../../version.js');

const BUILD: CodevBuild = {
  version: '4.0.0', commit: '0123abcdef0123abcdef0123abcdef0123abcdef', uncommitted: false, builtAt: '2026-12-14T20:31:07.000Z', unreadable: null,
};
const answering = (data: Record<string, unknown>) => ({
  getVersion: async () => ({ ok: true, status: 200, data: { version: '4.0.0', startedAt: '2026-12-14T20:40:00.000Z', ...data } }),
});

describe("the running Tower's build (#2322)", () => {
  beforeEach(() => {
    vi.stubEnv('FORCE_COLOR', '0');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    kv.mockClear();
    warn.mockClear();
  });

  it('is one line when it is the installed one', async () => {
    renderTowerBuild(await readTowerBuild(answering({ build: BUILD, notLive: null })), 'Build');
    expect(kv.mock.calls).toEqual([['Build', '4.0.0 · 0123abcde · built 2026-12-14 20:31Z']]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("is followed by Tower's one line when another is installed", async () => {
    renderTowerBuild(await readTowerBuild(answering({ build: BUILD, notLive: 'Installed but not live: …' })), 'Build');
    expect(kv).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls).toEqual([['Installed but not live: …']]);
  });

  it('of a Tower from before it was reported: not recorded, and not the installed one', async () => {
    const read = await readTowerBuild(answering({}));
    expect(read).toMatchObject({ build: { version: '4.0.0', commit: null }, buildError: null });
    expect(read.notLive).toMatch(new RegExp(`^Installed but not live: the installed build \\(${version} · .+ is not the one the running Tower started with`));
  });

  it('that could not be read says so, and claims nothing about the installed one', async () => {
    const read = await readTowerBuild({ getVersion: async () => ({ ok: false, status: 0, error: 'Request timeout' }) });
    expect(read).toEqual({ build: null, notLive: null, buildError: 'Request timeout' });
    renderTowerBuild(read, 'Build');
    expect(kv.mock.calls[0][1]).toContain('could not be read (Request timeout)');
    expect(warn).not.toHaveBeenCalled();
  });

  it('with no Tower, the build the command is from is shown as the installed one', () => {
    renderInstalledBuild();
    // Run from source here, which carries no stamp.
    expect(kv.mock.calls).toEqual([['Installed build', `${version} · commit not recorded`]]);
  });
});
