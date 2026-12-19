/** Spec 2141 detail 4 and D3: the page's own lines, as the record shows them; R8.11's "not taken yet". */

import { beforeEach, describe, expect, it } from 'vitest';
import { withAttached, type ConversationEntry } from '@cluesmith/codev-types';
import { buildConversation } from '../../../src/conversation/model/items.js';
import {
  NOT_TAKEN_AFTER_MS,
  comparable,
  lineDoubt,
  lineWord,
  seeLines,
  type DoubtFacts,
  turnStartedSince,
  type SentLine,
} from '../../../src/conversation/input/pending.js';
import { assistant, image, pasted, prompt, queue, resetFixtures, system, text, user } from '../fixtures.js';

let nextKey = 1;
function line(textValue: string, extra: Partial<SentLine> = {}): SentLine {
  return { key: nextKey++, text: textValue, pasted: false, images: 0, after: null, sessionId: 's1', ...extra };
}

function see(lines: SentLine[], entries: ConversationEntry[], sessionId: string | null = 's1') {
  return seeLines(lines, entries, buildConversation(entries), sessionId);
}

beforeEach(() => {
  resetFixtures();
  nextKey = 1;
});

describe('comparable', () => {
  it('sets white space and paste tags aside', () => {
    expect(comparable('  fix\n\nthe   build \t')).toBe('fix the build');
    expect(comparable(pasted('fix the build'))).toBe('fix the build');
  });
});

describe('seeLines (detail 4)', () => {
  it('a line is taken by a prompt holding its text, after what the page held when it was sent', () => {
    const before = prompt('fix the build');
    const reply = assistant('m1', [text('done')]);
    const sent = line('fix the build', { after: reply.uuid });
    const later = prompt('fix  the\nbuild');
    const seen = see([sent], [before, reply, later]);
    expect(seen.get(sent.key)).toEqual({ seen: 'taken', uuid: later.uuid });
  });

  it('an earlier prompt with the same text does not take it', () => {
    const before = prompt('fix the build');
    const sent = line('fix the build', { after: before.uuid });
    expect(see([sent], [before]).get(sent.key)).toEqual({ seen: 'no' });
  });

  it('two equal lines match two prompts, in the order sent; one prompt takes only the first', () => {
    const first = line('again');
    const second = line('again');
    const one = prompt('again');
    expect(see([first, second], [one])).toEqual(new Map([
      [first.key, { seen: 'taken', uuid: one.uuid }],
      [second.key, { seen: 'no' }],
    ]));
    const two = prompt('again');
    expect(see([first, second], [one, two]).get(second.key)).toEqual({ seen: 'taken', uuid: two.uuid });
  });

  it('a line waiting in Claude Code\'s queue is queued, standing for the record\'s queued item', () => {
    const turn = prompt('go');
    const sent = line('also this', { after: turn.uuid });
    const entries = [turn, queue('enqueue', 'also this')];
    const queued = buildConversation(entries).items.find(item => item.kind === 'queued')!;
    expect(see([sent], entries).get(sent.key)).toEqual({ seen: 'queued', itemId: queued.id });
  });

  it('a queued line becomes taken when its prompt is recorded', () => {
    const turn = prompt('go');
    const sent = line('also this', { after: turn.uuid });
    const taken = prompt('also this');
    const entries = [turn, queue('enqueue', 'also this'), queue('dequeue'), taken];
    expect(see([sent], entries).get(sent.key)).toEqual({ seen: 'taken', uuid: taken.uuid });
  });

  it('a pasted line also matches Claude Code\'s placeholder; the oldest such line first', () => {
    const turn = prompt('go');
    const first = line('one\ttwo', { pasted: true, after: turn.uuid });
    const second = line('three\tfour', { pasted: true, after: turn.uuid });
    const entries = [turn, queue('enqueue', '[Pasted text #1 +3 lines]')];
    const seen = see([first, second], entries);
    expect(seen.get(first.key)).toMatchObject({ seen: 'queued' });
    expect(seen.get(second.key)).toEqual({ seen: 'no' });
  });

  it('a line not written as a paste does not match a placeholder', () => {
    const sent = line('plain');
    expect(see([sent], [queue('enqueue', '[Pasted text #1]')]).get(sent.key)).toEqual({ seen: 'no' });
  });

  it('a paste\'s tags are set aside in the recorded prompt', () => {
    const sent = line('a\tb', { pasted: true });
    const taken = prompt(pasted('a\tb'));
    expect(see([sent], [taken]).get(sent.key)).toEqual({ seen: 'taken', uuid: taken.uuid });
  });

  it('a command is taken when the record shows that command', () => {
    const sent = line('/model opus');
    const command = user([text('<command-name>/model</command-name>\n<command-args>opus</command-args>')], { origin: { kind: 'human' } });
    const output = user([text('<local-command-stdout>Set model to opus</local-command-stdout>')]);
    expect(see([sent], [command, output]).get(sent.key)).toEqual({ seen: 'taken', uuid: command.uuid });
    const cost = line('/cost');
    const recorded = system('local_command', { content: '<command-name>/cost</command-name>\n<command-message>cost</command-message>\n<command-args></command-args>' });
    expect(see([cost], [recorded]).get(cost.key)).toEqual({ seen: 'taken', uuid: recorded.uuid });
  });

  it('a session change takes a command and leaves any other line gone', () => {
    const command = line('/clear', { sessionId: 's1' });
    const other = line('never shown', { sessionId: 's1' });
    const seen = see([command, other], [prompt('hello')], 's2');
    expect(seen.get(command.key)).toEqual({ seen: 'taken', uuid: null });
    expect(seen.get(other.key)).toEqual({ seen: 'gone' });
  });

  it('a turn starting does not take a line', () => {
    const sent = line('fix it');
    expect(see([sent], [assistant('m1', [text('working on something else')])]).get(sent.key)).toEqual({ seen: 'no' });
  });
});

describe('a line with images (Spec 2337 R5.2)', () => {
  /** A prompt as Claude Code records one with images: its text, then the images. */
  const withImages = (value: string, images: number) =>
    user([text(value), ...Array.from({ length: images }, () => image)], { origin: { kind: 'human' } });

  const taken = (sent: SentLine, entry: ConversationEntry) => see([sent], [entry]).get(sent.key)!.seen === 'taken';

  it('is taken by the prompt holding its placeholders, its text and its images', () => {
    const sent = line('marker-c words', { images: 2 });
    const recorded = withImages('[Image #5] [Image #6] marker-c words', 2);
    expect(see([sent], [recorded]).get(sent.key)).toEqual({ seen: 'taken', uuid: recorded.uuid });
  });

  it('is queued by its enqueue, which holds the placeholders and no image, then taken by its prompt', () => {
    const turn = prompt('go');
    const sent = line('marker-f words', { images: 2, after: turn.uuid });
    const entries = [turn, queue('enqueue', '[Image #5] [Image #6] marker-f words')];
    expect(see([sent], entries).get(sent.key)).toMatchObject({ seen: 'queued' });
    const recorded = withImages('[Image #5] [Image #6] marker-f words', 2);
    expect(see([sent], [...entries, queue('dequeue'), recorded]).get(sent.key)).toEqual({ seen: 'taken', uuid: recorded.uuid });
  });

  it('is not taken by its text alone, by fewer or more placeholders, or by a prompt holding another number of images', () => {
    const sent = line('words', { images: 2 });
    expect(taken(sent, prompt('words'))).toBe(false);
    expect(taken(sent, withImages('words', 2))).toBe(false);
    expect(taken(sent, withImages('[Image #5] words', 2))).toBe(false);
    expect(taken(sent, withImages('[Image #5] [Image #6] [Image #7] words', 2))).toBe(false);
    expect(taken(sent, withImages('[Image #5] [Image #6] words', 0))).toBe(false);
    expect(taken(sent, withImages('[Image #5] [Image #6] words', 1))).toBe(false);
    expect(taken(sent, withImages('[Image #5] [Image #6] words', 3))).toBe(false);
  });

  it('a placeholder the person typed is text: it must match', () => {
    const sent = line('[Image #1] is the old one', { images: 1 });
    expect(taken(sent, withImages('[Image #4] [Image #1] is the old one', 1))).toBe(true);
    expect(taken(sent, withImages('[Image #4] is the old one', 1))).toBe(false);
  });

  it('of images alone is taken by a prompt of placeholders alone', () => {
    const sent = line('', { images: 2 });
    expect(taken(sent, withImages('[Image #5] [Image #6]', 2))).toBe(true);
    expect(taken(sent, withImages('[Image #5] [Image #6] something else', 2))).toBe(false);
  });

  it('written as a paste matches Claude Code\'s paste placeholder, or its tags, after its images', () => {
    const sent = line('one\ttwo', { images: 2, pasted: true });
    expect(see([sent], [queue('enqueue', '[Image #1] [Image #2] [Pasted text #1 +3 lines]')]).get(sent.key)).toMatchObject({ seen: 'queued' });
    expect(taken(sent, withImages('[Image #1] [Image #2] [Pasted text #1 +3 lines]', 2))).toBe(true);
    expect(taken(sent, withImages(`[Image #1] [Image #2] ${pasted('one\ttwo')}`, 2))).toBe(true);
    expect(taken(line('plain', { images: 2 }), withImages('[Image #1] [Image #2] [Pasted text #1 +3 lines]', 2))).toBe(false);
  });

  it('two lines with the same text are told apart by their images', () => {
    const one = line('look', { images: 1 });
    const two = line('look', { images: 2 });
    const second = withImages('[Image #1] [Image #2] look', 2);
    const seen = see([one, two], [second]);
    expect(seen.get(one.key)).toEqual({ seen: 'no' });
    expect(seen.get(two.key)).toEqual({ seen: 'taken', uuid: second.uuid });
  });
});

describe('a line with documents (Issue #2460)', () => {
  const PAPER = '/state/paste-images/paste-0f8fad5b-d9cb-469f-a165-70867728950e-paper.pdf';
  const withImage = (value: string) => user([text(value), image], { origin: { kind: 'human' } });

  it('is taken by the prompt of what Tower wrote: its image placeholder, its text, then "Attached: <path>"', () => {
    const sent = line(withAttached('read this', [PAPER]), { images: 1 });
    const recorded = withImage(`[Image #2] read this\nAttached: ${PAPER}`);
    expect(see([sent], [recorded]).get(sent.key)).toEqual({ seen: 'taken', uuid: recorded.uuid });
  });

  it('is not taken by its text without the document', () => {
    const sent = line(withAttached('read this', [PAPER]));
    expect(see([sent], [prompt('read this')]).get(sent.key)).toEqual({ seen: 'no' });
  });
});

describe('lineWord (D3)', () => {
  it('says Waiting to send, Sending…, Sent or Queued, and nothing once the record shows the line', () => {
    expect(lineWord('waiting', { seen: 'no' })).toBe('Waiting to send');
    expect(lineWord('sending', { seen: 'no' })).toBe('Sending…');
    expect(lineWord('written', { seen: 'no' })).toBe('Sent');
    expect(lineWord('written', { seen: 'queued', itemId: 'q' })).toBe('Queued');
    expect(lineWord('written', { seen: 'taken', uuid: 'u' })).toBeNull();
    expect(lineWord('written', { seen: 'gone' })).toBeNull();
  });

  it('a line that came back is not drawn as sent', () => {
    for (const progress of ['busy', 'composer-busy', 'not-ready', 'unknown', 'not-sent'] as const) {
      expect(lineWord(progress, { seen: 'no' })).toBeNull();
    }
  });
});

describe('not taken yet (R8.11, SC2.24\'s "not taken" half)', () => {
  const WRITTEN_AT = 1_000_000;
  const NO = { seen: 'no' } as const;
  /** The agent reports its state, no turn started, the box not found without the line. */
  const CAN_TELL: DoubtFacts = { turnStarted: false, stateKnown: true, notInBox: false };

  it('3 s after written, the record showing nothing of it and no turn started: not taken', () => {
    expect(lineDoubt('written', NO, WRITTEN_AT, WRITTEN_AT + NOT_TAKEN_AFTER_MS - 1, CAN_TELL)).toBe(null);
    expect(lineDoubt('written', NO, WRITTEN_AT, WRITTEN_AT + NOT_TAKEN_AFTER_MS, CAN_TELL)).toBe('not-taken');
  });

  it('a turn started since it was sent silences it; the record showing it ends it', () => {
    const later = WRITTEN_AT + NOT_TAKEN_AFTER_MS + 500;
    expect(lineDoubt('written', NO, WRITTEN_AT, later, { ...CAN_TELL, turnStarted: true })).toBe(null);
    expect(lineDoubt('written', { seen: 'queued', itemId: 'q1' }, WRITTEN_AT, later, CAN_TELL)).toBe(null);
    expect(lineDoubt('written', { seen: 'taken', uuid: 'u1' }, WRITTEN_AT, later, CAN_TELL)).toBe(null);
  });

  it('only a line Tower wrote', () => {
    const later = WRITTEN_AT + NOT_TAKEN_AFTER_MS + 500;
    for (const progress of ['sending', 'waiting', 'unknown', 'composer-busy'] as const) {
      expect(lineDoubt(progress, NO, WRITTEN_AT, later, CAN_TELL)).toBe(null);
    }
    expect(lineDoubt('written', NO, null, later, CAN_TELL)).toBe(null);
  });

  it('Issue #2274: an agent that reports no state, or a box Tower found without the line: the view cannot tell, never "not taken"', () => {
    const later = WRITTEN_AT + NOT_TAKEN_AFTER_MS + 500;
    expect(lineDoubt('written', NO, WRITTEN_AT, later, { ...CAN_TELL, stateKnown: false })).toBe('cannot-tell');
    expect(lineDoubt('written', NO, WRITTEN_AT, later, { ...CAN_TELL, notInBox: true })).toBe('cannot-tell');
    expect(lineDoubt('written', NO, WRITTEN_AT + 1, WRITTEN_AT + NOT_TAKEN_AFTER_MS, { ...CAN_TELL, stateKnown: false })).toBe(null);
    // The record showing it, or a turn starting, still ends any doubt.
    expect(lineDoubt('written', { seen: 'taken', uuid: 'u1' }, WRITTEN_AT, later, { ...CAN_TELL, stateKnown: false })).toBe(null);
    expect(lineDoubt('written', NO, WRITTEN_AT, later, { turnStarted: true, stateKnown: true, notInBox: true })).toBe(null);
  });

  it('a turn started: the reporter\'s turn start moved on, or, from a Tower without it, the agent began working', () => {
    expect(turnStartedSince({ activity: 'idle', turnStart: 100 }, { activity: 'working', turnStart: 200 })).toBe(true);
    expect(turnStartedSince({ activity: 'working', turnStart: 100 }, { activity: 'working', turnStart: 200 })).toBe(true);
    expect(turnStartedSince({ activity: 'working', turnStart: 100 }, { activity: 'working', turnStart: 100 })).toBe(false);
    expect(turnStartedSince({ activity: 'idle', turnStart: 100 }, { activity: 'idle', turnStart: 100 })).toBe(false);
    expect(turnStartedSince({ activity: 'idle', turnStart: null }, { activity: 'working', turnStart: null })).toBe(true);
    expect(turnStartedSince({ activity: 'working', turnStart: null }, { activity: 'working', turnStart: null })).toBe(false);
  });
});
