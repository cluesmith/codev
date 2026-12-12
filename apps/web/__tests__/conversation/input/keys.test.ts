/** Spec 2141 plan phase 5: the box's keys (Spec 2136 R8.2) as one pure function. */

import { describe, expect, it } from 'vitest';
import { boxKeyAction, caretLines, type BoxKey, type BoxState } from '../../../src/conversation/input/keys.js';

const key = (name: string, extra: Partial<BoxKey> = {}): BoxKey => ({
  key: name, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, isComposing: false, keyCode: 0, ...extra,
});
const withText: BoxState = { empty: false, caretOnFirstLine: true, caretOnLastLine: true, walkingHistory: false, agentWorking: false };
const empty: BoxState = { ...withText, empty: true };

describe('boxKeyAction (R8.2)', () => {
  it('Enter sends a box with text and does nothing on an empty box', () => {
    expect(boxKeyAction(key('Enter'), withText)).toBe('send');
    expect(boxKeyAction(key('Enter'), empty)).toBe('nothing');
    expect(boxKeyAction(key('Enter'), { ...empty, agentWorking: true })).toBe('nothing');
  });

  it('Shift+Enter is the browser\'s new line, with text or without', () => {
    expect(boxKeyAction(key('Enter', { shiftKey: true }), withText)).toBe('native');
    expect(boxKeyAction(key('Enter', { shiftKey: true }), empty)).toBe('native');
  });

  it('a key that is part of an IME composition is never sent: isComposing, or keyCode 229', () => {
    expect(boxKeyAction(key('Enter', { isComposing: true }), withText)).toBe('native');
    expect(boxKeyAction(key('Enter', { keyCode: 229 }), withText)).toBe('native');
    expect(boxKeyAction(key('Escape', { isComposing: true }), { ...empty, agentWorking: true })).toBe('native');
    expect(boxKeyAction(key('ArrowUp', { keyCode: 229 }), empty)).toBe('native');
  });

  it('Esc stops only from an empty box while the agent works; it never clears text', () => {
    expect(boxKeyAction(key('Escape'), { ...empty, agentWorking: true })).toBe('stop');
    expect(boxKeyAction(key('Escape'), empty)).toBe('nothing');
    expect(boxKeyAction(key('Escape'), { ...withText, agentWorking: true })).toBe('nothing');
  });

  it('Esc while walking the history goes back to the draft, whatever the agent does', () => {
    expect(boxKeyAction(key('Escape'), { ...withText, walkingHistory: true, agentWorking: true })).toBe('back-to-draft');
  });

  it('Up and Down walk the history from an empty box, or from the box\'s first and last line', () => {
    expect(boxKeyAction(key('ArrowUp'), empty)).toBe('history-previous');
    expect(boxKeyAction(key('ArrowDown'), empty)).toBe('history-next');
    expect(boxKeyAction(key('ArrowUp'), { ...withText, caretOnFirstLine: true, caretOnLastLine: false })).toBe('history-previous');
    expect(boxKeyAction(key('ArrowUp'), { ...withText, caretOnFirstLine: false })).toBe('native');
    expect(boxKeyAction(key('ArrowDown'), { ...withText, caretOnLastLine: false })).toBe('native');
    expect(boxKeyAction(key('ArrowDown'), { ...withText, caretOnFirstLine: false, caretOnLastLine: true })).toBe('history-next');
  });

  it('leaves Tab, Ctrl+C, modified keys and every other key to the browser', () => {
    for (const name of ['Tab', 'a', 'Backspace', 'ArrowLeft', 'Home']) expect(boxKeyAction(key(name), withText)).toBe('native');
    expect(boxKeyAction(key('Tab', { shiftKey: true }), empty)).toBe('native');
    expect(boxKeyAction(key('c', { ctrlKey: true }), withText)).toBe('native');
    expect(boxKeyAction(key('c', { ctrlKey: true }), empty)).toBe('native');
    expect(boxKeyAction(key('Enter', { metaKey: true }), withText)).toBe('native');
    expect(boxKeyAction(key('Enter', { ctrlKey: true }), withText)).toBe('native');
    expect(boxKeyAction(key('ArrowUp', { altKey: true }), empty)).toBe('native');
    expect(boxKeyAction(key('Escape', { shiftKey: true }), { ...empty, agentWorking: true })).toBe('native');
  });
});

describe('caretLines', () => {
  it('says whether a collapsed caret is on the first and last line', () => {
    expect(caretLines('one line', 3, 3)).toEqual({ first: true, last: true });
    expect(caretLines('one\ntwo', 2, 2)).toEqual({ first: true, last: false });
    expect(caretLines('one\ntwo', 5, 5)).toEqual({ first: false, last: true });
    expect(caretLines('one\ntwo\nthree', 5, 5)).toEqual({ first: false, last: false });
  });

  it('a selection is on neither: the arrow keys move it', () => {
    expect(caretLines('one line', 0, 3)).toEqual({ first: false, last: false });
  });
});
