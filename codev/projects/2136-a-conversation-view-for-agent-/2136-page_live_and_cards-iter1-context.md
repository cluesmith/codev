### Scope of this review (written by the builder)

This review covers **commit 06c993ebc** (`git show 06c993ebc`), plan phase 8, `page_live_and_cards`.
It touches the page, Tower and the shared types. Two Tower changes go beyond the plan's page-side scope
for this phase. They are marked **Tower** below; please give them particular attention.

**Page (`apps/web/src/conversation/`):**
- `streams.ts`: the feed holds live cards by id, in the order they began (`live`).
  - `live-end recorded` removes a card and counts a swap.
  - `live-end not-recorded` freezes it after the newest entry held.
  - After a reconnect, an open card Tower does not send again before the first `state` is dropped.
  - A new session clears the cards.
- `model/cards.ts`: open cards go at the end; a frozen card stays after its entry.
- `LiveCard.tsx` covers the text mode, the fallback (ticking every second from the last event, tokens only
  when sent), the closing line, and a reply never recorded.
- `StateLine.tsx`: the turn's teamwork word and elapsed time while working; plain words otherwise and in the
  accessible name.
- `anchoring.ts` and `ScrollKeeper.tsx`, the swap (R6.8): a reader at the bottom stays there; above the card,
  the first row keeps its place; inside the card, the paragraph at the top keeps its place (found by its
  first letters and digits), else the reply's top takes the card's top.
- `cards/`: the start-up card, the waiting card, and the misfit banner (rendered by
  `components/AgentPane.tsx` over the terminal, with Try again and Dismiss).
- `ConversationView.tsx`: "Reply complete" goes in a polite status region; live cards are `aria-live="off"`.
- The architect's screenshot rulings:
  - B(1): `items/Frame.tsx` and `model/defaults.ts` keep a message's sender and a sent message's verdict
    outside the truncating part;
  - B(2): a message line uses the replies' font;
  - B(4): the open reply's control is a 24 px target with a full-strength glyph (44 px under `pointer: coarse`).

**Tower and types:**
- `agent-state/store.ts`: `turnStartedAt`, the turn's start, is kept through a needs-input episode and
  cleared at idle.
  - `conversation/stream.ts` sends it as `state.turnStart`, an additive field in `packages/types`.
  - It keeps the teamwork word fixed for a turn across pages and reconnects (R7.1, SC1.25).
- **Tower: `conversation/stream.ts`, how frames are written.**
  - Found by the Firefox/WebKit run: WebKit holds the newest bytes of a fetched stream until more arrive.
    A `live-end` written right behind its 7 KB entry reached the page only with the next ping, 15 s later.
    A `state` written 3 ms after a `live` event never arrived in 4 of 10 runs.
  - This was measured at the page's own `reader.read()`: the bytes never reached script.
  - Fix, part 1: every frame of one tick goes out as one write (the response is corked until the next tick).
  - Fix, part 2: an SSE comment `:` follows a burst within `CONVERSATION_NUDGE_MS` (50 ms).
  - `end()` uncorks fully first: corked, Node 26 sends the response's last chunk before the held data.
  - Tests: "frames in one tick" (two tests). Each was seen failing without its part. Without the uncork,
    six existing tests that end a stream fail.
- `playwright/fixture/stub-tower.ts` writes the same way.

**Tests:**
- jsdom: `streams.test.ts` (live cards), `anchoring.test.ts` (the swap), `cards.test.ts`,
  `StateLine.test.tsx`, `LiveCard.test.tsx` and `AgentPane.test.tsx` (the banner).
- Browser: `playwright/conversation/live.scenarios.ts` and `cards.scenarios.ts`, run by
  `conversation-live.spec.ts`. They cover:
  - SC1.12, SC1.13 (three readers, desktop and phone) and SC1.15;
  - SC1.17 (pane);
  - SC1.18 (axe serious or critical, every control by keyboard, what is announced);
  - SC1.19 and SC1.25;
  - B(1), B(2) and B(4).
- `playwright.config.ts`: Firefox and WebKit projects when `CONVERSATION_ALL_BROWSERS=1`.
  - Playwright cannot emulate a mobile browser in Firefox, so `isMobile` is passed only elsewhere.
  - In WebKit on macOS the keyboard check presses Option-Tab, as Safari users must.

**Also in the commit:** `scripts/tmp-residue-allowlist.json` gains `session-screen-generations.test.ts`
(from phase `live_card`), which CI's `/tmp` residue check would otherwise have failed.

**Results:**
- apps/web vitest: 1450 passed.
- Playwright Chromium: 73 passed in 62 s.
- Firefox and WebKit: 72 passed; WebKit repeated three times, 69 of 69.
- packages/codev: 13507 passed.
