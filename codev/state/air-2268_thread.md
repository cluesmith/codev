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
