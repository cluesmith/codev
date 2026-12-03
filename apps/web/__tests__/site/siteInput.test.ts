/**
 * Spec 2045 Phase 8: what the Tower page hands the Site view (`codevSiteManagerPane.site.update`).
 * A machine reading that is not `/api/site`'s contract is taken as a failed read: the last good
 * reading stays and the machine line says why the latest failed, so a bad answer cannot throw
 * inside the view (the phase 5 review's carry-forward).
 */
import { describe, it, expect, vi } from 'vitest';
import type { SiteStatus } from '@cluesmith/codev-types';
import { createSiteInputStore, INITIAL_SITE_INPUT, MALFORMED_READING } from '../../src/site/siteInput.js';

function site(): SiteStatus {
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
    siteManager: null,
  } as unknown as SiteStatus;
}

const READ_AT = '2026-12-02T12:00:00.000Z';

describe('the Site view input store', () => {
  it('starts with nothing read, and merges what the page hands over', () => {
    const store = createSiteInputStore();
    expect(store.get()).toEqual(INITIAL_SITE_INPUT);
    const listener = vi.fn();
    store.subscribe(listener);
    store.update({ shown: true, streamConnected: true });
    expect(store.get()).toMatchObject({ shown: true, streamConnected: true, reading: null });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('takes a reading that is the contract', () => {
    const store = createSiteInputStore();
    const reading = { site: site(), readAt: READ_AT };
    store.update({ reading, readError: null });
    expect(store.get().reading).toBe(reading);
    expect(store.get().readError).toBeNull();
  });

  it.each([
    ['a site with no volumes list', { site: { ...site(), volumes: null }, readAt: READ_AT }],
    ['a site that is text', { site: 'not a site', readAt: READ_AT }],
    ['a reading with no time', { site: site() }],
    ['a reading whose time is not a time', { site: site(), readAt: 'yesterday' }],
    ['a reading that is not an object', 'reading'],
  ])('takes %s as a failed read, keeping the last good reading', (_name, bad) => {
    const store = createSiteInputStore();
    const good = { site: site(), readAt: READ_AT };
    store.update({ reading: good, readError: null });
    store.update({ reading: bad as never, readError: null, shown: true });
    expect(store.get().reading).toBe(good);
    expect(store.get().readError).toBe(MALFORMED_READING);
    // The rest of the patch still applies.
    expect(store.get().shown).toBe(true);
  });

  it('a failed read with no reading keeps the last good one', () => {
    const store = createSiteInputStore();
    const good = { site: site(), readAt: READ_AT };
    store.update({ reading: good, readError: null });
    store.update({ readError: 'HTTP 503' });
    expect(store.get().reading).toBe(good);
    expect(store.get().readError).toBe('HTTP 503');
  });

  it('refuses what it does not take, and anything but an object', () => {
    const store = createSiteInputStore();
    expect(() => store.update({ ide: true } as never)).toThrow('does not take ide');
    expect(() => store.update(null as never)).toThrow('takes an object');
    expect(() => store.update([] as never)).toThrow('takes an object');
  });
});
