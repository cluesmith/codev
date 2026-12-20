/**
 * Spec 2496: what the CLI prints of items on ice. `afx attention history` (its list and `show` from the
 * log) prints each time an item was on ice; `afx machine attention` leaves items on ice out of the count
 * and lists them after the others, under "On ice". A read from a Tower older than Spec 2496 carries no
 * `onIce` and no `ice`, and prints as before.
 */

import { describe, expect, it } from 'vitest';
import type { AttentionHistoryEntry, IcePeriod } from '@cluesmith/codev-types';
import { iceLines, renderEntry, renderHistory } from '../commands/attention-history.js';
import { renderMachineDecisions, type AttentionRead, type AttentionWorkspace } from '../commands/machine-render.js';

const NOW = Date.parse('2026-12-20T12:00:00.000Z');

const ITEM: AttentionHistoryEntry = {
  type: 'item', id: 'web-2', title: 'Keep the page?', kind: 'decision',
  workspace: { path: '/w/shop', name: 'shop', removedAt: null },
  outcome: 'closed', word: null, at: '2026-12-14T14:10:00.000Z', startedAt: '2026-12-14T14:02:00.000Z', endedAt: '2026-12-14T14:10:00.000Z',
  texts: [{ at: '2026-12-14T14:02:00.000Z', text: '### web-2 · Keep the page?' }],
  rulings: [], closingLine: null, qa: [],
};

const period = (since: string, until: string | null, endedAt: string | null, endedBy: IcePeriod['endedBy']): IcePeriod =>
  ({ since, until, endedAt, endedBy });

describe('Spec 2496: the times on ice, as show and history print them', () => {
  it('words each way a time on ice ended, and the one not ended', () => {
    expect(iceLines([
      period('2026-12-01T09:00:00.000Z', null, '2026-12-02T09:00:00.000Z', 'owner'),
      period('2026-12-03T09:00:00.000Z', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:03.000Z', 'date'),
      period('2026-12-05T09:00:00.000Z', null, '2026-12-06T09:00:00.000Z', 'answered'),
      period('2026-12-07T09:00:00.000Z', null, '2026-12-08T09:00:00.000Z', 'closed'),
      period('2026-12-19T09:00:00.000Z', null, null, null),
    ], NOW)).toEqual([
      'Was on ice 2026-12-01 09:00 UTC – 2026-12-02 09:00 UTC (brought back by the owner)',
      'Was on ice 2026-12-03 09:00 UTC – 2026-12-04 00:00 UTC (at its date)',
      'Was on ice 2026-12-05 09:00 UTC – 2026-12-06 09:00 UTC (answered)',
      'Was on ice 2026-12-07 09:00 UTC – 2026-12-08 09:00 UTC (closed)',
      'On ice since 2026-12-19 09:00 UTC, until the owner says',
    ]);
  });

  it('reads one not ended whose date has come as back at its date, though Tower has not claimed it yet', () => {
    expect(iceLines([period('2026-12-19T09:00:00.000Z', '2026-12-20T00:00:00.000Z', null, null)], NOW))
      .toEqual(['Was on ice 2026-12-19 09:00 UTC – 2026-12-20 00:00 UTC (at its date)']);
    expect(iceLines([period('2026-12-19T09:00:00.000Z', '2026-12-21T00:00:00.000Z', null, null)], NOW))
      .toEqual(['On ice since 2026-12-19 09:00 UTC, until 2026-12-21 00:00 UTC']);
  });

  it('history lists them under the closed item that was on ice, and nothing under one never on ice or from an older Tower', () => {
    const ice = [period('2026-12-14T14:03:00.000Z', null, '2026-12-14T14:10:00.000Z', 'closed')];
    expect(renderHistory([{ ...ITEM, ice }, { ...ITEM, id: 'web-1', ice: [] }, { ...ITEM, id: 'web-0' }], false)).toEqual([
      '2026-12-14 14:10 UTC · shop · web-2 · closed · Keep the page?',
      '  Was on ice 2026-12-14 14:03 UTC – 2026-12-14 14:10 UTC (closed)',
      '2026-12-14 14:10 UTC · shop · web-1 · closed · Keep the page?',
      '2026-12-14 14:10 UTC · shop · web-0 · closed · Keep the page?',
    ]);
  });

  it('show from the log prints them under the item heading', () => {
    const ice = [period('2026-12-14T14:03:00.000Z', null, '2026-12-14T14:05:00.000Z', 'owner')];
    expect(renderEntry({ ...ITEM, ice }).slice(0, 4)).toEqual([
      'web-2 (closed)',
      'Keep the page?',
      'Kind: decision. First seen 2026-12-14 14:02 UTC. Left the open list 2026-12-14 14:10 UTC.',
      'Was on ice 2026-12-14 14:03 UTC – 2026-12-14 14:05 UTC (brought back by the owner)',
    ]);
    expect(renderEntry(ITEM)[3]).toBe('');
  });
});

describe('Spec 2496: afx machine attention', () => {
  type Item = NonNullable<AttentionWorkspace['items']>[number];
  const item = (id: string, overrides: Partial<Item> = {}): Item =>
    ({ id, question: `Question ${id}?`, currentRuling: '', askedAt: null, ...overrides });
  const read = (...items: Item[]): AttentionRead =>
    ({ generatedAt: '2026-12-20T12:00:00.000Z', workspaces: [{ path: '/w/shop', name: 'shop', hasFile: true, items }] });

  it('leaves items on ice out of the count, and lists them after the others under "On ice"', () => {
    const lines = renderMachineDecisions(read(
      item('web-1', { onIce: { since: '2026-12-19T09:00:00.000Z', until: null } }),
      item('web-2', { onIce: null }),
      item('web-3', { onIce: { since: '2026-12-19T09:00:00.000Z', until: '2026-12-22T08:00:00.000Z' }, code: 'D3' }),
    ));
    expect(lines[1]).toBe('  shop: /w/shop (1 waiting)');
    expect(lines.slice(2, 4)).toEqual(['    web-2: Question web-2?', '      waiting for your word']);
    expect(lines.slice(4)).toEqual([
      '    On ice',
      '      web-1: Question web-1?',
      expect.stringMatching(/^ {8}on ice since .+, until you say$/),
      '      [D3] web-3: Question web-3?',
      expect.stringMatching(/^ {8}on ice since .+, until 2026-12-22T08:00:00.000Z$/),
    ]);
  });

  it('says nothing waits when every item is on ice', () => {
    const lines = renderMachineDecisions(read(item('web-1', { onIce: { since: '2026-12-19T09:00:00.000Z', until: null } })));
    expect(lines[1]).toBe('  shop: /w/shop (nothing waiting)');
    expect(lines[2]).toBe('    On ice');
  });

  it('counts and lists as before a read from an older Tower, which has no onIce', () => {
    const lines = renderMachineDecisions(read(item('web-1'), item('web-2')));
    expect(lines).toEqual([
      'Attention',
      '  shop: /w/shop (2 waiting)',
      '    web-1: Question web-1?',
      '      waiting for your word',
      '    web-2: Question web-2?',
      '      waiting for your word',
    ]);
  });
});
