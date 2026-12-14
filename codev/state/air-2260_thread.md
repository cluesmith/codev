# air-2260 thread: Conversation view, one draft with the terminal's input box

## 2026-12-13: find first

The architect asked for findings before any sync is written. Sent them; waiting for the word.

- Tower reads Claude Code's box off the screen as rows (`composer.ts` `readBox`). Certain: empty, text or no box. Also certain: a one-row draft's text, and whether the box holds a text the page already knows, white space aside (`holdsLine`).
- Not certain: multi-row drafts typed at the terminal. Replaying the repo's 40-column capture (`stop-text-40`, Claude Code 2.1.345) shows the box is word-wrapped, so a wrapped row and a typed newline look the same. The stand-in char-wraps its box, which does not match. Placeholders and boxes taller than the screen cannot be read either.
- There is no write path for text without Enter. Proposed: a compare-and-set `draft` frame under the same `'line'` hold and settled reading as a line.
- Design collisions raised: Stop is refused while the box holds text (`box-holds-text`), and the live card's status line is hidden then. The issue's composer-busy wording conflicts with "never lose what he typed".
- Issue #2256's likely cause is in the box's pagehide flush: it saves only while the debounce timer is set.

## 2026-12-13: the architect's design, and the build

The architect answered: MOVE, not mirror. The draft lives in one place at a time, where the person is.

- Entering the view takes the terminal's draft into an empty box. The moments: shown, the page visible again, focus in the box, a line refused because Claude Code's box holds text. Tower empties Claude Code's box by compare-and-set. It counts as moved only once a settled reading shows it empty; otherwise the draft is in both, and the notice says so.
- Flipping this tab to its terminal (the switch, or Open terminal) puts the view's draft into Claude Code's empty box, without Enter. Never on blur, and never on the page going hidden or away.
- When both hold text that differs: one notice, with two actions. A draft that can't be read whole is said, never guessed.
- Built it:
  - A `draft` frame on the line channel (`take` | `put`) and a `draft-result`.
  - `draft.ts` on Tower. It takes the same `'line'` hold of the per-terminal submit lock as a line (no inbox row), and decides on a settled reading in the same step as the first byte.
  - `input-ready` says `drafts: true`, so an older Tower is never sent one.
- Send when Claude Code's box holds exactly this line: Enter alone.
- Decisions made on the way:
  - A paste placeholder never counts as the view's own text. It doesn't say which paste it stands for, so counting it could empty a paste the person made at the terminal.
  - A draft that would go as a paste (it has a tab, or is over 4,700 bytes) stays in the view rather than becoming an uneditable placeholder there.
  - The confirming look runs until its deadline, not just the first settled reading.
  - "Keep this one" empties the terminal's text, which goes to the history. That is what "put the box's text there" means under move.
- The stand-in now word-wraps its box at cols−4, as the 40- and 110-column captures show, and leaves its cursor at the caret. A test checks it row for row against `stop-text-40`.

## 2026-12-13: Issue #2256 (Firefox loses the draft on reload)

- Reproduced: SC2.2 failed 20 of 20 in Firefox on this worktree's own dev server.
- What the probes showed:
  - The `pagehide` handler runs, with the debounce armed and the box's text in hand.
  - A plain `localStorage.setItem` in that handler survives the reload.
  - Yet the record written by `TypingHistory.saveDraft` from the same handler does not survive; Firefox reported no error.
- The cause, then: Firefox drops storage work done in `pagehide` on a reload once that work has run a while. The draft's write first sweeps every tab's record (reading and parsing each), so it was the one dropped.
- The fix:
  - The draft is saved at each change typed, writing this tab's record alone.
  - The debounced save still sweeps.
  - The pagehide save stays as a last try.
  - A refused write alone is retried with the sweep before falling back to memory.
- After the fix: 20 of 20 pass in Firefox.
- At the architect's word, the #2256 fix went out ahead of the draft work, as its own PR #2265: one commit, cherry-picked onto main from a temporary checkout in scratch, with Dashboard E2E dispatched on its head. Its merge is the owner's word, outside this porch project. The same commit is on this branch, and will match main once #2265 lands and main is merged here.

## 2026-12-13: tests on the trial Tower, main merged, PR #2265 merged

- The browser scenarios for #2260 ran on a trial Tower with the stand-in, at phone and desktop width:
  - terminal → view;
  - view → terminal;
  - there and back;
  - the same line in both boxes;
  - the differing notice with both actions, and the history checked;
  - a paste placeholder;
  - a Stop's hand-back sent again.
- Three existing scenarios met the design and changed with it:
  - C1 now types two rows at the terminal.
  - The stub scenario that refused the handed-back line is now stub-only on a real Tower: sending the very line Claude Code's box holds is now Enter alone.
  - The channel scenarios allow the take that entering the view sends.
- Main merged in twice: first PR 2255 (the phone keyboard), then PR #2265 (#2256, merge commit 2fd201782, merged on the owner's word, which the architect relayed). Both merges were clean.
- On the merged code:
  - conversation suite: 108 passed;
  - keyboard suite: 4 of 4;
  - web unit tests: 1925 passed;
  - Tower unit tests: 16,866 passed and one load timeout in `claude-cli.test.ts`, which passes 3 of 3 alone.
- Screenshots are in `codev/reviews/air-2260/`.
