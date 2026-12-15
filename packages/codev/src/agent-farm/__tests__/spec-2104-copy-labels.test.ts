/**
 * Spec 2104 (C1): a copy is labelled, naming its original's Tower and the export time, on the
 * CLI's surfaces: `afx workspace list` (the address book Tower builds, its text, and `copyOf` in
 * `--json`), `afx status` and `afx workspace start`. A local or cut-over workspace shows nothing.
 *
 * Tower's own APIs (`GET /api/workspaces`, DashboardState, the status and activation answers)
 * are covered in tower-routes.test.ts; the dashboard header in the Playwright suite
 * (e2e/spec-2104-copy-label.test.ts); the wording itself in spec-2104-copy-state.test.ts.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { formatCopyNotice, type AddressBookResponse, type WorkspaceCopyOf } from '@cluesmith/codev-types';

const COPY = '/work/alpha';
const LOCAL = '/work/beta';
const COPY_OF: WorkspaceCopyOf = { towerId: 'tower-0001', towerSlug: 'studio-mac', hostname: 'studio.example.invalid', exportedAt: '2026-12-01T10:00:00.000Z' };
const NOTICE = 'copy of studio-mac · not cut over (exported 2026-12-01T10:00:00.000Z)';

const m = vi.hoisted(() => ({
  workspaceCopyOf: vi.fn(),
  getWorkspaceStatus: vi.fn(),
  activateWorkspace: vi.fn(),
  kv: vi.fn(),
  warn: vi.fn(),
}));

vi.mock('../utils/config.js', () => ({ getConfig: () => ({ workspaceRoot: '/work/alpha' }) }));
vi.mock('../utils/index.js', () => ({ getConfig: () => ({ workspaceRoot: '/work/alpha' }) }));
vi.mock('../state.js', () => ({
  loadState: () => ({ architect: null, architects: [], builders: [], utils: [], annotations: [] }),
  getBuilders: () => [],
  getArchitects: () => [],
  getArchitectByName: () => null,
  lookupBuilderSpawningArchitect: () => null,
  getRegisteredWorkspaces: () => [
    { workspacePath: COPY, explicitName: null },
    { workspacePath: LOCAL, explicitName: null },
  ],
  workspaceCopyOf: (p: string) => m.workspaceCopyOf(p),
}));
vi.mock('../servers/tower-terminals.js', () => ({
  getWorkspaceTerminals: () => new Map(),
  getTerminalManager: () => ({ getSession: () => undefined }),
}));
vi.mock('../lib/tower-client.js', () => ({
  DEFAULT_TOWER_PORT: 4100,
  getTowerClient: () => ({
    towerPort: { port: 4100, source: 'default' },
    probeHealth: async () => ({ state: 'running' }),
    getHealth: async () => ({ status: 'healthy', uptime: 1, activeWorkspaces: 1, memoryUsage: 0 }),
    getVersion: async () => ({ ok: false, status: 404, error: 'Not found' }),
    getWorkspaceStatus: (...a: unknown[]) => m.getWorkspaceStatus(...a),
    getOverview: async () => null,
    getMachineManager: async () => ({ ok: false, error: 'Tower answered 404', unknownRoute: true }),
    getPeerStatus: async () => ({ ok: false, status: 404, error: 'Not found', unknownRoute: true }),
    activateWorkspace: (...a: unknown[]) => m.activateWorkspace(...a),
    getWorkspaceUrl: () => 'http://localhost:4100/workspace/alpha/',
  }),
}));
vi.mock('../commands/tower.js', () => ({ towerStart: vi.fn() }));
vi.mock('../utils/shell.js', () => ({ openBrowser: vi.fn() }));
vi.mock('../../lib/config.js', () => ({ loadConfig: () => ({}) }));
vi.mock('../utils/logger.js', () => ({
  logger: {
    header: vi.fn(), success: vi.fn(), error: vi.fn(), debug: vi.fn(), blank: vi.fn(), row: vi.fn(), info: vi.fn(),
    kv: (...a: unknown[]) => m.kv(...a),
    warn: (...a: unknown[]) => m.warn(...a),
  },
  fatal: (message: string) => {
    throw new Error(`FATAL: ${message}`);
  },
}));

const { addressBook } = await import('../servers/tower-address-book.js');
const { formatAddressBook } = await import('../commands/workspace-list.js');
const { status } = await import('../commands/status.js');
const { start } = await import('../commands/start.js');

// eslint-disable-next-line no-control-regex
const plain = (value: unknown) => String(value).replace(/\x1b\[[0-9;]*m/g, '');

beforeEach(() => {
  for (const fn of Object.values(m)) fn.mockReset();
  m.workspaceCopyOf.mockImplementation((p: string) => (p === COPY ? COPY_OF : null));
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

describe('Spec 2104 C1: the copy label on the CLI surfaces', () => {
  it('the wording names the Tower and the export time', () => {
    expect(formatCopyNotice(COPY_OF)).toBe(NOTICE);
  });

  it("Tower's address book gives each workspace its copyOf, null unless a copy (afx workspace list --json)", () => {
    const book = addressBook();
    expect(book.workspaces.map((w) => [w.path, w.copyOf])).toEqual([[COPY, COPY_OF], [LOCAL, null]]);
    expect(m.workspaceCopyOf.mock.calls.map(([p]) => p).sort()).toEqual([COPY, LOCAL]);
  });

  it('afx workspace list labels the copy under its header, and nothing else', () => {
    const book: AddressBookResponse = {
      workspaces: [
        { path: COPY, running: false, addressName: 'alpha', agents: [], copyOf: COPY_OF },
        { path: LOCAL, running: false, addressName: 'beta', agents: [], copyOf: null },
        // A Tower from before Spec 2104 sends no copyOf.
        { path: '/work/gamma', running: false, addressName: 'gamma', agents: [] },
      ],
    };
    expect(formatAddressBook(book)).toEqual([
      `alpha    ${COPY}    not running`,
      `  ${NOTICE}`,
      `beta     ${LOCAL}    not running`,
      'gamma    /work/gamma    not running',
    ]);
  });

  it('afx workspace list keeps a hostile Tower name to one line', () => {
    const book: AddressBookResponse = {
      workspaces: [{ path: COPY, running: false, addressName: 'alpha', agents: [], copyOf: { ...COPY_OF, towerSlug: 'evil\nInjected line' } }],
    };
    expect(formatAddressBook(book)[1]).toBe('  copy of evil?Injected line · not cut over (exported 2026-12-01T10:00:00.000Z)');
  });

  it('afx status labels a copy under the workspace, and a local or cut-over one not at all', async () => {
    m.getWorkspaceStatus.mockResolvedValue({ path: COPY, name: 'alpha', active: true, terminals: [], copyOf: COPY_OF });
    await status({});
    expect(m.kv.mock.calls.filter(([key]) => key === '  Copy').map(([, value]) => plain(value))).toEqual([NOTICE]);

    m.kv.mockReset();
    m.getWorkspaceStatus.mockResolvedValue({ path: COPY, name: 'alpha', active: true, terminals: [], copyOf: null });
    await status({});
    expect(m.kv.mock.calls.some(([key]) => key === '  Copy')).toBe(false);
  });

  it('afx workspace start says the workspace is a copy and its cron tasks are held, and nothing for one that is not', async () => {
    m.activateWorkspace.mockResolvedValue({ ok: true, copyOf: COPY_OF });
    await start({ noBrowser: true });
    expect(m.warn).toHaveBeenCalledWith(
      `This workspace is a ${NOTICE}. Its cron tasks are held. When it should be the live one, run \`afx workspace cutover\` here.`,
    );

    m.warn.mockReset();
    m.activateWorkspace.mockResolvedValue({ ok: true, copyOf: null });
    await start({ noBrowser: true });
    expect(m.warn).not.toHaveBeenCalled();
  });
});
