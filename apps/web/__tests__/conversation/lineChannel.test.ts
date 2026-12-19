/**
 * Spec 2141, plan phases 4 and 6: the page's line channel on a terminal's link (R8.7, R8.9; details 1–3;
 * SC2.21 and SC2.23 at the channel, SC2.5's page half), and its keys (R7.2, R7.3, R8.11; detail 5).
 * Spec 2337 plan phase 3: lines with images (R2, R3.8, R5.3, R5.4, R5.6, R7).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IMAGE_ATTACH_WAIT_MS, LINE_IMAGES_MAX, LINE_MAX_BYTES } from '@cluesmith/codev-types';
import { TerminalLink, type LinkConnection, type LinkFrame } from '../../src/components/terminalLink.js';
import { HAND_BACK_WAIT_MS, HELLO_WAIT_MS, LINE_ANSWER_WAIT_MS, LineChannel, type LineImage } from '../../src/conversation/input/lineChannel.js';

/** A terminal's connection as a link sees it: what was sent on it, and the reconnects asked for. */
class FakeConnection {
  readonly link = new TerminalLink();
  readonly sent: LinkFrame[] = [];
  readonly reconnects: Array<{ stale?: boolean } | undefined> = [];
  /** What the terminal does when asked to reconnect, as the real one does at once (it reports `connecting`). */
  onReconnect: (() => void) | null = null;
  private state: LinkConnection;
  private readonly release: () => void;

  constructor(state: LinkConnection = 'open') {
    this.state = state;
    this.release = this.link.lend({
      send: frame => {
        if (this.state !== 'open') return false;
        this.sent.push(frame);
        return true;
      },
      reconnect: options => {
        this.reconnects.push(options);
        this.onReconnect?.();
      },
    }, state);
  }

  is(state: LinkConnection): void {
    this.state = state;
    this.link.report(state);
  }

  answer(type: string, payload: Record<string, unknown> = {}): void {
    this.link.receive({ type, payload });
  }

  /** Tower answers the hello: this one takes lines. */
  ready(): void {
    this.answer('input-ready');
    this.answer('pong');
  }

  /** The `line` frames sent, as `[id, text]`. */
  lines(): Array<[unknown, unknown]> {
    return this.sent.filter(frame => frame.type === 'line').map(frame => [frame.payload.id, frame.payload.text]);
  }

  types(): string[] {
    return this.sent.map(frame => frame.type);
  }

  releaseIt(): void {
    this.release();
  }
}

let connection: FakeConnection;
let channel: LineChannel;

function progresses(): string[] {
  return channel.snapshot().lines.map(line => line.progress);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-11T12:00:00Z'));
});

afterEach(() => {
  channel?.dispose();
  vi.useRealTimers();
});

describe('whether lines may be sent (R8.9)', () => {
  it('on an open connection says line-hello, then ping, and is ready on input-ready', () => {
    connection = new FakeConnection('open');
    channel = new LineChannel(connection.link);
    expect(connection.types()).toEqual(['line-hello', 'ping']);
    expect(channel.snapshot().readiness).toBe('checking');
    connection.ready();
    expect(channel.snapshot().readiness).toBe('ready');
  });

  it('a pong with no input-ready before it is an older Tower: unsupported, and nothing is sent', () => {
    connection = new FakeConnection('open');
    channel = new LineChannel(connection.link);
    connection.answer('pong');
    expect(channel.snapshot().readiness).toBe('unsupported');
    // A late input-ready changes nothing: the order decided it.
    connection.answer('input-ready');
    expect(channel.snapshot().readiness).toBe('unsupported');
    expect(channel.send('hello')).toEqual({ sent: false, reason: 'unsupported' });
    expect(connection.lines()).toEqual([]);
    expect(connection.reconnects).toEqual([]);
  });

  it('neither answer within 5 s is not connected; a late input-ready still counts', () => {
    connection = new FakeConnection('open');
    channel = new LineChannel(connection.link);
    vi.advanceTimersByTime(HELLO_WAIT_MS - 1);
    expect(channel.snapshot().readiness).toBe('checking');
    vi.advanceTimersByTime(1);
    expect(channel.snapshot().readiness).toBe('not-connected');
    connection.answer('input-ready');
    expect(channel.snapshot().readiness).toBe('ready');
  });

  it('while connecting it is checking, and with no connection not connected; it asks only once open', () => {
    connection = new FakeConnection('connecting');
    channel = new LineChannel(connection.link);
    expect(channel.snapshot().readiness).toBe('checking');
    expect(connection.sent).toEqual([]);
    connection.is('waiting');
    expect(channel.snapshot().readiness).toBe('not-connected');
    connection.is('down');
    expect(channel.snapshot().readiness).toBe('not-connected');
    connection.is('open');
    expect(connection.types()).toEqual(['line-hello', 'ping']);
    expect(channel.snapshot().readiness).toBe('checking');
  });

  it('a link no terminal lends is not connected', () => {
    channel = new LineChannel(new TerminalLink());
    expect(channel.snapshot().readiness).toBe('not-connected');
  });

  it('asks again on every connection that opens', () => {
    connection = new FakeConnection('open');
    channel = new LineChannel(connection.link);
    connection.ready();
    connection.is('waiting');
    connection.is('connecting');
    connection.is('open');
    expect(connection.types()).toEqual(['line-hello', 'ping', 'line-hello', 'ping']);
    expect(channel.snapshot().readiness).toBe('checking');
    connection.ready();
    expect(channel.snapshot().readiness).toBe('ready');
  });
});

describe('sending (R8.7, detail 3)', () => {
  beforeEach(() => {
    connection = new FakeConnection('open');
    channel = new LineChannel(connection.link);
    connection.ready();
  });

  it('sends one line frame with ids from 1, and the line is sending until its result', () => {
    const sent = channel.send('fix the build');
    expect(sent).toEqual({ sent: true, key: expect.any(Number) });
    const key = (sent as { key: number }).key;
    expect(connection.lines()).toEqual([[1, 'fix the build']]);
    expect(channel.snapshot().lines).toEqual([{ key, text: 'fix the build', removed: 0, progress: 'sending', writtenAt: null }]);
    connection.answer('line-result', { id: 1, status: 'written' });
    expect(channel.snapshot().lines[0]).toMatchObject({ progress: 'written', writtenAt: Date.now() });
  });

  it('one line in flight: the rest wait in order and go one at a time as each is written', () => {
    channel.send('one');
    channel.send('two');
    channel.send('three');
    expect(progresses()).toEqual(['sending', 'waiting', 'waiting']);
    expect(connection.lines()).toEqual([[1, 'one']]);
    connection.answer('line-result', { id: 1, status: 'written' });
    expect(progresses()).toEqual(['written', 'sending', 'waiting']);
    expect(connection.lines()).toEqual([[1, 'one'], [2, 'two']]);
    connection.answer('line-result', { id: 2, status: 'written' });
    connection.answer('line-result', { id: 3, status: 'written' });
    expect(progresses()).toEqual(['written', 'written', 'written']);
    expect(connection.lines()).toEqual([[1, 'one'], [2, 'two'], [3, 'three']]);
  });

  it('a line not written takes back the lines waiting behind it, so none goes ahead of it', () => {
    channel.send('one');
    channel.send('two');
    connection.answer('line-result', { id: 1, status: 'composer-busy' });
    expect(progresses()).toEqual(['composer-busy', 'not-sent']);
    expect(connection.lines()).toEqual([[1, 'one']]);
    // The next line goes on its own.
    channel.send('three');
    expect(connection.lines()).toEqual([[1, 'one'], [2, 'three']]);
  });

  it('every status Tower answers settles the line as that status', () => {
    for (const status of ['busy', 'not-ready', 'not-writable', 'dropped', 'interrupted', 'rejected']) {
      const result = channel.send(status);
      if (!result.sent) throw new Error('not sent');
      const id = connection.lines().length;
      connection.answer('line-result', { id, status });
      expect(channel.snapshot().lines.at(-1)).toMatchObject({ key: result.key, progress: status, writtenAt: null });
    }
  });

  it('a result for another id, or with a status Tower never sends, is not this line\'s', () => {
    channel.send('one');
    connection.answer('line-result', { id: 2, status: 'written' });
    connection.answer('line-result', { id: '1', status: 'written' });
    connection.answer('line-result', { id: 1, status: 'maybe' });
    expect(progresses()).toEqual(['sending']);
  });

  it('removes control characters as Tower does, and counts them on the line', () => {
    channel.send('stop\u001b[A that\u0003\tnow\r\nplease');
    expect(connection.lines()).toEqual([[1, 'stop[A that\tnow\nplease']]);
    expect(channel.snapshot().lines[0]).toMatchObject({ removed: 2 });
  });

  it('sends nothing for an empty box, white space, or control characters alone', () => {
    for (const text of ['', '   ', '\n\n', '\u001b\u0003 \r\n']) {
      expect(channel.send(text)).toEqual({ sent: false, reason: 'empty' });
    }
    expect(connection.lines()).toEqual([]);
    expect(channel.snapshot().lines).toEqual([]);
  });

  it('refuses a line over 64 KiB, and sends one of exactly that', () => {
    expect(channel.send('a'.repeat(LINE_MAX_BYTES + 1))).toEqual({ sent: false, reason: 'too-long' });
    expect(channel.send('é'.repeat(LINE_MAX_BYTES / 2) + 'a')).toEqual({ sent: false, reason: 'too-long' });
    expect(channel.send('a'.repeat(LINE_MAX_BYTES))).toMatchObject({ sent: true });
    expect(connection.lines()).toHaveLength(1);
  });

  it('while checking sends nothing and asks for no new connection', () => {
    connection.is('waiting');
    connection.is('connecting');
    connection.is('open');
    expect(channel.send('early')).toEqual({ sent: false, reason: 'checking' });
    expect(connection.lines()).toEqual([]);
    expect(connection.reconnects).toEqual([]);
  });

  it('dismisses only a settled line', () => {
    const one = channel.send('one') as { key: number };
    const two = channel.send('two') as { key: number };
    channel.dismiss(one.key);
    channel.dismiss(two.key);
    expect(progresses()).toEqual(['sending', 'waiting']);
    connection.answer('line-result', { id: 1, status: 'written' });
    channel.dismiss(one.key);
    expect(channel.snapshot().lines.map(line => line.key)).toEqual([two.key]);
  });

  it('keys lines apart across channels, so a view whose channel is replaced tells them apart', () => {
    const first = channel.send('one') as { key: number };
    const fresh = new FakeConnection();
    const next = new LineChannel(fresh.link);
    fresh.ready();
    const second = next.send('two') as { key: number };
    expect(second.key).not.toBe(first.key);
    next.dispose();
  });
});

describe('a connection lost (details 1 and 2; SC2.21, SC2.23)', () => {
  beforeEach(() => {
    connection = new FakeConnection('open');
    channel = new LineChannel(connection.link);
    connection.ready();
  });

  it('settles the line in flight as unknown and the waiting ones as not sent, and sends nothing on reconnecting', () => {
    channel.send('one');
    channel.send('two');
    channel.send('three');
    connection.is('waiting');
    expect(progresses()).toEqual(['unknown', 'not-sent', 'not-sent']);
    expect(channel.snapshot().readiness).toBe('not-connected');
    connection.is('connecting');
    connection.is('open');
    connection.ready();
    vi.advanceTimersByTime(60_000);
    expect(connection.lines()).toEqual([[1, 'one']]);
    expect(progresses()).toEqual(['unknown', 'not-sent', 'not-sent']);
    // A late answer on the new connection is not the old line's.
    connection.answer('line-result', { id: 1, status: 'written' });
    expect(progresses()).toEqual(['unknown', 'not-sent', 'not-sent']);
  });

  it('ids count from 1 again on the next connection', () => {
    channel.send('one');
    connection.answer('line-result', { id: 1, status: 'written' });
    connection.is('waiting');
    connection.is('open');
    connection.ready();
    channel.send('two');
    expect(connection.lines()).toEqual([[1, 'one'], [1, 'two']]);
  });

  it('says not connected for the press that asks for a fresh connection, though the terminal reports connecting at once', () => {
    connection.is('down');
    connection.onReconnect = () => connection.is('connecting');
    expect(channel.send('keep me')).toEqual({ sent: false, reason: 'not-connected' });
    expect(channel.snapshot().readiness).toBe('checking');
  });

  it('with the connection given up, Send asks for a fresh one and sends nothing; once ready, the next Send sends', () => {
    connection.is('down');
    expect(channel.send('keep me')).toEqual({ sent: false, reason: 'not-connected' });
    expect(connection.reconnects).toEqual([undefined]);
    expect(channel.snapshot().lines).toEqual([]);
    connection.is('connecting');
    connection.is('open');
    connection.ready();
    expect(connection.lines()).toEqual([]);
    expect(channel.send('keep me')).toMatchObject({ sent: true });
    expect(connection.lines()).toEqual([[1, 'keep me']]);
  });

  it('waiting to retry, Send asks for a fresh one now', () => {
    connection.is('waiting');
    channel.send('now');
    expect(connection.reconnects).toEqual([undefined]);
  });

  it('wake asks for a fresh connection when there is none, and does nothing on a good one', () => {
    channel.wake();
    expect(connection.reconnects).toEqual([]);
    connection.is('down');
    channel.wake();
    connection.is('waiting');
    channel.wake();
    connection.is('connecting');
    channel.wake();
    expect(connection.reconnects).toEqual([undefined, undefined]);
  });

  it('an open connection that never answered the hello is replaced as stale', () => {
    connection.is('waiting');
    connection.is('open');
    vi.advanceTimersByTime(HELLO_WAIT_MS);
    expect(channel.send('hello?')).toEqual({ sent: false, reason: 'not-connected' });
    expect(connection.reconnects).toEqual([{ stale: true }]);
  });

  it('a line whose result never comes settles as unknown, takes back the waiting ones, and the connection is replaced', () => {
    channel.send('one');
    channel.send('two');
    vi.advanceTimersByTime(LINE_ANSWER_WAIT_MS - 1);
    expect(progresses()).toEqual(['sending', 'waiting']);
    vi.advanceTimersByTime(1);
    expect(progresses()).toEqual(['unknown', 'not-sent']);
    expect(channel.snapshot().readiness).toBe('not-connected');
    // Its answer, late, changes nothing.
    connection.answer('line-result', { id: 1, status: 'written' });
    expect(progresses()).toEqual(['unknown', 'not-sent']);
    channel.wake();
    expect(connection.reconnects).toEqual([{ stale: true }]);
    expect(connection.lines()).toEqual([[1, 'one']]);
  });

  it('a terminal that takes its connection back settles the line in flight', () => {
    channel.send('one');
    connection.releaseIt();
    expect(progresses()).toEqual(['unknown']);
    expect(channel.snapshot().readiness).toBe('not-connected');
  });
});

describe('the store', () => {
  it('keeps its snapshot while nothing changes, and tells its listeners when something does', () => {
    connection = new FakeConnection('open');
    channel = new LineChannel(connection.link);
    const listener = vi.fn();
    channel.subscribe(listener);
    const first = channel.snapshot();
    connection.answer('key-result', { id: 1, status: 'written' });
    connection.answer('seq', { seq: 4 });
    expect(channel.snapshot()).toBe(first);
    expect(listener).not.toHaveBeenCalled();
    connection.ready();
    expect(channel.snapshot()).not.toBe(first);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('a snapshot is not changed by what happens after it', () => {
    connection = new FakeConnection('open');
    channel = new LineChannel(connection.link);
    connection.ready();
    channel.send('one');
    const before = channel.snapshot();
    connection.answer('line-result', { id: 1, status: 'written' });
    expect(before.lines[0]!.progress).toBe('sending');
  });

  it('disposed, it hears nothing and its timers are gone', () => {
    connection = new FakeConnection('open');
    channel = new LineChannel(connection.link);
    channel.dispose();
    connection.ready();
    expect(channel.snapshot().readiness).toBe('checking');
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('keys (plan phase 6: Stop, Press Enter, Clear it)', () => {
  function ready(): void {
    connection = new FakeConnection('open');
    channel = new LineChannel(connection.link);
    connection.ready();
  }

  /** The `key` frames sent, as `[id, key]`. */
  const keys = (): Array<[unknown, unknown]> => connection.sent.filter(frame => frame.type === 'key').map(frame => [frame.payload.id, frame.payload.key]);

  it('sends a key frame, ids from 1 on each connection, and resolves with Tower\'s answer and what refused it', async () => {
    ready();
    const enter = channel.press('enter');
    const clear = channel.press('clear-composer');
    expect(keys()).toEqual([[1, 'enter'], [2, 'clear-composer']]);
    connection.answer('key-result', { id: 2, status: 'not-ready', refusal: 'box-empty' });
    connection.answer('key-result', { id: 1, status: 'written' });
    await expect(clear).resolves.toEqual({ status: 'not-ready', refusal: 'box-empty' });
    await expect(enter).resolves.toEqual({ status: 'written' });
  });

  it("keeps Clear it's refusal for a cursor above the last row of Codex's box (Spec 2414 R6.2)", async () => {
    ready();
    const clear = channel.press('clear-composer');
    connection.answer('key-result', { id: 1, status: 'not-ready', refusal: 'caret-not-at-end' });
    await expect(clear).resolves.toEqual({ status: 'not-ready', refusal: 'caret-not-at-end' });
  });

  it('Issue #2274: Press Enter refused not-the-line marks the line Tower compared with as not in the box; other answers mark nothing', async () => {
    ready();
    expect(channel.send('a line Claude Code took').sent).toBe(true);
    connection.answer('line-result', { id: 1, status: 'written' });
    const first = channel.press('enter');
    connection.answer('key-result', { id: 1, status: 'not-ready', refusal: 'no-box' });
    await first;
    const clear = channel.press('clear-composer');
    connection.answer('key-result', { id: 2, status: 'not-ready', refusal: 'not-the-line' });
    await clear;
    expect(channel.snapshot().lines[0].notInBox).toBeUndefined();
    const enter = channel.press('enter');
    connection.answer('key-result', { id: 3, status: 'not-ready', refusal: 'not-the-line' });
    await expect(enter).resolves.toEqual({ status: 'not-ready', refusal: 'not-the-line' });
    expect(channel.snapshot().lines[0].notInBox).toBe(true);
  });

  it('ignores an answer to no key, a status it does not know, and a refusal it does not know', async () => {
    ready();
    const stop = channel.press('escape');
    connection.answer('key-result', { id: 9, status: 'written' });
    connection.answer('key-result', { id: 1, status: 'exploded' });
    connection.answer('key-result', { id: 1, status: 'not-ready', refusal: 'gremlins' });
    await expect(stop).resolves.toEqual({ status: 'not-ready' });
  });

  it('not ready: nothing sent, the reason; on no connection it asks for a fresh one', async () => {
    connection = new FakeConnection('open');
    channel = new LineChannel(connection.link);
    await expect(channel.press('escape')).resolves.toEqual({ status: 'not-sent', reason: 'checking' });
    connection.is('down');
    await expect(channel.press('escape')).resolves.toEqual({ status: 'not-sent', reason: 'not-connected' });
    expect(connection.reconnects).toHaveLength(1);
    expect(keys()).toEqual([]);
  });

  it('a connection that refuses the frame: not sent, and not connected', async () => {
    ready();
    connection.is('down');
    connection.is('open');
    connection.ready();
    // The terminal reports open, but its socket takes nothing.
    (connection as unknown as { state: string }).state = 'closed';
    await expect(channel.press('escape')).resolves.toEqual({ status: 'not-sent', reason: 'not-connected' });
    expect(channel.snapshot().readiness).toBe('not-connected');
  });

  it('a Stop handed back: the second answer names the page\'s last line written on this connection (R7.3)', async () => {
    ready();
    expect(channel.send('please stop me').sent).toBe(true);
    connection.answer('line-result', { id: 1, status: 'written' });
    const key = channel.snapshot().lines[0].key;
    const onHandBack = vi.fn();
    const stop = channel.press('escape', onHandBack);
    connection.answer('key-result', { id: 1, status: 'written' });
    await expect(stop).resolves.toEqual({ status: 'written' });
    expect(onHandBack).not.toHaveBeenCalled();
    connection.answer('key-result', { id: 1, status: 'written', composerBusy: true, handedBack: true });
    expect(onHandBack).toHaveBeenCalledWith({ line: { key, text: 'please stop me' } });
    // Once only.
    connection.answer('key-result', { id: 1, status: 'written', composerBusy: true, handedBack: true });
    expect(onHandBack).toHaveBeenCalledTimes(1);
  });

  it('a Stop whose box holds someone else\'s text: the hand-back names no line', async () => {
    ready();
    const onHandBack = vi.fn();
    void channel.press('escape', onHandBack);
    connection.answer('key-result', { id: 1, status: 'written' });
    await Promise.resolve();
    connection.answer('key-result', { id: 1, status: 'written', composerBusy: true, handedBack: false });
    expect(onHandBack).toHaveBeenCalledWith({ line: null });
  });

  it('the last line is this connection\'s: after a reconnect, a hand-back names none', async () => {
    ready();
    channel.send('before the drop');
    connection.answer('line-result', { id: 1, status: 'written' });
    connection.is('down');
    connection.is('open');
    connection.ready();
    const onHandBack = vi.fn();
    void channel.press('escape', onHandBack);
    connection.answer('key-result', { id: 1, status: 'written' });
    await Promise.resolve();
    connection.answer('key-result', { id: 1, status: 'written', composerBusy: true, handedBack: true });
    expect(onHandBack).toHaveBeenCalledWith({ line: null });
  });

  it('no hand-back after the wait, or after a refused Stop', async () => {
    ready();
    const onHandBack = vi.fn();
    void channel.press('escape', onHandBack);
    connection.answer('key-result', { id: 1, status: 'written' });
    await Promise.resolve();
    vi.advanceTimersByTime(HAND_BACK_WAIT_MS);
    connection.answer('key-result', { id: 1, status: 'written', composerBusy: true, handedBack: false });
    const refused = channel.press('escape', onHandBack);
    connection.answer('key-result', { id: 2, status: 'not-ready', refusal: 'not-working' });
    await expect(refused).resolves.toEqual({ status: 'not-ready', refusal: 'not-working' });
    connection.answer('key-result', { id: 2, status: 'written', composerBusy: true, handedBack: false });
    expect(onHandBack).not.toHaveBeenCalled();
  });

  it('the connection lost before the answer: unknown (it may have been pressed); after it, no hand-back', async () => {
    ready();
    const onHandBack = vi.fn();
    const stop = channel.press('escape', onHandBack);
    connection.is('down');
    await expect(stop).resolves.toEqual({ status: 'unknown' });
    connection.is('open');
    connection.ready();
    void channel.press('escape', onHandBack);
    connection.answer('key-result', { id: 1, status: 'written' });
    await Promise.resolve();
    connection.is('down');
    connection.answer('key-result', { id: 1, status: 'written', composerBusy: true, handedBack: false });
    expect(onHandBack).not.toHaveBeenCalled();
  });

  it('an answer that never comes: unknown, and the connection replaced as stale, as for a line', async () => {
    ready();
    const enter = channel.press('enter');
    vi.advanceTimersByTime(LINE_ANSWER_WAIT_MS);
    await expect(enter).resolves.toEqual({ status: 'unknown' });
    expect(channel.snapshot().readiness).toBe('not-connected');
    channel.wake();
    expect(connection.reconnects).toEqual([{ stale: true }]);
  });

  it('disposed: a key still awaiting its answer resolves unknown', async () => {
    ready();
    const stop = channel.press('escape');
    channel.dispose();
    await expect(stop).resolves.toEqual({ status: 'unknown' });
  });
});

describe('drafts (Issue #2260)', () => {
  /** Tower answers the hello: this one takes lines, and drafts. */
  function readyForDrafts(): void {
    connection.answer('input-ready', { drafts: true });
    connection.answer('pong');
  }
  const drafts = (): Array<Record<string, unknown>> => connection.sent.filter(frame => frame.type === 'draft').map(frame => frame.payload);

  beforeEach(() => {
    connection = new FakeConnection('open');
    channel = new LineChannel(connection.link);
  });

  it('a Tower whose input-ready says drafts: one draft frame, ids from 1, resolved by its draft-result', async () => {
    readyForDrafts();
    expect(channel.movesDrafts).toBe(true);
    const answer = channel.draft({ op: 'take', text: '', put: 'earlier' });
    expect(drafts()).toEqual([{ id: 1, op: 'take', text: '', put: 'earlier' }]);
    connection.answer('draft-result', { id: 1, status: 'taken', text: 'half a thought' });
    expect(await answer).toEqual({ status: 'taken', text: 'half a thought' });
    const next = channel.draft({ op: 'put', text: 'mine' });
    expect(drafts().at(-1)).toEqual({ id: 2, op: 'put', text: 'mine' });
    connection.answer('draft-result', { id: 2, status: 'put' });
    expect(await next).toEqual({ status: 'put' });
    // A take's token, and a claim by it, go as given.
    const claimed = channel.draft({ op: 'claim', text: '', token: 'ab12' });
    expect(drafts().at(-1)).toEqual({ id: 3, op: 'claim', text: '', token: 'ab12' });
    connection.answer('draft-result', { id: 3, status: 'taken', text: 'lost in a dead second' });
    expect(await claimed).toEqual({ status: 'taken', text: 'lost in a dead second' });
  });

  it('a Tower whose input-ready says nothing of drafts (an older one): not sent, unsupported; lines still go', async () => {
    connection.ready();
    expect(channel.snapshot().readiness).toBe('ready');
    expect(channel.movesDrafts).toBe(false);
    expect(await channel.draft({ op: 'put', text: 'mine' })).toEqual({ status: 'not-sent', reason: 'unsupported' });
    expect(drafts()).toEqual([]);
  });

  it('not connected: not sent, saying so; nothing sent', async () => {
    expect(await channel.draft({ op: 'take', text: '' })).toEqual({ status: 'not-sent', reason: 'checking' });
    expect(drafts()).toEqual([]);
  });

  it('one at a time: a second while one is in flight is not sent (busy)', async () => {
    readyForDrafts();
    void channel.draft({ op: 'take', text: '' });
    expect(await channel.draft({ op: 'put', text: 'mine' })).toEqual({ status: 'not-sent', reason: 'busy' });
    expect(drafts()).toHaveLength(1);
  });

  it('an answer for another id, or with a status not known, is not this draft\'s', async () => {
    readyForDrafts();
    let settled = false;
    const answer = channel.draft({ op: 'take', text: '' }).then(a => {
      settled = true;
      return a;
    });
    connection.answer('draft-result', { id: 9, status: 'taken' });
    connection.answer('draft-result', { id: 1, status: 'moved' });
    await Promise.resolve();
    expect(settled).toBe(false);
    connection.answer('draft-result', { id: 1, status: 'empty' });
    expect(await answer).toEqual({ status: 'empty' });
  });

  it('the connection lost before the answer: unknown; and the next connection must say drafts again', async () => {
    readyForDrafts();
    const answer = channel.draft({ op: 'put', text: 'mine' });
    connection.is('waiting');
    expect(await answer).toEqual({ status: 'unknown' });
    connection.is('open');
    connection.ready();
    expect(channel.movesDrafts).toBe(false);
  });

  it('no answer in time: unknown, and the connection is taken as gone', async () => {
    readyForDrafts();
    const answer = channel.draft({ op: 'take', text: '' });
    vi.advanceTimersByTime(LINE_ANSWER_WAIT_MS);
    expect(await answer).toEqual({ status: 'unknown' });
    expect(channel.snapshot().readiness).toBe('not-connected');
  });
});

describe('lines with images (Spec 2337 R2, R3.8, R5, R7)', () => {
  const image = (n: number): LineImage => ({
    path: `/state/paste-images/paste-${n}.png`,
    file: new Blob([String(n)], { type: 'image/png' }),
    name: `photo-${n}.png`,
    preview: `blob:page/${n}`,
    kind: 'image',
  });

  /** A connection whose Tower answers the hello with `input-ready` saying `payload`. */
  function answered(payload: Record<string, unknown>): void {
    connection.answer('input-ready', payload);
    connection.answer('pong');
  }

  beforeEach(() => {
    connection = new FakeConnection('open');
    channel = new LineChannel(connection.link);
  });

  it('a line with two images: one line frame naming both paths in order, and its answer wait is 20 s', () => {
    answered({ drafts: true, images: true });
    const sent = channel.send('what is in these?', [image(1), image(2)]);
    expect(sent).toMatchObject({ sent: true });
    const frames = connection.sent.filter(frame => frame.type === 'line');
    expect(frames).toEqual([{ type: 'line', payload: { id: 1, text: 'what is in these?', attachments: [image(1).path, image(2).path] } }]);
    expect(channel.snapshot().lines[0]!.images).toEqual([image(1), image(2)]);
    expect(LINE_ANSWER_WAIT_MS + 2 * IMAGE_ATTACH_WAIT_MS).toBe(20_000);
    vi.advanceTimersByTime(20_000 - 1);
    expect(progresses()).toEqual(['sending']);
    vi.advanceTimersByTime(1);
    expect(progresses()).toEqual(['unknown']);
  });

  it('a line with a document (Issue #2460): its path goes in the frame, and only its images add to the answer wait', () => {
    answered({ drafts: true, images: true });
    const paper: LineImage = { path: '/state/paste-images/paste-9-paper.pdf', file: new Blob(['%PDF-']), name: 'paper.pdf', preview: 'blob:page/9', kind: 'document' };
    channel.send('read this', [image(1), paper]);
    expect(connection.sent.find(frame => frame.type === 'line')).toEqual({ type: 'line', payload: { id: 1, text: 'read this', attachments: [image(1).path, paper.path] } });
    vi.advanceTimersByTime(LINE_ANSWER_WAIT_MS + IMAGE_ATTACH_WAIT_MS - 1);
    expect(progresses()).toEqual(['sending']);
    vi.advanceTimersByTime(1);
    expect(progresses()).toEqual(['unknown']);
  });

  it('a line without images is as before: no attachments in its frame, none on the line, the 10 s wait', () => {
    answered({ drafts: true, images: true });
    channel.send('plain');
    expect(connection.sent.find(frame => frame.type === 'line')).toEqual({ type: 'line', payload: { id: 1, text: 'plain' } });
    expect(channel.snapshot().lines[0]).not.toHaveProperty('images');
    vi.advanceTimersByTime(LINE_ANSWER_WAIT_MS);
    expect(progresses()).toEqual(['unknown']);
  });

  it('a line of images alone goes with the text \'\'; white space alone with no images is still empty', () => {
    answered({ images: true });
    expect(channel.send('  \n', [image(1)])).toMatchObject({ sent: true });
    expect(connection.lines()).toEqual([[1, '']]);
    expect(channel.send('   ')).toEqual({ sent: false, reason: 'empty' });
  });

  it('more images than a line carries: nothing sent', () => {
    answered({ images: true });
    const five = Array.from({ length: LINE_IMAGES_MAX + 1 }, (_, i) => image(i + 1));
    expect(channel.send('x', five)).toEqual({ sent: false, reason: 'too-many-images' });
    expect(connection.lines()).toEqual([]);
  });

  it('Issue #2460: the limit holds for the line as Tower writes it, its documents\' paths after the text; an image\'s path takes nothing of it', () => {
    const doc = { path: '/p/paste-images/paste-00000000-0000-4000-8000-000000000000-paper.pdf', file: new Blob(['%PDF-']), name: 'paper.pdf', preview: 'blob:d', kind: 'document' as const };
    const image = { path: '/p/paste-images/paste-00000000-0000-4000-8000-000000000001.png', file: new Blob(['x']), name: 'a.png', preview: 'blob:i', kind: 'image' as const };
    answered({ images: true });
    const room = LINE_MAX_BYTES - `\nAttached: ${doc.path}`.length;
    expect(channel.send('a'.repeat(room + 1), [doc])).toEqual({ sent: false, reason: 'too-long' });
    expect(channel.send('a'.repeat(LINE_MAX_BYTES), [image])).toMatchObject({ sent: true });
    expect(connection.lines()).toHaveLength(1);
  });

  it('the new statuses settle the line and bring it back with its images; lines behind it are not sent', () => {
    answered({ images: true });
    for (const [index, status] of (['image-missing', 'image-not-attached', 'cancelled'] as const).entries()) {
      const result = channel.send(`line ${index}`, [image(index)]);
      channel.send('behind');
      if (!result.sent) throw new Error('not sent');
      const id = connection.lines().length;
      connection.answer('line-result', { id, status });
      const lines = channel.snapshot().lines;
      expect(lines.find(line => line.key === result.key)).toMatchObject({ progress: status, images: [image(index)] });
      expect(lines.at(-1)!.progress).toBe('not-sent');
    }
  });

  it('image-missing names the images that are gone; an answer naming none it knows marks every one', () => {
    answered({ images: true });
    channel.send('a', [image(1), image(2), image(3)]);
    connection.answer('line-result', { id: 1, status: 'image-missing', missing: [2, 0, 7, -1, 'x', 0] });
    expect(channel.snapshot().lines[0]!.missing).toEqual([0, 2]);
    channel.send('b', [image(4), image(5)]);
    connection.answer('line-result', { id: 2, status: 'image-missing' });
    expect(channel.snapshot().lines[1]!.missing).toEqual([0, 1]);
  });

  it('a Stop handed back brings the line\'s images with it (R5.6)', async () => {
    answered({ images: true });
    channel.send('stop me', [image(1)]);
    connection.answer('line-result', { id: 1, status: 'written' });
    const key = channel.snapshot().lines[0]!.key;
    const onHandBack = vi.fn();
    const stop = channel.press('escape', onHandBack);
    connection.answer('key-result', { id: 1, status: 'written' });
    await stop;
    connection.answer('key-result', { id: 1, status: 'written', composerBusy: true, handedBack: true });
    expect(onHandBack).toHaveBeenCalledWith({ line: { key, text: 'stop me', images: [image(1)] } });
  });

  it('a Stop that cancelled the sending line: the line settles first, the key says cancelled, and no hand-back is listened for (R4.8)', async () => {
    answered({ images: true });
    channel.send('not that one', [image(1)]);
    const onHandBack = vi.fn();
    const stop = channel.press('escape', onHandBack);
    connection.answer('line-result', { id: 1, status: 'cancelled' });
    expect(progresses()).toEqual(['cancelled']);
    connection.answer('key-result', { id: 1, status: 'written', cancelled: true });
    await expect(stop).resolves.toEqual({ status: 'written', cancelled: true });
    connection.answer('key-result', { id: 1, status: 'written', composerBusy: true, handedBack: false });
    expect(onHandBack).not.toHaveBeenCalled();
  });

  it('a key answer whose cancelled is not true is an ordinary one', async () => {
    answered({ images: true });
    const stop = channel.press('escape');
    connection.answer('key-result', { id: 1, status: 'written', cancelled: 'yes' });
    await expect(stop).resolves.toEqual({ status: 'written' });
  });

  describe('whether images may go (R3.8, R7)', () => {
    it('before any answer, none known; then each connection\'s input-ready decides', () => {
      expect(channel.snapshot().images).toBeNull();
      answered({ drafts: true, images: true });
      expect(channel.snapshot().images).toBe('taken');
    });

    it('true, then an older Tower\'s answer without it: not taken at once, and a line with images is not sent', () => {
      answered({ drafts: true, images: true });
      connection.is('waiting');
      connection.is('open');
      // A new connection that has not answered: the last answer stands, so the button does not flicker.
      expect(channel.snapshot().images).toBe('taken');
      answered({});
      expect(channel.snapshot().images).toBe('old-tower');
      expect(channel.send('look', [image(1)])).toEqual({ sent: false, reason: 'no-images' });
      expect(connection.lines()).toEqual([]);
      // A line without images still goes.
      expect(channel.send('plain')).toMatchObject({ sent: true });
    });

    it('a Tower that moves drafts but says nothing of images: an agent that cannot take them', () => {
      answered({ drafts: true });
      expect(channel.snapshot().images).toBe('not-this-agent');
    });

    it('a Tower too old for lines (a pong alone): an old Tower', () => {
      connection.answer('pong');
      expect(channel.snapshot().images).toBe('old-tower');
    });

    it('not connected: the reason is the connection, whatever the images', () => {
      answered({ images: true });
      connection.is('down');
      expect(channel.send('look', [image(1)])).toEqual({ sent: false, reason: 'not-connected' });
    });
  });
});
