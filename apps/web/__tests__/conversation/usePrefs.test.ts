/**
 * Spec 2136, R5.3 and R5.13 (plan phase 7, iteration 1's review): Hide messages and the fold control's
 * position are per device, so a choice made in one view holds in every view on the page at once, and
 * each is kept in storage. The items opened or closed by themselves are each view's own.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useConversationPrefs } from '../../src/conversation/usePrefs.js';

const HIDE = 'codev.conversationView.v1.hideMessages';
const FOLD = 'codev.conversationView.v1.fold';
const item = (id: string) => ({ id, kind: 'tool' as const });

beforeEach(() => {
  window.localStorage.removeItem(HIDE);
  window.localStorage.removeItem(FOLD);
});
afterEach(() => {
  window.localStorage.removeItem(HIDE);
  window.localStorage.removeItem(FOLD);
});

describe('the per-device choices (R5.3, R5.13)', () => {
  it('Hide messages turned on in one view holds in the other at once, and is stored', () => {
    const left = renderHook(() => useConversationPrefs());
    const right = renderHook(() => useConversationPrefs());
    expect(right.result.current.hideMessages).toBe(false);
    act(() => left.result.current.setHideMessages(true));
    expect(right.result.current.hideMessages).toBe(true);
    expect(window.localStorage.getItem(HIDE)).toBe('true');
    left.unmount();
    right.unmount();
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
    window.localStorage.setItem(HIDE, 'true');
    const next = renderHook(() => useConversationPrefs());
    expect(next.result.current.fold.position).toBe('expanded');
    expect(next.result.current.hideMessages).toBe(true);
    next.unmount();
  });
});
