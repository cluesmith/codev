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
