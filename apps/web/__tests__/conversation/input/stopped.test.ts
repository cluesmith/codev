/**
 * Spec 2414, R5.4 and SC4: a Codex line stopped before Codex recorded it comes back (`stoppedLines`), on the
 * captured `early` timeline and timelines built from it. One test per condition breaks exactly that one;
 * the SC4 cases follow, each as its record would be.
 */

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { ConversationEntry } from '@cluesmith/codev-types';
import { buildConversation } from '../../../src/conversation/model/items.js';
import { seeLines, stoppedLines, type LineSeen, type StoppedCandidate, type StoppedFacts } from '../../../src/conversation/input/pending.js';
import { EARLY_TIMELINE, earlyEntries, earlyTurnStarts } from '../fixtures/codex-early.js';

const [TURN_1, TURN_2] = earlyTurnStarts();
const ENTRIES = earlyEntries();
/** The record as the page holds it once the first turn was stopped: its interrupt alone. */
const TURN_1_RECORD = ENTRIES.slice(0, 1);
const IDLE: StoppedFacts = { activity: 'idle', returned: new Set() };

const iso = (ms: number) => new Date(ms).toISOString();
const prompt = (uuid: string, at: number, words: string): ConversationEntry =>
  ({ uuid, timestamp: iso(at), type: 'user', message: { role: 'user', content: [{ type: 'text', text: words }] } });
const reply = (uuid: string, at: number, words: string): ConversationEntry =>
  ({ uuid, timestamp: iso(at), type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: words }] } });
const interrupt = (uuid: string, at: number | string): ConversationEntry =>
  ({ uuid, timestamp: typeof at === 'string' ? at : iso(at), type: 'system', subtype: 'interrupted' });

/** The line the page sent into the session's first turn: written while idle, onto an empty page, its turn seen. */
function line(extra: Partial<StoppedCandidate> = {}): StoppedCandidate {
  return { key: 1, text: 'Run the tests', after: null, progress: 'written', sentWhile: 'idle', turnSeen: TURN_1, ...extra };
}

const unseen = (lines: readonly StoppedCandidate[]): Map<number, LineSeen> => new Map(lines.map(each => [each.key, { seen: 'no' } as LineSeen]));

function stopped(
  lines: readonly StoppedCandidate[],
  entries: readonly ConversationEntry[] = TURN_1_RECORD,
  facts: StoppedFacts = IDLE,
  seen: ReadonlyMap<number, LineSeen> = unseen(lines),
): number[] {
  return stoppedLines(lines, seen, entries, facts);
}

describe('the captured early timeline', () => {
  it('is the experiment\'s record of the early session, as committed', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const path = resolve(here, '../../../../../codev/experiments/2414-codex-input-measurements/results/records.json');
    const records = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    expect(EARLY_TIMELINE).toEqual(records.early);
  });

  it('gives two interrupts and no prompt, each recorded after its turn began', () => {
    expect(ENTRIES.map(entry => [entry.type, entry.type === 'system' ? entry.subtype : null])).toEqual([['system', 'interrupted'], ['system', 'interrupted']]);
    expect(Date.parse(ENTRIES[0]!.timestamp) - TURN_1!).toBe(358);
    expect(Date.parse(ENTRIES[1]!.timestamp) - TURN_2!).toBe(220);
  });
});

describe('stoppedLines: the line comes back (R5.4)', () => {
  it('once its turn, stopped before its prompt was recorded, is over; never twice (condition 6)', () => {
    expect(stopped([line()])).toEqual([1]);
    expect(stopped([line()], TURN_1_RECORD, { activity: 'idle', returned: new Set([1]) })).toEqual([]);
  });

  it("the session's second turn: a line sent after the first interrupt, on it as its anchor", () => {
    const second = line({ key: 2, after: ENTRIES[0]!.uuid, turnSeen: TURN_2 });
    expect(stopped([second], ENTRIES)).toEqual([2]);
  });

  it('a Stop from the terminal gives it back as a page Stop does: what is read is the record and the served state, never a key pressed', () => {
    // The early session was stopped by Esc written straight to Codex, as the terminal writes it.
    expect(stopped([line()], TURN_1_RECORD, IDLE)).toEqual([1]);
  });

  it('lines on other anchors do not count against it (condition 3)', () => {
    const steer = line({ key: 1, sentWhile: 'working' });
    const second = line({ key: 2, after: ENTRIES[0]!.uuid, turnSeen: TURN_2 });
    expect(stopped([steer, second], ENTRIES)).toEqual([2]);
  });

  it('entries that are none of a prompt, a reply or an interrupt are passed over (condition 5)', () => {
    const compaction: ConversationEntry = { uuid: 'codex:9', timestamp: iso(TURN_1! + 100), type: 'system', subtype: 'compact_boundary' };
    expect(stopped([line()], [compaction, ...TURN_1_RECORD])).toEqual([1]);
  });
});

describe('stoppedLines: each condition, broken alone, keeps it (R5.4)', () => {
  it('1: not written whole', () => {
    for (const progress of ['sending', 'waiting', 'unknown', 'dropped'] as const) expect(stopped([line({ progress })])).toEqual([]);
  });

  it('1: a command, which Codex may have run without recording it', () => {
    expect(stopped([line({ text: '/status' })])).toEqual([]);
    expect(stopped([line({ text: '  /compact keep it short' })])).toEqual([]);
  });

  it('2: sent while the agent worked (a steer), or with no served state', () => {
    expect(stopped([line({ sentWhile: 'working' })])).toEqual([]);
    expect(stopped([line({ sentWhile: null })])).toEqual([]);
  });

  it('2: sent while the agent needed input, even if it is idle now', () => {
    expect(stopped([line({ sentWhile: 'needs-input' })])).toEqual([]);
  });

  it('3: the record shows it', () => {
    expect(stopped([line()], TURN_1_RECORD, IDLE, new Map([[1, { seen: 'taken', uuid: 'codex:5' }]]))).toEqual([]);
  });

  it('3: another line of this page on its anchor the record has not shown, written or still going', () => {
    expect(stopped([line(), line({ key: 2, text: 'and the lint' })])).toEqual([]);
    const going = line({ key: 2, text: 'and the lint', progress: 'sending' });
    expect(stopped([line(), going], TURN_1_RECORD, IDLE, unseen([line()]))).toEqual([]);
  });

  it('4: no turn start served since it was sent', () => {
    expect(stopped([line({ turnSeen: null })])).toEqual([]);
  });

  it('4: the agent not idle now, or reporting nothing', () => {
    for (const activity of ['working', 'needs-input', null]) expect(stopped([line()], TURN_1_RECORD, { activity, returned: new Set() })).toEqual([]);
  });

  it('5: no interrupt recorded after its anchor yet', () => {
    expect(stopped([line()], [])).toEqual([]);
  });

  it('5: an interrupt recorded before its turn began', () => {
    expect(stopped([line({ turnSeen: Date.parse(ENTRIES[0]!.timestamp) + 1 })])).toEqual([]);
  });

  it("5: an interrupt whose time does not parse", () => {
    expect(stopped([line()], [interrupt('codex:3', 'not a time')])).toEqual([]);
  });

  it('5: an anchor the page no longer holds', () => {
    expect(stopped([line({ after: 'codex:gone' })])).toEqual([]);
  });

  it('6: it came back before', () => {
    expect(stopped([line()], TURN_1_RECORD, { activity: 'idle', returned: new Set([1]) })).toEqual([]);
  });
});

describe('stoppedLines: none comes back for the cases SC4 names', () => {
  it('a line whose prompt the record shows, its turn then stopped', () => {
    const sent = line();
    const entries = [prompt('codex:2', TURN_1! + 250, 'Run the tests'), interrupt('codex:3', TURN_1! + 400)];
    const seen = seeLines([{ key: 1, text: sent.text, pasted: false, images: 0, after: null, sessionId: 's1' }], entries, buildConversation(entries), 's1');
    expect(seen.get(1)).toEqual({ seen: 'taken', uuid: 'codex:2' });
    expect(stopped([sent], entries, IDLE, seen)).toEqual([]);
  });

  it('a line written while the agent worked (a steer), the turn then stopped', () => {
    expect(stopped([line({ sentWhile: 'working' })])).toEqual([]);
  });

  it('an interrupt recorded before the line\'s turn started (a Stop in the terminal just before the send)', () => {
    // The page held nothing of the first turn's interrupt when the line went into the second turn.
    expect(stopped([line({ turnSeen: TURN_2 })], ENTRIES)).toEqual([]);
  });

  it('an unrelated interrupt after a reply', () => {
    const entries = [reply('codex:2', TURN_1! + 900, 'Running them now.'), interrupt('codex:3', TURN_1! + 1500)];
    expect(stopped([line()], entries)).toEqual([]);
  });

  it('two unmatched lines on one anchor', () => {
    expect(stopped([line(), line({ key: 2, text: 'Run the lint too' })])).toEqual([]);
  });

  it('a line starting with / that Codex ran unrecorded', () => {
    expect(stopped([line({ text: '/review' })])).toEqual([]);
  });

  it('the page that did not send it holds no line of it', () => {
    expect(stopped([])).toEqual([]);
  });
});
