/**
 * Spec 2136, R5.13 (plan phase 7, iteration 1's review), and Issue #2258: "Also show" and the fold
 * control's position are per device, so a choice made in one view holds in every view on the page at
 * once, and each is kept in storage. The items opened or closed by themselves are each view's own; a
 * hidden run opened in place stays open on the page, in every view, and is not stored.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { SHOW_GROUPS, SHOW_NONE } from '../../src/conversation/model/alsoShow.js';
import { useConversationPrefs } from '../../src/conversation/usePrefs.js';

const PREFIX = 'codev.conversationView.v1.';
const HIDE = `${PREFIX}hideMessages`;
const FOLD = `${PREFIX}fold`;
const KEYS = [HIDE, FOLD, ...SHOW_GROUPS.map(group => `${PREFIX}show.${group}`)];
const item = (id: string) => ({ id, kind: 'tool' as const });

function forget(): void {
  for (const key of KEYS) window.localStorage.removeItem(key);
}
beforeEach(forget);
afterEach(forget);

describe('the per-device choices (R5.13, Issue #2258)', () => {
  it('starts with all four kinds hidden on a first visit; a box ticked in one view holds in the other at once, and is stored', () => {
    const left = renderHook(() => useConversationPrefs());
    const right = renderHook(() => useConversationPrefs());
    expect(right.result.current.alsoShow).toEqual(SHOW_NONE);
    act(() => left.result.current.setAlsoShow('thinking', true));
    act(() => left.result.current.setAlsoShow('tools', true));
    expect(right.result.current.alsoShow).toEqual({ ...SHOW_NONE, thinking: true, tools: true });
    expect(window.localStorage.getItem(`${PREFIX}show.thinking`)).toBe('true');
    expect(window.localStorage.getItem(`${PREFIX}show.tools`)).toBe('true');
    act(() => right.result.current.setAlsoShow('tools', false));
    expect(left.result.current.alsoShow).toEqual({ ...SHOW_NONE, thinking: true });
    expect(window.localStorage.getItem(`${PREFIX}show.tools`)).toBe('false');
    left.unmount();
    right.unmount();
  });

  it('a hidden run opened in one view is open in the other, stays open after every view has gone, and changes nothing stored', () => {
    const left = renderHook(() => useConversationPrefs());
    const right = renderHook(() => useConversationPrefs());
    act(() => left.result.current.openRun(['tool:x1', 'tool:x2']));
    expect(right.result.current.opened.has('tool:x2')).toBe(true);
    expect(right.result.current.alsoShow).toEqual(SHOW_NONE);
    expect(KEYS.map(key => window.localStorage.getItem(key))).toEqual(KEYS.map(() => null));
    left.unmount();
    right.unmount();
    const next = renderHook(() => useConversationPrefs());
    expect(next.result.current.opened.has('tool:x1')).toBe(true);
    next.unmount();
  });

  it('the fold position moved in one view moves the other\'s, whose own opened items start afresh', () => {
    const left = renderHook(() => useConversationPrefs());
    const right = renderHook(() => useConversationPrefs());
    act(() => right.result.current.toggleItem(item('r1')));
    expect(right.result.current.fold.overrides.size).toBe(1);
    act(() => left.result.current.toggleItem(item('l1')));
    act(() => left.result.current.setFoldPosition('collapsed'));
    expect(left.result.current.fold).toEqual({ position: 'collapsed', overrides: new Map() });
    expect(right.result.current.fold).toEqual({ position: 'collapsed', overrides: new Map() });
    expect(window.localStorage.getItem(FOLD)).toBe('collapsed');
    // An item toggled afterwards is that view's alone.
    act(() => right.result.current.toggleItem(item('r2')));
    expect(right.result.current.fold.overrides.get('r2')).toBeDefined();
    expect(left.result.current.fold.overrides.size).toBe(0);
    left.unmount();
    right.unmount();
  });

  it('once every view has gone, the next reads storage again', () => {
    const first = renderHook(() => useConversationPrefs());
    expect(first.result.current.fold.position).toBe('default');
    first.unmount();
    window.localStorage.setItem(FOLD, 'expanded');
    window.localStorage.setItem(HIDE, 'false');
    window.localStorage.setItem(`${PREFIX}show.compaction`, 'true');
    const next = renderHook(() => useConversationPrefs());
    expect(next.result.current.fold.position).toBe('expanded');
    // Hide messages, stored before "Also show", carried over: this device had messages shown.
    expect(next.result.current.alsoShow).toEqual({ ...SHOW_NONE, messages: true, compaction: true });
    next.unmount();
  });
});
