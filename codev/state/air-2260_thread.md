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

## 2026-12-14: PR #2272 open; CMAP and the architect's integration read

- PR #2272 is open; Dashboard E2E was dispatched on its first head.
- CMAP:
  - codex REQUEST_CHANGES:
    - `holdsLine`'s whitespace-blind compare let a take empty, or a send press Enter on, text that differs only in whitespace;
    - a put added a space after a trailing `@` word.
    - Fixed with `holdsDraft`, exact except whitespace the screen doesn't show (a row break, the end, a continuation indent), and `frameDraft`, which types a draft as written.
    - Enter alone on a held line ending in an `@` word now writes a space first.
    - `holdsLine` itself is unchanged: Stop's paths and the interrupt watch compare text wrapped at other widths.
  - claude COMMENT:
    - A flip back to the view while a put was in flight left the draft at the terminal (fixed, below).
    - A take inside a Stop's watch cancelled the hand-back: Tower now answers `busy` to a draft while a Stop's watch runs.
    - Nits fixed.
- The architect's case: a reconnect took on a page left open and unattended on another device.
  - Reproduced with a new browser test (two pages on one agent): it fails on the PR head at both widths.
  - Fix: readiness never takes by itself. Only the person's act on this page does (shown, visible again, focus in the box).
    - An act made while not connected is taken once connected, if the page has focus.
    - An act made while a put is in flight is taken once the put is answered.
  - Why not `hasFocus` alone: a desktop left with its browser in front reports focus.
- The build and the browser run waited for the owner's install, as the architect asked.
- After the install, main (`f15275776`) was merged in cleanly.
  - Conversation suite: 119 passed.
  - The new two-page test failed only at desktop width, and only in its last step: the box there had focused itself, so `focus()` fired no event. The step now clicks away and back; it then passed 6 of 6.
  - Flaky under load: `record-reader.test.ts`, 4 failures in one run; it passes 56 of 56 alone.

## 2026-12-14: CMAP round 2; the claim

- Round 2, on the head with the fixes:
  - codex REQUEST_CHANGES. Fixed:
    - `holdsDraft` skipped a continuation row's own leading spaces; they now count as text, and only whitespace hidden at the break is unseen.
    - Keep this one, when the box wasn't emptied, answered `not-cleared` with the view's text. It now names the terminal's text still there, and the page says so.
  - claude COMMENT. The real one: a take that empties Claude Code's box and whose answer is lost leaves the text nowhere. The fix, which the architect agreed:
    - each take carries a page token;
    - Tower keeps a taken draft by its token in memory only (not logged, nor the token) for 30 minutes, and gives it once to a claim with that token on the same terminal;
    - a claim never touches the box, waits for a take with its token still running, and is not refused as pending.
  - Also fixed:
    - over 50 rows a take writes nothing;
    - a take landing while the person types says the draft went to the history;
    - an empty reading clears a stale "holds text" notice.
- While rewriting `holdsDraft` I found the earlier Edit had written literal U+00A0 bytes into its regexes; now the ` ` escape.
- The browser test for the lost answer holds Tower's frames, then drops the socket: before the claim it fails at both widths (the box stays empty); with it, it passes. Conversation suite: 122 passed.

## 2026-12-14: the gate and the merge

- Dashboard E2E on `8840182e4` passed, along with all 11 PR checks. The gate message went to the architect.
- The owner approved the pr gate (relayed by the architect, 05:44 UTC). I ran `porch approve`, then porch wrote its final record.
- The merge is of the head after this entry: it differs from the reviewed `8840182e4` only in porch's `status.yaml` and this thread.
