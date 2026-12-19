/**
 * Issue #2260: what the view's box does with each answer to a take or a put — what comes into the box,
 * what goes to the typing history so nothing typed is lost, and what the notice says.
 */
import { describe, expect, it } from 'vitest';
import {
  IMAGES_STAY,
  differsNotice,
  putEffect,
  putText,
  stillThereText,
  takeEffect,
  unreadableText,
} from '../../../src/conversation/input/drafts.js';

describe('takeEffect: entering the view', () => {
  it('taken into an empty box: the draft comes in, a notice about its place goes', () => {
    expect(takeEffect({ status: 'taken', text: 'half a thought' }, '', 'enter', 'Claude Code')).toEqual({ box: 'half a thought', notice: 'clear', forgetPut: true, emptied: true });
  });

  it('taken while the box held the same text: the box keeps its own', () => {
    expect(takeEffect({ status: 'taken', text: 'same' }, 'same', 'enter', 'Claude Code')).toEqual({ notice: 'clear', forgetPut: true, emptied: true });
  });

  it('not cleared there: the draft is in both, and the notice says so, with Clear it and Open terminal', () => {
    const effect = takeEffect({ status: 'not-cleared', text: 'half a thought' }, '', 'enter', 'Claude Code');
    expect(effect.box).toBe('half a thought');
    expect(effect.notice).toMatchObject({ text: stillThereText('Claude Code'), clearIt: true, openTerminal: true, draft: true });
  });

  it('empty there: nothing changes here, a notice about the draft goes', () => {
    expect(takeEffect({ status: 'empty' }, 'mine', 'enter', 'Claude Code')).toEqual({ notice: 'clear', forgetPut: true, emptied: true });
  });

  it('both hold text that differs: one notice, quoting the terminal\'s, with its two actions', () => {
    expect(takeEffect({ status: 'differs', text: 'theirs' }, 'mine', 'enter', 'Claude Code')).toEqual({ notice: differsNotice('theirs', 'Claude Code') });
    expect(differsNotice('theirs', 'Claude Code')).toMatchObject({ differs: { theirs: 'theirs' }, draft: true });
  });

  it('text that cannot be read whole: said, with Open terminal; nothing guessed into the box', () => {
    expect(takeEffect({ status: 'unreadable' }, '', 'enter', 'Claude Code')).toEqual({ notice: { text: unreadableText('Claude Code'), openTerminal: true, draft: true } });
  });

  it('after a refused line, text not read whole: the refusal\'s notice stays (it says so, with Clear it)', () => {
    expect(takeEffect({ status: 'unreadable' }, 'the line', 'composer-busy', 'Claude Code')).toEqual({});
    expect(takeEffect({ status: 'differs', text: 'theirs' }, 'the line', 'composer-busy', 'Claude Code')).toEqual({ notice: differsNotice('theirs', 'Claude Code') });
  });

  it('a refusal or no answer on entering says nothing: there may be no draft at all', () => {
    for (const answer of [{ status: 'busy' }, { status: 'not-ready' }, { status: 'unknown' }, { status: 'not-sent', reason: 'not-connected' }] as const) {
      expect(takeEffect(answer, '', 'enter', 'Claude Code')).toEqual({});
      expect(takeEffect(answer, '', 'composer-busy', 'Claude Code')).toEqual({});
    }
  });
});

describe('takeEffect: the differing notice\'s actions', () => {
  it('Use the terminal\'s: its draft into the box, this box\'s text to the history', () => {
    expect(takeEffect({ status: 'taken', text: 'theirs' }, 'mine', 'theirs', 'Claude Code')).toEqual({ box: 'theirs', remember: 'mine', notice: 'clear', forgetPut: true, emptied: true });
  });

  it('Keep this one: the box keeps its text, the terminal\'s goes to the history', () => {
    expect(takeEffect({ status: 'taken', text: 'mine' }, 'mine', 'mine', 'Claude Code', 'theirs')).toEqual({ remember: 'theirs', notice: 'clear', forgetPut: true, emptied: true });
    // Keep this one, and Claude Code's box still holds its other text: said so, with Clear it; nothing put in the history.
    const kept = takeEffect({ status: 'not-cleared', text: 'theirs' }, 'mine', 'mine', 'Claude Code', 'theirs');
    expect(kept.remember).toBeUndefined();
    expect(kept.box).toBeUndefined();
    expect(kept.notice).toMatchObject({ text: "Claude Code's input box still holds its other text: “theirs”. It could not be emptied there.", clearIt: true, openTerminal: true });
  });

  it('a refusal or a lost answer: said, nothing changed', () => {
    expect(takeEffect({ status: 'busy' }, 'mine', 'theirs', 'Claude Code').notice).toMatchObject({ text: expect.stringContaining('Not done: the terminal was busy') });
    expect(takeEffect({ status: 'unknown' }, 'mine', 'mine', 'Claude Code', 'theirs').notice).toMatchObject({ text: 'The connection dropped: try again.' });
    expect(takeEffect({ status: 'busy' }, 'mine', 'theirs', 'Claude Code').box).toBeUndefined();
  });
});

describe('putEffect: flipping to the terminal', () => {
  it('put: this box empties and says where the draft is; a later take counts it as this box\'s own', () => {
    expect(putEffect({ status: 'put' }, 'mine', 'Claude Code')).toEqual({ moved: true, put: 'mine', notice: { text: putText('Claude Code'), openTerminal: false, draft: true } });
  });

  it('other text there, or refused: the draft stays here, and why is said', () => {
    for (const answer of [{ status: 'differs', text: 'theirs' }, { status: 'unreadable' }, { status: 'busy' }, { status: 'not-ready' }] as const) {
      const effect = putEffect(answer, 'mine', 'Claude Code');
      expect(effect.moved).toBe(false);
      expect(effect.notice?.text).toMatch(/^Your draft stayed here: /u);
    }
  });

  it('part written: the draft stays here whole, and the notice says part may be there', () => {
    expect(putEffect({ status: 'dropped' }, 'mine', 'Claude Code')).toMatchObject({ moved: false, notice: { openTerminal: true } });
  });

  it('no answer: it may be there, so a later take may count it as this box\'s own; it stays here too', () => {
    expect(putEffect({ status: 'unknown' }, 'mine', 'Claude Code')).toMatchObject({ moved: false, put: 'mine' });
  });

  it('an older Tower moves no drafts: nothing said, the draft stays as before', () => {
    expect(putEffect({ status: 'not-sent', reason: 'unsupported' }, 'mine', 'Claude Code')).toEqual({ moved: false, notice: null });
  });
});

describe('a draft with images attached (Spec 2337 R5.8)', () => {
  it('stays in the view, and the notice says so; an empty terminal box does not clear it', () => {
    expect(IMAGES_STAY).toEqual({ text: 'Your draft and its images stay in the conversation view.', openTerminal: false });
  });
});
