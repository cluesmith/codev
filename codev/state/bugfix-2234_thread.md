# bugfix-2234 thread

Issue #2234: after a Tower restart, the one redraw request could leave an agy agent with no input
box in Tower's copy of its screen; its messages held until a person acted.

## 2026-12-11 investigate

**Cause: the shellper dropped output on its way to Tower.** `ShellperProcess.broadcast()` paused a
connection as soon as `socket.write()` returned false and dropped every frame to it until the
socket drained (Bugfix #313; before #313 it cut the connection instead). `write()` returning false
only means more than the stream's high-water mark is queued. Every full-screen redraw is larger
than that, so the frames that carry the end of the frame, the composer, could be lost. The app
then sits idle, and Tower's copy, ring and windows keep the cut picture for good.

Evidence from the field (with the architect's leave, one file outside codev: that agy terminal's
shellper log, its `backpressure` lines only, no screen text): `Connection 10 backpressure —
pausing writes` 15 times within the 0.4 s of the 19:53 redraw, and 10 times at 15:11, the first
occurrence. Tower's terminal log ending mid-SGR is the last frame that got through. The issue's
masked shape (full-width prose on every row, cursor on the last row, no rules, no composer) is what
lost cursor moves leave: prose drawn on past where it should stop scrolls over the composer.

**Trial Tower repro, main's code** (port 14234, `env -i`, its own HOME, `CODEV_AGENT_FARM_DIR` and
`SHELLPER_SOCKET_DIR` in my scratch folder; workspace under `~/.codev-scratch-2234/` because Tower
skips sessions whose workspace is in a temp folder; no IDE, Machine Manager off). The architect is a
stand-in named `agy`: it draws agy's empty composer, answers a resize by redrawing its whole screen
with a colour per cell (249 KB at 168x83), and answers a message by streaming a 2 MB reply that
redraws only the transcript rows. No real agy, codex or claude ran.

1. A session Tower launched itself, resized to 168x83: 1 drop in the shellper log, Tower's copy
   had no composer, message one held `busy:no-composer-marker`. A launched session gets no nudge,
   so nothing would have cleared it. (An earlier run of the same step had 10 drops and the
   composer still arrived: whether the tail is lost is chance.)
2. Trial Tower restarted, the session adopted: the rebuilt copy did have the composer (the
   shellper's replay keeps every byte; only the live stream lost them), which spends the nudge;
   message one delivered; the stand-in's reply lost frames (10 drops); prose scrolled over the
   composer in Tower's copy; message two held, `not-armed`, LIVENESS after 10 checks. The masked
   shape matched the field's: 168x83, full-width rows, no marker row.

Both runs had one session on an otherwise idle trial Tower, so this needs no busy Tower. A burst
larger than what the socket holds before `write()` returns false (8 KiB of kernel buffer each way
on this Mac, plus Node 26's 64 KiB high-water mark) outruns any reader for a moment, and the old
code turned that moment into lost bytes.

PR #2227 does not change this. Its redraws (Refresh, and one per window opened on a rebuilt
screen) go through the same shellper connection, so they can be cut the same way, and each one is
a full-screen burst, so it makes cuts more common.

Plan (agreed with the architect): (1) the shellper queues output up to a cap in bytes and drops
only past it, logging the drop and telling Tower, which then treats its copy as possibly cut
(nudge re-armed, a window opened on it owed a redraw); (2) one more nudge, no key, when the
first one's answer left no composer, for shellpers already running the old code; (3) a LIVENESS
line that says Tower asked for a redraw and still saw no input box, and names Refresh.

## 2026-12-11 fix

Three parts, as agreed, plus one adjacent wording fix:

1. `ShellperProcess.broadcast()` writes every frame whatever `write()` returns. Only past
   `MAX_QUEUED_OUTPUT_BYTES` (16 MiB, twice the largest replay, so a fresh connection's replay
   never trips it) does it drop. It logs `over the cap … dropping output` and then
   `drained; dropped N bytes … in M frames`, and sends Tower a new `GAP` frame (0x0b). Older
   Towers skip unknown frame types.
2. `ShellperClient` emits `gap`, also for a GAP that arrives while it still holds early DATA, and
   also when that hold trims its oldest frames past its 1 MiB bound (the same silent cut).
   `PtySession` then re-arms the gate's nudge, also for a session it launched itself, and sets
   `screenRebuilt`, so the next window opened on it gets #2210's redraw.
3. A second nudge, 10 s (`REPAINT_RETRY_AFTER_MS`) after the first ended, and no third. A
   composer the gate reads in between spends it. I chose a fixed delay over "once the screen has
   been still": an idle app can tick a status row every few seconds and is never still.
4. The LIVENESS line, when Tower has asked for a redraw, says so and names Refresh before the
   panel guess. `REDRAW_REMEDY` names Refresh too: since Spec 2202, opening a window at the
   terminal's current size changes no size, so it does not reliably redraw.

Which sessions get what: a running shellper keeps its old code. Sessions started after the
upgrade get part 1. Sessions already running get parts 3 and 4. The remedy meanwhile is Refresh
in the dashboard's terminal toolbar, which can be pressed again, or restarting the agent's
session.

Trial Tower after the fix, same setup and stand-in:

- **An old shellper adopted by the fixed Tower** (started on main's build, Tower restarted onto
  this branch's): twice, the rebuilt copy had no composer, the first ask came back `drew`, and
  the message delivered. The old shellper still logged drops (28 in all); both times the tail
  happened to arrive. That loss is chance, so the cut-then-second-ask path is pinned by a
  deterministic test (`bugfix-2234-cut-output.test.ts`, the field case) rather than by more runs.
- **A new session on the fixed build:** the 249 KB answer to the resize, a 2 MB reply, the
  restart, the nudge's two redraws, a second 2 MB reply and a third message without a restart.
  All three messages delivered, and the shellper logged **0** drops.

Torn down: trial Tower stopped, its shellpers sent one SIGTERM each, no stray stand-in or
shellper left, the trial workspace removed.

Tests: the three new shellper tests fail on the old `broadcast()`. In
`bugfix-2234-cut-output.test.ts`, removing each part of the fix fails its tests: the GAP
listener (2 fail), the retry (5), the client's GAP case (1), the shellper's GAP write (1), the
LIVENESS words (1). Targeted suites: codev terminal plus the nudge, liveness, inbox and send
suites, 989 passed; sdk hold-verdict, 27 passed.

## 2026-12-11 PR #2235, CMAP

- **codex, round 1: REQUEST_CHANGES.** (1) EXIT went through `broadcast()` and was dropped
  like output past the cap, so a Tower over the cap when the process ended would keep it
  "running". This was real. Fixed: past the cap only DATA is dropped and any other frame is still
  queued, with a test (exit while paused → `['kept', 'EXIT']`) that fails without the change.
  (2) It also asked for the Windows run linked in the PR.
- **claude: APPROVE.** Its notes, all taken:
  - Five passages still said "once" for the nudge. The repaint-nudge test titled "runs once
    per attach" passed only because the 10 s wait had not run out; it now pins two, then
    `not-armed`.
  - The `writableLength` fake now walks the prototype chain and fails by name.
  - `broadcast()`'s doc says a terminal connection gets no GAP.
  - arch.md names the browser WebSocket's own silent drop past 1 MiB (`tower-websocket.ts`). It
    is one layer out, does not touch the gate's copy, and is not fixed here. It is raised with
    the architect.
- **codex, round 2 on the new head: REQUEST_CHANGES**, only for the Windows run link ("no
  substantive correctness, security, or regression-test defect"). The first Windows run was on
  the head before the EXIT fix, so it was cancelled and re-dispatched on the final head.

## 2026-12-11 old shellpers (architect's choice B)

The architect asked what a session started before the fix gets under the new Tower. The answer
was: only the two asks after a Tower restart. A cut in the middle of a session (a reply
streaming over an input box the gate had read) got no ask, because the arm was spent and an old
shellper sends no GAP. That is most likely the repeated pattern on the issue: many holds a day,
each clearing at the next full redraw. They chose B: re-arm for old shellpers.

- New shellpers say `reportsGaps: true` on WELCOME. `ShellperClient.reportsGaps` reads it, and
  it is false for an old one.
- In `nudgeRepaint`, an arm at `composer-shown` on a shellper that does not report gaps re-arms
  with cause `composer-lost`. The caller asks only for a held message on an unverified screen,
  so this runs only when a message waits and a composer the gate read is gone.
- No loop: only `noteComposerShown` (the gate reading a composer) moves the arm back to
  `composer-shown`, now from `nudged` too. An ask whose own answer is cut leaves the arm at
  `nudged`, and nothing re-arms it.
- The ask's log line ends `Why: …` and names the cause: `adopted`, `gap` or `composer-lost`.
- Tests: two asks per composer read and lost, none per failed ask over five later passes, two
  more after a new read; none for a shellper that reports gaps; the pattern on the issue
  delivered with the cause in the log; the flag through the real WELCOME. Six mutations each
  fail a test. The WELCOME golden key set in `shellper-windows-transport.test.ts` gained
  `reportsGaps`.
- Refresh on an old session can be cut as well: same wiggle, same old `broadcast()`, and since
  #2227 both copies are cleared before the answer. Nothing Tower does can stop an old shellper
  dropping, so the PR says so, and that restarting the session is the lasting remedy.
- The browser WebSocket's own silent drop past 1 MiB is filed as #2236, as the architect asked.

The Windows run on `269cd9fa1` passed (before this part). It is re-run on the new head.

CMAP round 3, on the old-shellper part:

- **claude: APPROVE**: "compatibility, ordering and loop-freedom claims all check out against
  the code." Two notes fixed in `4e33bb30d`:
  - A composer read now resets the ask count, so a later hold's LIVENESS line cannot say Tower
    asked about a screen the gate has since read whole.
  - The Tower-only GAP is now tested: a terminal connection past the cap is told nothing.
  Both were mutation-checked.
- **codex: REQUEST_CHANGES**, only for the Windows run on the final head. That run was
  re-dispatched on `4e33bb30d`.

## 2026-12-11 at the pr gate

- Merged main twice on the architect's word: PR #2231 (#2229, program icons) and PR #2233 (Spec
  2209, Attention). Neither conflicted. Spec 2209 added an unrelated helper to
  `hold-verdict.ts`, and this PR's `REDRAW_REMEDY` wording is intact; the sdk and the
  wording-dependent suites were re-run.
- Windows on the final code head `c81dbb785`: run 48888842218 passed (unit, install, CLI, both
  probes). The runs on earlier heads were cancelled as each merge moved the head.
- CMAP round 4, codex on that head: **APPROVE**, key issues none. Final: claude APPROVE, codex
  APPROVE.

## 2026-12-11 approved, merging

The owner approved PR #2235 through the Attention tab (RULED main-245, 23:37 UTC: approve and
merge), relayed by the architect. I ran `porch approve bugfix-2234 pr
--a-human-explicitly-approved-this`, and porch completed the protocol. Merging with a merge
commit, bound to the head porch names, after `codev check pr` reports CLEAR.

Left for after the merge, not in this PR: #2236 (the browser WebSocket's silent drop past
1 MiB). Agents running now keep their old shellper until their session is restarted.
