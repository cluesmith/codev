/**
 * The live card (Spec 2136, R6): the reply Claude Code is writing, from Tower's screen mirror, at the
 * end of the conversation until the formatted reply replaces it (R6.8).
 *
 * - **Text** (`mode: 'text'`): the reply from its first word, in plain text, in the page's normal type,
 *   marked "Live from the terminal, formatting follows" with its word count (R6.5). Each line is a
 *   block of its own, so the swap can find the paragraph a reader was at in the formatted reply. Lines
 *   the reply draws with box characters (a table, a boxed code block) keep their columns: monospace,
 *   scrolling sideways in their own box. `more`: the closing line, and the fallback's facts with it (R6.4).
 * - **Fallback** (`mode: 'fallback'`): "Claude Code is writing" (or "Thinking"), the time since the turn
 *   began ticking every second from the last event's `elapsedMs`, the token count when Tower sent one,
 *   and Open terminal (R6.6). It must stand alone: it is what a Claude Code update can reduce the view to.
 * - **Frozen** (`live-end not-recorded`): kept as it stands, marked "From the terminal: Claude Code did
 *   not record this reply" (R6.9). Only a card holding text freezes: one showing only the fallback held
 *   no reply, and the feed drops it (`streams.ts`).
 *
 * Its updates are not announced (R14.1): the card is `aria-live="off"` inside the polite log.
 */

import type { ConversationLiveEvent } from '@cluesmith/codev-types';
import { OpenTerminalButton } from './OpenTerminal.js';
import type { LiveCardState } from './streams.js';
import { elapsedShort } from './time.js';
import { useNow } from './useNow.js';

export const LIVE_MARK = 'Live from the terminal, formatting follows';
export const MORE_LINE = 'More is being written; the whole reply appears here when it is complete';
export const NOT_RECORDED = 'From the terminal: Claude Code did not record this reply';

/**
 * A box-drawing character, from Unicode's Box Drawing block (U+2500 to U+257F): a row the reply draws
 * as a table or a box keeps its columns.
 */
const BOX = /[\u2500-\u257F]/u;

/** The card's text as blocks: a paragraph per line, a run of box-drawn lines as one, and the breaks. */
export type LiveBlock = { type: 'line'; text: string } | { type: 'box'; lines: string[] } | { type: 'gap' };

export function liveBlocks(text: string): LiveBlock[] {
  const blocks: LiveBlock[] = [];
  for (const line of text.split('\n')) {
    const last = blocks.at(-1);
    if (line.trim() === '') {
      if (last !== undefined && last.type !== 'gap') blocks.push({ type: 'gap' });
    } else if (BOX.test(line)) {
      if (last?.type === 'box') last.lines.push(line);
      else blocks.push({ type: 'box', lines: [line] });
    } else {
      blocks.push({ type: 'line', text: line });
    }
  }
  if (blocks.at(-1)?.type === 'gap') blocks.pop();
  return blocks;
}

export function wordCount(text: string): number {
  return text.split(/\s+/u).filter(word => /[\p{L}\p{N}]/u.test(word)).length;
}

/**
 * The fallback's elapsed time now: Tower's at its last event, plus the page's time since, up to the
 * moment its turn was over (issue #2340).
 */
export function liveElapsedMs(card: Pick<LiveCardState, 'event' | 'receivedAt' | 'stoppedAt'>, now: number): number {
  return card.event.elapsedMs + Math.max(0, Math.min(now, card.stoppedAt ?? now) - card.receivedAt);
}

/** "2,410 tokens": the count Claude Code's status line showed. */
export function tokensText(tokens: number): string {
  return `${tokens.toLocaleString()} token${tokens === 1 ? '' : 's'}`;
}

function activityWords(event: ConversationLiveEvent): string {
  return event.activity === 'thinking' ? 'Thinking' : 'Claude Code is writing';
}

/** The fallback's facts: what Claude Code is doing, for how long, and its tokens, ticking every second while its turn goes on. */
function Facts({ card }: { card: LiveCardState }) {
  const now = useNow(card.stoppedAt === null);
  const tokens = card.event.tokens;
  const words = [activityWords(card.event), elapsedShort(liveElapsedMs(card, now)), ...(tokens === undefined ? [] : [tokensText(tokens)])];
  return (
    <div className="cv-live-facts">
      <span className="cv-live-status">{words.join(' · ')}</span>
      <OpenTerminalButton />
    </div>
  );
}

function LiveText({ text }: { text: string }) {
  return (
    <div className="cv-live-text">
      {liveBlocks(text).map((block, index) => {
        switch (block.type) {
          case 'gap':
            return <div key={index} className="cv-live-gap" />;
          case 'box':
            return <pre key={index} className="cv-pre cv-live-block cv-live-box" tabIndex={0}>{block.lines.join('\n')}</pre>;
          case 'line':
            return <p key={index} className="cv-live-block cv-live-line">{block.text}</p>;
        }
      })}
    </div>
  );
}

/**
 * `newest`: the newest card still open. Only it shows the facts (issue #2340): an older card's reply is
 * no longer being written, and the page shows one clock for one turn. An older card keeps Open terminal.
 */
export function LiveCardView({ card, newest = true }: { card: LiveCardState; newest?: boolean }) {
  const { event, frozen } = card;
  const facts = newest ? <Facts card={card} /> : <div className="cv-live-facts"><OpenTerminalButton /></div>;
  const text = event.mode === 'text' ? event.text ?? '' : '';
  const label = frozen ? 'Claude, from the terminal, not recorded' : 'Claude, writing, live from the terminal';
  return (
    <article
      className={`cv-item cv-look-agent cv-live${frozen ? ' cv-live-frozen' : ''}`}
      aria-label={label}
      aria-live="off"
      data-kind="live"
      data-item-id={`live:${card.id}`}
      data-live-mode={event.mode}
    >
      {text !== '' && (
        <>
          <p className="cv-live-mark">{frozen ? NOT_RECORDED : `${LIVE_MARK} · ${wordCount(text)} words`}</p>
          <LiveText text={text} />
          {event.more === true && !frozen && (
            <>
              <p className="cv-note cv-live-more">{MORE_LINE}</p>
              {facts}
            </>
          )}
        </>
      )}
      {text === '' && !frozen && facts}
      {frozen && <div className="cv-live-facts"><OpenTerminalButton /></div>}
    </article>
  );
}
