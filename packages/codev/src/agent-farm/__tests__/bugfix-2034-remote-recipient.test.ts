/**
 * Issue #2034, receiving Tower: who a message from another Tower is for, when the recipient's
 * workspace is not running here.
 *
 * After a reboot no terminal survives, so until a workspace is started again none is running.
 * Mail held for this Tower arrives as soon as it connects. The workspaces and the architects it
 * has on record outlive the reboot, and a recipient among them is found: its mail is accepted
 * and held. A local send to a stopped workspace is still refused as not running (Issue #1978).
 *
 * Both lookups run as they do in the Tower, over a fake terminal map and a fake registry.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { PeerWireAddress } from '@cluesmith/codev-types';
import type { WorkspaceTerminals } from '../servers/tower-types.js';
import type { Builder } from '../types.js';

const tower = vi.hoisted(() => ({
  terminals: new Map<string, unknown>(),
  registered: [] as Array<{ workspacePath: string; explicitName: string | null }>,
  architects: {} as Record<string, string[]>,
  builders: {} as Record<string, string[]>,
}));

vi.mock('../servers/tower-terminals.js', () => ({
  getWorkspaceTerminals: () => tower.terminals,
  getTerminalManager: () => ({ getSession: () => ({ status: 'running' }) }),
}));
vi.mock('../state.js', () => ({
  getBuilders: (ws: string) => (tower.builders[ws] ?? []).map((id) => ({ id }) as unknown as Builder),
  getArchitects: (ws: string) => (tower.architects[ws] ?? []).map((name) => ({ name })),
  getArchitectByName: (ws: string, name: string) => ((tower.architects[ws] ?? []).includes(name) ? { name } : null),
  lookupBuilderSpawningArchitect: () => undefined,
  getRegisteredWorkspaces: () => tower.registered,
}));

import { isResolveError, resolveAgentInRegistry, resolveRemoteRecipient } from '../servers/tower-messages.js';

const CODEV = '/home/user/codev';
const NOTES = '/home/user/notes';

function running(architects: string[], builders: string[] = []): WorkspaceTerminals {
  return {
    architects: new Map(architects.map((name) => [name, `term-${name}`])),
    builders: new Map(builders.map((id) => [id, `term-${id}`])),
    shells: new Map(),
    fileTabs: new Map(),
  };
}

const architectAt = (workspace: string, name?: string): PeerWireAddress => ({ workspace, kind: 'architect', ...(name === undefined ? {} : { name }) });
const idAt = (workspace: string, name: string): PeerWireAddress => ({ workspace, kind: 'id', name });
const found = (workspacePath: string, kind: 'architect' | 'builder', name: string, workspaceRunning: boolean) => ({
  found: true,
  recipient: { workspacePath, kind, name },
  workspaceRunning,
});
const NO_SUCH_AGENT = { found: false, reason: 'no-such-agent' };

beforeEach(() => {
  // As just after a reboot: both workspaces and their agents on record, nothing running.
  tower.terminals = new Map();
  tower.registered = [
    { workspacePath: CODEV, explicitName: null },
    { workspacePath: NOTES, explicitName: null },
  ];
  tower.architects = { [CODEV]: ['main', 'local'], [NOTES]: ['main'] };
  tower.builders = { [CODEV]: ['builder-spir-7'] };
});

describe('a workspace on record that is not running', () => {
  it('its architects are found by name, and its front door is its main architect', () => {
    expect(resolveRemoteRecipient(architectAt('codev', 'local'))).toEqual(found(CODEV, 'architect', 'local', false));
    expect(resolveRemoteRecipient(architectAt('codev'))).toEqual(found(CODEV, 'architect', 'main', false));
  });

  it('a builder on record is found by its id and by a tail of it', () => {
    expect(resolveRemoteRecipient(idAt('codev', 'builder-spir-7'))).toEqual(found(CODEV, 'builder', 'builder-spir-7', false));
    expect(resolveRemoteRecipient(idAt('codev', '7'))).toEqual(found(CODEV, 'builder', 'builder-spir-7', false));
  });

  it('an explicit name reaches it, and its directory name no longer does', () => {
    tower.registered[0].explicitName = 'core';
    expect(resolveRemoteRecipient(architectAt('core', 'main'))).toEqual(found(CODEV, 'architect', 'main', false));
    expect(resolveRemoteRecipient(architectAt('codev', 'main'))).toEqual(NO_SUCH_AGENT);
  });

  it('another workspace running changes nothing', () => {
    tower.terminals = new Map([[NOTES, running(['main'])]]);
    expect(resolveRemoteRecipient(architectAt('codev', 'local'))).toEqual(found(CODEV, 'architect', 'local', false));
  });

  it('a local send to it is still refused as not running (Issue #1978)', () => {
    tower.registered[0].explicitName = 'core';
    const result = resolveAgentInRegistry({ workspace: 'core', kind: 'architect', name: 'main' }, { workspace: NOTES });
    if (!isResolveError(result)) throw new Error('expected a refusal');
    expect(result).toMatchObject({ code: 'NOT_FOUND', message: expect.stringContaining('is not running') });
  });
});

describe('an address matching nothing on record is no-such-agent', () => {
  it.each([
    ['an unknown workspace', architectAt('elsewhere', 'main')],
    ['an unknown workspace front door', architectAt('elsewhere')],
    ['an unknown architect', architectAt('codev', 'nobody')],
    ['an unknown builder', idAt('codev', 'builder-spir-8')],
  ])('%s', (_what, address) => {
    expect(resolveRemoteRecipient(address)).toEqual(NO_SUCH_AGENT);
  });

  it('a workspace with no architect on record has no front door', () => {
    tower.architects[NOTES] = [];
    expect(resolveRemoteRecipient(architectAt('notes'))).toEqual(NO_SUCH_AGENT);
  });

  it('two stopped workspaces with that directory name: never a guess', () => {
    tower.registered.push({ workspacePath: '/srv/codev', explicitName: null });
    tower.architects['/srv/codev'] = ['main'];
    expect(resolveRemoteRecipient(architectAt('codev', 'main'))).toEqual(NO_SUCH_AGENT);
  });
});

describe('a running workspace wins the name', () => {
  beforeEach(() => {
    tower.registered.push({ workspacePath: '/srv/codev', explicitName: null });
    tower.architects['/srv/codev'] = ['main', 'elsewhere'];
    tower.terminals = new Map([[CODEV, running(['main'])]]);
  });

  it('over a stopped one with the same directory name', () => {
    expect(resolveRemoteRecipient(architectAt('codev', 'main'))).toEqual(found(CODEV, 'architect', 'main', true));
  });

  it('its registered agent with no terminal is found there', () => {
    expect(resolveRemoteRecipient(architectAt('codev', 'local'))).toEqual(found(CODEV, 'architect', 'local', true));
  });

  it('an agent only the stopped one has is not looked for there', () => {
    expect(resolveRemoteRecipient(architectAt('codev', 'elsewhere'))).toEqual(NO_SUCH_AGENT);
  });
});
