/**
 * Spec 2045 Phase 5 (R1): the machine line's figures, each threshold's words, "not known", "not
 * checked", and the last reading kept after a failed read.
 */
import { describe, it, expect } from 'vitest';
import { buildMachineLine, formatSize } from '../../src/site/machineLine.js';
import type { MachineLineInput } from '../../src/site/machineLine.js';
import type { SiteHarness, SiteStatus, SiteVolume } from '@cluesmith/codev-types';

const GB = 1024 ** 3;

function volume(path: string, freeGb: number | null, totalGb: number | null = 500): SiteVolume {
  return {
    device: '1',
    path,
    free: freeGb === null ? null : freeGb * GB,
    total: totalGb === null ? null : totalGb * GB,
    reason: freeGb === null ? 'statfs failed: EACCES' : null,
    agentFarm: false,
    workspaces: [],
  };
}

function harness(name: SiteHarness['name'], installed: boolean | null, signedIn: boolean | null, reason: string | null = null): SiteHarness {
  return { name, installed, signedIn, reason, checkedAt: installed === null ? null : '2026-12-02T11:00:00.000Z', error: null };
}

function site(extra: Partial<SiteStatus> = {}): SiteStatus {
  return {
    load: { one: 5.62, five: 4, fifteen: 3 },
    loadReason: null,
    cpus: 18,
    memory: {
      total: 64 * GB,
      available: 34 * GB,
      availableBasis: 'kern.memorystatus_level',
      availableReason: null,
      free: 2 * GB,
      fleetRss: null,
      byWorkspace: null,
      reason: null,
    },
    volumes: [volume('/Users/dev', 148), volume('/Volumes/x', 300)],
    workspaces: [],
    codevVersion: '3.3.8',
    harnesses: [harness('claude', true, true), harness('codex', true, true), harness('opencode', false, null)],
    siteManager: { state: 'running' } as SiteStatus['siteManager'],
    ...extra,
  };
}

function line(extra: Partial<MachineLineInput> = {}, siteExtra: Partial<SiteStatus> = {}) {
  return buildMachineLine({
    reading: { site: site(siteExtra), readAt: '2026-12-02T11:59:00.000Z' },
    error: null,
    cloud: null,
    peers: null,
    ...extra,
  });
}

const texts = (l: ReturnType<typeof buildMachineLine>) => l.figures.map((f) => f.text);
const warnings = (l: ReturnType<typeof buildMachineLine>) => l.figures.filter((f) => f.tone === 'warning').map((f) => f.text);

describe('all well', () => {
  it('shows load, memory, the lowest free disk, Codev and the harnesses signed in, muted', () => {
    const l = line();
    expect(texts(l)).toEqual([
      'Load 5.6 of 18 CPUs',
      'Memory 34 GB available',
      'Disk 148 GB free',
      'Codev 3.3.8',
      'Harnesses claude, codex signed in',
    ]);
    expect(l.attention).toBe(false);
    expect(l.note).toBeNull();
    expect(l.figures.find((f) => f.key === 'disk')?.detail).toBe('/Users/dev');
  });
});

describe('thresholds', () => {
  it('names a volume under 10 GB free, with its path', () => {
    const l = line({}, { volumes: [volume('/Users/dev', 148), volume('/Volumes/x', 4)] });
    expect(warnings(l)).toEqual(['Disk 4 GB free on /Volumes/x']);
    expect(l.attention).toBe(true);
  });

  it('names a volume under 5% of its size, and counts other low ones in the detail', () => {
    const l = line({}, { volumes: [volume('/big', 40, 1000), volume('/small', 9.5, 20), volume('/fine', 300)] });
    const disk = l.figures.find((f) => f.key === 'disk')!;
    expect(disk).toMatchObject({ text: 'Disk 9.5 GB free on /small', tone: 'warning', detail: '1 more volume low on space' });
  });

  it('names a volume under 10 GB free whose size is not known', () => {
    expect(warnings(line({}, { volumes: [volume('/Users/dev', 148), { ...volume('/Volumes/y', 3), total: null }] })))
      .toEqual(['Disk 3 GB free on /Volumes/y']);
  });

  it('leaves a volume at the thresholds alone', () => {
    expect(warnings(line({}, { volumes: [volume('/v', 10, 200)] }))).toEqual([]);
  });

  it('warns of memory available under 10% of total, with the total', () => {
    const l = line({}, { memory: { ...site().memory, available: 1.2 * GB, total: 32 * GB } });
    expect(warnings(l)).toEqual(['Memory 1.2 GB available of 32 GB']);
  });

  it('warns of a 1-minute load above the CPU count', () => {
    expect(warnings(line({}, { load: { one: 22.1, five: 20, fifteen: 10 } }))).toEqual(['Load 22.1 of 18 CPUs']);
    expect(warnings(line({}, { load: { one: 18, five: 20, fifteen: 10 } }))).toEqual([]);
  });

  it('warns of a harness installed but signed out, and leaves out one not installed', () => {
    const l = line({}, { harnesses: [harness('claude', true, true), harness('codex', true, false, 'not logged in'), harness('opencode', false, null)] });
    expect(texts(l)).toContain('Harnesses claude signed in');
    expect(warnings(l)).toEqual(['codex signed out']);
    expect(texts(l).some((t) => t.includes('opencode'))).toBe(false);
  });

  it('warns when Codev Cloud is registered but disconnected', () => {
    expect(warnings(line({ cloud: { registered: true, state: 'disconnected' } }))).toEqual(['Codev Cloud disconnected']);
    expect(warnings(line({ cloud: { registered: true, state: 'auth_failed' } }))).toEqual(['Codev Cloud disconnected: auth failed']);
    expect(warnings(line({ cloud: { registered: true, state: 'connected' } }))).toEqual([]);
    expect(warnings(line({ cloud: { registered: true, state: 'connecting' } }))).toEqual([]);
    expect(warnings(line({ cloud: { registered: false, state: 'disconnected' } }))).toEqual([]);
    // Silent, as the page header is: a status that could not be read, and a deregistered Tower.
    expect(warnings(line({ cloud: { registered: true, state: 'error' } }))).toEqual([]);
    expect(warnings(line({ cloud: { registered: false, state: 'deregistered' } }))).toEqual([]);
  });

  it("carries the Peers panel's tunnel and clock warnings", () => {
    expect(warnings(line({ peers: { tunnelDown: true, clockSkew: true } })))
      .toEqual(["this Tower's tunnel is down", "this Tower's clock may be off"]);
    expect(warnings(line({ peers: { tunnelDown: false, clockSkew: false } }))).toEqual([]);
  });
});

describe('figures that cannot be read', () => {
  it('say "not known", muted, with the reason as detail', () => {
    const l = line({}, {
      load: null,
      loadReason: 'Windows keeps no load average',
      memory: { ...site().memory, available: null, availableReason: 'sysctl failed' },
      volumes: [volume('/v', null)],
    });
    expect(l.figures.slice(0, 3).map((f) => [f.text, f.tone, f.detail])).toEqual([
      ['Load not known', 'unknown', 'Windows keeps no load average'],
      ['Memory not known', 'unknown', 'sysctl failed'],
      ['Disk not known', 'unknown', 'statfs failed: EACCES'],
    ]);
    expect(l.attention).toBe(false);
  });

  it('say "not checked" for harnesses a test Tower does not check', () => {
    const reason = 'not checked: under a test, Tower runs no harness CLI unless CODEV_TOWER_HARNESS_PATH names stub CLIs';
    const l = line({}, { harnesses: [harness('claude', null, null, reason), harness('codex', null, null, reason), harness('opencode', null, null, reason)] });
    expect(l.figures.find((f) => f.key === 'harnesses')).toEqual({ key: 'harnesses', text: 'Harnesses not checked', tone: 'unknown', detail: reason });
  });

  it('say when a harness is installed but its sign-in is not known, and leave out every one not installed', () => {
    const l = line({}, { harnesses: [harness('claude', true, true), harness('opencode', true, null, 'not checked for opencode')] });
    expect(l.figures.filter((f) => f.key.startsWith('harness')).map((f) => [f.text, f.tone]))
      .toEqual([['Harnesses claude signed in', 'normal'], ['opencode sign-in not known', 'unknown']]);
    const none = line({}, { harnesses: [harness('claude', false, null), harness('codex', false, null)] });
    expect(none.figures.some((f) => f.key.startsWith('harness'))).toBe(false);
  });

  it('say "not known" for a harness not checked yet beside checked ones', () => {
    const reason = 'not checked yet: Tower checks its harnesses when it starts and every 10 minutes';
    const l = line({}, { harnesses: [harness('claude', true, true), harness('codex', null, null, reason), harness('opencode', false, null)] });
    expect(l.figures.filter((f) => f.key.startsWith('harness')).map((f) => [f.text, f.tone, f.detail]))
      .toEqual([['Harnesses claude signed in', 'normal', null], ['codex not known', 'unknown', reason]]);
    expect(l.attention).toBe(false);
  });
});

describe('reads', () => {
  it('says it is reading before the first reading', () => {
    expect(buildMachineLine({ reading: null, error: null, cloud: null, peers: null })).toEqual({ figures: [], attention: false, note: { kind: 'reading' } });
  });

  it('says the status is unavailable when the first read fails', () => {
    expect(buildMachineLine({ reading: null, error: 'Tower answered 500', cloud: null, peers: null }).note)
      .toEqual({ kind: 'unavailable', error: 'Tower answered 500' });
  });

  it('keeps the last reading after a failed read, and says so with its time', () => {
    const l = line({ error: 'Tower answered 503' });
    expect(texts(l)[0]).toBe('Load 5.6 of 18 CPUs');
    expect(l.note).toEqual({ kind: 'last-reading', readAt: '2026-12-02T11:59:00.000Z', error: 'Tower answered 503' });
  });
});

describe('sizes', () => {
  it('reads as whole units from 10 up and one decimal below', () => {
    expect(formatSize(148.4 * GB)).toBe('148 GB');
    expect(formatSize(4 * GB)).toBe('4 GB');
    expect(formatSize(1.26 * GB)).toBe('1.3 GB');
    expect(formatSize(2 * 1024 * GB)).toBe('2 TB');
    expect(formatSize(512)).toBe('512 B');
  });
});
