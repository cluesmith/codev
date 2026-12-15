/**
 * Spec 2045 Phase 5 (R1): the machine line's figures, each threshold's words, "not known", "not
 * checked", and the last reading kept after a failed read. Spec 2093 (R6): the load and memory are
 * charted (`machineCharts.test.ts`), not on the line; (R7) the harnesses have their own block
 * (`harnesses.test.ts`), not on the line.
 */
import { describe, it, expect } from 'vitest';
import { buildMachineLine, formatSize } from '../../src/machine/machineLine.js';
import type { MachineLineInput } from '../../src/machine/machineLine.js';
import { RATE_LIMITED_FAILURE } from '@cluesmith/codev-types';
import type { MachineHarness, MachineStatus, MachineVolume } from '@cluesmith/codev-types';

const GB = 1024 ** 3;

function volume(path: string, freeGb: number | null, totalGb: number | null = 500): MachineVolume {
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

function harness(name: MachineHarness['name'], installed: boolean | null, signedIn: boolean | null, reason: string | null = null): MachineHarness {
  return { name, installed, signedIn, plan: null, reason, checkedAt: installed === null ? null : '2026-12-02T11:00:00.000Z', error: null };
}

function machine(extra: Partial<MachineStatus> = {}): MachineStatus {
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
    machineManager: { state: 'running' } as MachineStatus['machineManager'],
    ...extra,
  };
}

function line(extra: Partial<MachineLineInput> = {}, machineExtra: Partial<MachineStatus> = {}) {
  return buildMachineLine({
    reading: { machine: machine(machineExtra), readAt: '2026-12-02T11:59:00.000Z' },
    error: null,
    cloud: null,
    peers: null,
    ...extra,
  });
}

const texts = (l: ReturnType<typeof buildMachineLine>) => l.figures.map((f) => f.text);
const warnings = (l: ReturnType<typeof buildMachineLine>) => l.figures.filter((f) => f.tone === 'warning').map((f) => f.text);

describe('all well', () => {
  it('shows the lowest free disk and Codev, muted', () => {
    const l = line();
    expect(texts(l)).toEqual([
      'Disk 148 GB free',
      'Codev 3.3.8',
    ]);
    expect(l.attention).toBe(false);
    expect(l.note).toBeNull();
    expect(l.figures.find((f) => f.key === 'disk')?.detail).toBe('/Users/dev');
  });
});

describe('the commit the Tower was built from (#2322)', () => {
  it('stands beside the version, in the same figure', () => {
    expect(texts(line({}, { codevCommit: '0123abcde' }))).toEqual(['Disk 148 GB free', 'Codev 3.3.8 (0123abcde)']);
    expect(texts(line({}, { codevCommit: 'commit not recorded' }))).toContain('Codev 3.3.8 (commit not recorded)');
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

  it('leaves the load and memory to the Machine charts, however high or unreadable they are (Spec 2093)', () => {
    for (const extra of [
      { load: { one: 22.1, five: 20, fifteen: 10 }, memory: { ...machine().memory, available: 1.2 * GB, total: 32 * GB } },
      { load: null, loadReason: 'Windows keeps no load averages', memory: { ...machine().memory, available: null, availableReason: 'sysctl failed' } },
    ]) {
      const l = line({}, extra);
      expect(texts(l).filter((t) => /load|memory/i.test(t))).toEqual([]);
      expect(l.attention).toBe(false);
    }
  });

  it('leaves the harnesses to their own block, a signed-out or unchecked one included (Spec 2093)', () => {
    const reason = 'not checked yet: Tower checks its harnesses when it starts and every 10 minutes';
    const l = line({}, {
      harnesses: [harness('claude', true, true), harness('codex', true, false, 'not logged in'), harness('gemini', true, null), harness('opencode', null, null, reason)],
    });
    expect(texts(l)).toEqual(['Disk 148 GB free', 'Codev 3.3.8']);
    expect(l.figures.some((f) => f.key.startsWith('harness'))).toBe(false);
    expect(l.attention).toBe(false);
  });

  it('warns when Codev Cloud is registered but disconnected', () => {
    expect(warnings(line({ cloud: { registered: true, state: 'disconnected' } }))).toEqual(['Codev Cloud disconnected']);
    expect(warnings(line({ cloud: { registered: true, state: 'auth_failed' } }))).toEqual(['Codev Cloud disconnected: auth failed']);
    expect(warnings(line({ cloud: { registered: true, state: 'displaced' } }))).toEqual(['Codev Cloud disconnected: another Tower took this registration']);
    expect(warnings(line({ cloud: { registered: true, state: 'connected' } }))).toEqual([]);
    expect(warnings(line({ cloud: { registered: true, state: 'connecting' } }))).toEqual([]);
    expect(warnings(line({ cloud: { registered: false, state: 'disconnected' } }))).toEqual([]);
    // Silent, as the page header is: a status that could not be read, and a deregistered Tower.
    expect(warnings(line({ cloud: { registered: true, state: 'error' } }))).toEqual([]);
    expect(warnings(line({ cloud: { registered: false, state: 'deregistered' } }))).toEqual([]);
  });

  // Issue #2193: rate limited and flapping are not states of their own, and both fell through to
  // plain "Codev Cloud disconnected" (a flap while up or signing in, to nothing).
  it('names a rate-limited and a flapping link, which are not states of their own', () => {
    const rateLimited = { registered: true, state: 'disconnected', lastFailure: RATE_LIMITED_FAILURE } as const;
    const flapping = { closes: 3, since: '2026-12-10T10:00:00.000Z' };
    expect(warnings(line({ cloud: rateLimited }))).toEqual(['Codev Cloud disconnected: rate limited']);
    // Any other failure is plain disconnected, as before.
    expect(warnings(line({ cloud: { registered: true, state: 'disconnected', lastFailure: 'connection closed (1006)' } })))
      .toEqual(['Codev Cloud disconnected']);
    // Signing in again after the refusal is connecting, silent as the header is.
    expect(warnings(line({ cloud: { ...rateLimited, state: 'connecting' } }))).toEqual([]);
    // A flap is told whatever the state, as the header's amber dot tells it.
    for (const state of ['disconnected', 'connecting', 'connected'] as const) {
      expect(warnings(line({ cloud: { registered: true, state, flapping } })), state).toEqual(['Codev Cloud flapping: dropped 3 times']);
    }
    // Displaced and auth failed keep their own words, as in the header.
    expect(warnings(line({ cloud: { registered: true, state: 'displaced', flapping } })))
      .toEqual(['Codev Cloud disconnected: another Tower took this registration']);
    expect(warnings(line({ cloud: { registered: true, state: 'auth_failed', flapping } }))).toEqual(['Codev Cloud disconnected: auth failed']);
    // Both: rate limited first, as the Tower's notice puts it.
    expect(warnings(line({ cloud: { ...rateLimited, flapping } }))).toEqual(['Codev Cloud disconnected: rate limited']);
    // A Tower that is not registered says nothing, whatever it carries.
    expect(warnings(line({ cloud: { ...rateLimited, registered: false, flapping } }))).toEqual([]);
  });

  it("carries the Peers panel's tunnel and clock warnings", () => {
    expect(warnings(line({ peers: { tunnelDown: true, clockSkew: true } })))
      .toEqual(["this Tower's tunnel is down", "this Tower's clock may be off"]);
    expect(warnings(line({ peers: { tunnelDown: false, clockSkew: false } }))).toEqual([]);
  });
});

describe('figures that cannot be read', () => {
  it('say "not known", muted, with the reason as detail', () => {
    const l = line({}, { volumes: [volume('/v', null)] });
    expect(l.figures.slice(0, 1).map((f) => [f.text, f.tone, f.detail])).toEqual([
      ['Disk not known', 'unknown', 'statfs failed: EACCES'],
    ]);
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
    expect(texts(l)[0]).toBe('Disk 148 GB free');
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
