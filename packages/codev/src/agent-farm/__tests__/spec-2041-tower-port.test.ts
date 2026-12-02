/**
 * Spec 2041 (architect's ruling, 2 Dec 2026): an agent a Tower launches talks to that Tower.
 *
 * The port is `--port`, then `CODEV_TOWER_PORT`, then 4100, read when a command runs; a
 * `CODEV_TOWER_PORT` that is not a port is an error naming it; and a Tower that does not
 * answer on the port the variable names is never replaced by the default one.
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import { resolveTowerPort, towerPort, describeTowerPort, TowerPortError } from '../lib/tower-port.js';
import { TowerClient, getTowerClient } from '../lib/tower-client.js';

const VAR = 'CODEV_TOWER_PORT';

describe('Spec 2041 — the Tower port resolver', () => {
  it('an explicit port wins over CODEV_TOWER_PORT', () => {
    expect(resolveTowerPort(5001, { [VAR]: '5002' })).toEqual({ port: 5001, source: 'option' });
    expect(resolveTowerPort('5001', { [VAR]: '5002' })).toEqual({ port: 5001, source: 'option' });
  });

  it('with no explicit port, CODEV_TOWER_PORT', () => {
    expect(resolveTowerPort(undefined, { [VAR]: '5002' })).toEqual({ port: 5002, source: 'env' });
  });

  it('with neither, 4100', () => {
    expect(resolveTowerPort(undefined, {})).toEqual({ port: 4100, source: 'default' });
  });

  it.each([
    ['not a number', 'abc'],
    ['a number with junk after it', '4100x'],
    ['zero', '0'],
    ['above 65535', '65536'],
    ['negative', '-1'],
    ['a fraction', '4100.5'],
    ['padded', ' 4100'],
    ['empty', ''],
  ])('a CODEV_TOWER_PORT that is %s is an error naming the variable, never 4100', (_label, value) => {
    expect(() => resolveTowerPort(undefined, { [VAR]: value })).toThrow(TowerPortError);
    expect(() => resolveTowerPort(undefined, { [VAR]: value })).toThrow(`${VAR} is set to ${JSON.stringify(value)}, which is not a port`);
  });

  it('an explicit port that is not a port is an error too, and the variable is then not read', () => {
    expect(() => resolveTowerPort('12abc', { [VAR]: '5002' })).toThrow('--port "12abc" is not a port');
    expect(() => resolveTowerPort(Number.NaN, {})).toThrow(TowerPortError);
  });

  it('an explicit port does not need a valid CODEV_TOWER_PORT', () => {
    expect(towerPort(5001, { [VAR]: 'junk' })).toBe(5001);
  });

  it('says where the port came from', () => {
    expect(describeTowerPort({ port: 5002, source: 'env' })).toMatch(/^port 5002, from CODEV_TOWER_PORT \(the Tower that started this terminal/);
    expect(describeTowerPort({ port: 5001, source: 'option' })).toBe('port 5001, from --port');
    expect(describeTowerPort({ port: 4100, source: 'default' })).toMatch(/^port 4100, the default/);
  });
});

describe("Spec 2041 — the CLI's Tower client reads the port when it is made", () => {
  const saved = process.env[VAR];

  afterEach(() => {
    if (saved === undefined) delete process.env[VAR];
    else process.env[VAR] = saved;
    vi.restoreAllMocks();
  });

  /** A fetch that records each URL and refuses the connection, as a port nothing listens on does. */
  function refusingFetch(urls: string[]): typeof fetch {
    return (async (input: string | URL | Request) => {
      urls.push(String(input));
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    }) as typeof fetch;
  }

  it('follows CODEV_TOWER_PORT set after import, and --port over it', () => {
    process.env[VAR] = '5002';
    expect(new TowerClient().towerPort).toEqual({ port: 5002, source: 'env' });
    expect(new TowerClient({ port: 5001 }).towerPort).toEqual({ port: 5001, source: 'option' });
    expect(getTowerClient().towerPort).toEqual({ port: 5002, source: 'env' });

    process.env[VAR] = '5003';
    expect(getTowerClient().towerPort).toEqual({ port: 5003, source: 'env' });

    delete process.env[VAR];
    expect(getTowerClient().towerPort).toEqual({ port: 4100, source: 'default' });
  });

  it('refuses to make a client from a CODEV_TOWER_PORT that is not a port', () => {
    process.env[VAR] = 'not-a-port';
    expect(() => new TowerClient()).toThrow(`${VAR} is set to "not-a-port"`);
    expect(() => getTowerClient()).toThrow(TowerPortError);
  });

  it("asks only the variable's port when nothing answers there, and says which port and why, once", async () => {
    process.env[VAR] = '5002';
    const urls: string[] = [];
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const client = new TowerClient({ fetchFn: refusingFetch(urls) });

    const first = await client.request('/api/status');
    const second = await client.request('/api/status');

    expect(first).toMatchObject({ ok: false, status: 0, connectionRefused: true });
    expect(second).toMatchObject({ ok: false, connectionRefused: true });
    expect(urls).toEqual(['http://localhost:5002/api/status', 'http://localhost:5002/api/status']);
    const notes = stderr.mock.calls.map(([chunk]) => String(chunk)).filter((text) => text.includes('did not answer'));
    // Once per process: this is the only test in the file whose client is refused.
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain('Tower on port 5002, from CODEV_TOWER_PORT');
    expect(notes[0]).toContain('afx does not try 4100 instead');
  });
});
