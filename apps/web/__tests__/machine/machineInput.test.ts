/**
 * Spec 2045 Phase 8: what the Tower page hands the Machine view (`codevMachineManagerPane.machine.update`).
 * A machine reading that is not `/api/machine`'s contract is taken as a failed read: the last good
 * reading stays and the machine line says why the latest failed, so a bad answer cannot throw
 * inside the view (the phase 5 review's carry-forward).
 */
import { describe, it, expect, vi } from 'vitest';
import type { MachineStatus } from '@cluesmith/codev-types';
import { createMachineInputStore, INITIAL_MACHINE_INPUT, MALFORMED_READING } from '../../src/machine/machineInput.js';

function machine(): MachineStatus {
  return {
    generatedAt: '2026-12-02T12:00:00.000Z',
    cpus: 18,
    load: { one: 5.6, five: 5, fifteen: 4 },
    loadReason: null,
    memory: { total: 64, available: 34, availableBasis: 'test', availableReason: null, free: 2, fleetRss: null, byWorkspace: null, reason: null },
    volumes: [{ path: '/', device: null, free: 148, total: 1000, reason: null, agentFarm: true, workspaces: [] }],
    workspaces: [],
    codevVersion: '3.3.8',
    harnesses: [{ name: 'claude', installed: true, signedIn: true, reason: null }],
    machineManager: null,
  } as unknown as MachineStatus;
}

const READ_AT = '2026-12-02T12:00:00.000Z';

describe('the Machine view input store', () => {
  it('starts with nothing read, and merges what the page hands over', () => {
    const store = createMachineInputStore();
    expect(store.get()).toEqual(INITIAL_MACHINE_INPUT);
    const listener = vi.fn();
    store.subscribe(listener);
    store.update({ shown: true, streamConnected: true });
    expect(store.get()).toMatchObject({ shown: true, streamConnected: true, reading: null });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('takes a reading that is the contract', () => {
    const store = createMachineInputStore();
    const reading = { machine: machine(), readAt: READ_AT };
    store.update({ reading, readError: null });
    expect(store.get().reading).toBe(reading);
    expect(store.get().readError).toBeNull();
  });

  it.each([
    ['a machine with no volumes list', { machine: { ...machine(), volumes: null }, readAt: READ_AT }],
    ['a machine that is text', { machine: 'not a machine', readAt: READ_AT }],
    ['a reading with no time', { machine: machine() }],
    ['a reading whose time is not a time', { machine: machine(), readAt: 'yesterday' }],
    ['a reading that is not an object', 'reading'],
  ])('takes %s as a failed read, keeping the last good reading', (_name, bad) => {
    const store = createMachineInputStore();
    const good = { machine: machine(), readAt: READ_AT };
    store.update({ reading: good, readError: null });
    store.update({ reading: bad as never, readError: null, shown: true });
    expect(store.get().reading).toBe(good);
    expect(store.get().readError).toBe(MALFORMED_READING);
    // The rest of the patch still applies.
    expect(store.get().shown).toBe(true);
  });

  it('a failed read with no reading keeps the last good one', () => {
    const store = createMachineInputStore();
    const good = { machine: machine(), readAt: READ_AT };
    store.update({ reading: good, readError: null });
    store.update({ readError: 'HTTP 503' });
    expect(store.get().reading).toBe(good);
    expect(store.get().readError).toBe('HTTP 503');
  });

  it('refuses what it does not take, and anything but an object', () => {
    const store = createMachineInputStore();
    expect(() => store.update({ ide: true } as never)).toThrow('does not take ide');
    expect(() => store.update(null as never)).toThrow('takes an object');
    expect(() => store.update([] as never)).toThrow('takes an object');
  });
});
