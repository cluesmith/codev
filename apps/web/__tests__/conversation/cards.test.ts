/**
 * Spec 2136, plan phase 8: where the live cards go among the rows (R6, R6.9): open ones at the end, a
 * frozen one after the entry that was newest when it froze, kept there as the conversation goes on.
 */

import { describe, expect, it } from 'vitest';
import type { ConversationEntry, ConversationLiveEvent } from '@cluesmith/codev-types';
import { SHOW_NONE, type AlsoShow } from '../../src/conversation/model/alsoShow.js';
import { placeLiveCards } from '../../src/conversation/model/cards.js';
import { buildConversation, layoutConversation, TIME_LINE_GAP_MS } from '../../src/conversation/model/items.js';
import type { LiveCardState } from '../../src/conversation/streams.js';
import { SHOW_ALL, advance, assistant, prompt, resetFixtures, text, toolResult, toolUse, user } from './fixtures.js';

function cardOf(id: string, frozen = false, after: string | null = null): LiveCardState {
  const event: ConversationLiveEvent = { type: 'live', id, mode: 'text', activity: 'writing', elapsedMs: 0, text: id };
  return { id, event, receivedAt: 0, frozen, after, stoppedAt: null };
}

function placed(entries: ConversationEntry[], cards: LiveCardState[], alsoShow: AlsoShow = SHOW_ALL): string[] {
  const { rows } = layoutConversation(buildConversation(entries).items, { alsoShow, opened: new Set(), newSession: null });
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

  it('goes after a hidden run\'s line when it froze after an entry inside the run (Issue #2258)', () => {
    resetFixtures();
    const ask = prompt('one');
    const call = [assistant('m1', [toolUse('t1', 'Bash', { command: 'ls' })]), user([toolResult('t1', 'ok')])];
    const reply = assistant('m2', [text('Done.')]);
    const entries = [ask, ...call, reply];
    expect(placed(entries, [cardOf('f', true, call[1].uuid)], SHOW_NONE)).toEqual([`entry:${ask.uuid}`, 'hidden:tool:t1', 'card:f', 'msg:m2:text']);
  });

  it('goes at the end when its entry is no longer held (a reset\'s new window)', () => {
    resetFixtures();
    const entries = [prompt('one'), prompt('two')];
    expect(placed(entries, [cardOf('f', true, 'gone-uuid')]).at(-1)).toBe('card:f');
  });
});
