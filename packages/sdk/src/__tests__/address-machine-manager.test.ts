/**
 * The Machine Manager in the address grammar (Spec 2041, test 10). `manager` alone is a Tower's
 * Machine Manager, which belongs to no workspace; `afx://[owner@]tower/manager` is the one
 * remote address with no workspace. The shared table (`address-cases.json`) carries the
 * parse and format rows every consumer runs; this file holds what a table row cannot say:
 * the round trip, completion, comparison, and the refusals with their messages.
 */

import { describe, it, expect } from 'vitest';
import type { AgentAddress, AddressReader } from '@cluesmith/codev-types';
import {
  MACHINE_MANAGER_ADDRESS,
  completeAddress,
  formatAddress,
  isReservedAgentId,
  isReservedWorkspaceName,
  parseAddress,
  sameAddress,
  tryFormatAddress,
} from '../address.js';

const inCodev: AddressReader = { owner: 'ana', tower: 'mbp', workspace: 'codev' };

describe('parse', () => {
  it('reads the bare word as the Machine Manager, with no workspace and no name', () => {
    expect(MACHINE_MANAGER_ADDRESS).toBe('manager');
    expect(parseAddress('manager')).toEqual({ ok: true, address: { kind: 'machine-manager' } });
    expect(parseAddress(' MANAGER ')).toEqual({ ok: true, address: { kind: 'machine-manager' } });
  });

  it('reads afx://t/manager and afx://o@t/manager as a Machine Manager on that Tower', () => {
    expect(parseAddress('afx://t/manager')).toEqual({ ok: true, address: { kind: 'machine-manager', tower: 't' } });
    expect(parseAddress('afx://o@t/manager')).toEqual({
      ok: true,
      address: { kind: 'machine-manager', owner: 'o', tower: 't' },
    });
  });

  it('still refuses every other remote address that names no workspace', () => {
    for (const text of ['afx://t', 'afx://t/', 'afx://t/architect', 'afx://t/architect:review', 'afx://t/arch', 'afx://t/spir-42']) {
      const parsed = parseAddress(text);
      expect(parsed.ok, text).toBe(false);
      if (!parsed.ok) expect(parsed.error.code, text).toBe('REMOTE_NO_WORKSPACE');
    }
  });

  it('says the Machine Manager is the exception when an afx:// address has no path', () => {
    const parsed = parseAddress('afx://t/');
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.error.message).toContain('`manager`');
      expect(parsed.error.expected).toContain('afx://[<owner>@]<tower>/manager');
    }
  });

  it('refuses afx://t/manager:architect as a reserved workspace', () => {
    const parsed = parseAddress('afx://t/manager:architect');
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.error.code).toBe('RESERVED_WORKSPACE');
      expect(parsed.error.message).toContain('`manager` is a reserved word');
    }
  });

  it('reads a qualified `manager` as before: an id after a colon, a workspace before one', () => {
    expect(parseAddress('codev:manager')).toEqual({
      ok: true,
      address: { workspace: 'codev', kind: 'id', name: 'manager' },
    });
    expect(parseAddress('manager:architect')).toEqual({
      ok: true,
      address: { workspace: 'manager', kind: 'architect' },
    });
  });

  it('never reads a longer word that starts or ends with manager as the Machine Manager', () => {
    for (const text of ['managers', 'machine-manager', 'manager-2', 'builder-task-manager']) {
      const parsed = parseAddress(text);
      expect(parsed.ok && parsed.address.kind, text).toBe('id');
    }
  });

  it('names the Machine Manager in the local shape it expects', () => {
    const parsed = parseAddress('a:b:c');
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.error.expected).toMatch(/ or manager$/);
  });
});

describe('complete', () => {
  it('never fills in a workspace for the Machine Manager', () => {
    expect(completeAddress({ kind: 'machine-manager' }, { workspace: 'codev' })).toEqual({ kind: 'machine-manager' });
    expect(completeAddress({ kind: 'machine-manager' }, inCodev)).toEqual({ kind: 'machine-manager', owner: 'ana', tower: 'mbp' });
  });

  it('still fills in the reader\'s owner for another Tower\'s Machine Manager', () => {
    expect(completeAddress({ kind: 'machine-manager', tower: 'devvm' }, inCodev)).toEqual({
      kind: 'machine-manager',
      owner: 'ana',
      tower: 'devvm',
    });
  });

  it('fills in the workspace for the legacy id `manager`, which belongs to one', () => {
    expect(completeAddress({ kind: 'id', name: 'manager' }, inCodev)).toEqual({
      kind: 'id',
      name: 'manager',
      owner: 'ana',
      tower: 'mbp',
      workspace: 'codev',
    });
  });
});

describe('format, and the read-back invariant', () => {
  const cases: Array<[string, AgentAddress, AddressReader, string]> = [
    ['in a workspace', { kind: 'machine-manager' }, { workspace: 'codev' }, 'manager'],
    ['outside every workspace', { kind: 'machine-manager' }, {}, 'manager'],
    ['my own connected Tower', { kind: 'machine-manager', owner: 'ana', tower: 'mbp' }, inCodev, 'manager'],
    ['my other Tower', { kind: 'machine-manager', owner: 'ana', tower: 'devvm' }, inCodev, 'afx://devvm/manager'],
    ['another owner\'s Tower', { kind: 'machine-manager', owner: 'sam', tower: 'studio' }, inCodev, 'afx://sam@studio/manager'],
    ['a Tower, read by a Tower never connected', { kind: 'machine-manager', tower: 'devvm' }, {}, 'afx://devvm/manager'],
  ];

  it.each(cases)('%s → %s', (_note, address, reader, text) => {
    expect(formatAddress(address, reader)).toBe(text);
    const readBack = parseAddress(text);
    expect(readBack.ok).toBe(true);
    if (readBack.ok) {
      expect(sameAddress(completeAddress(readBack.address, reader), completeAddress(address, reader))).toBe(true);
    }
  });

  it('afx://t/manager and afx://o@t/manager format back to the same text', () => {
    for (const text of ['afx://t/manager', 'afx://o@t/manager']) {
      const parsed = parseAddress(text);
      expect(parsed.ok).toBe(true);
      if (parsed.ok) expect(formatAddress(parsed.address, {})).toBe(text);
    }
  });

  it('writes a legacy builder id `manager` with its workspace even in that workspace', () => {
    expect(formatAddress({ workspace: 'codev', kind: 'id', name: 'manager' }, { workspace: 'codev' })).toBe('codev:manager');
  });

  it('has no text form for an id `manager` whose workspace is unknown: alone, it is the Machine Manager', () => {
    expect(tryFormatAddress({ kind: 'id', name: 'manager' }, { workspace: 'codev' })).toEqual({
      ok: false,
      text: 'manager',
      error: null,
    });
  });

  it('refuses to lay out a Machine Manager address that names a workspace', () => {
    // The type forbids it; an object read off the wire can still carry one.
    const odd = { kind: 'machine-manager', workspace: 'codev' } as unknown as AgentAddress;
    expect(() => tryFormatAddress(odd, {})).toThrow(/belongs to none/);
    expect(() => formatAddress(odd, { workspace: 'codev' })).toThrow(/belongs to none/);
  });
});

describe('compare', () => {
  it('two Machine Manager addresses on the same Tower are the same address', () => {
    expect(sameAddress({ kind: 'machine-manager' }, { kind: 'machine-manager' })).toBe(true);
    expect(sameAddress({ kind: 'machine-manager', tower: 't' }, { kind: 'machine-manager', tower: 't' })).toBe(true);
    expect(sameAddress({ kind: 'machine-manager', owner: 'o', tower: 't' }, { kind: 'machine-manager', owner: 'o', tower: 't' })).toBe(true);
  });

  it('is not the Machine Manager of another Tower, nor an agent with the id `manager`', () => {
    expect(sameAddress({ kind: 'machine-manager', tower: 't' }, { kind: 'machine-manager', tower: 'u' })).toBe(false);
    expect(sameAddress({ kind: 'machine-manager', owner: 'o', tower: 't' }, { kind: 'machine-manager', owner: 'p', tower: 't' })).toBe(false);
    expect(sameAddress({ kind: 'machine-manager' }, { kind: 'id', name: 'manager' })).toBe(false);
    expect(sameAddress({ kind: 'machine-manager' }, { kind: 'architect' })).toBe(false);
  });
});

describe('the reservation', () => {
  it('`manager` cannot be a workspace name or a builder or shell id', () => {
    expect(isReservedWorkspaceName('manager')).toBe(true);
    expect(isReservedWorkspaceName('Manager')).toBe(true);
    for (const id of ['manager', 'MANAGER', ' manager ']) expect(isReservedAgentId(id), id).toBe(true);
    for (const id of ['managers', 'shell-manager', 'builder-spir-42', 'architect']) expect(isReservedAgentId(id), id).toBe(false);
  });
});
