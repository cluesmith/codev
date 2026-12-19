/**
 * Spec 2041 (plan phase 6, test 16): machine status, read from injected sources standing in for the
 * machine (`os`, `statfs`, device ids, the process census, Tower's workspaces).
 *
 * - The contract: the answer carries exactly `MachineStatus`'s fields, and each part exactly its own.
 * - Disk per volume: two workspaces on one device are listed once; an unreadable `statfs` or
 *   device id is null with a reason.
 * - Memory: fleet RSS by workspace from the census; a missing census is null with a reason.
 * - Load: null with a reason where the OS keeps none.
 * - Workspaces: live agents by kind; the origin with its credential removed, which never appears
 *   anywhere in the answer.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  MachineAgent,
  MachineHarness,
  MachineManagerState,
  MachineMemory,
  MachineStatus,
  MachineVolume,
  MachineRequestCounts,
  MachineWorkspace,
} from '@cluesmith/codev-types';
import type { ProcessCensusEntry } from '../servers/process-census.js';
import {
  builderOwnersOf,
  fleetMemory,
  readMachineStatus,
  type FleetMemory,
  type MachineStatusSources,
  type MachineWorkspaceSource,
} from '../servers/machine-status.js';
import { readOriginUrl } from '../utils/git-origin.js';
import type { StoredBuilderIdentity } from '../servers/overview.js';
import { DecisionsParseCache, type DecisionsFileRead } from '../servers/decisions/parse-cache.js';
import { DEFAULT_DECISIONS_FILE } from '../servers/decisions/file.js';
import { machineAvailableMemoryDeps, readAvailableMemory, type AvailableMemoryDeps } from '../servers/available-memory.js';
import { execFileSync } from 'node:child_process';

/** Each type's fields, each named once: the compiler fails these if one is added or dropped. */
const STATUS_FIELDS = Object.keys({
  load: true, loadReason: true, cpus: true, memory: true, volumes: true, workspaces: true,
  codevVersion: true, codevCommit: true, harnesses: true, machineManager: true,
} satisfies Record<keyof MachineStatus, true>).sort();
const MEMORY_FIELDS = Object.keys({
  total: true, available: true, availableBasis: true, availableReason: true, free: true, fleetRss: true, byWorkspace: true, reason: true,
} satisfies Record<keyof MachineMemory, true>).sort();
const VOLUME_FIELDS = Object.keys({
  device: true, path: true, free: true, total: true, reason: true, agentFarm: true, workspaces: true,
} satisfies Record<keyof MachineVolume, true>).sort();
const WORKSPACE_FIELDS = Object.keys({
  path: true, name: true, running: true, agents: true, repository: true, repositoryReason: true,
  decisionsFile: true, openDecisions: true, openRequests: true, decisionsReason: true,
} satisfies Record<keyof MachineWorkspace, true>).sort();
const AGENT_FIELDS = Object.keys({
  kind: true, id: true, name: true, spawnedByArchitect: true, predatesOutputFix: true,
} satisfies Record<keyof MachineAgent, true>).sort();
const HARNESS_FIELDS = Object.keys({
  name: true, installed: true, signedIn: true, plan: null, reason: true, checkedAt: true, error: true,
} satisfies Record<keyof MachineHarness, true>).sort();

const TOKEN = 'placeholder-token-not-a-credential';
const GB = 1024 ** 3;

const MACHINE_MANAGER: MachineManagerState = {
  state: 'running', harness: 'claude', reason: null, readinessKnown: true, address: 'manager',
  since: '2026-12-02T00:00:00.000Z', terminalId: 'term-mm',
};

const HARNESSES: MachineHarness[] = [
  { name: 'claude', installed: true, signedIn: true, plan: null, reason: null, checkedAt: '2026-12-02T00:00:00.000Z', error: null },
  { name: 'codex', installed: true, signedIn: false, plan: null, reason: 'auth error', checkedAt: '2026-12-02T00:00:00.000Z', error: null },
  { name: 'opencode', installed: false, signedIn: null, plan: null, reason: 'not installed', checkedAt: '2026-12-02T00:00:00.000Z', error: null },
];

let dir: string;

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codev-2041-machine-')));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function workspace(name: string, overrides: Partial<MachineWorkspaceSource> = {}): MachineWorkspaceSource {
  return { workspacePath: path.join(dir, name), workspaceName: name, running: false, terminals: [], ...overrides };
}

interface Machine {
  workspaces?: MachineWorkspaceSource[];
  devices?: Record<string, string | Error>;
  statfs?: Record<string, { free: number; total: number } | Error>;
  fleet?: FleetMemory | Error;
  loadUnavailable?: string | null;
  available?: { bytes: number; basis: string } | Error;
  /** Spec 2045: each workspace's Decisions file; by default none has one. */
  decisions?: (workspacePaths: readonly string[]) => Promise<DecisionsFileRead[]>;
  /** Spec 2045: each workspace's builders' recorded spawners; by default none is recorded. */
  builderOwners?: (workspacePath: string) => ReadonlyMap<string, string>;
  /** Spec 2269: each workspace's open requests by whose turn it is; by default none. */
  requestCounts?: (workspacePath: string) => MachineRequestCounts;
}

/** A workspace with no Decisions file, as the parse cache reads it. */
const NO_DECISIONS_FILE: DecisionsFileRead = { hasFile: false, filePath: DEFAULT_DECISIONS_FILE, open: null, reason: null };
const NO_DECISIONS_FIELDS = {
  decisionsFile: false, openDecisions: null, openRequests: { waiting: 0, responding: 0 }, decisionsReason: `there is no Decisions file at ${DEFAULT_DECISIONS_FILE}`,
};

/** Sources for a machine described by `m`, recording each `statfs` call. */
function sources(m: Machine, statfsCalls: string[] = []): MachineStatusSources {
  return {
    loadavg: () => [1.5, 1.25, 1],
    loadUnavailable: m.loadUnavailable ?? null,
    cpus: () => 8,
    totalmem: () => 32 * GB,
    freemem: () => 4 * GB,
    availableMemory: async () => {
      if (m.available instanceof Error) throw m.available;
      return m.available ?? { bytes: 20 * GB, basis: 'THE BASIS' };
    },
    availableMemoryBasis: 'THE BASIS, UNREAD',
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
    decisions: m.decisions ?? (async (paths) => paths.map(() => ({ ...NO_DECISIONS_FILE }))),
    requestCounts: m.requestCounts ?? (() => ({ waiting: 0, responding: 0 })),
    onIce: () => new Set(),
    builderOwners: m.builderOwners ?? (() => new Map()),
    codevVersion: '9.9.9',
    codevCommit: '0123abcde',
    harnesses: () => HARNESSES.map((h) => ({ ...h })),
    machineManager: () => ({ ...MACHINE_MANAGER }),
  };
}

describe('Spec 2041 — machine status', () => {
  it('carries exactly the contract fields, in every part', async () => {
    const a = workspace('a', {
      running: true,
      terminals: [{ type: 'architect', id: 'architect', label: 'main', url: '', active: true, architectName: 'main' }],
    });
    fs.mkdirSync(a.workspacePath);
    const status = await readMachineStatus(sources({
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
      total: 32 * GB, available: 20 * GB, availableBasis: 'THE BASIS', availableReason: null, free: 4 * GB, fleetRss: 2048 * 1024,
      byWorkspace: [{ workspace: a.workspacePath, rss: 2048 * 1024 }], reason: null,
    });
    expect(status.codevVersion).toBe('9.9.9');
    expect(status.codevCommit).toBe('0123abcde');
    expect(status.harnesses).toEqual(HARNESSES);
    expect(status.machineManager).toEqual(MACHINE_MANAGER);
  });

  it('two workspaces on one device are listed once, beside the agent-farm volume', async () => {
    const a = workspace('a', { running: true });
    const b = workspace('b', { running: true });
    const statfsCalls: string[] = [];
    const status = await readMachineStatus(sources({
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
    const a = workspace('a', { running: true });
    const status = await readMachineStatus(sources({
      workspaces: [a],
      devices: { '/af': '5', [a.workspacePath]: '5' },
      statfs: { '/af': { free: 1, total: 2 } },
    }));
    expect(status.volumes).toEqual([
      { device: '5', path: '/af', free: 1, total: 2, reason: null, agentFarm: true, workspaces: [a.workspacePath] },
    ]);
  });

  it('an unreadable statfs is null with a reason; an unreadable device gets an entry of its own', async () => {
    const a = workspace('a', { running: true });
    const b = workspace('b', { running: true });
    const status = await readMachineStatus(sources({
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
    const status = await readMachineStatus(sources({
      devices: { '/af': '1' },
      statfs: { '/af': { free: 1, total: 2 } },
      fleet: new Error('ps exited 1'),
    }));
    expect(status.memory).toEqual({
      total: 32 * GB, available: 20 * GB, availableBasis: 'THE BASIS', availableReason: null, free: 4 * GB, fleetRss: null, byWorkspace: null,
      reason: 'could not read the process table: ps exited 1',
    });
  });

  it('load is null with a reason where the OS keeps none', async () => {
    const status = await readMachineStatus(sources({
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

    const status = await readMachineStatus(sources({
      workspaces: [a, b],
      devices: { '/af': '1', [a.workspacePath]: '1', [b.workspacePath]: '1' },
      statfs: { '/af': { free: 1, total: 2 } },
    }));
    expect(status.workspaces).toEqual([
      {
        path: a.workspacePath, name: 'a', running: true,
        agents: [
          { kind: 'builder', id: 'spir-7', name: 'spir-7', spawnedByArchitect: null, predatesOutputFix: false },
          { kind: 'shell', id: 'shell-1', name: 'Shell 1', spawnedByArchitect: null, predatesOutputFix: false },
          { kind: 'architect', id: 'architect:review', name: 'review', spawnedByArchitect: null, predatesOutputFix: false },
        ],
        repository: 'https://github.com/org/a.git', repositoryReason: null,
        ...NO_DECISIONS_FIELDS,
      },
      {
        path: b.workspacePath, name: 'b', running: false, agents: [],
        repository: null, repositoryReason: null, decisionsFile: null, openDecisions: null, openRequests: null, decisionsReason: null,
      },
    ]);
    expect(JSON.stringify(status)).not.toContain(TOKEN);
  });

  it("Spec 2045: a builder carries its recorded spawner, by its terminal id; architects and shells carry null", async () => {
    const a = workspace('a', {
      running: true,
      terminals: [
        { type: 'architect', id: 'architect', label: 'main', url: '', active: true, architectName: 'main' },
        { type: 'builder', id: 'Builder-SPIR-7', label: 'Builder-SPIR-7', url: '', active: true },
        { type: 'builder', id: 'builder-spir-8', label: 'builder-spir-8', url: '', active: true },
        { type: 'shell', id: 'shell-1', label: 'Shell 1', url: '', active: true },
      ],
    });
    const b = workspace('b', {
      running: true,
      terminals: [{ type: 'architect', id: 'architect', label: 'main', url: '', active: true, architectName: 'main' }],
    });
    const c = workspace('c');
    const asked: string[] = [];
    const status = await readMachineStatus(sources({
      workspaces: [a, b, c],
      builderOwners: (workspacePath) => {
        asked.push(workspacePath);
        return new Map([['builder-spir-7', 'review'], ['builder-spir-9', 'main']]);
      },
    }));
    expect(status.workspaces[0].agents.map((g) => [g.id, g.spawnedByArchitect])).toEqual([
      ['architect', null],
      ['Builder-SPIR-7', 'review'],
      ['builder-spir-8', null],
      ['shell-1', null],
    ]);
    // Read once, and only for a workspace with a builder terminal.
    expect(asked).toEqual([a.workspacePath]);
  });

  it("Spec 2045: the builders table's spawners, keyed by role id as discovery derives it", () => {
    const stored = new Map<string, StoredBuilderIdentity>([
      ['/ws/a/.builders/spir-7', { roleId: 'builder-spir-7', issueNumber: '7', spawnedByArchitect: 'review' }],
      // A legacy row whose id is not a role id: the role id comes from the worktree's name.
      ['/ws/a/.builders/bugfix-42-slug', { roleId: 'bugfix-42', issueNumber: '42', spawnedByArchitect: 'main' }],
      ['/ws/a/.builders/spir-8', { roleId: 'builder-spir-8', issueNumber: '8', spawnedByArchitect: null }],
    ]);
    expect(builderOwnersOf(stored)).toEqual(new Map([['builder-spir-7', 'review'], ['builder-bugfix-42', 'main']]));
  });

  it("Spec 2045: each running workspace carries its Decisions file's facts", async () => {
    const origHome = process.env.HOME;
    process.env.HOME = path.join(dir, 'home');
    try {
      const withFile = (name: string, items: string) => {
        const w = workspace(name, { running: true });
        fs.mkdirSync(path.join(w.workspacePath, 'codev', 'state'), { recursive: true });
        fs.writeFileSync(path.join(w.workspacePath, DEFAULT_DECISIONS_FILE), `# Decisions\n\n## Open\n\n${items}\n## Ruled\n`);
        return w;
      };
      const open = (id: string, ruling = '') => `### ${id} · Ship ${id}?\n\n**Your word:** \`yes\` / \`no\`\n${ruling ? `\n${ruling}\n` : ''}\n`;
      const two = withFile('two', `${open('main-1')}${open('main-2', '\`yes\`')}${open('main-3')}`);
      const one = withFile('one', open('main-4'));
      const none = workspace('none', { running: true });
      fs.mkdirSync(none.workspacePath);
      const invalid = workspace('invalid', { running: true });
      fs.mkdirSync(path.join(invalid.workspacePath, '.codev'), { recursive: true });
      fs.writeFileSync(path.join(invalid.workspacePath, '.codev', 'config.json'), JSON.stringify({ dashboard: { decisionsFile: '/abs.md' } }));
      const cache = new DecisionsParseCache();

      const status = await readMachineStatus(sources({
        workspaces: [two, one, none, invalid],
        decisions: (paths) => cache.readMany(paths, paths),
      }));
      expect(status.workspaces.map(({ name, decisionsFile, openDecisions }) => [name, decisionsFile, openDecisions])).toEqual([
        ['two', true, 2],
        ['one', true, 1],
        ['none', false, null],
        ['invalid', null, null],
      ]);
      expect(status.workspaces.map((w) => w.decisionsReason)).toEqual([
        null,
        null,
        `there is no Decisions file at ${DEFAULT_DECISIONS_FILE}`,
        expect.stringMatching(/^the codev config could not be loaded: dashboard\.decisionsFile must be relative to the workspace root/),
      ]);
    } finally {
      process.env.HOME = origHome;
    }
  });
});

// Issue #2156: Tower serves information only on running workspaces. A stopped one is listed so it
// can be started; nothing of it is read.
describe('Issue #2156 — nothing of a stopped workspace is read', () => {
  /** A running workspace and a stopped one; every source throws if it is asked about the stopped one. */
  function runningAndStopped() {
    const live = workspace('live', {
      running: true,
      terminals: [{ type: 'architect', id: 'architect', label: 'main', url: '', active: true, architectName: 'main' }],
    });
    const dormant = workspace('dormant');
    const asked = { decisions: [] as string[], origin: [] as string[], device: [] as string[], statfs: [] as string[] };
    const notAboutTheStoppedOne = (read: keyof typeof asked, p: string) => {
      asked[read].push(p);
      if (p === dormant.workspacePath) throw new Error(`${read} was asked about the stopped workspace`);
    };
    const machine: MachineStatusSources = {
      ...sources({
        workspaces: [live, dormant],
        devices: { '/af': '1', [live.workspacePath]: '1', [dormant.workspacePath]: '2' },
        statfs: { '/af': { free: 1, total: 2 }, [dormant.workspacePath]: { free: 3, total: 4 } },
      }),
      decisions: async (paths) => paths.map((p) => {
        notAboutTheStoppedOne('decisions', p);
        return { ...NO_DECISIONS_FILE };
      }),
      origin: async (p) => {
        notAboutTheStoppedOne('origin', p);
        return { url: 'https://github.com/org/live.git', reason: null };
      },
    };
    const device = machine.device;
    machine.device = async (p) => {
      notAboutTheStoppedOne('device', p);
      return device(p);
    };
    const statfs = machine.statfs;
    machine.statfs = async (p) => {
      notAboutTheStoppedOne('statfs', p);
      return statfs(p);
    };
    return { live, dormant, asked, machine };
  }

  it('its Decisions file is not read: the source is not asked about it, and its three decisions fields are null', async () => {
    const { live, dormant, asked, machine } = runningAndStopped();
    const status = await readMachineStatus(machine);
    expect(asked.decisions).toEqual([live.workspacePath]);
    expect(status.workspaces).toEqual([
      expect.objectContaining({ path: live.workspacePath, running: true, ...NO_DECISIONS_FIELDS }),
      expect.objectContaining({ path: dormant.workspacePath, running: false, decisionsFile: null, openDecisions: null, openRequests: null, decisionsReason: null }),
    ]);
  });

  it('its git origin is not read: repository and repositoryReason are null', async () => {
    const { live, dormant, asked, machine } = runningAndStopped();
    const status = await readMachineStatus(machine);
    expect(asked.origin).toEqual([live.workspacePath]);
    expect(status.workspaces.map(({ name, repository, repositoryReason }) => [name, repository, repositoryReason])).toEqual([
      ['live', 'https://github.com/org/live.git', null],
      ['dormant', null, null],
    ]);
  });

  it('its volume is not read, and a volume only it is on is not reported', async () => {
    const { live, asked, machine } = runningAndStopped();
    const status = await readMachineStatus(machine);
    expect(asked.device.sort()).toEqual(['/af', live.workspacePath].sort());
    expect(asked.statfs).toEqual(['/af']);
    expect(status.volumes).toEqual([
      { device: '1', path: '/af', free: 1, total: 2, reason: null, agentFarm: true, workspaces: [live.workspacePath] },
    ]);
  });

  it('a stopped workspace with a retired config file is listed with no error, its config never loaded', async () => {
    const origHome = process.env.HOME;
    process.env.HOME = path.join(dir, 'home');
    try {
      const live = workspace('live', {
        running: true,
        terminals: [{ type: 'architect', id: 'architect', label: 'main', url: '', active: true, architectName: 'main' }],
      });
      const dormant = workspace('dormant');
      fs.mkdirSync(live.workspacePath);
      fs.mkdirSync(dormant.workspacePath);
      fs.writeFileSync(path.join(dormant.workspacePath, 'af-config.json'), '{}');
      const cache = new DecisionsParseCache();
      const status = await readMachineStatus(sources({
        workspaces: [live, dormant],
        devices: { '/af': '1', [live.workspacePath]: '1' },
        statfs: { '/af': { free: 1, total: 2 } },
        decisions: (paths) => cache.readMany(paths, paths),
      }));
      expect(status.workspaces[1]).toEqual({
        path: dormant.workspacePath, name: 'dormant', running: false, agents: [],
        repository: null, repositoryReason: null, decisionsFile: null, openDecisions: null, openRequests: null, decisionsReason: null,
      });
      expect(JSON.stringify(status)).not.toContain('af-config.json');
    } finally {
      process.env.HOME = origHome;
    }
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
      entry(30, 1, 300, 'shellper ours machine-manager'),
      entry(31, 30, 3000, 'claude'),
      entry(40, 1, 400, 'shellper theirs'),
      entry(41, 40, 4000, 'claude'),
    ];
    const fleet = fleetMemory(census, (entry) => entry.cmdline.startsWith('shellper ours'), new Map([[10, '/ws/a'], [20, '/ws/b']]));
    expect([...fleet.shellperPids].sort()).toEqual([10, 20, 30]);
    expect(fleet.fleetRssKb).toBe(100 + 1000 + 200 + 2000 + 300 + 3000);
    expect(fleet.byWorkspaceKb).toEqual(new Map([['/ws/a', 1100], ['/ws/b', 2200]]));
  });
});

describe('Spec 2041 — afx machine, for a person', () => {
  it('prints every part, and a reason where a figure is unknown', async () => {
    const { renderMachineStatus } = await import('../commands/machine.js');
    const machine: MachineStatus = {
      load: null,
      loadReason: 'Windows keeps no load averages',
      cpus: 8,
      memory: {
        total: 32 * GB, available: 20 * GB, availableBasis: 'THE BASIS', availableReason: null, free: 4 * GB,
        fleetRss: 2 * GB, byWorkspace: [{ workspace: '/ws/a', rss: 2 * GB }], reason: null,
      },
      volumes: [
        { device: '7', path: '/af', free: 10 * GB, total: 100 * GB, reason: null, agentFarm: true, workspaces: ['/ws/a'] },
        { device: null, path: '/ws/c', free: null, total: null, reason: 'could not read the device of /ws/c: EACCES', agentFarm: false, workspaces: ['/ws/c'] },
      ],
      workspaces: [
        {
          path: '/ws/a', name: 'a', running: true, agents: [{ kind: 'architect', id: 'architect', name: 'main', spawnedByArchitect: null, predatesOutputFix: false }],
          repository: 'https://github.com/org/a.git', repositoryReason: null, decisionsFile: true, openDecisions: 3, decisionsReason: null,
        },
        // Issue #2156: nothing of a stopped workspace is read, so it prints its line and nothing more.
        {
          path: '/ws/b', name: 'b', running: false, agents: [], repository: null, repositoryReason: null,
          decisionsFile: null, openDecisions: null, decisionsReason: null,
        },
        {
          path: '/ws/c', name: 'c', running: true, agents: [], repository: null, repositoryReason: 'no origin remote',
          decisionsFile: null, openDecisions: null, decisionsReason: 'the codev config could not be loaded: bad JSON',
        },
        {
          path: '/ws/d', name: 'd', running: true, agents: [], repository: null, repositoryReason: 'not a git repository',
          decisionsFile: false, openDecisions: null, decisionsReason: `there is no Decisions file at ${DEFAULT_DECISIONS_FILE}`,
        },
      ],
      codevVersion: '9.9.9',
      codevCommit: '0123abcde',
      harnesses: HARNESSES,
      machineManager: MACHINE_MANAGER,
    };
    expect(renderMachineStatus(machine)).toEqual([
      'Machine (Codev 9.9.9, 0123abcde)',
      '  Load:        unknown (Windows keeps no load averages); 8 CPUs',
      '  Memory:      20.0 GB available of 32.0 GB, by THE BASIS',
      '  Fleet RSS:   2.0 GB',
      '       2.0 GB  /ws/a',
      '',
      'Volumes',
      '  /af: 10.0 GB free of 100.0 GB (the agent-farm directory, 1 workspace)',
      '    /ws/a',
      '  /ws/c: unknown (could not read the device of /ws/c: EACCES) (1 workspace)',
      '    /ws/c',
      '',
      'Workspaces',
      '  a (running): /ws/a',
      '    repository: https://github.com/org/a.git',
      '    agents: architect main',
      '    attention: 3 waiting',
      '  b (stopped): /ws/b',
      '  c (running): /ws/c',
      '    repository: none (no origin remote)',
      '    attention: unknown (the codev config could not be loaded: bad JSON)',
      '  d (running): /ws/d',
      '    repository: none (not a git repository)',
      '',
      'Harnesses',
      expect.stringMatching(/^ {2}claude {4}installed, signed in \[checked .+\]$/),
      expect.stringMatching(/^ {2}codex {5}installed, not signed in \(auth error\) \[checked .+\]$/),
      expect.stringMatching(/^ {2}opencode {2}not installed \[checked .+\]$/),
      '',
      'Machine Manager: running (claude)',
    ]);
  });

  it('Issue #2295: the requests being answered are printed beside what waits, never in it, and nothing at none', async () => {
    const { renderMachineStatus } = await import('../commands/machine.js');
    const attention = (over: Partial<MachineWorkspace>): string[] => {
      const workspace: MachineWorkspace = {
        path: '/ws/a', name: 'a', running: true, agents: [], repository: null, repositoryReason: 'no origin remote',
        decisionsFile: true, openDecisions: 2, decisionsReason: null, ...over,
      };
      const machine = {
        load: null, loadReason: 'not read', cpus: 8,
        memory: { total: 1, available: null, availableBasis: 'x', availableReason: null, free: 1, fleetRss: null, byWorkspace: [], reason: 'not read' },
        volumes: [], workspaces: [workspace], codevVersion: '9.9.9', harnesses: [], machineManager: MACHINE_MANAGER,
      } satisfies MachineStatus;
      return renderMachineStatus(machine).filter((line) => line.includes('attention:')).map((line) => line.trim());
    };
    expect(attention({ openRequests: { waiting: 1, responding: 3 } })).toEqual(['attention: 2 waiting, 3 responding']);
    expect(attention({ openRequests: { waiting: 1, responding: 0 } })).toEqual(['attention: 2 waiting']);
    // A Tower older than the field.
    expect(attention({})).toEqual(['attention: 2 waiting']);
    const noFile = { decisionsFile: false, openDecisions: null, decisionsReason: 'there is no Decisions file at x.md' };
    expect(attention({ ...noFile, openRequests: { waiting: 0, responding: 0 } })).toEqual([]);
    expect(attention({ ...noFile, openRequests: { waiting: 0, responding: 1 } })).toEqual(['attention: 0 waiting, 1 responding']);
    expect(attention({ ...noFile, openRequests: { waiting: 1, responding: 0 } })).toEqual(['attention: 1 waiting']);
    // A Tower older than the field says nothing of a workspace with no file; requests that could not be read are said.
    expect(attention(noFile)).toEqual([]);
    expect(attention({ ...noFile, openRequests: null, decisionsReason: 'no file; its requests could not be read: locked' })).toEqual(['attention: unknown (no file; its requests could not be read: locked)']);
    expect(attention({ openDecisions: null, decisionsReason: 'EACCES', openRequests: { waiting: 1, responding: 1 } })).toEqual(['attention: unknown (EACCES), 1 responding']);
  });

  it('Issue #2437: items outside ## Open are named on the attention line, which never says 0 waiting beside them', async () => {
    const { renderMachineStatus } = await import('../commands/machine.js');
    const attention = (over: Partial<MachineWorkspace>): string[] => {
      const workspace: MachineWorkspace = {
        path: '/ws/a', name: 'a', running: true, agents: [], repository: null, repositoryReason: 'no origin remote',
        decisionsFile: true, openDecisions: 0, openRequests: { waiting: 0, responding: 0 }, decisionsReason: null, ...over,
      };
      const machine = {
        load: null, loadReason: 'not read', cpus: 8,
        memory: { total: 1, available: null, availableBasis: 'x', availableReason: null, free: 1, fleetRss: null, byWorkspace: [], reason: 'not read' },
        volumes: [], workspaces: [workspace], codevVersion: '9.9.9', harnesses: [], machineManager: MACHINE_MANAGER,
      } satisfies MachineStatus;
      return renderMachineStatus(machine).filter((line) => line.includes('attention:')).map((line) => line.trim());
    };
    expect(attention({ outsideOpen: ['main-1'] })).toEqual(['attention: the file has 1 item outside ## Open, not shown here: main-1']);
    expect(attention({ outsideOpen: ['main-1'], openRequests: { waiting: 0, responding: 1 } }))
      .toEqual(['attention: 1 responding; the file has 1 item outside ## Open, not shown here: main-1']);
    expect(attention({ openDecisions: 2, outsideOpen: ['main-1', 'web-3'], openRequests: { waiting: 1, responding: 1 } }))
      .toEqual(['attention: 2 waiting, 1 responding; the file has 2 items outside ## Open, not shown here: main-1, web-3']);
    // None outside, and another Tower's read, which does not carry them: the count alone, as before.
    expect(attention({ outsideOpen: [] })).toEqual(['attention: 0 waiting']);
    expect(attention({})).toEqual(['attention: 0 waiting']);
  });

  it('#2270: a signed-in harness\'s line names its plan, as the report names it', async () => {
    const { renderMachineStatus } = await import('../commands/machine.js');
    const machine = (harness: MachineHarness): MachineStatus => ({
      load: null, loadReason: 'not read', cpus: 8,
      memory: { total: null, available: null, availableBasis: null, availableReason: null, free: null, fleetRss: null, byWorkspace: [], reason: 'not read' },
      volumes: [], workspaces: [], codevVersion: '9.9.9', harnesses: [harness], machineManager: MACHINE_MANAGER,
    });
    const lines = (harness: MachineHarness) => renderMachineStatus(machine(harness)).filter((line) => line.startsWith('  claude'));
    expect(lines({ ...HARNESSES[0], plan: 'Ultra' })).toEqual([expect.stringMatching(/^ {2}claude {4}installed, signed in · Ultra \[checked .+\]$/)]);
    expect(lines({ ...HARNESSES[0], plan: null })).toEqual([expect.stringMatching(/^ {2}claude {4}installed, signed in \[checked .+\]$/)]);
  });

  it('Spec 2045: afx machine --json prints the report as served, the decisions and owner fields included', async () => {
    const served = {
      path: '/ws/a', name: 'a', running: true,
      agents: [
        { kind: 'architect', id: 'architect', name: 'main', spawnedByArchitect: null, predatesOutputFix: false },
        { kind: 'builder', id: 'builder-spir-7', name: 'builder-spir-7', spawnedByArchitect: 'review', predatesOutputFix: false },
        { kind: 'builder', id: 'builder-spir-8', name: 'builder-spir-8', spawnedByArchitect: null, predatesOutputFix: false },
        { kind: 'shell', id: 'shell-1', name: 'Shell 1', spawnedByArchitect: null, predatesOutputFix: false },
      ],
      repository: null, repositoryReason: 'no origin remote',
      decisionsFile: true, openDecisions: 2, openRequests: { waiting: 1, responding: 1 }, decisionsReason: null,
    } satisfies MachineWorkspace;
    vi.resetModules();
    vi.doMock('../lib/tower-client.js', async (importOriginal) => ({
      ...(await importOriginal<typeof import('../lib/tower-client.js')>()),
      getTowerClient: () => ({ getMachineStatus: async () => ({ ok: true, machine: { workspaces: [served] } }) }),
    }));
    const printed: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((...args) => { printed.push(args.join(' ')); });
    try {
      const { machineStatus } = await import('../commands/machine.js');
      await machineStatus({ json: true });
    } finally {
      log.mockRestore();
      vi.doUnmock('../lib/tower-client.js');
    }
    expect(JSON.parse(printed.join('\n')).workspaces).toEqual([served]);
  });
});

/**
 * The memory headline is memory available to new work, never `os.freemem()`. On macOS libuv's
 * free figure is the free pages alone, which macOS keeps low by design: a Mac at ease read as one
 * nearly out of memory (found by the architect, 2 Dec 2026). Verified against libuv's source per version:
 * Node 22's `process.availableMemory()` is those same free pages on macOS, so macOS reads the
 * kernel's memory-status level instead.
 */
describe('Spec 2041 — memory available to new work', () => {
  const FREE_PAGES = 70 * 1024 * 1024;
  const deps = (over: Partial<AvailableMemoryDeps>): AvailableMemoryDeps => ({
    platform: 'darwin',
    total: 32 * GB,
    memorystatusLevel: async () => '40\n',
    processAvailableMemory: () => { throw new Error('process.availableMemory() must not be the macOS source'); },
    ...over,
  });

  it("macOS: the kernel's memory-status level of the total, not process.availableMemory()", async () => {
    const read = await readAvailableMemory(deps({}));
    expect(read.bytes).toBe(Math.round(0.4 * 32 * GB));
    expect(read.basis).toBe("macOS's memory-status level, 40% (kern.memorystatus_level, as memory_pressure reports it)");
  });

  // Spec 2104 (F1, #2047): a Machine Manager waiting at a first-run screen the render gate named.
  // GET /api/machine carries its state as Tower holds it (the reason is the screen's words, the
  // screen named for the page), and `afx machine` prints the words.
  it('Spec 2104 F1: a Machine Manager at a named first-run screen: GET /api/machine carries the words and the screen; afx machine prints the words', async () => {
    const reason = "waiting for your answer in its terminal: Claude Code asks whether to trust this folder. Run `afx manager attach` to answer it, or answer it in its pane on Tower's page";
    const named: MachineManagerState = { ...MACHINE_MANAGER, state: 'not-ready', reason, firstRunScreen: 'folder-trust' };
    const status = await readMachineStatus({
      ...sources({ devices: { '/af': '1' }, statfs: { '/af': { free: 1, total: 2 } } }),
      machineManager: () => ({ ...named }),
    });
    expect(status.machineManager).toEqual(named);
    const { renderMachineStatus } = await import('../commands/machine.js');
    expect(renderMachineStatus(status).find((l) => l.startsWith('Machine Manager:'))).toBe(`Machine Manager: not ready (claude) (${reason})`);
  });

  it('macOS: the headline in machine status, afx machine and its JSON is the available figure, not the free pages', async () => {
    const available = await readAvailableMemory(deps({}));
    const status = await readMachineStatus({
      ...sources({ devices: { '/af': '1' }, statfs: { '/af': { free: 1, total: 2 } }, available }),
      freemem: () => FREE_PAGES,
    });
    expect(status.memory.available).toBe(Math.round(0.4 * 32 * GB));
    expect(status.memory.available).not.toBe(status.memory.free);
    expect(status.memory.free).toBe(FREE_PAGES);
    const { renderMachineStatus } = await import('../commands/machine.js');
    const memoryLine = renderMachineStatus(status).find((l) => l.startsWith('  Memory:'));
    expect(memoryLine).toBe(`  Memory:      12.8 GB available of 32.0 GB, by ${available.basis}`);
    expect(memoryLine).not.toContain('70.0 MB');
  });

  it('macOS: a level that cannot be read is not known, with the reason, and never the free pages', async () => {
    for (const bad of ['', 'abc', '101', '-5']) {
      await expect(readAvailableMemory(deps({ memorystatusLevel: async () => bad }))).rejects.toThrow(/kern\.memorystatus_level read as/);
    }
    await expect(readAvailableMemory(deps({ memorystatusLevel: async () => { throw new Error('sysctl: unknown oid'); } })))
      .rejects.toThrow('sysctl: unknown oid');

    const status = await readMachineStatus({
      ...sources({ devices: { '/af': '1' }, statfs: { '/af': { free: 1, total: 2 } }, available: new Error('sysctl: unknown oid') }),
      freemem: () => FREE_PAGES,
    });
    expect(status.memory.available).toBeNull();
    expect(status.memory.availableReason).toBe('could not read the memory available: sysctl: unknown oid');
    expect(status.memory.availableBasis).toBe('THE BASIS, UNREAD');
    const { renderMachineStatus } = await import('../commands/machine.js');
    expect(renderMachineStatus(status).find((l) => l.startsWith('  Memory:')))
      .toBe('  Memory:      available not known (could not read the memory available: sysctl: unknown oid); 32.0 GB in all');
  });

  it('Linux and Windows: process.availableMemory(), and the memory-status level is never read', async () => {
    for (const platform of ['linux', 'win32'] as const) {
      const read = await readAvailableMemory(deps({
        platform,
        memorystatusLevel: async () => { throw new Error('not macOS'); },
        processAvailableMemory: () => 12 * GB,
      }));
      expect(read.bytes).toBe(12 * GB);
      expect(read.basis).toMatch(platform === 'linux' ? /MemAvailable/ : /available physical memory/);
    }
  });

  it.runIf(process.platform === 'darwin')('on this Mac: the figure is the one memory_pressure reports, not os.freemem()', async () => {
    const read = await readAvailableMemory(machineAvailableMemoryDeps(os.totalmem()));
    const pressure = execFileSync('/usr/bin/memory_pressure', [], { encoding: 'utf-8' });
    const percent = Number(/System-wide memory free percentage: (\d+)%/.exec(pressure)![1]);
    // Read moments apart, so allow a few points of drift.
    expect(Math.abs(read.bytes / os.totalmem() * 100 - percent)).toBeLessThanOrEqual(3);
    expect(read.bytes).not.toBe(os.freemem());
  });
});
