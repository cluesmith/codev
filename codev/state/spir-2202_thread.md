# spir-2202 thread — one terminal, many viewers, one size

## 2026-12-10 — spawned, brief received

Architect brief (main): measure and reproduce first, on a scratch Tower with two browser pages of
different sizes on one terminal and an agy-shaped full-screen stand-in; name any second cause
before the design is fixed. Then a short, plain spec around the issue's direction. Review trial:
one round on spec, one on plan, none per step. Stop at spec-approval.

### Code read so far (what sends a size today)

- Tower: `tower-websocket.ts` applies every `resize` control frame as it arrives; REST
  `POST /api/terminals/:id/resize` does the same (`afx attach`'s path). No viewer identity.
- Dashboard `Terminal.tsx`: sends its size on socket open, after the replay is painted, on every
  local fit that changes cols/rows (ResizeObserver, visibility, layout settle), and on the
  refresh button. Hidden tabs are `display:none` and skip the fit, but on a reconnect they still
  send the size they last fitted (stale).
- VS Code `terminal-adapter.ts`: sends on connect, on every `setDimensions`, and an rows-1/rows
  nudge on connect (if blank) and on window refocus (opt-in setting).
- `afx attach`: SIGWINCH → resize through Tower REST, or straight to the shellper.
- Tower itself: `nudgeRepaint` (#2164) shrinks by a row and restores to the requested size.
- The render gate's mirror follows the applied size (#1482) — unaffected by who asks.

### Measured on a scratch Tower (port 14222, own agent-farm and socket dirs, invented workspace)

Two headless Chromium pages on one shell, running an Ink-style stand-in (full-width frame in the
normal buffer, redrawn in place by erasing its last N lines: the shape of agy/claude/codex). Each
page's sent `resize` frames were recorded, and Tower's size sampled every 100 ms.

- Opening a window takes the size: A (1400 px) held 177x60; B (700 px) opened and Tower went to
  87x30 within 50 ms.
- A window's re-fit takes it back: A's viewport changed by 20 px, Tower went to 174x60.
- Typing does not take it: a key in A left Tower at B's 87x30.
- A reconnect takes it: A's socket dropped and reopened; A re-sent 177x60, Tower applied it.
- A hidden pane takes it: B's pane set `display:none` (an inactive tab), socket dropped, B
  reconnected unseen and re-sent 87x30; Tower applied it.
- A phone (390 px) opening squeezed the agent on the desktop to 47 columns.
- The window narrower than the size shows exactly the owner's picture: each frame line wraps,
  the erase-N-lines redraw misses the wrapped halves, frames stack over each other.
- Second cause, confirmed: the replay is drawn at the size at the time (177 cols) and written into
  the new window's own grid (69 cols), so its history stays garbled even after that window takes
  the size and the app redraws its current frame correctly.

Not reproduced separately: "one word per line" and "first letter in the last column". Both fit a
very narrow holder and a line wider than the window, respectively; the repro did not hit them.
tmux check: `tmux 3.5a` default `window-size` is `latest` (the most recently active client).
VS Code check: `Pseudoterminal.onDidOverrideDimensions` can pin a smaller size, never a larger one.

## 2026-12-10 — spec review round (codex, claude: both REQUEST_CHANGES)

Every point taken; nothing rebutted. The ones that changed the design: `afx attach` gets a clean
release and a 10-minute lapse (Tower can't see it leave); a REST resize without `viewer` leaves
nobody holding; any `resize` takes the size when nobody holds it (no "first on a connection"
special case); size nudges are the holder's only, and Tower nudges the app itself when it can't
give a snapshot; history re-wraps after a shrinking take (one PTY can't avoid it). Every holder
event is named, told and logged. Sizes are bounded; labels come from a fixed list.

## 2026-12-10 — at spec-approval (owner decision main-215: approve / no-click / hold)

Architect's notes for the plan: (1) rule 9 leans on the #2164 repaint nudge, whose arming PR 2200
(issue 2199) is changing now: read it before planning around it. (2) PR 2172 (conversation view,
unmerged) hides the terminal pane while Conversation shows and promises no resize meanwhile: the
hidden-window rule must cover that pane too.

## 2026-12-10 — spec approved (owner, main-215), plan drafted

Owner's word relayed by main: approve; a click or tap into a terminal takes the size. Recorded in
the spec. Plan: four steps, Tower holder + endpoint first, then dashboard (with the Playwright
suite on a scratch Tower), then VS Code, then afx attach. PR 2200 rewrites the #2164 nudge's arm,
so rule 9's redraw is a new method beside the nudge sharing only its shrink-and-restore step.
PR 2172's `covered` pane counts as hidden. pty-manager's own WS server has no production caller,
so it is left alone.

## 2026-12-10 — plan review round (codex REQUEST_CHANGES, claude COMMENT)

Taken: click/selection/window-refocus all take (pointer-down capture, window focus + activeElement);
`take` carries `reason` so focused vs asked is measurable; kind+resume composed with
URLSearchParams; REST 200/404/409 kept and tested; scrollController's safeFit gated and the
onResize echo removed (sizes go out only as an explicit fit report); attach release awaited
before process.exit with a 1 s bound. Not taken: splitting step 1 (the architect asked for few
shippable steps; its pure half changes nothing visible alone).

## 2026-12-10 — at plan-approval (owner decision main-217: approve / hold)

Architect agrees step 1 stays whole. Two things to carry whatever the ruling: (1) terminals are
platform code: dispatch the Windows workflow on the final head and link the run in the PR;
(2) the VS Code "checked once by hand" step can't be done here (builders don't start the IDE):
the PR names it NOT checked, with what the adapter's unit tests do cover. The plan text gets
both once the gate is decided.

## 2026-12-10 — plan approved (owner, main-217); step 1 (tower_holder) built

PR 2200 still open at the start of step 1, so built on main as is. Holder lives on PtySession
(`session.sizes`); Tower derives kind/label (viewer-label.ts) and passes strings in. `settledSize`
reports the size a nudge restores to while one is in flight, so a window opening mid-wiggle is not
told the wiggled size. Adoption is reported on any re-attach with a mirror seed (and on a corrected
belief); with PR 2200 that condition becomes `options.adopted`. The nudge's restore half is now
`restoreAfterWiggle`, shared with the new `redrawForViewer` (no arm). Snapshot fallback with
`no-mirror` (nothing ever drawn) is not a fallback for the redraw.
Architect note for the next main merge: PR 2205 (issue 2203) removes the toolbar's select hint from
Terminal.tsx (selectHint state and prop, the onWriteParsed watcher feeding it). When resolving
conflicts there, bring none of it back.
Flaky (pre-existing, unrelated): `bugfix-1267-launch-loop.test.ts` > "the switch to fresh is
sticky…" timed out at 5000 ms in the full suite (load ~15–20); 7/7 alone. Left running; named here
and in the review.
Porch's step-1 test check timed out at its 900 s limit (full suite ~16 min at load 15–26, with other
builders' suites running); in that run `bugfix-2118-local-install.test.ts` lost 2 cases to the 5 s
default (6/6 alone, 9.7 s). Added to issue 2076. Retrying the check once.
Architect's ruling on the 900 s limit: raise it locally, uncommitted. `.codev/config.json` in a
builder worktree is a symlink to main's file, so the override went into my own gitignored
`.codev/config.local.json` (porch.checks.tests.timeout_ms = 1800000). To remove before the PR;
issue 2207 carries the permanent change.
Architect then set 1800000 in main's .codev/config.json (read by every builder through the link);
my config.local.json key removed again, the file back to what it was.

## Step 2 (dashboard), in progress
Step 1 passed porch's checks on the third run (build 46 s, tests 906 s at the 1800 s limit).
Step 2's code is committed as a work-in-progress commit at porch's context-refresh boundary:
Terminal.tsx draws the real size when another window holds it (font down to 8 px, then scrolling;
smaller sizes at the normal font, top-left), the size line with its button, takes on
click/tap/focus, reports only while seen, legacy mode for an older Tower. Verified so far: web
tsc, codev tsc, viewer-label 16/16, Terminal.size-holder + terminal-sizing + Terminal.reconnect
40/40 (locally with NODE_OPTIONS=--no-experimental-webstorage: Node 26's own localStorage breaks
every web Terminal test without it). Not yet run: the full web suite, the Playwright suite
(spec-2202-size-holder.test.ts) on a scratch Tower.

## 2026-12-10 — step 2 (dashboard) verified in a browser
After a context refresh. The full web suite found 10 failures, all in
`Terminal.fit-scroll.test.tsx`: its xterm mock had no `options`, which the layout now reads (a
real xterm always has them). Mock fixed; suite green.
The Playwright suite (`spec-2202-size-holder.test.ts`) ran for the first time on a scratch Tower
(port 14101, own state and socket dirs) and now passes: 8 of 8 consecutive runs after the last
change, ~7 s each. What its first runs taught:
- The holder's own settling re-fit at open is recorded as `resized`: accepted, and the
  "A's window changes" step now waits for the size to move rather than for `resized`, which a
  run had already seen (that race failed 1 run in 6).
- **A narrowing leaves part of the stand-in's previous frame above the new one, in every
  window, the holder's included.** A 177→174 or 174→81 narrowing re-wraps the old frame into
  twice the rows, and the stand-in, like Ink, erases only as many lines as it drew. The holder
  and the window that does not hold the size show the identical screen (the suite compares them
  row for row), the newest frame whole; this is what one terminal narrowed by hand shows. The
  spec's rule 8 allows the history re-wrap; its criterion "after it takes the size … no stacked
  frames" holds only for the current frame. Named here and in the PR. The one-frame check stays
  where nothing narrows: a window opened while another holds, a dropped and resumed socket.
- On a phone the size line was cut to "Sized by Chrome on macOS (174×…": the label and the size
  are now separate parts, and only the label is cut short.
Mouse: a link click opens in the shrunk window (and takes the size), a selection works, the
phone draws the wide size at 8 px and scrolls. Screenshots in
`codev/reviews/2202-one-terminal-opened-in-two-win/` (terminal only, no paths).
Deviation from the plan: the "may this pane fit?" decision is in Terminal's layout, which
`safeFit()` calls (ScrollController now takes any `fit()`), not inside `safeFit()`; covered by
`Terminal.size-holder.test.tsx` (ResizeObserver, visibility, refresh never re-fit a non-holder).
After the runs: no stray process from this worktree; the scratch dirs removed.

## 2026-12-10 — step 3 (VS Code)
After a context refresh. Main asked about issue 2210 (Refresh cannot make the app redraw when
the window's size equals the terminal's). Answer: not in this PR. Step 2 is closed, and the fix
needs a window-to-Tower `redraw` frame that the approved spec does not have. It should be a
follow-up bugfix built on `PtySession.redrawForViewer()`. Main agreed: it comes right after
this PR.
The adapter says `?kind=vscode` and keeps the panel's size apart from what it draws. It never
keeps or sends the size VS Code reports back while an override is active. When another window
(or none) holds the size and the real size fits the panel, it draws it
(`onDidOverrideDimensions`); a bigger one wraps (VS Code's limit). A status-bar item ("Sized by
Chrome on macOS (177×60)") shows while the active Codev terminal does not hold the size and the
sizes differ; its click and the new command *Codev: Use This Window's Size* send `take`
(`asked`). Becoming the active terminal while VS Code is focused, and VS Code regaining focus,
send `take` (`focused`). Only the holder nudges (#1047, #1052). The replay is written at the real
size when it fits, the holder's included, and the panel's size is reported only after the last
chunk. A Tower that sends no `size` gets today's behaviour, and there the command sends a plain
resize.
The `size`-frame check moved to codev-types (`isTerminalSizePayload`), so the dashboard and VS
Code use one function. VS Code unit suite 2141 passed (1 skipped), web Terminal tests 138 passed (1 skipped); every new
behaviour was mutation-checked (each test fails with its line of the adapter removed). Not checked
by hand: builders do not start the IDE here. Whether VS Code reports the overridden size back
through `setDimensions` is unverified. The adapter works either way, except in one case: a panel
resized to exactly the drawn size while drawing it reads as the echo and is not recorded.

## 2026-12-10 — step 4 (afx attach)
After a context refresh. `afx attach` and `afx manager attach` now name themselves to Tower by an
id per run (`<pid>-<12 hex>`) and send it on every resize: `{cols, rows, viewer, kind: "attach"}`.
Tower holds the size for `attach:<id>`, an id no connected window can have (the colon is outside
the id alphabet). Start and window resize take the size; typing takes it again at most once a
second, only for what the person typed (the same `isPersonInput` Tower uses for windows, so a
DA/DSR reply or a mouse report from the local terminal does not count). A typed take never
resizes the shellper directly, and typing sends nothing while Tower does not hold the session.
Leaving (Ctrl-\, the session ending, the connection closing, and also a connection error) tells
Tower with `DELETE /api/terminals/:id/viewers/:viewer`, after every take still queued, waiting
at most 1 s in all, then exits. Nothing is sent when no take ever reached Tower (the direct
fallback). A release Tower did not confirm prints one line saying the hold lapses within 10
minutes. A hold never released lapses 10 minutes after its last take (`lapsed`); any window's use
takes it before then. A take by the attach that holds, at its current size, only renews the ten
minutes, with no event, frame or log. Its own window resizing is `resized`; a take from not
holding is `asked` (the spec puts REST under `asked`, so typing under attach is logged as
`asked`, not `typed`).
Deviations from the plan: the error path releases too (the plan named the three clean ones);
`attachResizer` now returns `{resize, typed, leave}` instead of a bare function, so takes and the
release share one queue. REST `kind` other than `attach`, or `kind` without `viewer`, is a 400.
Not handled: closing the terminal window (SIGHUP) is not a clean detach; that hold lapses.

## 2026-12-10 — review phase
After a context refresh. Merged origin/main: PR 2200 (issue 2199) had landed, so `attachShellper`'s
fifth argument is now options, and the `adopted` size event reads `options.adopted` instead of
`mirrorSeed !== undefined`. One conflict in `pty-session.ts`: PR 2200's nudge arm state
(`_repaintNudge`) and skip reasons kept, with this branch's `restoreAfterWiggle` and
`redrawForViewer` beside them. PR 2205 removed the toolbar's select hint; none came back. PR 2172 is
still open, so `covered` is not wired. After the merge: types/codev/web tsc clean; the 13 terminal,
Tower, attach and nudge test files 681/681 (including bugfix-2199-nudge-arm); web Terminal,
sizing and scrollController tests 183 pass, 1 skipped.
Review written (`codev/reviews/2202-one-terminal-opened-in-two-win.md`); arch.md has a new
"One size, one holder" subsection and the redraw text now says only the holder nudges; three
lessons routed cold.

## 2026-12-10 — PR 2213, review round 1 (codex APPROVE, claude APPROVE)
Claude's five non-blocking findings: three fixed here, one rebutted, one already named.
Fixed: (1) a dropped resize on the WebSocket path is logged again (#1482's diagnostic, lost when
`SizeHolder` started ignoring `session.resize()`'s result): every size the holder applies goes
through `SizeHolder.apply()`. (2) A torn-down mirror on a session that has drawn is a fallback
Tower redraws for; only `bytesWritten === 0` counts as never drew. (3) The shared `size` guard
rejects a holder label over 64 characters. Each tested and mutation-checked.
Rebutted: "Refresh at an unchanged size is now a no-op, a regression". On main Refresh sent a
same-size resize, which raises no SIGWINCH; that is issue 2210, unchanged by this PR.
After the merge with main, the Playwright size-holder suite passed on a scratch Tower (port 14101,
fresh state and socket dirs, removed after; no stray process). After the fixes: types/codev/web/
vscode tsc clean; codev terminal/Tower/attach 1289 pass, 7 skipped; web 183 pass, 1 skipped;
VS Code 2141 pass, 1 skipped.

## 2026-12-11 — architect's integration review (REQUEST_CHANGES: one finding, one addition)
Finding, checked and reproduced: a holder going back to the applied size after a dropped resize
left the dropped request outstanding (`SizeHolder` compared only with the applied size), and the
next shellper reconnect re-applied it over the holder's size. Fixed: `PtySession.pendingSize`;
on resize, take and attach take, the holder's latest size replaces an outstanding request for
another size, through `resize()` (no PTY change, no event). The regression test on a real
PtySession (drop, return, reconnect; applied size and gate mirror the holder's) fails without it.
Addition: `Terminal` takes `covered` (PR 2172's view lies over a terminal that keeps its box):
covered sends no size and takes none, old Tower or new; uncovered reports its fit once (an old
Tower is sent the grid once). Merged main again (PR 2211, issue 2207: warm-executables helper);
none of this project's tests write stub scripts.
On that head: types/codev/web/vscode tsc clean; codev terminal, Tower, attach and spec-1647 files
1304 pass, 7 skipped; the full web suite 1091 pass, 1 skipped; VS Code 2141 pass, 1 skipped; the
Playwright size-holder suite passed on a scratch Tower (dirs removed, no stray process). The
Windows run on the previous code head (d9638cf97, run 48676278226) was green.

## 2026-12-11 — Tower's fallback redraw waits for a window to be seen
Read PR 2172's sizing code before it merged. One thing the holder rule did not express: a window
that gets raw lines instead of a snapshot makes Tower redraw the app by a resize and back, and
Tower does not know a terminal is covered; in 2172 any resize drops the live card on every page.
Asked main, who ruled: hold that redraw until the window first reports a size. Built: a hidden or
covered window reports none, so it causes none; shown, it gets one, unless its own size changed the
terminal, which redraws the app by itself. Tests on the socket handler and on a real PtySession
(three snapshot attempts overtaken by output: no resize reaches the process). Five mutations, all
caught. The live-card half of that test comes with the merge of 2172.
Also ruled: uncovering while another window holds the size only reports (a change to what R2.6's
amendment promised; main names it to the owner); a covered holder keeps holding; `onlyIfChanged`
goes; `resizeCount` stays, since the viewers report does not show a shrink-and-restore redraw.

## 2026-12-11 — merged main with the conversation view (PR 2172), and made the sizing one mechanism
main gave the word at 11:40 UTC; merge is bb9081f6d. Five conflicts, as predicted. `covered` is one
prop meaning "a window nobody sees"; `onlyIfChanged` is gone; `resizeCount` stays. 2172's fixture
socket now speaks the holder protocol, since in legacy mode the page would resend its size each time
it is shown. Its real-Tower R2.6 test ends on the viewers report instead of a resize. The live-card
half of the deferred-redraw test is in: without the deferral the card's text stops on every page.
The page puts no focus in the terminal when switched to Terminal, so switching takes nothing.
2172's three new packages came from the local pnpm store (`pnpm install --offline`): no download.
Run on the merge: build; 2203 codev terminal/Tower/attach/conversation tests; the web suite (1520); VS
Code (2142); page tests in Chromium (89); the size-holder suite on a scratch Tower; R2.6, SC1.3 and
"Off means today" on real scratch Towers. All pass. Three browsers and the full real-Tower suites
run in dashboard-e2e.yml on the branch.

## 2026-12-11 — dashboard-e2e.yml on 1944520a0 found a break of mine
Passed: the three browsers, both real-Tower suites, the size-holder suite, Windows. Failed: three
Machine Manager page tests (spec-2041-pane, -parity, -proxy-prefix), which compare the terminal
socket's URL exactly, and the dashboard now adds `?kind=dashboard`. The workflow is nightly or on
dispatch, so it had never run on this branch, and main's nightly run would have broken. The five
expectations are fixed; the four suites pass here (29). Also one flake, not this branch's:
`bugfix-2161-body-refusal.e2e.test.ts`, 401 opening a shell, probably `startTower()`'s port race.

## 2026-12-11 — green on 173441f18, then merged main with agent profiles (PR 2216)
173441f18: CI, the dashboard E2E run (no test needed a retry) and Windows all passed. main's
integration review: approved, no issues; PR 2213 is with the owner as decision main-231. Then
merged 34fdb6da4 (PR 2216): no conflicts; its new `SessionAgent.name` and `launchHarness` touch
nothing here. Until issue 2221 is fixed, my own unit runs leave out `tower-terminals.test.ts`.

## 2026-12-11 — fixed PR 2216's profile-labels test, met on this branch
82b7f606d: CI, Windows and my suites passed; the dashboard E2E run failed on
`spec-2178-profile-labels.test.ts`, whose width bound assumed a space under 8 px. A monospace font's
is almost 10, which is what the Linux runner shows; Courier New gives the same failure on a Mac. Not
a layout fault, so no CSS changed: the test now measures the space. main ruled it is fixed here,
since the profiles builder is finished.

## 2026-12-11 — approved (main-231), and verified running before the merge
The human approved the `pr` gate for PR 2213 at 15:08 UTC. verify-approval was not asked for.

Ran: the head's build on a scratch Tower (port 14501, own state, socket and home folders), one builder
terminal running the stand-in agent, opened in a 1400×900 page, a 700×500 page (both Chromium) and
`afx attach -p` in a real 100×30 terminal (tmux). No real agent. Tower's viewers report was read at
every step.

Saw:
- The wide page opened and held 177×60. The narrow page opened and the size did not move; it drew
  177×60 at 8 px with "Sized by Chrome on macOS (177×60)" and the button.
- `afx attach` started: the size became 100×30, and both pages said "Sized by afx attach (100×30)". The
  wide page clicked: 177×60. "hello" typed in attach: it reached the agent, and the size was 100×30
  again. Attach's window resized to 84×26: the size followed.
- The narrow page's button took it (87×30). Typing in attach took it back. `Ctrl-\` detached with exit
  status 0, nobody held the size, and both pages said "This terminal is 84×26". Click and typing in the
  pages then took it as usual.
- In both pages the newest frame was whole at every step, with the older frames above it that the PR
  names. While a page holds a bigger size, attach shows wrapped lines until its person types; the spec
  says so (it cannot shrink its text).
- One wart: the first click on the wide page after attach resized twice, 176 columns and then 177. The
  second such click resized once. Not looked into.

Not run by hand: VS Code (no IDE here), and an attach whose window is closed instead of detached.
The scratch Tower and its terminal are stopped; nothing of mine is left running.
