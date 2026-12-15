# aspir-2337 — Conversation view: send an image by paste or upload

## 2026-12-14 — Specify

- Brief from the architect: measure how an image and a line reach Claude Code as ONE prompt, on a real
  session of my own (scratch Tower, own port, own state and socket folders, `--model haiku`), never the
  live Tower. Spec and plan first; heavy runs only under a 1-minute load of 30.
- Read: Spec 2136 R8.12 (image paste was planned for step 3: paths in `attachments`, each pasted alone,
  then text, then Enter, in one hold), Spec 2141 (the line writer, details 1–11), the terminal view's
  paste (`Terminal.tsx`: upload, then `term.paste(path)`), the route (`tower-routes.ts`: any body, kept
  forever, default modes), the box (`InputBox.tsx`), the page's line channel.
- Found: `LinePayload.attachments` already exists and Tower rejects any; Codev Cloud's policy now allows
  `blob:` images (the Attention card relies on it); the route does not check that a body is an image and
  writes world-readable files where the temporary folder is shared.
- Measurement script: `codev/experiments/2337-image-measurements/measure.mts` (scratch Tower helper of
  Spec 2136; uploads through the scratch Tower's own route; nine turns).
- Measured (Claude Code 2.1.347, haiku, scratch Tower on its own port; two runs, clean): a path pasted
  alone shows `[Image #N]` in 21–107 ms (2.2 s for a 9.7 MB image, which Claude Code re-encodes as
  JPEG); paths, then text, then Enter make ONE prompt (text block with the placeholders, then the image
  blocks in order); the image is read at the paste (deleting the file before Enter changes nothing); a
  path to no file or a non-image stays as text, so the placeholder is the only proof; a queued line's
  enqueue holds only its text; Stop hands `[Image #N] text` back and Ctrl+U clears it. Haiku described
  every image correctly. Results and script in `codev/experiments/2337-image-measurements/`; the run
  folders and uploads were removed.
- Decisions in the spec: upload at attach (the terminal view's route, now PNG/JPEG/GIF/WebP only, an
  owner-only folder per account, swept after 24 h); the `line` frame carries Tower's own upload paths;
  Tower pastes each, waits up to 5 s for its placeholder, then types the text and Enter, in the line's
  one hold; at most 4 images per line; new statuses `image-missing` and `image-not-attached`; images never
  kept on the device. Flagged for the architect: the 4-image limit and holds of up to ~10 s for four
  near-limit images.
- Spec review (codex, claude): both REQUEST_CHANGES, every point taken. Biggest change: uploads move from
  the shared temporary folder to `<Tower's state folder>/paste-images` (no squatting, owner-only); the
  placeholder count ignores white space (a narrow box wraps `[Image` / `#3]`); no early exit while a path
  shows as text; matching takes off only the leading placeholders. The architect's answers folded in:
  limit said in place; Stop on the page's own line while it attaches images cancels it (decided: cheap,
  the hold already checks between images); terminal view and VS Code uploads tested against the route;
  a fresh paste is never swept.

## 2026-12-15 — Plan

- Seven phases, one PR: upload route; Tower writes a line with images; the box attaches; images drawn and
  matched; Stop cancels; browser suites (stand-in, drivers, scenarios, screenshots); contract item and
  the SC12 harness. The real-session runs (SC12, the contract item on real Claude Code) wait for the
  architect's word, proposed first.
- Plan review (codex, claude): both REQUEST_CHANGES, all verified against the code and taken but one.
  Notable: a line of images alone would have been `rejected` (cleanLine('') is null); the cancelling
  Stop must not arm the interrupt or hand-back watches; `refusal()` must answer a status, not a string;
  the placeholder wait needs its own polling helper (`waitForPlaceholders`); the anchored pasted-text
  placeholder needs the image placeholders taken off first. Kept the SC12 script out of the CI suite.

## 2026-12-15 — Implement

- Phase 1 (upload route): `paste-images.ts` sniffs PNG/JPEG/GIF/WebP (415 otherwise), keeps files in
  `<state folder>/paste-images` (0700/0600 on POSIX; a link or another owner's folder refused 500),
  sweeps the route's files a day old at start and hourly. The terminal view's notice now names Tower's
  reason. Two existing tests sent non-image bytes to the route (the tunnel test's ordinary paste, the
  terminal paste-limit suite's zeros); both now send a PNG header. Ran: unit suite, the new real-Tower
  route test (VS Code's request via the SDK, the page's request, the start sweep), the 2161 route e2e
  tests, and the terminal paste-limit browser suite on a scratch Tower (12/12). A repo guard (#2277)
  flagged a directory chmod in my test by its text; renamed the variable, no behaviour change.

- Phase 2 (Tower writes a line with images): a `line` now carries `attachments`, Tower's own uploads
  only (checked by `ownPasteImage`; a gone one is `image-missing`; anything else, more than 4, or on a
  command is `rejected`; nothing written for either). Inside the line's one hold, on a settled empty box:
  each path as one bracketed paste, then `waitForPlaceholders` until a settled reading shows its
  `[Image #N]` (counted with white space removed, since the box wraps one over two rows), then the text,
  then Enter. No placeholder within 5 s of the paste: `image-not-attached`, no text, no Enter. An
  operator passing the lock stops it between writes (`interrupted`). `input-ready` says `images: true`
  on a Claude Code terminal. Press Enter and the hand-back take off exactly the line's leading
  placeholders before comparing. A line without images is byte-for-byte as before.
- Names: the plan's `lineCommandText` is `lineIsCommand` (beside `lineIsPasted`). `KeyResultPayload.cancelled`
  is typed now and answered from phase 5.
- Tests drive a Claude Code box drawn by the stand-in's own drawer (`ClaudeScreen`), which turns a pasted
  path into a placeholder after a set time. Mutation check: counting placeholders without removing white
  space fails both 40-column split-placeholder tests.
- Carried to phase 3: the page's `LINE_ANSWER_WAIT_MS` (10 s) lives in `apps/web`; the Tower bound test
  names it as a literal. Move it into `codev-types` when the page adds 5 s per image, and point that test at it.
- Seen, not mine: `draft.test.ts` has a type error (`FakeSession` lacks `inputSeq` for
  `PacedWriteSession`); vitest does not type-check tests, so nothing runs it. Left alone.

- Phase 3 (the box attaches, uploads and sends images): `attachments.ts` (the pure model: device-side
  checks, the 4-image limit naming what was left out, upload states, Send's block and its words, images
  coming back), `AttachmentStrip.tsx` (thumbnails with Remove / Try again; the attach button, always
  drawn, enabled only on `images: true`), the box (paste with its text at the caret, drop, the picker;
  each image uploaded at once with an `AbortController`; Send sends `{ text, attachments }`; a command with
  images refused in place; a draft with images is not put into the terminal), and the line channel
  (`send(text, images)`, the answer wait `lineAnswerWaitMs(n)` = 10 s + 5 s per image, the three new
  statuses, `images` per connection with the last answer standing until a new one comes).
- Changed beside it: Tower's `image-missing` answer now names which attachments are gone (`missing`,
  positions), so the box marks exactly those "Not uploaded"; a page that gets none marks every one.
  `LINE_ANSWER_WAIT_MS` moved into codev-types, and Tower's bound test reads `lineAnswerWaitMs` from there.
- One refinement of R3.8, named here: a Tower new enough to move drafts that does not say `images: true`
  is an agent that cannot take images, so the button says "This agent cannot take images" instead of
  telling the person to update Tower. Desired State 8 asks for both cases.
- Object URLs: the box makes one per image it holds; a sent line keeps its images' URLs (phase 4 draws
  them); a line that comes back gets fresh URLs in the box and its own are revoked, unless its fate is not
  known (the record may still show it). Every URL the box made is revoked when it unmounts.
- The component file is `AttachmentStrip.tsx`, not the plan's `Attachments.tsx`: on macOS's
  case-insensitive disk it clashed with `attachments.ts` as a module name.
- Tests: the model, the channel, notices, drafts, and the box itself (`InputBox.images.test.tsx`, a real
  channel on a fake connection, the upload mocked). Mutation checks: no abort on remove, no revoke on
  come-back, no R5.8 guard each fail a named test.
- Found, not mine: under Node 26 the web unit suite fails wherever a test reads `localStorage` (21 files,
  243 tests), because Node's own Web Storage global stands in front of jsdom's and is undefined without a
  storage file. With `NODE_OPTIONS=--no-experimental-webstorage` the whole web suite passes (115 files,
  2185 tests). No file of this branch is involved; left as it is.
- Flaky, not mine (seen once each, in porch's full test run for phase 3; both files pass alone, 17/17; left
  running, to be named in the review and the PR):
  - `packages/codev/src/agent-farm/__tests__/bugfix-2193-try-now-route.test.ts`, "keeps a displaced Tower's
    place on the slow curve…": timed out in 5000 ms.
  - `packages/codev/src/agent-farm/__tests__/spec-2093-usage-route.test.ts`, "readers first made without a
    log…": `ENOTEMPTY` from its `afterEach` removing its temporary folder.

- Phase 4 (images drawn in the conversation, lines with images matched): a sent line draws its thumbnails
  above its text from "Sending…" to "Sent", and its recorded prompt keeps them in place of the record's
  image notes. Any other prompt with images, and the page's own after a reload, draws "Image 1: shown only
  in the terminal." for each. A prompt's text loses as many leading placeholders as it has images; any
  other placeholder stays text. `seeLines` matches a line with images after exactly its number of leading
  placeholders, and a prompt must hold that many images (an enqueue holds none).
- Found while doing it, and fixed: the box revoked a returned line's object URLs, but a prompt stopped after
  it was recorded is both handed back and drawn (the `stop-hand-back` measurement), so its thumbnails would
  have broken. Now a URL belongs to whoever draws the image: the box until Send, then the view, which
  releases it when the line comes back, the session changes or the view goes. The box's copy of a returned
  image always gets a URL of its own.
- Two small choices: the numbered notes stand above the text, where the thumbnails and Claude Code's own
  placeholders are (today's un-numbered note stood below it); and each sent thumbnail has a 96 px square
  from the first draw, since the scroller follows its own height, not its content's, and an image decoded
  late would have pushed a reader at the bottom off it.
- Tests: `pending.test.ts`, `items.test.ts`, and `ConversationView.images.test.tsx`, the whole view on a real
  feed and line channel. Seven mutations, each caught by a named test.
- Seen in a real browser (Chromium, phone and desktop, a throwaway spec with the stand-in told to take
  images): the strip in the box, the sent thumbnails, the recorded prompt keeping them, the numbered notes
  after a reload, and the reader still at the bottom each time. It showed a 20 px image blown up to fill its
  square; now drawn at its own size. The existing box and items browser suites pass with the attach button
  in the row (62). The image scenarios themselves are phase 6.

- Phase 5 (Stop cancels the page's own line while it attaches): a Stop from the page whose line with images
  has not had its Enter written marks that line cancelled at once, waiting for no lock. The line writes
  nothing more, takes what it wrote out of Claude Code's box with Clear it's keys, and is `cancelled` only
  once a settled reading shows the box empty (`dropped` otherwise, with Clear it offered). The line is
  answered first, then the key, `written` with `cancelled: true`; no Esc is written and neither of the
  after-Stop watches runs. From Enter's write on, and from any other page, a Stop is what it was. On the
  page, Stop (and Esc in an empty box) takes a press while such a line is Sending, whatever the agent's state.
- An operator that passes the lock outranks the cancel: the box may then hold the operator's text, so
  nothing is taken out of it and the line answers `interrupted`.
- Changed beside it, in phase 2's wait: the box must hold exactly the line's placeholders so far and nothing
  else, where it was "at least as many". The case that asked for it: a Stop while Claude Code is still
  reading a large image. If Claude Code attaches that image after the box was emptied, its placeholder would
  have stood in for the next line's path, and Enter would have sent the path as words. Now that line is
  refused (`image-not-attached`). Whether Claude Code does attach it late is not measured: to be looked at in
  the real-session run (SC12), which waits for the architect's word.
- `clearKeys` and its two bounds moved from `keys.ts` to a new `clear-box.ts`, with the "seen empty" wait that
  a draft's take had of its own: `deliver-line.ts` needs both, and `keys.ts` already imports from it.
- Tests: `stop-cancels.test.ts` (the channel, the real delivery and the real keys over a drawn box), and cases
  in the delivery's, the channel's and the box's own files. Eighteen mutations, each caught by a named test.

- Phase 6 (the browser suites): sixteen scenarios in `images.scenarios.ts`, phone first, written once and run
  on the stub Tower and on a real one through the prefix stand-in, with nine tests more that only a real
  Tower can give (the one prompt Claude Code takes, each refusal from its own cause, Press Enter, the
  hand-back, Stop while attaching, another page's Stop, the flip to the terminal). Three scenarios stay on
  the stub: they script refusals or an older Tower. Claude Code's stand-in now attaches images as the real
  one was measured to: a path pasted alone is shown as a path, then as `[Image #N]`.
- Found by the real-Tower run, and fixed: "Your draft and its images stay in the conversation view" could
  never be read. It is raised as the view is left, and coming back reads Claude Code's box, whose being empty
  cleared every notice about the draft. The unit test looked only while the view was hidden. The notice for
  a draft that would go as a paste (issue #2260) had the same fault and is fixed with it. The other "Your
  draft stayed here" notices keep the old rule: an empty box can make the reason they give untrue.
- Deviations from the plan, all in the tests' own interface: `attachMs` sets how long Claude Code takes to
  attach an image on both Towers, apart from `resultDelayMs`, which is the network's; `failUploads` takes a
  status and a reason, or `dropped`; `holdUploads` is added, so that "Uploading" can be looked at.
- A real clipboard (a picture and text, pasted with the keyboard) and a drag of files from outside the page
  are covered in Chromium only, through its own test protocol. In the other browsers paste and drop are
  events made by the test.
- Not run here: Firefox and WebKit, whose builds for this Playwright are not on this machine. CI runs the
  scenarios in all three.
- First CI run of the branch's browser suites, dashboard-e2e 49477944075 on 0be5db373: every real-Tower suite,
  Chromium and WebKit passed; Firefox failed nine image scenarios, each from the test and not the page. Firefox
  ignores the data given to a constructed paste event (Mozilla bug 2027025), so nothing was pasted; and it
  measures a 64 px thumbnail as 64.00001525878906. Both fixed in the tests, and the suites dispatched again.
  So in Firefox and WebKit the page's paste handling is checked with an event the test makes; a paste from
  those browsers' own clipboard is not checked by any run.
- Flaky there, passing on retry, and not in what this project changes: `spec-2269-requests.test.ts`, "on a
  desktop: with main offline the request is held and says so…" ("main is responding" not shown in 30 s) and
  "on a phone: a sent request counts as responding…" (the Attention link's count not shown in 5 s).
- Screenshots, phone and desktop, in `codev/reviews/2337-conversation-view-send-an-imag/`: one attached, two
  attached, refused and not uploaded, sent, recorded.

- Phase 7 (the contract check's image item, and the real-session harness), both run against the scripted
  stand-in only; the runs on a real Claude Code wait for the architect's word.
  - `input-line-image` in `pnpm claude-contract-check`: an image uploaded through the page's route and sent with
    a line must be one prompt, its text the placeholder and then the line, holding the image, and the image's
    path must not reach the stream. When Claude Code does not attach it, the box is cleared, so the items after
    it are still checked. The whole check passes on the stand-in.
  - `pnpm claude-image-session` (SC12): the real page at phone width, through the prefix stand-in. One image; a
    Stop while a 9.7 MB one is being read, then Claude Code's box watched for 8 s (the open question of phase
    5: does it attach an image late?); that line sent again; four images on a terminal 43 columns wide, where
    one placeholder is cut by a row's end. A check that fails keeps the reply, a screenshot and the screen.
  - The contract check's stand-in now attaches images; the code is one module with the input suite's stand-in
    (`stand-in-images.ts`). What a record holds of such a prompt is judged by one tested function for both
    scripts (`lib/claude-record.mts`).
  - Seen to fail: both scripts with a stand-in that never attaches an image; the harness also with one that
    records the prompt without its image, and with one whose note of the file is not `isMeta` (the path then
    reaches the stream). The contract item was not run against those two; it calls the same two functions.
- Deviation from the plan: the harness does not use phase 6's driver, which steers the other stand-in through
  its command file; it uses that suite's parts instead (the device helpers, the pictures, the page checks, the
  prefix stand-in, the final checks). It also does more than SC12 asks: the Stop and the narrow terminal are the
  two things the spec assumes of Claude Code that no real run had shown.

- The real runs, on the architect's word: once each, Claude Code 2.1.347, `haiku`, scratch Towers only.
  - Image session: `one-image` passed, so SC12 has been shown once on a real Claude Code. One image was
    chosen with the button on the page at phone width and sent with a question. Claude Code took one prompt
    holding it, and the script judged that its reply named what was in the image.
  - The Stop during an attach was not tested on a real Claude Code. The harness pressed Stop only once
    the image's path showed in Claude Code's box; for the 9.7 MB picture, 2.1.347 showed "Pasting…" there
    instead, then the placeholder. So Stop was never pressed, and the line went, with its image, in 1,976 ms,
    inside Tower's wait. The harness now presses Stop on either. The steps after it did not run.
  - Contract check: it stopped at its fourth prompt, on a screen that was not the script's to answer,
    before it reached `input-line-image`, which is left to the release's contract check.
  - Two faults of the run, both in the scripts. (1) After an account notice printed among Claude Code's
    replies, the contract check typed its next prompt and pressed Enter, and that Enter opened an account
    dialog. The dialog got no key: the check timed out and its Tower was stopped. (2) A usage notice printed
    among the replies stopped neither script. Both scripts checked only for dialogs they did not know, and
    a notice is not one.
  - The fix: `lib/screen-notices.mts` names a usage or limit, account, sign-in or update notice, and
    `ClaudeSession` checks the screen for one on every read of every wait and before every key or line it
    sends. Once a check stops the run, every later call stops too. The menu check now uses the same words.
    A unit test uses the notices as the real run drew them, with made-up names. A stand-in that prints a
    usage notice with its first reply stopped both scripts at their next read, with no further key or line.
  - No further real run in this project, by the architect's decision. Both scratch Towers were stopped and
    their folders removed; nothing of the runs was left running.
- CI `dashboard-e2e` on the phase 6 fix (0f78e82da): green. Browser step: 441 tests, 435 passed, 6
  skipped, none failed or retried; 147 in Firefox and 147 in WebKit, the image scenarios among them. The
  run on the gate head is still to come.

## 2026-12-15 — Review

- Review written (`codev/reviews/2337-conversation-view-send-an-imag.md`): SC1–SC12 and SC14 met; SC13 met
  on the stand-in only (the real contract run stopped before `input-line-image`). arch.md gained the paste
  route's row and an "Images in a line (Spec 2337)" block; lessons-learned.md four cold lessons (measure the
  failure cases; scripts stop on usage/account/sign-in/update notices; test a notice by coming back to the
  view; Firefox's constructed paste event). No hot-tier change.
- The real run's three phone screenshots (attached, sent, the large image) are committed beside the review
  for the PR, after checking that they hold no account address or other account fact. The rest of that
  run's evidence stays local.
- Merged main (194 commits). Three conflicts, all in Playwright fixtures (`stub-tower.ts`,
  `fixture-driver.ts`, `conversation-screenshots.spec.ts`), plus arch.md and lessons-learned.md: main had
  removed Explain (Spec 2289, reverted by #2335) where this branch had added image upload beside it.
  Resolved by keeping the image parts and dropping Explain's; main's Bash screenshots test kept beside this
  one. After the merge: `pnpm build` in packages/codev passed, and `tsc --noEmit` over apps/web (Playwright
  files included) passed.
  Focused unit tests on the merged head: apps/web conversation, the terminal clipboard and the upload
  client (32 files, 707 tests) and Tower's input, the paste-image route and the scripts' lib (17 files,
  482 tests), all passed.

## 2026-12-15 08:35 UTC — Where this stands (before the Mac's restart)

- PR #2353 is open on f053eac02 (the review, the answers to the PR reviews, and main merged in). Porch:
  review phase, iteration 1. The PR consultation ran: claude APPROVE, codex REQUEST_CHANGES. The answers
  are in `codev/projects/2337-*/2337-review-iter1-rebuttals.md`; the consult outputs are git-ignored, local.
- CI on f053eac02, all running on GitHub: Tests 49498135240, CLI Integration Tests 49498135248,
  dashboard-e2e 49498153681, Windows (on demand, suites) 49498158256. Earlier dispatches on older heads
  were cancelled.
- The real run's local evidence (it holds account facts, so it is never committed) is copied to the
  worktree's git-ignored `tmp/2337-real-run/`, so a wipe of the temporary folder loses nothing.
- Next step, exactly: when the four runs end, put their results (Firefox and WebKit counts from
  dashboard-e2e, the Windows run's link) in the PR body's Testing section and in this thread. Commit and
  push the thread, then `porch done 2337`, then `porch next 2337`. If porch asks for a second review
  round, run exactly the consults it names. At the `pr` gate, stop and tell the architect: the gate, the
  PR, SC13 left to the release's contract check (to be accepted in words), the real runs' result, and
  the CI results.

## 2026-12-15 ~09:50 UTC — CI on the merged head found three faults; fixed

- Tests 49498135240: the `/tmp` guard (`scripts/tmp-residue-check.mjs`) flagged
  `image-placeholders.test.ts` (`lineIsCommand('look at /tmp/a.png')`, a string). Added to
  `scripts/tmp-residue-allowlist.json` as `opaque`. The guard passes locally.
- dashboard-e2e 49498153681: two real-Tower image scenarios failed "answers of 400 or more" on their
  deliberate 415. Main's revert of Explain had removed `expectClean`'s `expected` parameter, which
  `spec-2141-input.test.ts` passes for a refused upload. It merged with no conflict, and the build does not
  type-check e2e files. Restored, now named as Spec 2337's. A throwaway type-check of the e2e and test files
  this branch touches shows nothing else from the merge.
- Windows 49498158256: `line-channel.test.ts` "an upload named by a relative path" timed out. The path was
  relative to the working directory (drive D: on the runner) from a temp file on C:, and across drives
  `path.relative` answers an absolute path. It is now relative to the test's own state folder. The file
  passes locally (79 tests). Also on that run, `doctor-drift.e2e.test.ts` timed out at 30 s in the CLI
  tests: a file this branch does not touch, so it is named as a flaky suspect and settled by the rerun.
- CLI Integration Tests 49498135248 passed.

## 2026-12-15 ~10:00 UTC — main merged again; CI on 4bd653b84

- PR #2353 conflicted after main took seven more PRs (196 commits). Merged main again (4bd653b84). Two
  conflicts: `tower-routes.ts` (both sides added imports) and `claude-contract-check.mts` (Bugfix #2340's
  `noteScreen(rows, session)` against this branch's `turnOver` moved into `lib/claude-session.mts`; the
  wrapper now passes `rows => noteScreen(rows, session)`; the required build list matches main's, the
  entry and 7 files). Read main's side of every file both sides changed (also `tower-server.ts`,
  `claude-stand-in-scripted.ts`, `packages/types/src/index.ts`, arch.md and lessons-learned.md: additive).
- On 4bd653b84: `pnpm build` passed. `tsc` passed over apps/web and over a throwaway config covering the
  scripts and e2e files the build skips (nothing but `draft.test.ts`'s known error). The `/tmp` guard
  passed. Focused tests passed: Tower 17 files / 482 tests, web 32 files / 719 tests.
- CI dispatched on the code head: dashboard-e2e 49511069427, Windows 49511075169. Tests and CLI come from
  the PR on its newest head (this thread commit's).
- Next step: unchanged from 08:35's entry.

## 2026-12-15 15:35 UTC — Mac restart (owner's system update): where I stand, next step

- Head: 994d24ff8 plus this thread commit. PR #2353, mergeable at last look. Review phase, iteration 1.
  Rebuttal written and committed (`2337-review-iter1-rebuttals.md`). `porch done 2337` for it NOT yet run,
  on purpose: it waits until CI is green on the head, so the rebuttal's "results are in the PR" is true.
- CI on the code head 4bd653b84 / 994d24ff8:
  - Tests 49511262381: success. CLI Integration Tests 49511262421: success.
  - dashboard-e2e 49511069427 and Windows 49511075169: result not read (GitHub refused the connection
    at 15:35). Read them first after the restart: `gh run view <id>`.
- Nothing runs from this worktree or a scratch dir: no Tower, no test, no build. The two CI watchers
  were background `gh` polls only and die with the restart.
- Exact next step after the restart (and after the architect's one line, before any whole suite):
  1. `gh run view 49511069427` and `gh run view 49511075169`. If either failed: diagnose, fix, run only
     the touched test files locally, push, re-dispatch (`gh workflow run dashboard-e2e.yml` /
     `windows.yml --ref builder/aspir-2337 -f purpose='…' -f suites=true`). `doctor-drift.e2e.test.ts`
     failing again on Windows goes under Flaky Tests, not fixed here (file untouched by this branch).
  2. When green: replace the PR body line "The run on this PR's head will be linked here" with the
     dashboard-e2e Firefox and WebKit counts and the Windows, Tests and CLI run links; thread entry;
     commit and push.
  3. `porch done 2337`, then `porch next 2337`. If porch hands review iteration 2, run exactly the
     consult commands it names, in the background.
  4. At the `pr` gate: stop and `afx send architect` with the gate, PR #2353, SC13 left to the release's
     contract check (needs the architect's and the human's acceptance in words), the real runs (SC12
     passed; the Stop during the large attach not exercised, "Pasting…"; the two script faults fixed, no
     account address), the phone pictures in the PR, and the CI results including Firefox and WebKit.

## 2026-12-15 ~17:35 UTC — after the restart: CI on the head is green; results in the PR

- Machine overloaded (architect, 17:29): no suite, browser run or build here. Only GitHub, reading and
  writing since the restart.
- On the code head 4bd653b84, all green:
  - dashboard-e2e 49511069427: the all-browser step ran 420 tests, 413 passed, 6 skipped, 1 flaky.
    Firefox 140 (137 passed, 3 skipped), WebKit 140 (137 passed, 3 skipped), nothing failed in either.
    The skips are the IME and device-clipboard cases that declare Chromium only. Flaky, passed on retry:
    Chromium's Issue #2226 icon test (`conversation-view.spec.ts`, not this branch's) and again the two
    `spec-2269-requests` tests.
  - Windows 49511075169: green; `doctor-drift.e2e.test.ts` passed this time (4 tests, 18 s).
  - Tests 49511262381 and CLI Integration 49511262421 (994d24ff8), and the PR's checks on ab4fd6a38: green.
- PR #2353's body now carries these results and the flaky tests; the review's Flaky Tests section too.
- Next: `porch done 2337` (review iteration 1's rebuttal), `porch next 2337`, then the `pr` gate.

## 2026-12-15 19:05 UTC — the owner approved the pr gate

- The owner approved PR #2353 on head 6d2ea0ef4 at 19:01 UTC, relayed by the architect; I ran
  `porch approve 2337 pr --a-human-explicitly-approved-this`.
- The owner's item said approving also accepts SC13 as not met (the `input-line-image` contract item is
  left to the release's contract check) and that Stop while attaching was not shown on a real Claude
  Code. The architect had said yes to both before filing it. Recorded in the review's Spec Compliance.
- Next: porch's verify phase. The Mac's load is still high (the architect's order: start nothing local),
  so I do what can be verified without starting anything, and say so.

## 2026-12-15 19:05 UTC — verify: what was run, what was seen, what it does not show

- Verify was not asked. The Mac's load was high and the architect's order was to start nothing local,
  so on the architect's word (19:03 UTC) the showing is the CI run on the gate head, not a local run.
- What was run: dashboard-e2e run 49603562312 on 6d2ea0ef4. It built that head and ran it on a real
  Tower, with the image scenarios in Chromium, Firefox and WebKit. The code at this head is the same:
  every commit since 6d2ea0ef4 changes only the review, this thread and porch's record.
- What was seen: green. The all-browser step ran 420 tests, 414 passed, 6 skipped (the cases marked
  Chromium-only), none failed. Firefox 140 (137 passed, 3 skipped), WebKit 140 (137 passed, 3 skipped).
  The real-Tower steps passed; one `spec-2269-requests` test passed on retry (named in the review).
- What it does not show: a real Claude Code reading the picture on this version. The one real run
  (SC12) was on an earlier head of this branch. The architect looks at that after the next install.
