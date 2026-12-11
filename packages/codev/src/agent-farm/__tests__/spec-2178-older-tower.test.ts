/**
 * Spec 2178 Phase 4 (R11): a CLI that asks Tower to start an architect on a profile or one-off
 * first confirms the running Tower supports profiles. A Tower from before them would ignore the
 * choice and start the default, so it is never asked: `afx workspace add-architect` and
 * `afx workspace start` refuse with the older-Tower message, and no architect request is sent.
 *
 * The commands run for real, through the real SDK client, against a transport that answers as that
 * Tower does: liveness with a `schemaVersion` below this spec's migration, or no liveness route.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import type { LaunchChoiceRequest } from '@cluesmith/codev-types';
import { TowerClient as SdkTowerClient } from '@cluesmith/codev-sdk/tower-client';
import { AGENT_LAUNCH_SCHEMA_VERSION } from '../db/migrations.js';

const transport = vi.hoisted(() => ({ fetchFn: undefined as unknown as typeof fetch }));

vi.mock('../lib/tower-client.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/tower-client.js')>()),
  TowerClient: class extends SdkTowerClient {
    constructor() {
      super({ fetchFn: (...args: Parameters<typeof fetch>) => transport.fetchFn(...args) });
    }
  },
  getTowerClient: () => new SdkTowerClient({ fetchFn: (...args: Parameters<typeof fetch>) => transport.fetchFn(...args) }),
}));

const { workspaceAddArchitect } = await import('../commands/workspace-add-architect.js');
const { start } = await import('../commands/start.js');
const { profileStartRefusal } = await import('../utils/architect-launch-flags.js');

interface Request {
  method: string;
  path: string;
  body: Record<string, unknown> | undefined;
}

const LIVE = '/health/live';

function json(status: number, payload: unknown): Response {
  return new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } });
}

/**
 * A Tower, as a transport: liveness answers with `schemaVersion` (or the catch-all 404 when it is
 * null, a Tower from before the route); `/health` is healthy; the two architect routes succeed.
 */
function towerAt(schemaVersion: number | null): Request[] {
  const requests: Request[] = [];
  transport.fetchFn = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const { pathname } = new URL(String(input));
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
    requests.push({ method: init?.method ?? 'GET', path: pathname, body });
    if (pathname === '/health') return json(200, { status: 'healthy' });
    if (pathname === LIVE && schemaVersion !== null) {
      return json(200, { status: 'healthy', version: '4.0.0', startedAt: '2026-12-10T00:00:00.000Z', schemaVersion });
    }
    if (pathname.endsWith('/architects')) return json(200, { success: true, name: 'design', terminalId: 'term-1' });
    if (pathname.endsWith('/activate')) return json(200, { success: true, held: [], signInNotChecked: [] });
    return new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain' } });
  }) as typeof fetch;
  return requests;
}

const architectRequests = (requests: Request[]) =>
  requests.filter((r) => r.method === 'POST' && (r.path.endsWith('/architects') || r.path.endsWith('/activate')));

class Exit extends Error {
  constructor(readonly code: number) {
    super(`exit ${code}`);
  }
}

const OLDER =
  '[error] The running Tower is older than this CLI: it cannot start an architect on a profile. ' +
  'Restart Tower to pick up the new version: afx tower stop && afx tower start';

const CHOICES: Array<[string, LaunchChoiceRequest]> = [
  ['--profile p', { profile: 'opus' }],
  ['--profile default', { profile: 'default' }],
  ['--cmd with --harness', { command: ['/opt/bin/agy', '--model', 'm1'], harness: 'agy', approved: true }],
];

describe('Spec 2178 R11: starting an architect on a profile against a Tower from before profiles', () => {
  let workspace: string;
  let errors: string[];
  const cwd = process.cwd();

  beforeEach(() => {
    workspace = realpathSync(mkdtempSync(join(tmpdir(), 'spec-2178-older-tower-')));
    mkdirSync(join(workspace, '.git'));
    process.chdir(workspace);
    errors = [];
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation((...args) => void errors.push(stripVTControlCharacters(args.join(' '))));
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Exit(code ?? 0);
    }) as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.chdir(cwd);
    rmSync(workspace, { recursive: true, force: true });
  });

  /** `afx workspace start` through the real SDK client over the transport. */
  const startWith = (mainLaunch?: LaunchChoiceRequest) =>
    start({ noBrowser: true, ...(mainLaunch ? { mainLaunch } : {}) }, { client: new SdkTowerClient({ fetchFn: (...a) => transport.fetchFn(...a) }) as never });

  it.each(CHOICES)('add-architect %s refuses below the new schema version, and sends no architect request', async (_what, launch) => {
    const requests = towerAt(AGENT_LAUNCH_SCHEMA_VERSION - 1);
    await expect(workspaceAddArchitect({ name: 'design', launch })).rejects.toMatchObject({ code: 1 });
    expect(errors).toEqual([OLDER]);
    expect(architectRequests(requests)).toEqual([]);
  });

  it.each(CHOICES)('workspace start %s refuses below the new schema version, and sends no activation', async (_what, launch) => {
    const requests = towerAt(AGENT_LAUNCH_SCHEMA_VERSION - 1);
    await expect(startWith(launch)).rejects.toMatchObject({ code: 1 });
    expect(errors).toEqual([OLDER]);
    expect(architectRequests(requests)).toEqual([]);
  });

  it('a Tower with no liveness route at all is older too', async () => {
    const requests = towerAt(null);
    await expect(workspaceAddArchitect({ name: 'design', launch: { profile: 'opus' } })).rejects.toMatchObject({ code: 1 });
    expect(errors).toEqual([OLDER]);
    await expect(startWith({ profile: 'opus' })).rejects.toMatchObject({ code: 1 });
    expect(errors).toEqual([OLDER, OLDER]);
    expect(architectRequests(requests)).toEqual([]);
  });

  it('a Tower whose version cannot be read is not asked either: the refusal says so', async () => {
    const refusal = await profileStartRefusal({
      getLiveness: async () => ({ ok: false as const, error: 'timed out after 5000 ms', unanswered: true as const }),
    });
    expect(refusal).toBe('Could not confirm that the running Tower can start an architect on a profile (timed out after 5000 ms); nothing was started.');
    expect(await profileStartRefusal({ getLiveness: async () => ({ ok: false as const, error: 'gone', unknownRoute: true as const }) }))
      .toBe(OLDER.replace('[error] ', ''));
  });

  it('at the new schema version the choice is sent, as `launch` and as `mainLaunch`', async () => {
    const requests = towerAt(AGENT_LAUNCH_SCHEMA_VERSION);
    await workspaceAddArchitect({ name: 'design', launch: { profile: 'opus' } });
    await startWith({ profile: 'default' });
    expect(architectRequests(requests).map((r) => r.body)).toEqual([
      { name: 'design', launch: { profile: 'opus' } },
      { mainLaunch: { profile: 'default' } },
    ]);
    expect(errors).toEqual([]);
  });

  it('with no choice an older Tower is asked as before: no check, no choice in the request', async () => {
    const requests = towerAt(AGENT_LAUNCH_SCHEMA_VERSION - 1);
    await workspaceAddArchitect({ name: 'design' });
    await startWith();
    expect(architectRequests(requests).map((r) => r.body)).toEqual([{ name: 'design' }, undefined]);
    // Only the probe each command makes before it talks to Tower: no second liveness question.
    expect(requests.filter((r) => r.path === LIVE)).toHaveLength(2);
  });
});
