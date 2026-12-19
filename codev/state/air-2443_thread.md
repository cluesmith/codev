# air-2443 thread

Issue #2443: the decision card in the look the owner pressed (stacked choices, the owner's colours and type, no
serif) on both Attention tabs, two behaviour changes (a chosen word pressed again is taken back; the inert
main button puts the focus in the box), and the own-words heading `ANSWERED <id> in the owner's own words:`.

## Start (2026-12-18)

- Before any CSS, pressed every control of the look the owner pressed, at 390 (touch) and 1440. One
  disagreement with the issue's text: the button there reads `Send “word”` (curly quotes), the issue `Send "<word>"`.
  Asked main; main ruled curly, on every host.
- Told main the work is far past AIR's ~300 lines (card, both pages' CSS, the VS Code map, ~160 radio
  references in tests, docs in both trees, new browser walks). Main: stay on AIR.
- Gap fills, confirmed by main: task and operational take the person's-turn colour like a decision,
  unknown kind quiet; under the heading `workspace · id · stamp` (the card's id and stamp stay).
- Main's rule for the radio change: keyboard and screen-reader use of the choices is tested, not assumed.

## Build

- Words: `<button aria-pressed>` in a `fieldset`/`legend` group, each its own Tab stop, named by word (+
  Recommended), described by its meaning, `value` = the word. Read-only while a ruling or question is out:
  `aria-disabled`, still focusable. The `aria-readonly` on the old radiogroup goes with it.
- Palette: defined once in `apps/web/src/attention.css` on `.codev-attention` (the workspace page's tab
  wrapper and the Tower page's Attention portal root); it maps the shared `--codev-wv-*` tokens and the
  Tower page's `--machine-*` tokens onto `--attention-*`, so nothing inside reads another colour. Seven new
  shared tokens (turn, on-turn, focus, edge, choice, chosen, box), mapped in VS Code to its own theme
  (turn = the accent, as its filled button already is; focus = `focusBorder`).
- One colour the issue's table does not have: an error colour (`#ffb4a8` on `#33262a`, 8.5:1), since a
  refusal must still read as one. Named at the gate.
- Heading: `notice.ts`; docs in `decision-protocol.md` and `commands/agent-farm.md` (both trees) and
  `arch.md`; tests.

## What the floors and the suites found (2026-12-18)

- The floors test (computed styles over the whole Attention surface, both pages, both widths) found what
  the card's own rules did not reach: the request box's `Send` and a no-word card's `Ask` dimmed by
  opacity to 2.75:1 and 3.55:1; History's fold 30px tall and its box's edge 1.69:1, placeholder 3.77:1;
  on the Tower page's rows the open icons 32x28 with a 1.69:1 edge, the chevron 22x22, the row's link
  22 tall and the workspace selector 30 tall. Fixed: an inert or disabled send or Ask button is quiet
  text (an outline for send) rather than dimmed, everywhere it is drawn; folds and History's box 44px;
  the Tower page's rows get 44px controls on its Attention tab only (scoped to `.codev-machine.codev-attention`),
  its other tabs unchanged. A focus ring in the turn colour on the whole surface, not only in cards.
- The pictures caught what the tests did not: moving the inert look into the shared rule let the card's
  own rule outrank it, so the empty card's button was filled. Restored, and now asserted from computed
  styles (outline in quiet text when empty, filled once a word is chosen, Ask quiet/link).
- At 390 on the Tower page the row's link ran under the 44px icons; it wraps now, and a test says its
  right edge is left of the icons.
- `bugfix-2253-keyboard` (Issue #2365, 390x600 with 300 covered): once typed, Ask wrapped under the
  bolder, larger send button on the Tower page's narrower card and went under the keyboard. Measured
  widths: 16px/650 `Send my own answer` + `Ask its architect` need ~353px; the row has ~326. CI's
  ubuntu sans is wider still, so a smaller font is no fix. Now: with something to send, the row does not
  wrap and the send button's label wraps inside it; empty, Ask may still go under the long label, as
  #2439's test allows.
- `decisions-tab` #2431 wheel test at 1440: a 400px wheel from `hold` landed on no word now that the
  words sit in two columns; its precondition (the wheel reached a word) uses a 30px wheel.
- The #2431 wheel test, again: the list scrolls before the browser hands over the wheel event, so 30px
  still left the pointer 2px under the 56px word (logged the real target to see it, rather than guess
  a third time). 10px, less than half a word, keeps it on `hold`; 6/6 with `--repeat-each 3`.
- `spec-2294` (Issue #2401, phone 390x844): the stuck card grew to 349px in the surface's 15px type,
  so its session, opened under it at half the list, ended below the screen, and the dialog's last row
  was out of sight. The stuck card's explanation is now the small size (14px) at line-height 1.4,
  close to the old 13px/1.5 line; the session pane itself keeps the 13px/1.4 it inherited before.
- The History box's background stays `--codev-wv-bg`: the views folder's page base needs a view to
  read it for its default, and the box was the last one (the build says so).
- Porch's tests check caught two of mine in `workspace-views-folder.test.ts`: `docs/workspace-views.md`
  must name every token a host may override (the seven new ones added), and an exported component's
  root must read `className="decisions-card"` exactly, the class the views' page base is scoped to. The
  item card is now told from the stuck card by `[data-kind]`, not a second class; the 22 browser tests
  of #2431 and #2443 pass again on that build, and all 30 pictures come out the same size.

## Runs on the final build

- Unit: workspace-views 713/713; apps/web 2692 (1 skipped); VS Code 2240 (1 skipped); codev, porch's check.
- Browser, throwaway Towers: decisions config's listed project 79/79 (decisions, keyboard, requests,
  track, history); `spec-2045` 36 (5 skipped); `spec-2294` 16/16.

## PR #2446, review round 1

- codex REQUEST_CHANGES: read-only words dimmed to 0.6 opacity fell under the floors while a ruling or
  question was out; my floors test measured cards only at rest and left an ancestor's opacity out of
  the edge check. Every opacity dimming on the surface is gone (words, box, superseded answer, discard,
  the Tower row's disabled icon). The floors test now also measures a question out, a ruling out, its
  answer lost, and an answer superseded.
- claude APPROVE, minor: a vacuous assertion fixed, a stale test name, `Sending…` kept filled (busy, not
  empty), `kindName` for Decision. Two points left for the architect: the done line's straight quotes
  next to the curly button, and the hint staying once a word is chosen (the issue's text).
- Responses in `codev/projects/2443-decision-card-the-look-the-own/2443-pr-iter1-rebuttals.md`.

## The architect's look at the trial Tower (2026-12-18)

The architect served the build, pressed the card at 390 with touch and at 1440 with the keyboard, and
found it matching. Three changes before the gate:
- The done line takes the curly quotes: `Sent “accept”.`
- Once a word is chosen, the hint reads only `Press a word again to take it back.` I applied it to the
  one-word hint too: "the only word is not chosen for you either" is just as untrue once it is chosen.
- On the Tower page an open item's row said its question, workspace and id again, just above the
  card's head. Now the open row keeps only its fold control and its two buttons; folded rows and request
  rows (whose card has no such head) are unchanged. Nothing broke. The tests that found a row by its
  link now find it by the fold control's name (`Show`/`Hide <workspace> › <id>`), which it keeps either
  way.
- The PR's "no longer the same way" line now also names `Send my own answer` wrapping to two lines
  at phone width so that Ask stays beside it.

## A change of direction (2026-12-18, the architect)

From the owner's words about a page that took the new look (inconsistent type, little explaining lines
cluttering it), the architect asked: keep the layout and every behaviour, but the look does not move.
I judged it a reshaping of what was built, not a rebuild, so I went ahead without a message.
- Colours and type: each page keeps its own, as on main. The seven new tokens default to the dashboard's
  own values; the workspace page maps them to its accent, border and background, the Tower page to its
  accent, field edge and control ground (not the attention ground, which lowered text contrast). The
  issue's palette stays in `attention.css` under `.codev-attention[data-attention-palette="warm"]`, set
  by no host (a unit test checks both). By default that file adds only the focus ring, in the accent.
- Sizes: the card uses the page's lg/md/sm (14/13/12 on both pages) and nothing else; main's phone 16px
  box and 14px buttons stay.
- No explaining lines: the hint under the words is gone in every form (so the earlier ruling on its
  wording is void), and so is the label over the box; the placeholder is its accessible name. Without
  them the box touched the last word, so the words now have 12px under them.
- The empty ask box had `min-height: 0` and took its height from its type: in the page's 13px it was
  40px, under the 44px the architect kept. It is 44px at least now. The old palette's bigger type had
  hidden this.
- Measuring: `attention-look.ts` reports, per kind of text and edge on the cards, the lowest contrast as
  drawn. I ran the same fixture and steps on a scratch build of main (`git archive` of origin/main, its
  own throwaway Tower, its own state folders) to get main's pairs, and the new test holds every kind at
  or above them on both pages, at rest and with a word chosen. Nothing fell short, so no floor needed a
  new colour. One kind is new: on the workspace page, the information card's kind label is in the link
  colour (6.03:1), which main's card never drew.
- The browser block now: the owner's flows and the keyboard test in the page's own colours (read from
  its tokens), the issue's floors under the opt-in palette, and a new test on each page's own colours
  (no hint or label, pairs at or above main, three sizes, no serif, controls 44px, pictures). The
  pictures in the project folder are main today beside this PR, phone first.
- dashboard-e2e on that head failed one test, 4 of 4 tries: Issue 2401's "still while the list changes"
  at 1440 (spec-2294-stuck). The open card moved 0.91px when the card above it left; the test allows
  0.5. The list sat at its scroll end before and after (255 of 255, then 31 of 31). Scroll and end are
  whole pixels, but what left was 223.09px, so the list could only scroll 223 or 224 and the card had
  to move −0.09 or +0.91px. Which one depends on the font's line heights: Linux CI's fell the other way
  with this PR's type, main's and the last head's did not, and macOS passes either way. It is the
  test's arithmetic, not the list: I hold the card's place there (and where the card comes back) to
  the pixel, under 1px, with a comment saying why. Named in the PR.

## The architect's press-through at the gate head (2026-12-18)

The architect pressed through the gate-head build at 390 on their own scratch Tower: every control on
the card works, the colours are right, and the 2401 test held to under a pixel is accepted. One change,
from picture 08 with the owner's eyes: the Tower Attention list's rows had grown (44px icons, the link
wrapping; seven rows from about 960px to about 1200px), which the owner did not ask for and does not
want. So a row of the list (folded, and the strip above an open card) keeps main's layout and its
32×28 icons at every width; the 44px floor stays on the card's controls and the request row (its
workspace menu, box and Send). The floors test now checks 44px only inside a card and the request row,
and a new check holds each row to main's: its link on one line, its icons 32×28, folded and open.
Folded row heights at 390, main and now: 76.58, 76.58, 96.17, 96.17, 76.58, 76.58, 76.58 (575.24 in
all), the same; at 1440, 42 each on both. The folded section is 36px taller than main's at 390 (958 vs
922), all of it the request row's 44px controls. Also, as asked if it was one line: the request row's
Send takes the page's font (it drew in the browser's Arial on main), scoped to that row.

## Issue #2459, added to this PR by the architect (2026-12-18)

From the owner: an open request said its words twice on the Tower page, in its row and then as its
card's heading, and on a phone the repeat pushed the thread below the fold. Same rule as the open
decision row: while a request's row is open it drops the words, keeping its fold control (which still
names the request), its workspace link, its age and its two icons; the card's heading says them. A
folded row is unchanged. It is all in files this PR was already in: the row is `RequestRowView` in
`apps/web/src/machine/DecisionsPanel.tsx`; the card (`RequestCard`, shared) keeps its heading, since
the workspace page shows requests as cards with no row. Tests that found a request row by its words
(`requestRow` in the requests suite, the keyboard test, the panel's unit helpers) find it by its fold
control. A browser test at 390 opens a request with long words, two earlier exchanges and a third
answer: the words on screen once, `4 earlier questions and answers` folded, and the newest answer in
sight with the row at the top of the view. Picture 18, main beside this PR: 666px on main, 581 here.

### The architect's press-through at 31b511f84: a fresh request still said its words twice

Sent fresh, before any answer, a request showed its words in the card's bold heading and again
right under it as "You asked". The rule now, in the shared `RequestCard` so both pages have it: the
heading is drawn only while the thread's first question is folded away; with that question in sight
the card starts at its id line and "You asked". The heading stays in the page, read by a screen reader
only, because it names the card (the article's accessible name, which tests and assistive tech use).
To know whether the first question is in sight the card now keeps the thread's fold state (`Thread`
takes an optional `fold` pair; the decision card still lets the thread keep its own), and
`showsFirstQuestion(entries, open)` in `Thread.tsx` answers it. The thread takes the heading's 8px
below the id line when the heading is not drawn.

Browser tests at 390: the long request (heading drawn, the first question folded; opening the fold
draws the question and hides the heading, folding it again brings the heading back: once in every
state) and a fresh one with no answer, on both pages (the card starts at "You asked"). "Once" is
counted over what is drawn larger than a point, since a screen-reader-only heading is 1px and
Playwright calls that visible. Pictures, main beside this PR: 18 long on the Tower page (666 / 581px),
19 fresh on the Tower page (672 / 441px: main says the words three times there), 20 fresh on the
workspace page (435 / 361px).

## Integration follow-up on Linux (2026-12-19)

Resumed at remote PR head 4444ee3; Porch is still at the human PR gate. Scoped
the card's button floors away from inline Show it and host-provided controls;
wired the workspace name independently of the requests block (preserving
the old fallback); raised jest-dom to the already pinned 6.9.1; and made
empty versus sending selectors mutually exclusive. Added 390px coverage
for the held-draft link and a keyboard check that the unfolded pane's
xterm typing target does not pick up an extra Attention outline.

Shared-view suite: 714 passed before the additional workspace-name test;
the updated DecisionsView file passed all 48. Awaiting #2474 on main
before integrating and dispatching Dashboard E2E on the new PR head.
No approval was recorded and no PR merge attempted.

Merged main at 8af7d0dd5 (includes #2474). Integrated build passed, as did
the 390px held-draft browser check. The first pushed head's Unit Tests
failure was not flaky: attentionPalette.test.ts asserted the exact
unqualified selector; updated the assertion to require the xterm
exception. Also fixed a duplicate binding in the Playwright scenario's
keyboard-open path.

The desktop stuck-session browser scenario passed after keyboard activation
of Open: xterm's helper textarea takes focus and matches `:focus-visible`.
Chromium reports its native `auto` outline, with no 2px Attention offset.
The regression checks for the absence of the extra Attention ring, rather
than suppressing native focus treatment. The held-draft phone check also
passed after the main integration.

## Human PR approval

Architect relayed RULED main-428 at 12:05 UTC. The merge remains conditional on
Porch naming the head, CLEAR on that exact head, and a passing Dashboard E2E
run for its code.

Integrated main at ca7417efd after #2467 and #2463. Resolved RequestCard and
Thread conflicts by preserving the accessible single-drawn-title behavior for
requests and main’s separate follow-up title, metadata, and thread.

Dashboard E2E on b289741 caught the scoped button rule overriding the
choice minimum (44px versus required >=48px at 390 and 1440). Choices
now use their own 56px rule exclusively; no test was weakened.
