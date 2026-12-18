/** Issue #2431: the line a list says once a ruling is done, and the card that takes the focus. */
import { describe, it, expect, afterEach } from 'vitest';
import { doneLine, focusIsFree, nextFocusKey } from '../components/decisions/afterRuling.js';

describe('doneLine', () => {
  it.each([
    [[{ word: 'wait' }], 2, 'Sent "wait". 2 wait on you.'],
    [[{ word: 'wait' }], 1, 'Sent "wait". 1 waits on you.'],
    [[{ word: 'wait' }], 0, 'Sent "wait". Nothing else waits on you.'],
    [[{}], 3, 'Sent your own answer. 3 wait on you.'],
    [[{ word: 'accept' }, {}], 0, 'Sent "accept". Sent your own answer. Nothing else waits on you.'],
  ])('says %j with %i waiting as %s', (sent, waiting, line) => {
    expect(doneLine(sent, waiting)).toBe(line);
  });
});

describe('nextFocusKey', () => {
  const order = ['a', 'b', 'c', 'd'];

  it('is the first key after the done one that still takes a word', () => {
    expect(nextFocusKey(order, 'b', key => key !== 'c')).toBe('d');
  });

  it('is the nearest before it when none after does', () => {
    expect(nextFocusKey(order, 'c', key => key === 'a' || key === 'b')).toBe('b');
  });

  it('is never the done key itself', () => {
    expect(nextFocusKey(order, 'b', key => key === 'b')).toBeNull();
  });

  it('is null when no other key takes a word', () => {
    expect(nextFocusKey(order, 'a', () => false)).toBeNull();
  });

  it('is null for a done key that was not in the list', () => {
    expect(nextFocusKey(order, 'z', () => true)).toBeNull();
  });
});

describe('focusIsFree', () => {
  afterEach(() => { document.body.replaceChildren(); });

  function mount() {
    const list = document.createElement('div');
    list.tabIndex = -1;
    const card = document.createElement('article');
    const inCard = document.createElement('button');
    card.append(inCard);
    const elsewhere = document.createElement('button');
    list.append(card, elsewhere);
    document.body.append(list);
    return { list, card, inCard, elsewhere };
  }

  it('is true with the focus nowhere, in the card, or on the list itself', () => {
    const { list, card, inCard } = mount();
    expect(focusIsFree(card, list)).toBe(true);
    inCard.focus();
    expect(focusIsFree(card, list)).toBe(true);
    list.focus();
    expect(focusIsFree(card, list)).toBe(true);
  });

  it('is false with the focus anywhere else, or on the list when it is not named', () => {
    const { list, card, elsewhere } = mount();
    elsewhere.focus();
    expect(focusIsFree(card, list)).toBe(false);
    list.focus();
    expect(focusIsFree(card)).toBe(false);
    // A card that is gone holds nothing.
    elsewhere.focus();
    expect(focusIsFree(null, list)).toBe(false);
  });
});
