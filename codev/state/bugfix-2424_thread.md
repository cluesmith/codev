# bugfix-2424 thread

Issue #2424: a long `afx send` message (16 KB and more) arrived at a Claude Code agent with
spans missing and the text either side joined, and the sender was told `delivered`.

## Investigate

Branch merged with origin/main first (35 behind), on the architect's word.

**Harness.** `packages/codev/scripts/bugfix-2424-long-paste-harness.mts` runs a throwaway Tower
(its own port, `CODEV_AGENT_FARM_DIR` and `SHELLPER_SOCKET_DIR` under a scratch folder, no Machine
Manager), real shellpers and pseudo-terminals, and in each terminal the stand-in reader
`bugfix-2424-paste-reader.mjs`, run through a wrapper named `claude` so the gate reads it with
Claude Code's profile. The reader turns bracketed paste on, draws Claude Code's box, reads
slowly and keeps every byte. Messages go in through `POST /api/send`, so the gate, mailbox,
lock, paced write, socket, shellper and pty write are the production ones. Each received paste
is compared byte for byte with `mailbox.formatted_message`. A delayed event loop is made by
SIGSTOP/SIGCONT pulses on Tower, the shellpers or the readers (no load).

**First runs (pre-fix build), 16 messages each: 4 terminals, all four sent at once, 1/7/16/48 KiB
with 1- to 4-byte UTF-8, terminal 0 held busy first each round.** Parallel only 16/16 whole;
Tower stalled 16/16; shellpers stalled 16/16; readers stalled 16/16; all three stalled 15/16.
The one damaged message (7 KB, the one first held busy) had pieces 9 and 10 swapped: same
length, every byte there. Nothing was lost in any run; markers always whole.

**Cause, confirmed in process (40/40 out of order; 0/40 with no stall).** `writeMessageToSession`
gave each 500-byte piece its own `setTimeout(i × 5 ms)` and the Enter another. Node keeps one
timer list per distinct delay; after a late wake-up it runs a due list whole before the next,
lists ordered by their oldest timer. So piece k+1 ran before piece k whenever its list held an
older timer: another delivery's piece, or anyone's timeout of the same delay (one delivery and
one pending 50 ms timer: 40/40 out of order).

**The field specimen, checked by the architect against Tower's stored frame:** all 15 pieces
present, in the order 0, 1, 4, 2, 3, 5 … 14. Displacement, not loss; the issue's "at least three
pieces lost" was corrected there. No real Claude Code was needed.

## Fix

- `message-write.ts`: every write of a frame (pieces and Enter, short frames too) goes through
  one chain, `writeInOrder`, each step scheduled by the one before, the planned gap after it. On
  time the timings are as before; late, the rest of the frame moves later intact, and no gap is
  shorter than planned (the 80 ms settle before the Enter included). `writeMessageToSession`
  returns `{ plannedMs, done }`; `done` settles when the last write has been made, `false` at the
  first dropped write (the frame ends there), rejected if a write throws.
- `submitMessagePaced` holds the terminal lock until `done` settles, not for the planned time
  (`trySubmitToSession` takes a promise now; `submitToSession` already did).
- `writeInterrupt` waits for `done` in place of sleeping the planned number.
- Audit of other writers that order writes by timers: the conversation input paths (line, draft,
  keys, clear box) and the account-dialog answer write by awaited sleeps in sequence, so a late
  loop delays them but cannot reorder them. The lock's ceiling and `runWithin` timers order no
  writes. Nothing else sets a timer per write.

Regression file `bugfix-2424-paced-write-order.test.ts` (real timers, busy-wait to hold the loop
up): 8 tests; with the pre-fix scheduling put back, 6 fail (two order tests, the Enter settle, a
dropped write ending the frame, a throwing write releasing the lock, an interrupt's dropped
write ending it at once); all pass with the fix. The 8th was added in the fix phase, for the
phase's "every new error path has a named test".

Process slip: my first report to the architect went out from the main root; later ones from my
worktree.

## Evidence (end to end, `codev/evidence/2424-long-paste/`)

Same harness, 10 rounds of 4 messages, parallel, terminal 0 held busy first:

- Before the fix: Tower held up 39/40 whole; Tower, shellpers and readers held up 37/40. Every
  damaged message had all its bytes with pieces displaced (e.g. `0…2,4,3,5…18,20,19,21…98`).
- After the fix: nothing held up 40/40; Tower held up 40/40; everything held up 40/40.

**The cost, said in the PR:** the lock is now held until the Enter is really written. 48 KiB,
first byte to Enter: about 0.67 s on an on-time loop (planned 0.57 s); with Tower stopped 60 ms
of every 80, 2.1–2.3 s (before the fix 0.57 s, because the late pieces went out back to back).
Past 2 s an operator's `--interrupt` stops waiting and writes unserialized, as the lock's
existing ceiling says (`degraded: true`, the delivery reports `preempted`). The ceiling stays
as it is: the architect's call if it should change.

Two stale figures for the paced write's duration (`(lines−1)×10+80` ms, from before #1567's
pieces) corrected, in `arch.md` and in `session-submit.ts`.

bugfix-2427 will change the short-frame branch for Codex (always bracketed, probably); the
choice is the one `if (!isLongFrame(message))` in `writeMessageToSession`, ahead of the chain,
and I told the architect so.

## PR #2428

Whole unit suite passed in porch's fix check (on the architect's go). Windows workflow dispatched
on the branch. Reviews, round 1: codex APPROVE (no issues); claude APPROVE with four
non-blocking notes. Taken, as comments only: `trySubmitToSession` now says it arms no ceiling
and does not pass `bytesGo` (a ceiling there would need it, or degraded writes go uncounted); the
ceiling's "covers every message" now says `/api/send`'s 48 KiB cap; the short-frame branch says
a `noEnter` frame no longer holds the lock 50 ms past its only write. Left to the architect:
timer lateness now adds up along the chain (669 ms against 570 planned at 48 KiB), and the
degraded-interrupt path a badly stalled Tower can now reach, both named in the PR.

## Windows, approval, merge

- The first Windows run (on b0b1404fc) failed: 2 of 19,052, both limit tests in
  `spec-2296-notifications.test.ts`, timed out at 30 s (46.7 s, 54.5 s); they make 90 to 100
  SQLite commits each and ran 12 to 22 s on other branches' Windows runs the same day. On the
  architect's word, fixed in that test file only: it opens its database in WAL mode, as Tower
  does (rollback-journal commits create, flush and delete a journal file each). The second run
  (on 10d0c7b18) was green; the file took 10.3 s against 442.7 s.
- The architect accepted claude's fourth note (a 48 KiB message on a badly stalled Tower can
  outlast the 2 s operator ceiling) as it stands.
- The owner approved the PR on 10d0c7b18 (relayed by the architect). Main had moved; merged it
  in, the one conflict in `lessons-learned.md` (both sides added lessons) resolved by keeping
  both. Nothing else changed.
