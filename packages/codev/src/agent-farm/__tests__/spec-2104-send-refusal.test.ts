/**
 * Spec 2104 C5, the command's half: `afx send` to a stopped imported builder of a copy prints
 * Tower's refusal and exits non-zero, with nothing reported as held. Tower's half (the route
 * refuses with 409 STOPPED_IMPORTED, and holds after cutover and for a local builder) is in
 * `tower-routes.test.ts`, describe "Spec 2104 C5".
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { TowerClient as SdkTowerClient } from '@cluesmith/codev-sdk/tower-client';

const transport = vi.hoisted(() => ({ fetchFn: undefined as unknown as typeof fetch }));

vi.mock('../lib/tower-client.js', () => ({
  TowerClient: class extends SdkTowerClient {
    constructor() {
      super({ fetchFn: (...args: Parameters<typeof fetch>) => transport.fetchFn(...args) });
    }
  },
}));

const { send } = await import('../commands/send.js');
const { resumeCommandFor } = await import('../lib/workspace-import/builder-notices.js');

const REFUSAL = 'spir-9 is stopped on this Tower. It came by import from studio-mac (exported 2026-12-01T10:00:00.000Z), '
  + 'where its original may still be running. Resume it here with: afx spawn 9 --resume';

function json(status: number, payload: unknown): Response {
  return new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } });
}

class Exit extends Error {
  constructor(readonly code: number) {
    super(`exit ${code}`);
  }
}

describe('Spec 2104 C5: afx send to a stopped imported builder of a copy', () => {
  let workspace: string;
  let printed: string[];
  let errors: string[];
  const sends: string[] = [];
  const cwd = process.cwd();
  const architectName = process.env.CODEV_ARCHITECT_NAME;

  beforeEach(() => {
    workspace = realpathSync(mkdtempSync(join(tmpdir(), 'spec-2104-send-refusal-')));  // tmp-residue: removed in afterEach
    mkdirSync(join(workspace, '.git'));
    process.chdir(workspace);
    process.env.CODEV_ARCHITECT_NAME = 'main';
    printed = [];
    errors = [];
    sends.length = 0;
    vi.spyOn(console, 'log').mockImplementation((...args) => void printed.push(stripVTControlCharacters(args.join(' '))));
    vi.spyOn(console, 'error').mockImplementation((...args) => void errors.push(stripVTControlCharacters(args.join(' '))));
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Exit(code ?? 0);
    }) as never);
    transport.fetchFn = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const { pathname } = new URL(String(input));
      if (pathname === '/health/live') {
        return json(200, { status: 'healthy', version: '3.4.0', startedAt: '2026-12-08T00:00:00.000Z', schemaVersion: 25 });
      }
      if (pathname === '/api/send') {
        sends.push(String(init?.body));
        return json(409, { error: 'STOPPED_IMPORTED', message: REFUSAL });
      }
      return new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain' } });
    }) as typeof fetch;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.chdir(cwd);
    if (architectName === undefined) delete process.env.CODEV_ARCHITECT_NAME;
    else process.env.CODEV_ARCHITECT_NAME = architectName;
    rmSync(workspace, { recursive: true, force: true });
  });

  it("prints Tower's refusal and exits non-zero, sending once and reporting nothing held", async () => {
    await expect(send({ builder: 'spir-9', message: 'are you there?' })).rejects.toThrow(new Exit(1));
    expect(sends).toHaveLength(1);
    expect(errors).toEqual([`[error] ${REFUSAL} (STOPPED_IMPORTED)`]);
    expect(printed.join('\n')).not.toMatch(/held|delivered/i);
  });
});

describe('Spec 2104 C4/C5: the command that resumes an imported builder', () => {
  it('names the issue `afx spawn` takes, and the id for a builder with none', () => {
    expect(resumeCommandFor('builder-spir-9', '9')).toBe('afx spawn 9 --resume');
    expect(resumeCommandFor('builder-task-ab12', null)).toBe('afx spawn builder-task-ab12 --resume');
  });
});
