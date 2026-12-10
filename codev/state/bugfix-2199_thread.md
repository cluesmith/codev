# bugfix-2199 thread

Issue #2199: after a Tower restart an idle agy-harness agent stayed held `busy:no-composer-marker`;
the #2164 repaint nudge never ran (no "asked the app to redraw" line in Tower's log).

## 2026-12-10 investigate

Setup: worktree had no node_modules; `pnpm install --offline --frozen-lockfile` (store only,
nothing downloaded), then built types, core and sdk for vitest.

Reproduced in-process on a stand-in (real shellper + real PTY, agy-shaped composer, 200-line
replay so the full frame is evicted, Tower's adopt path, real render gate and delivery pass). No
Tower, live or scratch, was touched for this.

| Case | Arm at send | Outcome on main |
|---|---|---|
| (a) silent since attach | armed | nudge runs, delivered (and it logs, so not the field case) |
| (b) status tick 300 ms after attach | spent by the tick | `not-armed`, held for good, nothing logged |
| (c) adopt with no separate mirror seed | never armed | `not-armed`, held for good, nothing logged |

(c) is not a production path on main: every adoption (tower-terminals.ts reconcile and on-demand
reconnect, machine-manager.ts reconcile) passes the full replay as the mirror seed, capped or not.
So the field cause is (b): `PtySession.onPtyData` spends the arm on any output byte, and an idle
agy writes something small that does not redraw its prompt row. `unavailable` needs an exited or
relaunch-held process, which an idle running agent is not.

Root cause: the arm is tied to "the app wrote a byte", not to what the nudge fixes ("the mirror
has shown a composer"). Secondary: arming is inferred from an incidental parameter (the mirror
seed) instead of from the attach being an adoption; and both skip outcomes are silent.

Contradiction flagged to the architect: two existing #2164 tests pin the byte-disarm behaviour the
issue asks to change ("a session that has drawn since Tower adopted it is never nudged", "the
first output byte disarms it"), while the issue says the #2164 tests stay as they are.

Architect ruling (19:42Z): (b) confirmed; rewrite the two contradicting #2164 tests to the new
contract and name both in the PR with old and new expectations side by side; every other #2164 test
untouched. Guard: the nudge is asked only from an unverified-screen hold, once per attach; test that
a streaming session without a composer gets one nudge, not one per pass.

## 2026-12-10 fix

- `PtySession`: the arm is a four-state value (`launched` / `armed` / `composer-shown` / `nudged`)
  instead of a boolean, so a skip can say why. Output no longer touches it. `noteComposerShown()`
  spends it; `classifyAgentScreen` (the one live-mirror classify) calls it on a clean or
  `user-text` verdict. `attachShellper`'s 5th argument is now an options object
  `{ mirrorSeed?, adopted? }`; `adopted` arms, the seed no longer does. The three adoption sites
  (tower-terminals reconcile and on-demand reconnect, machine-manager reconcile) pass it.
- `nudgeRepaint` records a reason for every `not-armed` / `unavailable`
  (`repaintNudgeSkipReason`); `requestRepaintForSession` logs it once per hold episode (a
  session-keyed WeakSet, cleared by any verdict that is not an unverified screen, or by a nudge
  that ran; a new attach is a new session object).
- Notices unchanged: `REDRAW_REMEDY` and the escalation's "resizing the viewer forces a repaint".
- Rewritten #2164 tests: `pty-session-repaint-nudge.test.ts` "...the first output byte disarms
  it" -> output keeps the arm, a composer read spends it; `bugfix-2164-replay-no-frame.test.ts`
  "a session that has drawn since Tower adopted it is never nudged" -> one that drew but showed no
  composer is nudged once and delivers. Their helpers moved to the options form of
  `attachShellper` (mechanical). One stale comment in "a process waiting to be restarted" fixed.
- Discrimination: the new file fails 15/16 on the pre-fix sources; with only the byte-disarm put
  back into the fixed code, case (b) and both rewritten #2164 tests fail (6 in all).
- Full suite: 2 failures, both `pty-session-attach.test.ts` (PIR #1354's production-shape test
  passed the mirror seed positionally; my first grep for 5-argument calls missed it). Updated to
  the options form; a bracket-aware scan of every `attachShellper(` call in `packages/` finds no
  other positional seed.

## 2026-12-10 end to end, scratch Tower

Port 14199, scratch HOME (Machine Manager off), `CODEV_AGENT_FARM_DIR`, `SHELLPER_SOCKET_DIR`,
`env -i` (no CLAUDE*/CODEV_* from my session), workspace `~/.codev-scratch-2199/ws-heron`
(invented, outside /tmp, removed afterwards). Architect = `agy-standin`, a Node stand-in that
paints agy's composer, streams a 700-frame transcript-only reply per message, and while idle
rewrites its status row every 2 s, never its prompt row. No real harness ran (agy is not in the
sign-in detector, so no probe either). "Before" = the installed build (commit 6c07cc6e5, whose
pty-session / mailbox-wiring / mailbox-delivery are identical to this branch's base).

1. Before build: message 1 delivered live; Tower restarted, session adopted; after ~5 s of ticks,
   message 2 held `busy:no-composer-marker`; LIVENESS warning; no resize reached the app; no
   "asked the app to redraw" line. The field's signature.
2. Same session, Tower restarted on this branch's build: one wiggle (80x23, 80x24), `drew`, and
   the stranded message 2 delivered with nobody opening the terminal.
3. Fixed build, a second restart, ~6 s of ticks, message 3: one wiggle, `drew`, a brief
   `composer-redraw` settle, delivered 0.33 s after the send.

Torn down: workspace stopped, Tower stopped, no process naming the scratch root, nothing on 14199,
no spawn-helper from this worktree.

## 2026-12-10 review, Windows, and a second hold the fix does not cover

- CMAP round 1: codex REQUEST_CHANGES (only: the Windows run was not yet linked), claude APPROVE
  with notes. Took: a test that the Machine Manager adoption passes `adopted: true`; three comment
  corrections. Left: the rig shared with #2164's test (moving it would edit #2164 tests the
  architect ruled stay untouched).
- Windows run on dec91df9d: CLI job, doctor-drift's first case timed out at 30 s (second sighting;
  added to issue 2076 in general words); unit job lost its hosted runner after 48 min. Re-run.
- Field (architect, 21:13Z-21:15Z): on the 20:51 build an idle agy agent, with no restart since a
  delivery at 20:52:50, held two sends `no-composer-marker` from 21:11 and did not clear; its
  output tail was the end of a reply, blank lines and a `? for shortcuts` footer, no input row.
  The arm fix would not fire (the gate had read a composer). Focus reporting ruled out (no
  ESC[?1004h in its log). An earlier note that the first holds cleared when a person opened the
  terminal was an assumption: reworded in the PR as unconfirmed.
- Asked to read what changed between the builds: nothing in cf079f7d9..6c07cc6e5 or
  6c07cc6e5..c4657188a reaches the mirror or the verdict (the second range touches gate-profiles,
  pty-session and recognised-screen, but only a text helper, an async kill and a display id).
  agy updates itself; a new agy version is a candidate no diff shows.
- Architect's ruling: explain, don't guess. Added a masked shape description to the
  once-per-episode "did not ask the app to redraw" entry (render-gate `describeScreenShape`):
  size, buffer, cursor, marker-text rows and which anchors each fails, region-end below a located
  marker, and the bottom 12 rows' length / first-glyph class / column / colour / weight / flags.
  No cell text: a test checks every word against the describer's own vocabulary.
- Also asked: the dismissal log line now names the recipient and the caller (`afx inbox dismiss`
  sends the identity `afx send` uses; `unknown` when none; an invalid one is never copied).
- The 21:11 hold is NOT explained and NOT claimed fixed by this PR; the diagnostic is how the next
  occurrence explains itself.
