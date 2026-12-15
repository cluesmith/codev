/**
 * Bugfix #2217: under Node 26 the global `localStorage`/`sessionStorage` (unusable without
 * `--localstorage-file`) shadowed jsdom's Storage in the web test environment. The definitions in
 * `setup.ts` restore jsdom's storages; these assertions fail if that setup block is removed or if a
 * future vitest/jsdom upgrade stops exposing the jsdom window handle.
 */

import { beforeEach, describe, expect, it } from 'vitest';

describe.each(['localStorage', 'sessionStorage'] as const)('%s in the jsdom test environment', (name) => {
  beforeEach(() => {
    globalThis[name].clear();
  });

  it('is jsdom\'s working Storage, not Node\'s global stub', () => {
    const storage = globalThis[name];
    expect(typeof storage.getItem).toBe('function');
    expect(typeof storage.setItem).toBe('function');
    expect(typeof storage.removeItem).toBe('function');
    expect(typeof storage.clear).toBe('function');
    expect(storage).toBe(window[name]);
  });

  it('round-trips setItem / getItem / removeItem / clear', () => {
    const storage = globalThis[name];
    storage.setItem('codev-env-key', 'value-1');
    expect(storage.getItem('codev-env-key')).toBe('value-1');
    storage.setItem('codev-env-key', 'value-2');
    expect(storage.getItem('codev-env-key')).toBe('value-2');
    storage.removeItem('codev-env-key');
    expect(storage.getItem('codev-env-key')).toBeNull();
    storage.setItem('a', '1');
    storage.clear();
    expect(storage.getItem('a')).toBeNull();
  });

  it('tracks length and key()', () => {
    const storage = globalThis[name];
    storage.setItem('first', '1');
    storage.setItem('second', '2');
    expect(storage.length).toBe(2);
    expect([storage.key(0), storage.key(1)].sort()).toEqual(['first', 'second']);
    expect(storage.key(2)).toBeNull();
  });
});
