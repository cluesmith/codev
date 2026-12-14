/**
 * Spec 2136, plan phase 8: where the live cards go among the rows (R6, R6.9): open ones at the end, a
 * frozen one after the entry that was newest when it froze, kept there as the conversation goes on.
 */

import { describe, expect, it } from 'vitest';
import type { ConversationLiveEvent } from '@cluesmith/codev-types';
import { placeLiveCards } from '../../src/conversation/model/cards.js';
import { buildConversation, layoutConversation, TIME_LINE_GAP_MS } from '../../src/conversation/model/items.js';
import type { LiveCardState } from '../../src/conversation/streams.js';
import { SHOW_ALL, advance, prompt, resetFixtures } from './fixtures.js';

function cardOf(id: string, frozen = false, after: string | null = null): LiveCardState {
  const event: ConversationLiveEvent = { type: 'live', id, mode: 'text', activity: 'writing', elapsedMs: 0, text: id };
  return { id, event, receivedAt: 0, frozen, after };
}

function placed(entries: ReturnType<typeof prompt>[], cards: LiveCardState[]): string[] {
  const { rows } = layoutConversation(buildConversation(entries).items, { alsoShow: SHOW_ALL, opened: new Set(), newSession: null });
  return placeLiveCards(rows, entries, cards).map(item => (item.type === 'live' ? `card:${item.card.id}` : item.row.kind === 'time' ? 'time' : item.row.id));
}

describe('placeLiveCards', () => {
  it('draws open cards at the end in the order they began, and nothing else moves', () => {
    resetFixtures();
    const entries = [prompt('one'), prompt('two')];
    expect(placed(entries, [])).toEqual([`entry:${entries[0].uuid}`, `entry:${entries[1].uuid}`]);
    expect(placed(entries, [cardOf('a'), cardOf('b')])).toEqual([`entry:${entries[0].uuid}`, `entry:${entries[1].uuid}`, 'card:a', 'card:b']);
  });

  it('keeps a frozen card after the entry it froze after, above what came later; before everything when none was held', () => {
    resetFixtures();
    const entries = [prompt('one'), prompt('two'), prompt('three')];
    expect(placed(entries, [cardOf('f', true, entries[1].uuid), cardOf('open')])).toEqual([
      `entry:${entries[0].uuid}`, `entry:${entries[1].uuid}`, 'card:f', `entry:${entries[2].uuid}`, 'card:open',
    ]);
    expect(placed(entries, [cardOf('f', true, null)])[0]).toBe('card:f');
  });

  it('goes before a time line, which belongs to the item after it', () => {
    resetFixtures();
    const first = prompt('one');
    advance(TIME_LINE_GAP_MS + 60_000);
    const later = prompt('much later');
    expect(placed([first, later], [cardOf('f', true, first.uuid)])).toEqual([`entry:${first.uuid}`, 'card:f', 'time', `entry:${later.uuid}`]);
  });

  it('goes at the end when its entry is no longer held (a reset\'s new window)', () => {
    resetFixtures();
    const entries = [prompt('one'), prompt('two')];
    expect(placed(entries, [cardOf('f', true, 'gone-uuid')]).at(-1)).toBe('card:f');
  });
});
