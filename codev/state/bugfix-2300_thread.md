# bugfix-2300: `afx send --interrupt` and what is on the screen after its Ctrl+C

## Investigate

- **Reproduced at the route, on recorded Claude Code screens** (no Claude Code started): with `/config` or
  `/rewind` open, or a permission dialog up, the unfixed Tower writes Ctrl+C, the message and Enter, answers
  "delivered" and marks the row so. With `--force` it writes all three into the account dialog, where Enter ends
  the session. Eight of the new cases fail before the fix.
- **Root cause**: the interrupt is one locked write decided on one look taken *before* the Ctrl+C
  (`tower-routes.ts`, the `interrupt` branch). That look knows only the screens a person answers (first run, the
  account dialog, another choice dialog), not a panel or a permission dialog, and nothing looks again after the
  Ctrl+C, which is what changes the screen. The row is claimed `delivered` before anything is written. `--force`
  skips even the one look.
- **One hold of the terminal's lock, not two.** `afx interrupt` (#2290) writes its Esc and its Enter in two holds.
  Two such holds here would let a second interrupt's Ctrl+C go straight after the first one's, and two in a row
  make an idle Claude Code exit. So the Ctrl+C, the look and the message stay one submission.
- **An app Tower has no profile for** (anything but Claude Code, codex and agy) has no input box Tower can read, so
  by the issue's words alone it would get the Ctrl+C and its message would be held. The architect ruled otherwise
  (2026-12-14), and the fix follows it: never the Ctrl+C without the message where Tower can know beforehand, and
  the one way to write to such an app stays, behind an explicit choice of the sender's that the refusal names.
- The render gate and `composer.ts` are not changed: a sibling (#2310) works on those.

## Fix

- **Two looks, one hold of the lock** (`servers/interrupt-enter.ts`, `writeInterrupt`). Before the Ctrl+C: an input
  box, or a permission prompt or question (which the Ctrl+C declines), else nothing at all is sent and the command
  fails saying why. After it: an input box, in the same step as the write, else the message stays in the inbox and
  goes on as an ordinary one, and the command says that the Ctrl+C went and why the message did not. Both looks are
  the reading #2290 made; nothing new recognises a panel.
- **`--force`** with `--interrupt` now means one thing: write without looking, to an app Tower has no profile for. On
  the three with profiles it changes nothing. For `afx interrupt` and `afx refresh` it is as before.
- **The row** is made `held` with the Ctrl+C and marked `delivered` only once all of the message is written. No
  delivery can write it meanwhile: deliveries decline a terminal whose lock is taken.
- **Found on the way**: an interrupt that gave up waiting for a long delivery counts as having raced it, and that
  delivery is then sent again. An interrupt can now end up writing nothing, so it is counted in the step that writes
  its first byte; otherwise a refused interrupt would have had a message delivered twice.
- **A delayed `--interrupt`** leaves its Ctrl+C out where its message could not follow.
- **What stays possible**: the Ctrl+C alone, when the screen after it has no input box within a second (a prompt still
  up, a dialog drawn meanwhile, someone typing). Tower cannot know that beforehand; the command says so.

## Checks

- Without the fix 19 of the cases fail; with it the whole unit suite and the build pass.
- The first full run failed only in `bugfix-1871-cloud-identity.test.ts`, which waits on file-change reports that are
  slow on this machine. Taken from #2294's branch, on the architect's word: the commit that makes that file fire its
  watcher itself (test file only).
- The architect agrees with the one case kept (the Ctrl+C at a permission prompt) and asked for two things: a test
  of what becomes of the held message (it goes by the ordinary gate, once, when the box is back), and one look at
  what a real Claude Code draws after that Ctrl+C, after the reviews.

## The real Claude Code, and Esc at a prompt

- **Both reviews approved**, Codex after one fix: the interrupt was counted as racing a delivery before the terminal
  had taken its Ctrl+C.
- **The one look at the real Claude Code (2.1.347) broke an assumption of this fix.** One Ctrl+C does not decline a
  permission prompt: its footer says "ctrl+c again to cancel" for 800 ms and the prompt stays up. The fix was safe
  there (nothing typed into the prompt, the message held, the sender told), but it unblocked nobody. The recording is
  a fixture now, `permission-ctrl-c`. The scripted stand-in had declined on one Ctrl+C too, which is why the
  rehearsal passed; it now does what the real one does.
- **The architect's ruling (2026-12-14)**: at a permission prompt or a question Tower writes Esc, the key the prompt
  names, then the message once the box is back; never a second Ctrl+C; the Esc only when the look right before it
  still shows that prompt; the words say Esc.
- **The screen alone does not show that it is a prompt.** The reading takes any screen ending in "enter to select ·
  esc to cancel" for a question, and panels can end in just that (the scripted stand-in
  draws `/theme` and `/resume` so; no recording of those two is in the tests). An Esc on that reading would go into
  a panel, the fault of this issue. Without a second way of recognising a panel: the Esc also needs Claude Code's own
  report, through its hooks, that it waits on a permission or a question. In the recording that report came 91 ms
  after the prompt was drawn. Without it the screen counts as a panel and nothing is sent.
- **Esc leaves a draft in the box, Ctrl+C does not.** So after an Esc the message goes only onto an empty box;
  otherwise its Enter would send somebody's draft with it. The message then waits, and the command says why.
- **Second round of reviews.** Claude: approve; Codex: request changes, for the checks still to run, nothing in the
  code. Taken from Claude's comments: a delayed `--interrupt` looked once and still sent its Ctrl+C when that look
  could not read the screen, the one exception to the rule here; it now takes the same look as the immediate one. An
  existing test had been passing on that gap (its screen double carried no input time) and now expects no key.
- **The second real run, on the final code (Claude Code 2.1.347): it works.** At the permission prompt Tower wrote Esc;
  within 100 ms Claude Code showed "Interrupted" and its empty box; the message went in and Claude Code answered it.
  Tower said "delivered" after 373 ms, the declined command never ran, and nothing was left running. The recording is
  the `interrupt-permission` fixture. A question (rather than a permission) was not tried on the real one.
- Full suite and build on the merged code: pass.
- **Merged main with #2297**: its guard (no unit test writes a new executable) passes here; this branch adds none.
  `bugfix-1871-cloud-identity.test.ts` is unchanged on main, so the commit taken from #2294's branch stays.
- **Third round of reviews, on the merged code: Codex approve, Claude approve.** Taken from Claude's comments: one
  stale comment in `session-submit.ts`, and three costs now named in the PR (the lock held for the looks, a
  dropped write sent again, two development scripts that may now be refused).
- Windows and the dashboard browser suite passed before the last merge of main, and run again on the final head.

## Three more merges of main, and the checks

- **GitHub's Unit Tests failed once, on a check of my own making**: the send end-to-end test made its socket folder
  under a bare `/tmp`, which the `/tmp` check refuses. It now takes one under the shared socket root
  (`socketTempRoot()`). Nothing else failed.
- **Merged main with #2318**: clean.
- **Merged main with #2317 (the panel fix of #2310), which shares `interrupt-enter.ts`.** One conflict, in its import
  lines only: #2317 moved `cursorInBox` from the composer to the render gate, and this branch had added an import on
  the next line. Both kept. The panel reading changed under this fix (the render gate now says a command echoed above
  an open panel is no box); every test of this fix and of the reading still passes.
- **On that head every check passed at its first attempt**: Windows, the dashboard browser suite, and all of the
  PR's.
- **Then main merged #2316 (Spec 2289)**, which conflicted in `conversation/tower.ts`: both add a new function in
  the same place (`askReported` here, its explain handlers there). Both kept; no other line touched. After each of
  the two merges: type check clean, and the 876 tests of the ten files the changes share pass.
- **On the next head every check passed at its first attempt too**, and the full suite and build passed here
  (17,760 tests). **Then main merged #2324 (Spec 2299, tracking a request)**, which conflicted in the SDK's
  `tower-client.ts`: one import line, where both add names. Both kept. It also overlaps this branch in twelve files
  that merged on their own (the afx skills and docs, `cli.ts`, `tower-routes.ts` and its test); there it adds
  Attention tracking and touches nothing of `send`. After the merge: build and type check clean; 755 tests in the
  overlapping files (this fix's, `tower-routes`, Attention's, Spec 2299's) and 87 in the SDK's pass.
- **A trap with the skill hashes on a merge**: the generator reads the git history from `HEAD`, so run before the
  merge is committed it leaves out main's new versions of a skill and drops their hashes. Run it again after the
  merge commit; then it only adds the merged skill's own hash.
- That trap was already a lesson: Spec 2269 recorded it in `lessons-learned.md`, and I had not read it before
  merging. No second copy; the PR's Lessons section says so. The architect filed the fix as #2339 (the generator
  refuses while a merge is in progress), its own issue, so this head and its runs stand.

## At the gate, and main once more

- The `pr` gate is requested. The architect holds it until a head is green everywhere on its first run: the last one
  lost its macOS job to a build that ran out of memory (#2332), not to a test.
- **Merged main with #2333 (that fix), #2341 (Explain removed), #2329 (Spec 2320) and #2328 (the build shown).** One
  conflict, in `conversation/tower.ts`: `askReported` kept, the explain handlers gone, as on main. The merge was
  committed first and the skill hashes regenerated after it, as their own commit: none of main's dropped, one added.
- **Spec 2320 meets this fix at the terminal's lock.** Tower can now answer Claude Code's account dialog itself,
  holding the lock for up to 5 s. An interrupt waits for that holder in full and then takes its own look, and at that
  dialog it is refused as before. Read in the code and its comments; no test runs the two together.
- Type check clean; 978 tests pass in the 17 files the merge touches (this fix's, `tower-routes`, the lock's, the
  account dialog's, the conversation's keys and reading). The whole suite is left to CI.
- **The owner approved the `pr` gate** (2026-12-15, relayed by the architect); `porch approve` recorded it.
- **Main taken once more before the merge**, with Stuck (#2330), the cleanup fix (#2348) and #2351. One conflict,
  in `scripts/claude-live-captures.mts`: Stuck's `permission-refused` scenario and this fix's `interrupt-permission`
  added side by side; Stuck renamed `answered` to `answeredAt`, and both checks at the turn's end now use its name.
  Merge committed first, then the skill hashes as their own commit (none of main's dropped, one added). The
  script is in no type check; checked by hand, it adds no error of its own. Type check clean; 915 tests pass in the
  17 files the merge touches, Stuck's and the recorded screens' among them. This is the thread's last entry.
