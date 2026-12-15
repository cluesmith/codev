# Review: Conversation view: send an image by paste or upload

## Summary

The conversation view's box now takes images by paste, drop and an attach button that opens the device's
own picker. Each image is uploaded at once through the terminal view's route, shown as a thumbnail with
Remove, and sent with the line as one prompt. Tower pastes each path and waits for Claude Code's
`[Image #N]` before it types the text and presses Enter. The upload route was hardened for every caller:
it takes images only, keeps them owner-only in Tower's state folder, and removes them after a day. Built
in seven plan phases on one branch. It was shown once on a real Claude Code at phone width (SC12), and
it passes in Chromium, Firefox and WebKit on CI.

## Spec Compliance

- [x] SC1: paste an image into the box: thumbnail, "Uploading", ready; text pasted with it goes into the box (Phases 3, 6)
- [x] SC2: the attach button opens the chooser; two chosen, two dropped, each removable; controls keep their places, each at least 44 px (Phases 3, 6)
- [x] SC3: text and two images go as one `line` with both paths in order; the stand-in takes one prompt holding two images; thumbnails from Sending… to Sent and after the record (Phases 2, 3, 4, 6)
- [x] SC4: refusals in place with the text kept: over 10 MiB, not an image, upload failed then Try again, more than four (Phases 3, 6)
- [x] SC5: attachments that are not Tower's own uploads are `rejected`, a removed upload is `image-missing`, a command with images is `rejected`, and nothing is written in any of them (Phase 2)
- [x] SC6: on a controlled clock: paste, placeholder, paste, placeholder, text, Enter, in one hold; `image-not-attached` no earlier than 5 s with no text or Enter written; an operator's pass gives `interrupted`; four placeholders wrapped at 40 columns count as four; the bound is under the page's wait (Phase 2)
- [x] SC7: the route keeps PNG, JPEG, GIF and WebP under their own extensions, answers 415 for anything else, uses 0700/0600 and refuses a link or another account's folder (POSIX only), and sweeps at start and hourly; a fresh upload stays (Phase 1)
- [x] SC7a: the terminal view's paste and VS Code's upload (the SDK's `pasteImage`) each get a path in the new folder, and each shows the route's reason for a non-image (Phase 1, a real-Tower test)
- [x] SC8: queued, `composer-busy` come-back, Stop's hand-back with Clear it, and Press Enter only when Claude Code's box holds the line and its placeholders, on a real Tower (Phases 2, 6)
- [x] SC9: an older Tower: the button is disabled with its reason, and a pasted image is refused with a notice (Phases 3, 6)
- [x] SC10: every browser scenario on a real Tower runs through the prefix stand-in with no requests outside the prefix and no content-policy violations (Phase 6)
- [x] SC11: a reload keeps the text and drops the images; the history keeps text only; numbered notes for a prompt the page holds no copy of; flipping to the terminal with images attached keeps the draft in the view and says why (Phases 3, 4, 6)
- [x] SC12: one real session, Claude Code 2.1.347 with `haiku` on a scratch Tower, the page at 390×844 with touch. One image chosen with the button and sent with a question: Claude Code took one prompt holding it (617 ms), and the reply named the shape and colour. Run once, on the architect's word (Phase 7). Screenshots: `real-attached-phone-390.png`, `real-sent-phone-390.png`.
- [ ] SC13: the contract check's `input-line-image` passes on the stand-in, but **not yet on a real Claude Code**. The one real contract run stopped at its fourth prompt, on an account dialog, before this item. The release's contract check runs it (Phase 7). **Accepted as not met at the `pr` gate** (below).
- [x] SC14: Stop while the line attaches its second image: nothing more written, Claude Code's box emptied and seen empty, `cancelled`, the line back with both images, no Esc. A Stop after Enter is an ordinary Stop; another page's Stop answers `busy` (Phases 5, 6; the stand-in and a real Tower). **Not shown on a real Claude Code**, accepted at the `pr` gate (below).

**What the real runs did not show.** The run's Stop during an attach never happened. The harness was
waiting for the large image's path to show in Claude Code's box, but 2.1.347 showed "Pasting…" there
instead. So no Stop was pressed, and the line went with its image in 1,976 ms, inside Tower's 5 s wait.
The reply named the image ("grey static", `real-after-stop-phone-390.png`). The harness now presses Stop
on either sign. Whether Claude Code attaches an image late, after a Stop has emptied its box, is still
not measured. Tower's guard does not depend on it: the box must hold exactly the line's placeholders so
far, so a late placeholder makes the next line `image-not-attached` rather than sending a path as words.

**Accepted at the `pr` gate (2026-12-15).** The owner approved the PR through an item that said
approving also accepts SC13 as not met (the `input-line-image` contract item is left to the release's
contract check) and that Stop while attaching was not shown on a real Claude Code. The architect had
said yes to both before filing it. Both are accepted.

## Deviations from Plan

- **Phase 1:** none in substance. Two existing tests sent non-image bytes to the route (the tunnel test,
  and the terminal paste-limit suite's zeros). Both now send a PNG header.
- **Phase 2:** the plan's `lineCommandText` is named `lineIsCommand`, beside `lineIsPasted`.
- **Phase 3:**
  - The component is `AttachmentStrip.tsx`, not `Attachments.tsx`: on macOS's case-insensitive disk it
    clashed with `attachments.ts` as a module name.
  - `image-missing` names which attachments are gone (`missing`, their positions), so the box marks
    exactly those "Not uploaded".
  - `LINE_ANSWER_WAIT_MS` moved into codev-types as `lineAnswerWaitMs(n)`.
  - R3.8 gained a third description, "This agent cannot take images". A Tower new enough for drafts that
    does not say `images: true` is a Tower whose agent cannot take images, so it is not told to update.
- **Phase 4:**
  - The numbered image notes stand above the text, where the thumbnails and Claude Code's placeholders
    are.
  - A sent thumbnail has its 96 px square from its first draw, so an image decoded late does not push a
    reader off the bottom.
  - Object URLs belong to whoever draws the image (the box until Send, then the view). A prompt that is
    both handed back and recorded would otherwise have lost its thumbnails.
- **Phase 5:**
  - `clearKeys` and the "seen empty" wait moved from `keys.ts` into a new `clear-box.ts`, shared by the
    keys and the line.
  - Phase 2's wait was tightened from "at least as many placeholders" to "exactly the line's so far".
    Otherwise an image Claude Code attaches late after a cancel could stand in for the next line's.
  - An operator who passes the lock outranks a cancel: the line answers `interrupted` and nothing is
    cleared.
- **Phase 6:**
  - The test interface gained `attachMs`, separate from `resultDelayMs`. `failUploads` takes a status and
    reason, or `dropped`, and `holdUploads` was added.
  - The real-Tower run found a page bug that was fixed (see Challenges). The notices
    `IMAGES_STAY` and `PASTED_STAYS` lost `draft: true`. The second is issue #2260's own notice, with the
    same fault, fixed in place.
  - A real clipboard and a drag from outside the page are covered in Chromium only. In Firefox and
    WebKit, paste and drop are events built by the test.
- **Phase 7:**
  - The SC12 harness uses phase 6's parts (device helpers, pictures, page checks, prefix stand-in, final
    checks), not its driver, which steers the other stand-in through a command file.
  - It does more than SC12 asks: a Stop during a large image's attach, and four images at 43 columns.
  - Both scripts now stop with no key at a usage, account, sign-in or update notice
    (`scripts/lib/screen-notices.mts`), after the real runs showed they did not.

## Consultation Feedback

Two reviewers were configured for this project (`.codev/config.json`: `porch.consultation.models` is
codex and claude), so no Gemini review was run at any phase. ASPIR runs no review per plan phase.

### Specify Phase (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: R1.3's mode and owner checks cannot be implemented on Windows → **Addressed**: they apply
  on macOS and Linux only. On Windows the folder takes its profile's private access, and SC7 skips those
  cases there.
- **Concern**: R3.8 keeps a stale `images` capability after Tower is downgraded → **Addressed**: each
  connection's `input-ready` decides afresh. The last answer stands only until the new connection
  answers.
- **Concern**: a literal `[Image #N]` in the person's own text breaks matching → **Addressed**: only as
  many *leading* placeholders as the line has images are taken off. Any other stays text.
- **Concern**: a predictable `/tmp` folder can be squatted by another account → **Addressed**, more
  strongly than asked: uploads moved to `<AGENT_FARM_DIR>/paste-images`.
- **Concern**: drop had no success criterion → **Addressed**: SC2 drops two files.

#### Claude (REQUEST_CHANGES)
- **Concern**: placeholders wrap over rows in a narrow box → **Addressed**: they are counted with white
  space removed, and SC6 has the 40-column case.
- **Concern**: a path drawn as text is no reason to stop early → **Addressed**: R4.2 waits the whole
  5 s.
- **Concern**: R4.4 left out Tower's input settle → **Addressed**: the bounds were recomputed (21.8 s at
  the very worst, accepted by the architect).
- **Concern**: R1.3 overstated that accounts cannot block each other → **Addressed** by the move into
  Tower's own folder.
- **Concern**: what existing callers show for the new 415 → **Addressed**: the terminal view's notice
  names the reason (SC7a).
- **Concern**: the `/` test was trimmed on the page but not at Tower → **Addressed**: both test the text
  as `cleanLine` leaves it, trimmed.
- **Suggested cuts** (`image-missing`, R6.3) → **Rebutted**: files are swept after a day, so a page left
  open that long does meet a missing image. R6.3 is kept for the reason the reviewer gave.

### Plan Phase (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: a cancel during the lock wait or the first look was not handled → **Addressed**: it is
  checked when the hold starts, in the same synchronous step as the first paste, at each placeholder
  reading, and before the text and Enter.
- **Concern**: the boundary of "after Enter", and the order of the two answers → **Addressed**:
  `LineProgress.entered` is set in Enter's own step, and `line-result` goes before `key-result`.
- **Concern**: what a line coming back does was underspecified → **Addressed** (`returnLine`, each case
  tested).
- **Concern**: page-level coverage was thin → **Addressed**: `InputBox.images.test.tsx`.
- **Concern**: `AGENT_FARM_DIR` is fixed when its module loads → **Addressed**: the folder is an argument
  to every function.

#### Claude (REQUEST_CHANGES)
- **Concern**: a line of images alone would be `rejected` → **Addressed**: it is taken with text `''`.
- **Concern**: a cancelling Stop would arm the after-Stop watches → **Addressed**: neither runs.
- **Concern**: `refusal()` could not answer `image-missing` → **Addressed**: it answers a status and a
  reason.
- **Concern**: `lookForSettledBox` does not poll for a condition → **Addressed**: new
  `waitForPlaceholders`.
- **Concern**: the anchored pasted-text placeholder breaks a pasted line with images → **Addressed**:
  the leading image placeholders are taken off first.
- **Concern**: no in-phase test of `InputBox`; no ACs for R5.3 over the limit or R5.2 with images alone
  → **Addressed**.
- **Suggested cut**: `claude-image-session.mts` → **Rebutted**: the phase 6 suite runs the stand-in by
  construction and runs in CI, where a real session must never start.

### Review Phase (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: SC13 is unmet; complete the evidence or amend the requirement → **Rebutted**, with the
  decision left to the architect and the human at the gate. No further real run happens in this project,
  by the architect's decision after the one real run of each script. R4.2 is the guard meanwhile: a
  Claude Code that does not attach a pasted path gets `image-not-attached`, never a path sent as words.
  The release's contract check runs `input-line-image` before a version is marked as checked. SC13 stays
  unchecked here and is named in the PR and the gate message.
- **Concern**: no CI run documented on the head after the merge of main → **Addressed**: dashboard-e2e and
  the Tests and CLI Integration workflows ran on the merged head. Their results are in the PR and the
  thread.
- **Concern**: no Windows run for the platform code (folder modes, owner checks, the boot sweep) →
  **Addressed**: `windows.yml` was dispatched on the head with the suites, and the run is linked in the
  PR.
- **Concern**: the review's consultation section for this phase was a placeholder → **Addressed**: this
  section.

#### Claude (APPROVE)
- **Note**: `holdsOnlyImages` requires exactly the line's placeholders, so a future Claude Code that drew
  anything beside them would make good lines `image-not-attached` → **N/A**: deliberate (phase 5's
  tightening), and in the safe direction. The release's contract check is where such a change would
  show.
- **Note**: a sweep resets the folder's mode, which may surprise a reader → **Addressed**: a line on
  `sweepPasteImages` says so.
- **Note**: SC13 should be accepted explicitly by the architect → **Addressed** at the gate: the architect
  and the owner accepted it as not met (Spec Compliance).

## Lessons Learned

### What Went Well

- **Measuring first settled the design.** Two runs on a real Claude Code before the spec showed four
  things. A path pasted alone becomes `[Image #N]`. The file is read at the paste, so a sweep cannot
  break a prompt already written. A missing or non-image path stays as text. Paths, then text, then
  Enter make one prompt. The third made the placeholder the only proof of an attach, which became R4.2's
  guard.
- **One set of scenarios, two drivers.** The sixteen image scenarios run on the stub (every PR) and on a
  real Tower through the prefix stand-in. The real-Tower run found a bug the unit tests passed over.
- **Mutation checks.** Each phase broke its own code on purpose (about 30 mutations) and confirmed that a
  named test failed.

### Challenges Encountered

- **A notice nobody could read.** "Your draft and its images stay in the conversation view" was raised
  as the view was left. Coming back read Claude Code's empty box, which cleared it. The unit test looked
  only while the view was hidden. Fixed in phase 6, with issue #2260's notice, which had the same fault.
- **Firefox and constructed paste events.** Firefox ignored the `clipboardData` given to a test's
  `ClipboardEvent`, so nine scenarios failed on CI from the test, not the page. It also measures 64 px as
  64.00001525878906. Both fixed in the tests.
- **The real runs met screens the scripts did not expect.** An account notice printed among the replies
  was not a dialog, so the contract check typed its next prompt, and that Enter opened an account
  dialog. A usage notice stopped neither script. Both now stop with no key on these notices.
  Separately, the machine's Claude Code sign-in changed mid-run, not by this work. The architect told the
  owner.
- **The real Stop was not exercised.** 2.1.347 showed "Pasting…" where the harness waited for the path.
- **Main moved on.** At review the branch was 194 commits behind main, which had removed Explain (Spec
  2289) from the same Playwright fixtures this branch extended for uploads. The merge kept the image parts
  and dropped Explain's; it built and type-checked, and the focused tests were run again on it.
  CI on the merged head still found three faults, all fixed:
  - The revert had also taken out `expectClean`'s `expected` parameter (Explain's), which this branch's
    real-Tower scenario for a refused upload relies on. That file merged without a conflict, and the
    build does not type-check e2e files, so only the CI run's 415 showed it. The parameter is back, on
    Spec 2337's account. This is lesson [From 2299] again: read auto-merged files whole.
  - The repo's `/tmp` guard flagged a phase 2 test that names `/tmp` in a line's text. It is now on the
    allowlist as `opaque`.
  - On Windows, "an upload named by a relative path" took its path relative to the working directory.
    On another drive `path.relative` answers an absolute path, so the line was taken and the test timed
    out. The path is now relative to the test's own folder.
  Main then moved again (196 commits, seven PRs) and the PR conflicted. The second merge had two
  conflicts. In `tower-routes.ts`, both sides added imports. In `claude-contract-check.mts`, Bugfix #2340
  made `noteScreen` take the session, while this branch had moved `turnOver` into the session library
  with `noteScreen` passed as a callback; the callback now passes the session. This time every file both
  sides changed was read, and the scripts and e2e files were type-checked as well as built.

### What Would Be Done Differently

- Run the real-session harness against a stand-in that prints the usage and account notices *before* the
  real run, not after it.
- Test a notice raised on leaving a view by coming back to it, from the first draft of the unit test.

### Methodology Improvements

- A run on a real harness that needs the architect's word should carry a short pre-flight list in its
  proposal: the notices and dialogs the script stops on, checked against a stand-in that draws each.

## Architecture Updates

- Routed: cold — `codev/resources/arch.md`, the workspace routes table: a row for
  `POST /workspace/:enc/api/paste-image` (its types, limit, answer and folder), which was not listed.
- Routed: cold — `codev/resources/arch.md`, The Conversation View: a new block, **Images in a line
  (Spec 2337)**, after Typing and Stop. It covers the uploads folder and sweep, the wire (`attachments`,
  `images: true`, the three statuses, `cancelled` on a key), Tower's checks and writing (`ownPasteImage`,
  `waitForPlaceholders`, white-space-free counting, the 5 s wait), Stop while attaching, the page
  (object URLs, never stored, leading-placeholder matching) and the contract item and harness.
- No hot-tier change. The upload folder and the line with images matter only to the conversation view
  and the paste route, not to every builder up front.

## Lessons Learned Updates

- Routed: cold — Process — [From 2337] When measuring how a real program takes an input, measure its
  failure cases too: they decide what proves success.
  - Applies when: a design depends on how an unmodified program reacts to what is typed into it; does
    not apply when: the program documents the behaviour.
  - Came from: something that went right.
- Routed: cold — Testing — [From 2337] A script that drives a real harness checks for usage, account,
  sign-in and update notices on every read and before every key, not only for dialogs it does not know.
  - Applies when: a script sends keys to a real Claude Code or another real harness unattended; does not
    apply when: it drives a stand-in.
  - Came from: something that went wrong.
- Routed: cold — Testing — [From 2337] Test a notice raised as a view is left by coming back to the view,
  not while it is hidden.
  - Applies when: a notice outlives a change of view or tab; does not apply when: it is shown and read in
    the same view.
  - Came from: something that went wrong.
- Routed: cold — Testing — [From 2337] In Firefox, a test's constructed `paste` event loses the
  `clipboardData` passed to its constructor; define the property on the event instead.
  - Applies when: a Playwright test checks paste handling; does not apply when: it checks drop, whose
    `DragEvent` keeps its `dataTransfer` in all three browsers.
  - Came from: something that went wrong.
- No hot-tier change: [From 0009/1473] and [From 2141] in the hot and cold files already carry the
  general rules these refine.

## Flaky Tests

Pre-existing tests that failed intermittently and are not in what this project changes. All were left
running, not skipped, and the architect was told of each.

- `packages/codev/src/agent-farm/__tests__/bugfix-2193-try-now-route.test.ts`, "keeps a displaced Tower's
  place on the slow curve…": timed out at 5000 ms, once, in porch's full test run for phase 3. It passes
  alone.
- `packages/codev/src/agent-farm/__tests__/spec-2093-usage-route.test.ts`, "readers first made without a
  log…": `ENOTEMPTY` from its `afterEach` removing its temporary folder, once, in the same run. It passes
  alone.
- `packages/codev/src/__tests__/cli/doctor-drift.e2e.test.ts`, "flags a differing local shadow for
  adjudication, naming the skeleton version": timed out at 30 s on the Windows run 49498158256's CLI
  tests. This branch does not touch `codev doctor`. It passed on the next Windows run, 49511075169.
- `packages/codev/src/agent-farm/__tests__/e2e/spec-2269-requests.test.ts`, "on a desktop: with main
  offline the request is held and says so…" ("main is responding" not shown within 30 s) and "on a
  phone: a sent request counts as responding…" (the Attention link's count not shown within 5 s). Both
  failed once on CI dashboard-e2e run 49477944075 and passed on retry, and both again on run 49511069427.
- `apps/web/playwright/conversation-view.spec.ts`, "Issue #2226: one icon at one place over both views…"
  (Chromium, desktop 1280×800): `.conversation-control-mark` not found once on dashboard-e2e run
  49511069427, at `view.scenarios.ts:416`; passed on retry, and in Firefox and WebKit. This branch does
  not change that test or its scenarios.

## Follow-up Items

- `input-line-image` on a real Claude Code: the next release's contract check runs it (SC13).
- A Stop during a large image's attach on a real Claude Code, and whether Claude Code attaches an image
  late after its box was emptied. Tower's guard does not depend on the answer.
- A paste from Firefox's or WebKit's own clipboard is not checked by any run: those browsers are checked
  with events the test builds.
- Not this project's: `draft.test.ts` has a type error (`FakeSession` lacks `inputSeq`) that vitest does
  not see. Under Node 26 the web unit suite needs `NODE_OPTIONS=--no-experimental-webstorage` wherever a
  test reads `localStorage`.
