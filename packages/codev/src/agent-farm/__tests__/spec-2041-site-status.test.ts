/**
 * Spec 2041 (plan phase 6, test 16): site status, read from injected sources standing in for the
 * machine (`os`, `statfs`, device ids, the process census, Tower's workspaces).
 *
 * - The contract: the answer carries exactly `SiteStatus`'s fields, and each part exactly its own.
 * - Disk per volume: two workspaces on one device are listed once; an unreadable `statfs` or
 *   device id is null with a reason.
 * - Memory: fleet RSS by workspace from the census; a missing census is null with a reason.
 * - Load: null with a reason where the OS keeps none.
 * - Workspaces: live agents by kind; the origin with its credential removed, which never appears
 *   anywhere in the answer.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  SiteAgent,
  SiteHarness,
  SiteManagerState,
  SiteMemory,
  SiteStatus,
  SiteVolume,
  SiteWorkspace,
} from '@cluesmith/codev-types';
import type { ProcessCensusEntry } from '../servers/process-census.js';
import {
  fleetMemory,
  readSiteStatus,
  type FleetMemory,
  type SiteStatusSources,
  type SiteWorkspaceSource,
} from '../servers/site-status.js';
import { readOriginUrl } from '../utils/git-origin.js';

/** Each type's fields, each named once: the compiler fails these if one is added or dropped. */
const STATUS_FIELDS = Object.keys({
  load: true, loadReason: true, cpus: true, memory: true, volumes: true, workspaces: true,
  codevVersion: true, harnesses: true, siteManager: true,
} satisfies Record<keyof SiteStatus, true>).sort();
const MEMORY_FIELDS = Object.keys({
  total: true, free: true, fleetRss: true, byWorkspace: true, reason: true,
} satisfies Record<keyof SiteMemory, true>).sort();
const VOLUME_FIELDS = Object.keys({
  device: true, path: true, free: true, total: true, reason: true, agentFarm: true, workspaces: true,
} satisfies Record<keyof SiteVolume, true>).sort();
const WORKSPACE_FIELDS = Object.keys({
  path: true, name: true, running: true, agents: true, repository: true, repositoryReason: true,
} satisfies Record<keyof SiteWorkspace, true>).sort();
const AGENT_FIELDS = Object.keys({ kind: true, id: true, name: true } satisfies Record<keyof SiteAgent, true>).sort();
const HARNESS_FIELDS = Object.keys({
  name: true, installed: true, signedIn: true, reason: true, checkedAt: true, error: true,
} satisfies Record<keyof SiteHarness, true>).sort();

const TOKEN = 'placeholder-token-not-a-credential';
const GB = 1024 ** 3;

const SITE_MANAGER: SiteManagerState = {
  state: 'running', harness: 'claude', reason: null, readinessKnown: true, address: 'manager',
  since: '2026-12-02T00:00:00.000Z', terminalId: 'term-sm',
};

const HARNESSES: SiteHarness[] = [
  { name: 'claude', installed: true, signedIn: true, reason: null, checkedAt: '2026-12-02T00:00:00.000Z', error: null },
  { name: 'codex', installed: true, signedIn: false, reason: 'auth error', checkedAt: '2026-12-02T00:00:00.000Z', error: null },
  { name: 'opencode', installed: false, signedIn: null, reason: 'not installed', checkedAt: '2026-12-02T00:00:00.000Z', error: null },
];

let dir: string;

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codev-2041-site-')));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function workspace(name: string, overrides: Partial<SiteWorkspaceSource> = {}): SiteWorkspaceSource {
  return { workspacePath: path.join(dir, name), workspaceName: name, running: false, terminals: [], ...overrides };
}

interface Machine {
  workspaces?: SiteWorkspaceSource[];
  devices?: Record<string, string | Error>;
  statfs?: Record<string, { free: number; total: number } | Error>;
  fleet?: FleetMemory | Error;
  loadUnavailable?: string | null;
}

/** Sources for a machine described by `m`, recording each `statfs` call. */
function sources(m: Machine, statfsCalls: string[] = []): SiteStatusSources {
  return {
    loadavg: () => [1.5, 1.25, 1],
    loadUnavailable: m.loadUnavailable ?? null,
    cpus: () => 8,
    totalmem: () => 32 * GB,
    freemem: () => 4 * GB,
    fleet: async () => {
      if (m.fleet instanceof Error) throw m.fleet;
      return m.fleet ?? { shellperPids: new Set(), fleetRssKb: 0, byWorkspaceKb: new Map() };
    },
    workspaces: async () => m.workspaces ?? [],
    agentFarmDir: '/af',
    device: async (p) => {
      const d = m.devices?.[p];
      if (d === undefined) throw new Error(`no device for ${p}`);
      if (d instanceof Error) throw d;
      return d;
    },
    statfs: async (p) => {
      statfsCalls.push(p);
      const s = m.statfs?.[p];
      if (s === undefined) throw new Error(`no statfs for ${p}`);
      if (s instanceof Error) throw s;
      return s;
    },
    origin: readOriginUrl,
    codevVersion: '9.9.9',
    harnesses: () => HARNESSES.map((h) => ({ ...h })),
    siteManager: () => ({ ...SITE_MANAGER }),
  };
}

describe('Spec 2041 — site status', () => {
  it('carries exactly the contract fields, in every part', async () => {
    const a = workspace('a', {
      running: true,
      terminals: [{ type: 'architect', id: 'architect', label: 'main', url: '', active: true, architectName: 'main' }],
    });
    fs.mkdirSync(a.workspacePath);
    const status = await readSiteStatus(sources({
      workspaces: [a],
      devices: { '/af': '1', [a.workspacePath]: '1' },
      statfs: { '/af': { free: 10 * GB, total: 100 * GB } },
      fleet: { shellperPids: new Set([10]), fleetRssKb: 2048, byWorkspaceKb: new Map([[a.workspacePath, 2048]]) },
    }));

    expect(Object.keys(status).sort()).toEqual(STATUS_FIELDS);
    expect(Object.keys(status.memory).sort()).toEqual(MEMORY_FIELDS);
    for (const v of status.volumes) expect(Object.keys(v).sort()).toEqual(VOLUME_FIELDS);
    for (const w of status.workspaces) expect(Object.keys(w).sort()).toEqual(WORKSPACE_FIELDS);
    for (const g of status.workspaces[0].agents) expect(Object.keys(g).sort()).toEqual(AGENT_FIELDS);
    for (const h of status.harnesses) expect(Object.keys(h).sort()).toEqual(HARNESS_FIELDS);

    expect(status.load).toEqual({ one: 1.5, five: 1.25, fifteen: 1 });
    expect(status.loadReason).toBeNull();
    expect(status.cpus).toBe(8);
    expect(status.memory).toEqual({
      total: 32 * GB, free: 4 * GB, fleetRss: 2048 * 1024,
      byWorkspace: [{ workspace: a.workspacePath, rss: 2048 * 1024 }], reason: null,
    });
    expect(status.codevVersion).toBe('9.9.9');
    expect(status.harnesses).toEqual(HARNESSES);
    expect(status.siteManager).toEqual(SITE_MANAGER);
  });

  it('two workspaces on one device are listed once, beside the agent-farm volume', async () => {
    const a = workspace('a');
    const b = workspace('b');
    const statfsCalls: string[] = [];
    const status = await readSiteStatus(sources({
      workspaces: [a, b],
      devices: { '/af': '7', [a.workspacePath]: '42', [b.workspacePath]: '42' },
      statfs: { '/af': { free: 1 * GB, total: 2 * GB }, [a.workspacePath]: { free: 300 * GB, total: 500 * GB } },
    }, statfsCalls));

    expect(status.volumes).toEqual([
      { device: '7', path: '/af', free: 1 * GB, total: 2 * GB, reason: null, agentFarm: true, workspaces: [] },
      { device: '42', path: a.workspacePath, free: 300 * GB, total: 500 * GB, reason: null, agentFarm: false, workspaces: [a.workspacePath, b.workspacePath] },
    ]);
    expect(statfsCalls.sort()).toEqual(['/af', a.workspacePath].sort());
  });

  it('the agent-farm directory and a workspace on one device share an entry', async () => {
    const a = workspace('a');
    const status = await readSiteStatus(sources({
      workspaces: [a],
      devices: { '/af': '5', [a.workspacePath]: '5' },
      statfs: { '/af': { free: 1, total: 2 } },
    }));
    expect(status.volumes).toEqual([
      { device: '5', path: '/af', free: 1, total: 2, reason: null, agentFarm: true, workspaces: [a.workspacePath] },
    ]);
  });

  it('an unreadable statfs is null with a reason; an unreadable device gets an entry of its own', async () => {
    const a = workspace('a');
    const b = workspace('b');
    const status = await readSiteStatus(sources({
      workspaces: [a, b],
      devices: { '/af': '1', [a.workspacePath]: '2', [b.workspacePath]: new Error('EACCES: permission denied') },
      statfs: { '/af': new Error('ENOSYS: not implemented'), [a.workspacePath]: { free: 5, total: 9 } },
    }));
    expect(status.volumes).toEqual([
      {
        device: '1', path: '/af', free: null, total: null, agentFarm: true, workspaces: [],
        reason: 'could not read the free space of /af: ENOSYS: not implemented',
      },
      { device: '2', path: a.workspacePath, free: 5, total: 9, reason: null, agentFarm: false, workspaces: [a.workspacePath] },
      {
        device: null, path: b.workspacePath, free: null, total: null, agentFarm: false, workspaces: [b.workspacePath],
        reason: `could not read the device of ${b.workspacePath}: EACCES: permission denied`,
      },
    ]);
  });

  it('missing census data: fleet RSS and its split are null with a reason; the OS figures stay', async () => {
    const status = await readSiteStatus(sources({
      devices: { '/af': '1' },
      statfs: { '/af': { free: 1, total: 2 } },
      fleet: new Error('ps exited 1'),
    }));
    expect(status.memory).toEqual({
      total: 32 * GB, free: 4 * GB, fleetRss: null, byWorkspace: null,
      reason: 'could not read the process table: ps exited 1',
    });
  });

  it('load is null with a reason where the OS keeps none', async () => {
    const status = await readSiteStatus(sources({
      devices: { '/af': '1' },
      statfs: { '/af': { free: 1, total: 2 } },
      loadUnavailable: 'Windows keeps no load averages',
    }));
    expect(status.load).toBeNull();
    expect(status.loadReason).toBe('Windows keeps no load averages');
  });

  it('workspaces: running, live agents by kind, and the origin with no credential anywhere', async () => {
    const a = workspace('a', {
      running: true,
      terminals: [
        { type: 'builder', id: 'spir-7', label: 'spir-7', url: '', active: true },
        { type: 'shell', id: 'shell-1', label: 'Shell 1', url: '', active: true },
        { type: 'file', id: 'file-1', label: 'notes.md', url: '', active: true },
        { type: 'architect', id: 'architect:review', label: 'review', url: '', active: true, architectName: 'review' },
      ],
    });
    const b = workspace('b');
    fs.mkdirSync(path.join(a.workspacePath, '.git'), { recursive: true });
    fs.writeFileSync(path.join(a.workspacePath, '.git', 'config'), `[remote "origin"]\n\turl = https://user:${TOKEN}@github.com/org/a.git\n`);
    fs.mkdirSync(b.workspacePath);

    const status = await readSiteStatus(sources({
      workspaces: [a, b],
      devices: { '/af': '1', [a.workspacePath]: '1', [b.workspacePath]: '1' },
      statfs: { '/af': { free: 1, total: 2 } },
    }));
    expect(status.workspaces).toEqual([
      {
        path: a.workspacePath, name: 'a', running: true,
        agents: [
          { kind: 'builder', id: 'spir-7', name: 'spir-7' },
          { kind: 'shell', id: 'shell-1', name: 'Shell 1' },
          { kind: 'architect', id: 'architect:review', name: 'review' },
        ],
        repository: 'https://github.com/org/a.git', repositoryReason: null,
      },
      { path: b.workspacePath, name: 'b', running: false, agents: [], repository: null, repositoryReason: 'not a git repository' },
    ]);
    expect(JSON.stringify(status)).not.toContain(TOKEN);
  });
});

describe('Spec 2041 — fleet memory', () => {
  const entry = (pid: number, ppid: number, rssKb: number, cmdline: string): ProcessCensusEntry =>
    ({ pid, ppid, rssKb, cmdline }) as ProcessCensusEntry;

  it('sums this Tower\'s shellpers and their direct children, split by workspace', () => {
    const census = [
      entry(10, 1, 100, 'shellper ours ws-a'),
      entry(11, 10, 1000, 'claude'),
      entry(12, 11, 5000, 'mcp-server (a grandchild: not counted)'),
      entry(20, 1, 200, 'shellper ours ws-b'),
      entry(21, 20, 2000, 'codex'),
      entry(30, 1, 300, 'shellper ours site-manager'),
      entry(31, 30, 3000, 'claude'),
      entry(40, 1, 400, 'shellper theirs'),
      entry(41, 40, 4000, 'claude'),
    ];
    const fleet = fleetMemory(census, (cmdline) => cmdline.startsWith('shellper ours'), new Map([[10, '/ws/a'], [20, '/ws/b']]));
    expect([...fleet.shellperPids].sort()).toEqual([10, 20, 30]);
    expect(fleet.fleetRssKb).toBe(100 + 1000 + 200 + 2000 + 300 + 3000);
    expect(fleet.byWorkspaceKb).toEqual(new Map([['/ws/a', 1100], ['/ws/b', 2200]]));
  });
});

describe('Spec 2041 — afx site, for a person', () => {
  it('prints every part, and a reason where a figure is unknown', async () => {
    const { renderSiteStatus } = await import('../commands/site.js');
    const site: SiteStatus = {
      load: null,
      loadReason: 'Windows keeps no load averages',
      cpus: 8,
      memory: { total: 32 * GB, free: 4 * GB, fleetRss: 2 * GB, byWorkspace: [{ workspace: '/ws/a', rss: 2 * GB }], reason: null },
      volumes: [
        { device: '7', path: '/af', free: 10 * GB, total: 100 * GB, reason: null, agentFarm: true, workspaces: ['/ws/a'] },
        { device: null, path: '/ws/b', free: null, total: null, reason: 'could not read the device of /ws/b: EACCES', agentFarm: false, workspaces: ['/ws/b'] },
      ],
      workspaces: [
        { path: '/ws/a', name: 'a', running: true, agents: [{ kind: 'architect', id: 'architect', name: 'main' }], repository: 'https://github.com/org/a.git', repositoryReason: null },
        { path: '/ws/b', name: 'b', running: false, agents: [], repository: null, repositoryReason: 'no origin remote' },
      ],
      codevVersion: '9.9.9',
      harnesses: HARNESSES,
      siteManager: SITE_MANAGER,
    };
    expect(renderSiteStatus(site)).toEqual([
      'Site (Codev 9.9.9)',
      '  Load:        unknown (Windows keeps no load averages); 8 CPUs',
      '  Memory:      4.0 GB free of 32.0 GB (free as the OS reports it)',
      '  Fleet RSS:   2.0 GB',
      '       2.0 GB  /ws/a',
      '',
      'Volumes',
      '  /af: 10.0 GB free of 100.0 GB (the agent-farm directory, 1 workspace)',
      '    /ws/a',
      '  /ws/b: unknown (could not read the device of /ws/b: EACCES) (1 workspace)',
      '    /ws/b',
      '',
      'Workspaces',
      '  a (running): /ws/a',
      '    repository: https://github.com/org/a.git',
      '    agents: architect main',
      '  b (stopped): /ws/b',
      '    repository: none (no origin remote)',
      '',
      'Harnesses',
      expect.stringMatching(/^ {2}claude {4}installed, signed in \[checked .+\]$/),
      expect.stringMatching(/^ {2}codex {5}installed, not signed in \(auth error\) \[checked .+\]$/),
      expect.stringMatching(/^ {2}opencode {2}not installed \[checked .+\]$/),
      '',
      'Site Manager: running (claude)',
    ]);
  });
});
