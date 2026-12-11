/**
 * Issue #2226: the Conversation control, one icon. A click flips the tab; the panel with what a click
 * does not do opens on a long press, a right-click, Shift+F10, the Menu key or the down arrow, and the
 * press that opened it flips nothing. (What a click does in each state of the setting is
 * `AgentPane.test.tsx`'s.)
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ConversationControl, LONG_PRESS_MS, TURN_OFF } from '../src/components/ConversationControl.js';
import type { ConversationSetting } from '../src/conversation/useConversationSetting.js';

// jsdom has no PointerEvent here, without which a pointer event carries no button or place.
if (window.PointerEvent === undefined) {
  Object.defineProperty(window, 'PointerEvent', { value: class extends MouseEvent {}, configurable: true });
}

const onSwitch = vi.fn();

function show(setting: Partial<ConversationSetting> = {}, showing = false): void {
  const whole: ConversationSetting = { value: 'on', status: 'ready', writing: false, error: null, set: vi.fn(async () => true), retry: vi.fn(), ...setting };
  render(<ConversationControl setting={whole} mode={showing ? 'conversation' : 'terminal'} showing={showing} onSwitch={onSwitch} handedBack={null} />);
}

const icon = () => screen.getByRole('button', { name: 'Conversation view' });
const panel = () => screen.queryByRole('group', { name: 'Conversation view' });
const hold = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

beforeEach(() => {
  vi.useFakeTimers();
  onSwitch.mockClear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('a click', () => {
  it('flips and opens no panel, each way', () => {
    show();
    fireEvent.pointerDown(icon(), { button: 0 });
    hold(LONG_PRESS_MS - 100);
    fireEvent.pointerUp(icon());
    fireEvent.click(icon());
    expect(onSwitch.mock.calls).toEqual([['conversation']]);
    hold(LONG_PRESS_MS);
    expect(panel()).toBeNull();
    cleanup();

    show({}, true);
    fireEvent.click(icon());
    expect(onSwitch).toHaveBeenLastCalledWith('terminal');
    expect(panel()).toBeNull();
  });

  it('flips with the panel open, and closes it', () => {
    show();
    fireEvent.contextMenu(icon());
    expect(panel()).not.toBeNull();
    fireEvent.pointerDown(icon(), { button: 0 });
    fireEvent.pointerUp(icon());
    fireEvent.click(icon());
    expect(panel()).toBeNull();
    expect(onSwitch.mock.calls).toEqual([['conversation']]);
  });

  it('while a change is being written asks for no other', () => {
    const set = vi.fn(async () => true);
    show({ value: 'off', writing: true, set });
    fireEvent.click(icon());
    expect(set).not.toHaveBeenCalled();
    expect(onSwitch).not.toHaveBeenCalled();
  });
});

describe('the panel', () => {
  it('opens on a long press, whose click flips nothing; the next click flips', () => {
    show();
    fireEvent.pointerDown(icon(), { button: 0 });
    hold(LONG_PRESS_MS);
    expect(panel()).not.toBeNull();
    fireEvent.pointerUp(icon());
    fireEvent.click(icon());
    expect(panel()).not.toBeNull();
    expect(onSwitch).not.toHaveBeenCalled();

    fireEvent.pointerDown(icon(), { button: 0 });
    fireEvent.pointerUp(icon());
    fireEvent.click(icon());
    expect(onSwitch.mock.calls).toEqual([['conversation']]);
  });

  it.each([
    ['a finger that drifts', () => fireEvent.pointerMove(icon(), { clientX: 40, clientY: 0 })],
    ['a pointer that leaves', () => fireEvent.pointerLeave(icon())],
    ['a press the browser takes over (a scroll)', () => fireEvent.pointerCancel(icon())],
  ])('does not open for %s', (_what, then) => {
    show();
    fireEvent.pointerDown(icon(), { button: 0, clientX: 0, clientY: 0 });
    then();
    hold(LONG_PRESS_MS * 2);
    expect(panel()).toBeNull();
  });

  it('opens once on a press the browser itself calls a long press, whose click flips nothing', () => {
    show();
    fireEvent.pointerDown(icon(), { button: 0 });
    hold(LONG_PRESS_MS - 100);
    fireEvent.contextMenu(icon());
    expect(panel()).not.toBeNull();
    hold(LONG_PRESS_MS);
    fireEvent.pointerUp(icon());
    fireEvent.click(icon());
    expect(panel()).not.toBeNull();
    expect(onSwitch).not.toHaveBeenCalled();
  });

  it('opens on a right-click, without the browser\'s own menu', () => {
    show();
    fireEvent.pointerDown(icon(), { button: 2 });
    // fireEvent returns false when the event's default was prevented.
    expect(fireEvent.contextMenu(icon())).toBe(false);
    expect(panel()).not.toBeNull();
    expect(screen.getByRole('button', { name: TURN_OFF })).toHaveFocus();
    expect(onSwitch).not.toHaveBeenCalled();
    // And the next click, however it is made, flips.
    fireEvent.click(icon());
    expect(onSwitch.mock.calls).toEqual([['conversation']]);
  });

  it.each([
    ['Shift+F10', { key: 'F10', shiftKey: true }],
    ['the Menu key', { key: 'ContextMenu' }],
    ['the down arrow', { key: 'ArrowDown' }],
  ])('opens on %s, and Escape closes it, back to the icon, where Enter\'s click flips', (_what, key) => {
    show();
    icon().focus();
    fireEvent.keyDown(icon(), key);
    expect(panel()).not.toBeNull();
    expect(icon()).toHaveAttribute('aria-expanded', 'true');
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(panel()).toBeNull();
    expect(icon()).toHaveFocus();
    fireEvent.keyDown(icon(), { key: 'Enter' });
    fireEvent.click(icon());
    expect(onSwitch.mock.calls).toEqual([['conversation']]);
  });

  it('a long press that ends in no click leaves the next key press free to flip', () => {
    show();
    fireEvent.pointerDown(icon(), { button: 0 });
    hold(LONG_PRESS_MS);
    fireEvent.pointerCancel(icon());
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    icon().focus();
    fireEvent.keyDown(icon(), { key: 'Enter' });
    fireEvent.click(icon());
    expect(onSwitch.mock.calls).toEqual([['conversation']]);
  });

  it('holds no Conversation | Terminal switch', () => {
    show();
    fireEvent.contextMenu(icon());
    expect([...panel()!.querySelectorAll('button')].map(button => button.textContent)).toEqual([TURN_OFF]);
  });
});
