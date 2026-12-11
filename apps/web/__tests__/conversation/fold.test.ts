/**
 * Spec 2136, phase 5: Default / Expand all / Collapse all, and single items by themselves (R5.13).
 */

import { describe, expect, it } from 'vitest';
import { KIND_DEFAULTS, type FoldKind } from '../../src/conversation/model/defaults';
import { FOLD_POSITIONS, initialFold, isOpen, setPosition, toggle, type Foldable } from '../../src/conversation/model/fold';

const every: Foldable[] = (Object.keys(KIND_DEFAULTS) as FoldKind[]).map(kind => ({ id: `item-${kind}`, kind }));

describe('the three positions', () => {
  it('Default draws each kind as the table says', () => {
    const state = initialFold();
    for (const item of every) expect(isOpen(state, item), item.kind).toBe(KIND_DEFAULTS[item.kind].open);
  });

  it('Expand all opens every item', () => {
    const state = initialFold('expanded');
    for (const item of every) expect(isOpen(state, item), item.kind).toBe(true);
  });

  it('Collapse all leaves open exactly the kinds the table says cannot close', () => {
    const state = initialFold('collapsed');
    const open = every.filter(item => isOpen(state, item)).map(item => item.kind).sort();
    const cannotClose = every.filter(item => !KIND_DEFAULTS[item.kind].canClose).map(item => item.kind).sort();
    expect(open).toEqual(cannotClose);
    // The agent's text replies included: they close to their first line.
    expect(isOpen(state, { id: 'x', kind: 'text' })).toBe(false);
  });
});

describe('a single item by itself', () => {
  it('opens and closes in every position, without touching another item', () => {
    for (const position of FOLD_POSITIONS) {
      for (const item of every.filter(each => KIND_DEFAULTS[each.kind].canClose)) {
        const start = initialFold(position);
        const before = isOpen(start, item);
        const once = toggle(start, item);
        expect(isOpen(once, item), `${position} ${item.kind}`).toBe(!before);
        expect(isOpen(toggle(once, item), item), `${position} ${item.kind}`).toBe(before);
        const other = { id: 'another', kind: item.kind };
        expect(isOpen(once, other)).toBe(isOpen(start, other));
      }
    }
  });

  it('leaves a kind that cannot close open, whatever is asked', () => {
    const state = initialFold('collapsed');
    const prompt: Foldable = { id: 'p', kind: 'prompt' };
    expect(toggle(state, prompt)).toBe(state);
    expect(isOpen(toggle(state, prompt), prompt)).toBe(true);
  });

  it('starts afresh when the position moves', () => {
    const tool: Foldable = { id: 't', kind: 'tool' };
    const opened = toggle(initialFold('default'), tool);
    expect(isOpen(opened, tool)).toBe(true);
    const collapsed = setPosition(opened, 'collapsed');
    expect(collapsed.overrides.size).toBe(0);
    expect(isOpen(collapsed, tool)).toBe(false);
    expect(isOpen(setPosition(collapsed, 'default'), tool)).toBe(false);
  });

  it('keeps the same state when the position does not move and nothing was overridden', () => {
    const state = initialFold('expanded');
    expect(setPosition(state, 'expanded')).toBe(state);
  });
});
