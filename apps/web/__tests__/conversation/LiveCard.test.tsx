/**
 * Spec 2136, plan phase 8: the live card (R6): its text as blocks, the fallback's clock ticking every
 * second from the last event, tokens only when sent, the closing line, and a reply never recorded.
 */

import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationLiveEvent } from '@cluesmith/codev-types';
import { LIVE_MARK, LiveCardView, MORE_LINE, NOT_RECORDED, liveBlocks, liveElapsedMs, tokensText, wordCount } from '../../src/conversation/LiveCard.js';
import { OpenTerminalContext } from '../../src/conversation/OpenTerminal.js';
import type { LiveCardState } from '../../src/conversation/streams.js';

const NOW = Date.parse('2026-12-09T12:00:00Z');

function cardOf(event: Partial<ConversationLiveEvent>, extra: Partial<LiveCardState> = {}): LiveCardState {
  const whole: ConversationLiveEvent = { type: 'live', id: 'c1', mode: 'fallback', activity: 'writing', elapsedMs: 3_000, ...event };
  return { id: whole.id, event: whole, receivedAt: NOW, frozen: false, after: null, stoppedAt: null, ...extra };
}

const openTerminal = vi.fn();

function draw(card: LiveCardState) {
  return render(
    <OpenTerminalContext.Provider value={openTerminal}>
      <LiveCardView card={card} />
    </OpenTerminalContext.Provider>,
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  openTerminal.mockClear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('the card\'s text', () => {
  it('is a block per line, a run of box-drawn lines as one, and breaks between paragraphs', () => {
    expect(liveBlocks('First line\nSecond line\n\n\nThird\n┌──┐\n│ a│\n└──┘\n')).toEqual([
      { type: 'line', text: 'First line' },
      { type: 'line', text: 'Second line' },
      { type: 'gap' },
      { type: 'line', text: 'Third' },
      { type: 'box', lines: ['┌──┐', '│ a│', '└──┘'] },
    ]);
    expect(liveBlocks('')).toEqual([]);
    // A dash alone is not a word; a number is.
    expect(wordCount('The reply — so far, 3 words?')).toBe(6);
  });

  it('is marked live with its word count, and closes with the closing line and the fallback\'s facts when more is being written', () => {
    const { container, rerender } = draw(cardOf({ mode: 'text', text: 'Hello there.\n\nSecond paragraph.' }));
    expect(screen.getByText(`${LIVE_MARK} · 4 words`)).toBeInTheDocument();
    expect([...container.querySelectorAll('.cv-live-line')].map(line => line.textContent)).toEqual(['Hello there.', 'Second paragraph.']);
    expect(screen.queryByText(MORE_LINE)).toBeNull();
    expect(container.querySelector('article')).toHaveAttribute('aria-live', 'off');
    rerender(
      <OpenTerminalContext.Provider value={openTerminal}>
        <LiveCardView card={cardOf({ mode: 'text', text: 'Hello there.', more: true })} />
      </OpenTerminalContext.Provider>,
    );
    expect(screen.getByText(MORE_LINE)).toBeInTheDocument();
    expect(screen.getByText(/^Claude Code is writing · 3 s$/)).toBeInTheDocument();
  });
});

describe('the fallback (R6.6, SC1.12)', () => {
  it('ticks every second from the last event\'s elapsed time, with tokens only when sent, and Open terminal', () => {
    draw(cardOf({ tokens: 2410 }));
    expect(screen.getByText('Claude Code is writing · 3 s · 2,410 tokens')).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(screen.getByText('Claude Code is writing · 4 s · 2,410 tokens')).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(screen.getByText('Claude Code is writing · 1 min 4 s · 2,410 tokens')).toBeInTheDocument();
    act(() => {
      screen.getByRole('button', { name: 'Open terminal' }).click();
    });
    expect(openTerminal).toHaveBeenCalledTimes(1);
  });

  it('says Thinking when Claude Code\'s status line does, and no tokens when none were sent', () => {
    draw(cardOf({ activity: 'thinking' }));
    expect(screen.getByText('Thinking · 3 s')).toBeInTheDocument();
    expect(screen.queryByText(/tokens/)).toBeNull();
  });

  it('stops counting once its turn is over (issue #2340: the state wins)', () => {
    vi.setSystemTime(NOW + 5_000);
    draw(cardOf({}, { stoppedAt: NOW + 2_000 }));
    expect(screen.getByText('Claude Code is writing · 5 s')).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(screen.getByText('Claude Code is writing · 5 s')).toBeInTheDocument();
  });

  it('an older card closes with no facts: only the newest card counts (issue #2340)', () => {
    render(
      <OpenTerminalContext.Provider value={openTerminal}>
        <LiveCardView card={cardOf({ mode: 'text', text: 'An earlier reply.', more: true })} newest={false} />
      </OpenTerminalContext.Provider>,
    );
    expect(screen.getByText(MORE_LINE)).toBeInTheDocument();
    expect(screen.queryByText(/Claude Code is writing/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Open terminal' })).toBeInTheDocument();
  });

  it('counts from the event\'s arrival, never backwards', () => {
    const card = cardOf({ elapsedMs: 5_000 });
    expect(liveElapsedMs(card, NOW + 2_500)).toBe(7_500);
    expect(liveElapsedMs(card, NOW - 1_000)).toBe(5_000);
    expect(tokensText(1)).toBe('1 token');
  });
});

describe('a reply never recorded (R6.9)', () => {
  it('keeps its text, marked, frozen: no clock, no closing line, Open terminal', () => {
    draw(cardOf({ mode: 'text', text: 'What the terminal showed.', more: true }, { frozen: true }));
    expect(screen.getByText(NOT_RECORDED)).toBeInTheDocument();
    expect(screen.getByText('What the terminal showed.')).toBeInTheDocument();
    expect(screen.queryByText(MORE_LINE)).toBeNull();
    expect(screen.queryByText(/Claude Code is writing/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Open terminal' })).toBeInTheDocument();
  });
});
