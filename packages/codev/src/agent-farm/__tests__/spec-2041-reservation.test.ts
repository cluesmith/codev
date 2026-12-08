/**
 * Spec 2041 (test 11): `manager` is reserved beside `architect`, `arch` and `builder`. It
 * cannot be set as a workspace name, an architect's name, or a builder or shell id, and each
 * refusal names the reservation. A workspace that already answers to `manager` (its
 * directory name, or an explicit name set before the reservation) keeps working in the
 * workspace position.
 *
 * The rules are tested here where they are decided; the routes that apply them (the
 * workspace-name route, `POST /api/terminals`, the send route) are in tower-routes.test.ts,
 * and Tower's add-architect in tower-instances.test.ts.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { formatAddress, parseAddress } from '@cluesmith/codev-sdk/address';
import { agentIdReservationError } from '../utils/agent-names.js';
import { validateArchitectName } from '../utils/architect-name.js';
import {
  findWorkspaceByAddressName,
  validateProposedName,
  workspaceAddressName,
  type RegisteredWorkspace,
} from '../utils/workspace-address.js';

const { mockLogger, mockGetTowerClient } = vi.hoisted(() => ({
  mockLogger: { info: vi.fn(), success: vi.fn(), warn: vi.fn(), error: vi.fn(), header: vi.fn() },
  mockGetTowerClient: vi.fn(),
}));
vi.mock('../utils/logger.js', () => ({ logger: mockLogger }));
vi.mock('../lib/tower-client.js', () => ({ getTowerClient: mockGetTowerClient }));
vi.mock('../utils/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/index.js')>()),
  getConfig: () => ({ workspaceRoot: '/work/codev' }),
}));

const { workspaceAddArchitect } = await import('../commands/workspace-add-architect.js');

const A = '/work/codev';
const MANAGER_DIR = '/work/manager';

describe('a workspace name', () => {
  it.each(['manager', 'Manager', 'MANAGER'])('refuses %s, naming the reservation', (name) => {
    expect(validateProposedName(name, A, [], [A])).toEqual({
      ok: false,
      code: 'RESERVED_NAME',
      message: "'manager' is a reserved word in addresses and cannot be a workspace name.",
    });
  });

  it('allows a longer word that only contains it', () => {
    expect(validateProposedName('managers', A, [], [A])).toEqual({ ok: true, name: 'managers' });
    expect(validateProposedName('machine-manager', A, [], [A])).toEqual({ ok: true, name: 'machine-manager' });
  });

  it('a workspace whose directory is called manager is still reached in the workspace position', () => {
    const parsed = parseAddress('manager:architect');
    expect(parsed).toEqual({ ok: true, address: { workspace: 'manager', kind: 'architect' } });
    expect(findWorkspaceByAddressName('manager', [], [MANAGER_DIR])).toEqual({ ok: true, workspacePath: MANAGER_DIR });
    expect(workspaceAddressName(MANAGER_DIR, [], [MANAGER_DIR])).toEqual({ name: 'manager', explicit: false });
    expect(formatAddress({ workspace: 'manager', kind: 'architect', name: 'main' }, {})).toBe('manager:architect:main');
  });

  it('an explicit name set to manager before the reservation keeps working, and cannot be newly set', () => {
    const registered: RegisteredWorkspace[] = [{ workspacePath: A, explicitName: 'manager' }];
    expect(findWorkspaceByAddressName('manager', registered, [A])).toEqual({ ok: true, workspacePath: A });
    expect(workspaceAddressName(A, registered, [A])).toEqual({ name: 'manager', explicit: true });
    expect(validateProposedName('manager', '/work/other', registered, [A, '/work/other'])).toMatchObject({
      ok: false,
      code: 'RESERVED_NAME',
    });
  });
});

describe("an architect's name", () => {
  it.each(['manager', 'Manager'])('refuses %s, naming the reservation', (name) => {
    expect(validateArchitectName(name)).toBe("Architect name 'manager' is reserved: `manager` addresses the Machine Manager.");
  });

  it('allows names that only contain it', () => {
    for (const name of ['manager-2', 'machine-manager', 'managers']) expect(validateArchitectName(name), name).toBeNull();
  });

  describe('afx workspace add-architect --name manager', () => {
    class Exit extends Error {
      constructor(readonly code: number) {
        super(`exit ${code}`);
      }
    }
    let exit: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      vi.clearAllMocks();
      exit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
        throw new Exit(code ?? 0);
      }) as never);
    });

    afterEach(() => exit.mockRestore());

    it('is refused before Tower is asked, with the reservation', async () => {
      await expect(workspaceAddArchitect({ name: 'manager' })).rejects.toMatchObject({ code: 1 });
      expect(mockLogger.error).toHaveBeenCalledWith("Architect name 'manager' is reserved: `manager` addresses the Machine Manager.");
      expect(mockGetTowerClient).not.toHaveBeenCalled();
    });
  });
});

describe('a builder or shell id', () => {
  it.each(['manager', 'Manager', ' manager '])('refuses %j, naming the reservation', (id) => {
    expect(agentIdReservationError(id)).toBe("'manager' cannot be a builder or shell id: it is reserved for the Machine Manager.");
  });

  it('allows every id spawn generates, and ids that only contain the word', () => {
    for (const id of ['builder-spir-42', 'shell-abcd', 'worktree-x1', 'builder-task-manager', 'shell-manager']) {
      expect(agentIdReservationError(id), id).toBeNull();
    }
  });

  it('is refused where a builder or shell row is written', async () => {
    const { upsertBuilder } = await import('../state.js');
    expect(() =>
      upsertBuilder({
        id: 'manager',
        name: 'Shell session',
        status: 'implementing',
        phase: 'interactive',
        worktree: '',
        branch: '',
        type: 'shell',
      }),
    ).toThrow("'manager' cannot be a builder or shell id: it is reserved for the Machine Manager.");
  });
});
