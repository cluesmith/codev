/**
 * The shared path spellings (Spec 1967, Wire Contract sections 9 to 11), run unchanged from
 * `packages/types/fixtures/peer-path-cases.json`, against the one implementation of both
 * readings in `@cluesmith/codev-types`: `judgeTowerPath`, which Codev Cloud calls for its `/t/`
 * barrier (the `proxy` column), and `isUnderPeerEntryPath`, the Tower's own (the `tower` column).
 *
 * The Tower's reading is deliberately wider than section 9's rule: it parses the once-decoded
 * path as a URL, so it also takes spellings the rule lets through (`%252e%252e`, an encoded
 * tab). Those reach the entry point, are answered `not-verified`, and are never proxied to the
 * local listener. What must never happen is the reverse: a path the rule puts at or under
 * `/__tower/peer` that the Tower would pass to its listener.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PEER_ENTRY_PATH, PEER_READ_NAMES, TOWER_METADATA_PATH, isUnderPeerEntryPath, judgeTowerPath } from '@cluesmith/codev-types';

interface PathCase {
  path: string;
  proxy: 'allow' | 'refuse' | 'bad-escape';
  underPeer: boolean;
  tower: boolean;
}

const table = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../../../types/fixtures/peer-path-cases.json', import.meta.url)), 'utf8'),
) as { cases: PathCase[] };

describe('shared path spellings', () => {
  it('has cases, each with a known proxy verdict, and names no path twice', () => {
    expect(table.cases.length).toBeGreaterThan(80);
    for (const c of table.cases) expect(['allow', 'refuse', 'bad-escape']).toContain(c.proxy);
    expect(new Set(table.cases.map((c) => c.path)).size).toBe(table.cases.length);
  });

  it.each(table.cases.map((c) => [JSON.stringify(c.path), c] as const))('%s', (_name, c) => {
    expect(judgeTowerPath(c.path)).toBe(c.proxy);
    expect(isUnderPeerEntryPath(c.path)).toBe(c.tower);
  });

  it('never lets through the proxy a path section 9 puts at or under the entry point', () => {
    const letThrough = table.cases.filter((c) => c.underPeer && judgeTowerPath(c.path) === 'allow').map((c) => c.path);
    expect(letThrough).toEqual([]);
  });

  it('judges the string about to be sent: a path still carrying the proxy prefix is not under the barrier', () => {
    // The trap for a caller: asked about the browser's URL, the rule sees no `/__tower/` prefix.
    expect(judgeTowerPath('/t/devvm/__tower/peer')).toBe('allow');
    expect(judgeTowerPath(PEER_ENTRY_PATH)).toBe('refuse');
    expect(PEER_ENTRY_PATH).toBe('/__tower/peer');
    // The tunnel client's other route under the prefix: refused by the proxy, and not the peer entry point's.
    expect(judgeTowerPath(TOWER_METADATA_PATH)).toBe('refuse');
    expect(isUnderPeerEntryPath(TOWER_METADATA_PATH)).toBe(false);
  });

  it('Spec 2225: machine shells are not under the entry point, and no read of another Tower names them', () => {
    // Another Tower reaches this machine only through the entry point, whose reads are this fixed list.
    for (const target of ['/api/machine-shells', '/api/machine-shells/0b1c']) {
      expect(isUnderPeerEntryPath(target)).toBe(false);
    }
    expect([...PEER_READ_NAMES]).toEqual(['machine', 'agents', 'decisions', 'quota']);
  });

  it('Issue #2395: the machine\'s image upload is not under the entry point, and no read of another Tower names it', () => {
    // It takes files onto this machine: another Tower, which reaches it only through the entry point,
    // cannot address it, and a path under the entry point is the entry point's, never proxied.
    expect(isUnderPeerEntryPath('/api/paste-image')).toBe(false);
    expect(isUnderPeerEntryPath('/__tower/peer/api/paste-image')).toBe(true);
    expect(judgeTowerPath('/__tower/peer/api/paste-image')).toBe('refuse');
    expect([...PEER_READ_NAMES]).not.toContain('paste-image');
  });

  it('takes at its entry point every path section 9 puts at or under /__tower/peer', () => {
    const passed = table.cases.filter((c) => c.underPeer && !isUnderPeerEntryPath(c.path)).map((c) => c.path);
    expect(passed).toEqual([]);
  });

  it('is told apart from the proxy rule only where the Tower takes more', () => {
    // A path the proxy must refuse as the relay path is always one the Tower takes; a path the
    // proxy lets through that the Tower still takes is the Tower's wider reading, listed here
    // so that a change to either side shows up as a change to this list.
    const wider = table.cases.filter((c) => c.proxy === 'allow' && c.tower).map((c) => c.path);
    expect(wider).toEqual([
      '/x/%252e%252e/__tower/peer',
      '/%252e%252e/__tower/peer',
      '/x/.%252e/__tower/peer',
      '/__to%09wer/peer',
    ]);
  });
});
