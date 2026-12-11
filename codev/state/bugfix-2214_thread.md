# bugfix-2214 thread

Issue #2214: a message held because a panel is open in the agent's app should say so, and say how
to close it.

## 2026-12-10 investigate

Setup: worktree had no node_modules; `pnpm install --offline --frozen-lockfile` (local store,
nothing downloaded), then built types, core and sdk for vitest. No Tower, live or scratch, touched.

Reproduced in-process: an agy-shaped task-list panel fed to a headless terminal (alternate
buffer, bold `>` transcript echoes on rows 1 and 4, full-width list rows in one colour, a short
count line, a bold hint line, cursor on the last row at column 1: the shape of #2199's masked
record) classifies `busy:no-composer-marker` under the agy profile. What each surface says today:

- Tower log (`formatLivenessWarning`): "recognized app, but its composer was not found on screen;
  its classifier profile has likely drifted (check for a TUI update)".
- Owner notice (`formatOwnerNoticeBody`): "CANNOT VERIFY … a drifted TUI profile, a torn frame …
  'afx interrupt <id>' clears a stuck composer".
- `afx inbox show`: "no composer marker on screen at all (a boot/wrapper screen, a drifted app
  profile …)", remedy: open the terminal so it redraws.
- `afx status`: "a stuck composer may be starving delivery … afx interrupt <id>".
- `afx machine agents`: not under "Needs a person" (only recognised Claude Code dialogs are
  served `needs-input` by Tower).

Root cause: the gate's `no-composer-marker` detail covers several screens (boot/wrapper screen,
drifted profile, torn replay, and an app showing its own panel in place of the input row), and
every surface words it as the defect class. Nothing separates "the app is showing something
other than its input row" from "the profile no longer reads the app".

Plan for the fix (the issue's four points):
- One detector in render-gate: the gate finds no composer, the viewport is not blank, and no row
  is an input-row candidate (marker text on the cursor row for a cursor-anchored profile, any
  marker text otherwise). An input row that is there but fails only its colour or weight (agy
  1.5's re-theme, #2015) keeps the drift wording. No panel is recognised by name; no anchor added.
- The settle is the existing liveness threshold: the drainer's per-agent not-clean streak at or
  past 10 checks. Read live on each request, never stored, so the wording goes when the input row
  comes back or the hold ends.
- One sdk constant words it; every surface calls it. `busy:no-composer-marker` stays the reason.
- Tower sends no key; the redraw nudge is untouched.
- Surfaces: liveness log line (also when the app is idle: a panel needs a person whether or not
  the app is producing), owner notice, `afx inbox` (a flag on `/api/inbox` rows), `afx status`
  (a flag on `heldReasons`), `afx machine agents` (served `needs-input`, screen id carried by the
  peer read as the recognised dialogs' ids are).

Scope: roughly 300-400 lines with tests across sdk, types, render-gate, delivery/wiring, routes and
three CLI commands. At the top of BUGFIX's guideline, but the fix is prescribed in the issue.

## Fix phase (2026-12-10)

- One place words it (`PANEL_OPEN_WORDS` in the sdk's `hold-verdict.ts`), and each surface calls it:
  the sender's notices, `afx inbox` (list and show), `afx status`, `afx machine agents` under
  "Needs a person", and Tower's LIVENESS line. `afx send`'s own held answer says it too.
- The fact is read live (`panelOpenFor`, mailbox-wiring): the mail has been held
  `busy:no-composer-marker` for 10 consecutive passes, and the screen copy shows text with no row
  where an input row would be (`showsAppWithoutInputRow`, render-gate). Nothing is stored. The
  reason is unchanged, no panel is recognised, no key is sent.
- Corrected while testing: the first cut used the existing not-clean streak, which counts every
  hold reason and outlives dismissed mail. Ten passes held on a person's draft plus one torn frame
  would have shown the words. It now counts only consecutive `no-composer-marker` passes, which
  also lets the log line fire for a panel opened under a message already held on a draft.
- A marker on the cursor row in a colour no profile lists stays worded as a drift (#2015).
- Limit: an app with a profile whose screen holds other text and no input row for 10 passes (it
  exited to a shell prompt, say) gets the same words. No panel is recognised by name, as ruled.
- Checks: six deliberate breakages of the fix each fail the new test. sdk 595 passed; codev build
  clean; codev suite 14,756 passed, 1 failed: `spec-1229-merge-task.test.ts` "a local head that is
  not a full commit id gives no merge command" timed out at 5 s, and passes alone (22 of 22).

## PR phase (2026-12-10)

- PR #2215. CMAP on the first head: codex APPROVE, claude APPROVE with four notes, all fixed:
  the liveness alarm could be lost when an unverified screen's reason alternated (it now counts
  consecutive unverified passes, whatever the detail, and the panel's own run besides); the
  comment on how an open panel and a porch gate are served; the live test ran against the
  drainer's real timer; two type comments.
- Ran the built Tower on a scratch state, port and socket directory with a stand-in agent, and the
  real `afx send`, `inbox`, `status` and `machine agents`: the old words before the threshold, the
  panel words on each after it, the held message delivered by itself once the stand-in drew its
  input row, and the words gone. Nothing left running.

## Architect's integration review: REQUEST_CHANGES (2026-12-11)

- The finding holds: both picker captures in the gate's fixtures have a selected row that begins
  with the marker's glyph, so the gate reads them `no-region-end`, and the fix answered only
  `no-composer-marker`. My invented Claude picker had no such row, which hid it. (`codex-picker` is
  a real capture; the fixtures' README says `claude-picker` is modelled on it.)
- Ruling: change what the words claim. Tower cannot tell a panel from a picker, a changed look or an
  app that exited to a shell, so the words must be true of all four.
- Built: the detector (`showsAppWithoutInputRow`) is gone, and `render-gate.ts` is as on main. The
  fact is now only "unverified for 10 passes in a row, for either reason, and unverified now"
  (`noInputBoxFor`). Every name that said "panel open" says "no input box".
- "Esc *usually* closes it": on some dialogs Esc cancels or exits, so the plain claim was not true
  of all of them.
- Consequence: a real change of look is now worded this way too, on every surface, where it was
  "likely drifted" in the log alone; and it is raised for an idle app as well.

## Architect's second integration review: REQUEST_CHANGES, three findings (2026-12-11)

All three hold.

1. The workspace view labelled the new state "At a dialog", because it labels every needs-input of
   kind `dialog` so. It now says "No input box found", with the full words on hover, in the same
   place beside a porch gate. The kind stays `dialog` and the screen id tells the two apart: a new
   kind would make an older Tower refuse a whole agents page, since its read check knows four kinds.
2. The summary was 400 characters against a limit of 200. It is now one short line
   (`NO_INPUT_BOX_SUMMARY`), and `afx status`, `afx machine agents` and the hover word the screen id.
   A test holds every served screen to the limit.
3. `no-profile` passes counted towards "for a while". The alarm still counts them; the words count
   only passes that found no input box, in a row. When the alarm's run is mixed, its log line says
   only that Tower could not verify the screen, since "for a while" would not be true yet.

Met on the way: `apps/web` `MachineView.test.tsx`, "mounts the view once, into its three panels",
fails on this machine every time, also with main's copies of the files I changed. CI passes it.

## The architect's acceptance, and the owner's word (2026-12-11)

- The architect accepted the three fixes on `2fb658995`. Claude's review of them had found that an
  idle app's mixed run raised an alarm main does not raise, and that no test covered the words going
  as soon as the input box is drawn; both were fixed first.
- Known and left: once a hold has escalated, `afx status` prints the sentence twice, under the
  agent's row and in the held-messages list.
- The owner approved the `pr` gate (decision main-226, approve = merge). Main was 56 commits ahead;
  merged cleanly, and every suite passed on the result (codev: 14,860 passed).
