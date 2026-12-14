# air-2268 thread

Issue 2268: an Attention item's thread shows the last question and the newest answer, the earlier
exchanges folded behind one line; a question with its architect shows a collaboration word and dots.

## 2026-12-13 — implement

- The worktree had no `node_modules`: `pnpm install --frozen-lockfile --offline`, then `npm run build`.
- Merged origin/main before editing (the architect's word after PR 2262 merged); clean.
- Three points raised with the architect before building, all decided by them:
  1. A shortened form exists: the machine page's Attention list, whose closed row says "asked, waiting
     for web". The Cockpit shows only a count. The architect: give that row the same word and dots,
     exported from Thread.tsx (`PendingWord`, `pendingWord`, `isPendingQuestion`).
  2. Superseded answers fold even in a single exchange.
  3. The fold rule changed from "the last exchange only" to: an exchange folds only when it is
     answered and holds neither the last question nor the newest answer. An earlier question still
     waiting (or dismissed, or held) never folds. Order stays the thread's.
- The newest answer is the latest by its instant, the later in the thread on a tie or without one, so
  an answer given again to an earlier question counts as newest.
- Open or folded is React state in the Thread: it lasts while the card is drawn, so a poll does not
  refold it. On the machine page a row closed and opened again draws its card anew, folded.
- The pending word is FNV-1a of `<item id>#<number>` into the seven words: stable across polls, the
  same on the card and on the closed row.
- The dots are one "…" uncovered a third at a time by `clip-path` steps, so the line keeps its width;
  `prefers-reduced-motion: reduce` stops it. A screen reader hears the old words through a
  visually hidden span; the drawn word is `aria-hidden`.
- The browser suite's superseded test (decisions-tab) now opens the fold line before checking the
  replaced answer.

## 2026-12-13 — PR 2273, CMAP, browser check

- PR 2273 opened. CMAP: codex REQUEST_CHANGES (no code findings: screenshots and the CI link were
  missing); claude REQUEST_CHANGES with one real bug: `decisions-tab.test.ts`'s superseded test
  expected 4 entries once both questions were answered, where the first exchange now folds (2).
  Fixed; that test now also checks the thread stays open as the replacing answer arrives.
- Taken from claude's notes: the dots cycle one, two, three (no blank phase); the drawn word has
  the old words as its title. Left as designed: one fold line at the top.
- Browser check on a trial Tower (the machine-manager Playwright config: own ports, scratch
  agent-farm, socket and home dirs, stub Machine Manager and architects), fixed reports, through a
  new screenshot test gated on `CODEV_2268_SCREENSHOTS`. Phone 390 first, then desktop 1440:
  folded, opened, pending, the animation held at each step, the Tower page's rows and card.
  Screenshots in `codev/reviews/air-2268/`.
- The screenshots found two things the unit tests could not: the "▸" at the line's 11px read as a
  bullet (now drawn at 1.4em), and a slanted "…" cut at a third showed a sliver of the next dot in
  the italic line, half dots in monospace (the dots are now upright: clean in four font families).
- `serveFixture` stands in for every `/workspace/` page, so the tab shots come before it.
- `apps/web`'s suite under Node 26 fails 22 files (Node's own localStorage shadows jsdom's; no
  canvas in jsdom); with `NODE_OPTIONS=--no-experimental-webstorage` all 111 pass. Not this change.

## 2026-12-14 — gate approved, merge

- CI green on the gate head: PR checks 11 of 11; dashboard browser suite passed on the last code
  commit and the one before it.
- The human approved the pr gate (relayed by the architect, 05:30 UTC). Recorded with
  `porch approve`. Merging with `--admin` on the architect's word, since porch's own merge is refused
  by the review-required rule, once `codev check pr` is CLEAR and the head differs from the gate head
  only in porch's status and this thread.
