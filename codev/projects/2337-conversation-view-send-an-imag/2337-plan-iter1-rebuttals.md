# Plan 2337, plan iteration 1: answers to the reviews

Both reviewers asked for changes. I checked each point against the code (`deliver-line.ts`,
`line-channel.ts`, `composer.ts`, `pending.ts`, `packages/core/src/constants.ts`) and found every one
correct. All are taken except one minor suggestion (keeping the SC12 script, below). No phase was added,
removed or reordered.

(Claude's review notes that the plan file changed on disk while it ran. That was me: I folded codex's
points in after codex had finished.)

## Codex (REQUEST_CHANGES)

1. **Cancelling during the lock wait or the first look.** Taken (phase 5). `cancelled()` is now checked
   when the hold starts, inside the settled-reading callback just before the first paste (the same
   synchronous step that writes it), at each placeholder reading, before the text and before Enter. A
   lock wait that times out after a cancel answers `cancelled`. New ACs: a cancel while a mailbox write
   holds the lock, and one during an unsettled look, both `cancelled` with nothing written.
2. **Where "after Enter" begins, and the order of the answers.** Taken. `LineProgress.entered` is set in
   the same synchronous step as Enter's write; `line-channel` reads it to tell a cancel from an ordinary
   Stop. New ACs: `line-result` goes out before `key-result`; a Stop after Enter but before the line's
   answer is an ordinary Stop and the line answers `written`.
3. **R5.3: what coming back does.** Taken (phase 3, `returnLine`):
   - a returning line's images are added after the box's, in order, and none are dropped;
   - above the limit, the box says so and Send waits until some are removed;
   - images come back to the box even when the text goes to the history;
   - `image-missing` images come back marked "Not uploaded", with Try again.

   Each case has an AC in the new component test.
4. **Page-level coverage.** Taken. The new `InputBox.images.test.tsx` (`@testing-library/react`, a fake
   channel, a mocked upload) covers:
   - removing an image aborts its upload and revokes its object URL;
   - unmounting the box revokes all of them;
   - a command with images is refused with the text and images kept;
   - `image-missing` then Try again then Send;
   - `image-not-attached` and `composer-busy` bring the line back;
   - coming back above the limit.

   The plan also says when each object URL is revoked.
5. **`AGENT_FARM_DIR` is fixed when its module loads.** Correct, and fixed. Every `paste-images.ts`
   function also takes the folder as an argument, and the unit tests pass a temporary one. The real-Tower
   tests set `CODEV_AGENT_FARM_DIR` before Tower starts, as their harness already does.
6. (No change asked.)

## Claude (REQUEST_CHANGES)

1. **A line of images alone would be `rejected`.** Taken (phase 2). Such a line is carried as
   `Accepted { text: '', removed: 0, images }`, and the writer writes the pastes and Enter, no text. New
   ACs at three levels:
   - Tower writes it in that order (phase 2);
   - Press Enter accepts `[Image #3] [Image #4]` as that line (phase 2);
   - `pending` matches a prompt that is placeholders alone (phase 4).
2. **A cancelling Stop would arm the interrupt watch and start a hand-back watch.** Taken (phase 5). A
   `cancelled: true` answer takes neither of `pressed()`'s after-Stop branches. New AC: `interrupted()`
   is never called and no hand-back watch runs.
3. **`refusal()` cannot answer `image-missing`.** Taken. It now answers `{ status, reason }` or null, and
   `line()` answers that status and logs the reason. `ownPasteImage` is synchronous, so it stays on this
   path.
4. **`lookForSettledBox` does not poll for a condition.** Taken. Phase 2 names a new helper,
   `waitForPlaceholders` in `composer.ts`. It sleeps `BOX_LOOK_INTERVAL_MS` on the clock it is given after
   each settled reading without the placeholder, and returns `shown`, `not-shown` or `stopped`. Its AC
   advances the controlled clock, so the test cannot hang.
5. **The anchored `PASTE_PLACEHOLDER` breaks a pasted line with images.** Taken. `holdsLine` and
   `pending` take off the leading image placeholders before both comparisons. New ACs:
   - Tower writes a two-image line whose text has a tab, and one over the typed limit, as pastes;
   - Press Enter and `pending` match `[Image #1] [Image #2] [Pasted text #1 +3 lines]`.
6. **`AGENT_FARM_DIR` at load.** Same as codex 5: the folder is an argument. The plan now cites
   `auth.ts`'s 0700 `mkdir` as the precedent.
7. **Phase 3 had no in-phase test of `InputBox`.** Taken, with the jsdom test described under codex 4.
8. **No ACs for R5.3 over the limit, or R5.2 with images alone.** Both added (phases 3 and 4).

**Minor points:**

- The stand-in now records images on its existing `taken` entries.
- The cancel's clear takes its rows from a settled reading. When no reading comes, or the box is not seen
  empty, the line answers `dropped`.
- A note says why `lineTyped()` does not run for the new statuses.
- New AC: the old `codev-paste` folder is never written, read or swept.
- The cancelling Stop's answer comes within about 1.5 s, inside the page's 10 s key wait.
- The prefix stand-in's `blob:` is cited for the thumbnails.
- `readableDraft` already treats an image placeholder as unreadable, which R5.8 relies on.

**Not taken: cutting `claude-image-session.mts`.** SC12 needs one run against real Claude Code. The
phase 6 suite's Tower runs the stand-in by construction and runs in CI, where a real session must never
start, so a real-Claude mode inside it would be the riskier place for one. The script sits beside the
contract check, reuses the scratch-Tower helper and the phase 6 driver, and stays small. It runs only
on the architect's word.
