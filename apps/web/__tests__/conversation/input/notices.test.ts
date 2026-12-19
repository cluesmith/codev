/**
 * Spec 2141 detail 5 and Spec 2136 R7.3, R8.8: what the box says about a key's answer, a Stop's
 * hand-back, and a line refused because Claude Code's box holds text (plan phase 6).
 */

import { describe, expect, it } from 'vitest';
import { handBackNotice, keyNotice, refusedNotice, returnedNotice } from '../../../src/conversation/input/notices.js';

describe('keyNotice (detail 5)', () => {
  it('Stop: the three refusals detail 5 names, and the box holding text', () => {
    expect(keyNotice('escape', { status: 'not-ready', refusal: 'no-box' }, 'Claude Code')).toEqual({ text: 'Not stopped: Claude Code is showing something in the terminal.', openTerminal: true });
    expect(keyNotice('escape', { status: 'not-ready', refusal: 'not-working' }, 'Claude Code')).toEqual({ text: 'Not stopped: Claude Code is not working.', openTerminal: false });
    expect(keyNotice('escape', { status: 'busy' }, 'Claude Code')).toEqual({ text: 'Not stopped: try again.', openTerminal: false });
    expect(keyNotice('escape', { status: 'not-ready', refusal: 'box-holds-text' }, 'Claude Code')).toMatchObject({ openTerminal: true, clearIt: true });
  });

  it('Press Enter and Clear it', () => {
    expect(keyNotice('enter', { status: 'not-ready', refusal: 'not-the-line' }, 'Claude Code')).toEqual({ text: "Not pressed: Claude Code's input box does not hold this line.", openTerminal: true });
    expect(keyNotice('enter', { status: 'not-ready', refusal: 'no-box' }, 'Claude Code')).toEqual({ text: 'Not pressed: Claude Code is showing something in the terminal.', openTerminal: true });
    expect(keyNotice('clear-composer', { status: 'not-ready', refusal: 'box-empty' }, 'Claude Code')).toEqual({ text: "Claude Code's input box is already empty.", openTerminal: false });
    expect(keyNotice('clear-composer', { status: 'not-ready', refusal: 'no-box' }, 'Claude Code')).toEqual({ text: 'Not cleared: Claude Code is showing something in the terminal.', openTerminal: true });
  });

  it("Clear it with the cursor above the last row of Codex's box (Spec 2414 R6.2): Open terminal, and no Clear it", () => {
    expect(keyNotice('clear-composer', { status: 'not-ready', refusal: 'caret-not-at-end' }, 'Codex')).toEqual({
      text: "Not cleared: the cursor in Codex's input box is not at its end.",
      openTerminal: true,
    });
  });

  it('pressed, or its fate not known: nothing to say', () => {
    for (const key of ['escape', 'enter', 'clear-composer'] as const) {
      expect(keyNotice(key, { status: 'written' }, 'Claude Code')).toBeNull();
      expect(keyNotice(key, { status: 'unknown' }, 'Claude Code')).toBeNull();
    }
  });

  it('not sent, not writable, rejected: said, never as pressed', () => {
    expect(keyNotice('escape', { status: 'not-sent', reason: 'not-connected' }, 'Claude Code')?.text).toBe('Not stopped: not connected. Press again once reconnected.');
    expect(keyNotice('enter', { status: 'not-sent', reason: 'checking' }, 'Claude Code')?.text).toBe('Not pressed: connecting. Press again in a moment.');
    expect(keyNotice('escape', { status: 'not-sent', reason: 'unsupported' }, 'Claude Code')?.text).toContain('update Tower');
    expect(keyNotice('clear-composer', { status: 'not-writable' }, 'Claude Code')?.text).toBe('Not cleared: the terminal is not taking input.');
    expect(keyNotice('escape', { status: 'rejected' }, 'Claude Code')?.text).toBe('Not stopped: Tower did not take it.');
  });
});

describe('the hand-back (R7.3) and a line refused on a box holding text (R8.8)', () => {
  it('handed back: Claude Code\'s box holds your stopped line, with Clear it and Open terminal', () => {
    const line = { key: 3, text: 'stopped' };
    expect(handBackNotice({ line }, 'box')).toEqual({ text: "Claude Code's input box holds your stopped line.", openTerminal: true, clearIt: true });
    expect(handBackNotice({ line }, 'history').text).toBe("Claude Code's input box holds your stopped line. Press ↑ to get it back here.");
  });

  it('someone else\'s text: holds text', () => {
    expect(handBackNotice({ line: null }, null)).toEqual({ text: "Claude Code's input box holds text.", openTerminal: true, clearIt: true });
  });

  it('composer-busy offers Clear it as well as Open terminal; other refusals do not', () => {
    expect(returnedNotice('composer-busy', 'box', 0, 'Claude Code')).toMatchObject({ openTerminal: true, clearIt: true });
    expect(returnedNotice('not-ready', 'box', 0, 'Claude Code').clearIt).toBeUndefined();
  });
});

describe('lines with images (Spec 2337 R5.3–R5.5)', () => {
  it('image-missing: as the spec words it, then where the line went', () => {
    expect(returnedNotice('image-missing', 'box', 0, 'Claude Code', 'text-and-images')).toEqual({
      text: 'Not sent: an image was no longer on Tower. Try again on it, then Send. Your line and its images are back in the box.',
      openTerminal: false,
      clearIt: undefined,
    });
  });

  it('image-not-attached: Claude Code\'s box holds what was written, with Clear it and Open terminal', () => {
    expect(returnedNotice('image-not-attached', 'box', 0, 'Claude Code', 'images')).toEqual({
      text: 'Not sent: Claude Code did not take an image. Its input box holds what was written. Its images are back in the box.',
      openTerminal: true,
      clearIt: true,
    });
  });

  it('cancelled: as the spec words it', () => {
    expect(returnedNotice('cancelled', 'box', 0, 'Claude Code', 'text-and-images').text).toBe('Not sent: you stopped it. Your line and its images are back in the box.');
  });

  it('dropped: part of it may be in Claude Code\'s box, with Clear it; a line without images reads as before (R4.8)', () => {
    expect(returnedNotice('dropped', 'box', 0, 'Claude Code', 'text-and-images')).toEqual({
      text: "Not sent whole: part of it may be in Claude Code's input box. Your line and its images are back in the box.",
      openTerminal: true,
      clearIt: true,
    });
    expect(returnedNotice('dropped', 'box', 0, 'Claude Code')).toEqual({
      text: "Not sent whole: the terminal stopped taking input partway, so part of it may be in Claude Code's input box. Your text is back in the box.",
      openTerminal: true,
      clearIt: undefined,
    });
  });

  it('the text to the history (the box held text), the images to the box: both said', () => {
    expect(returnedNotice('busy', 'history', 0, 'Claude Code', 'text-and-images').text).toBe(
      'Not sent: the terminal was busy (a message being delivered, or its screen still changing). Its images are back in the box: press ↑ to get its text back.',
    );
    // A line without images reads as before.
    expect(returnedNotice('busy', 'history', 0, 'Claude Code').text).toMatch(/ Press ↑ to get it back\.$/u);
  });

  it('Send refused for images: said, and nothing sent', () => {
    expect(refusedNotice('no-images')?.text).toBe('Images cannot be sent on this connection: nothing was sent. Your line and its images are still here.');
    expect(refusedNotice('too-many-images')?.text).toBe('At most 4 images go in one line: nothing was sent.');
  });
});
