# air-2448 — Attention change notices: wake only for judgement, the rest rides along

## 2026-12-18 — implement

The architect relayed: the owner ruled `cut`. The waking list is exactly the issue's three; any kind the
code has that the issue does not name rides along, and is named at the gate.

**Shape.** `servers/attention/wake.ts` is the one place that decides. `weighChanges` marks each untold
change with the kind it wakes a receiver as (`waiting`, `words`, `stuck`), or null for riding, against
that receiver's list; the Machine Manager's list is `MACHINE_MANAGER_WAKING`, handed to the teller in
its deps, so a second receiver gets its own list and the same teller. The teller writes a message only
when a waking change has gathered 5 s (spacing unchanged); riding changes go in that message. Each
line begins `WAITING`, `WORDS`, `STUCK` or `ALSO`, waking lines first.

**Decisions made on the way.**
- *Own words.* The change row had only the ruling's first line, which cannot tell "approve" from
  "approve, but on Friday". So the comparison now records a ruling holding anything but one listed
  word as a new change `worded` (same column, no schema step); `ruled` is a listed word alone.
- *Newly waiting* is an item `filed` that waits as last compared, so one ruled or closed before the
  message wakes nobody and is told once, as it ended.
- *Still stuck* is judged from the change row's time and the kept Stuck state (no database step): an
  `appeared` wakes once 2 minutes have passed and the same stuck spell holds. Until then its item is
  in no message at all, so a stuck line is never told as riding and then missed when it wakes.
- *Overtaken held message.* A held message in which nothing wakes any more is withdrawn the way the
  "off" switch withdraws one: its changes stay untold and ride with the next. A held one is still
  rewritten for a newer change, riding or not, and when what wakes changes.
- *Not listening.* `untoldSince` now counts only waking changes; without that, riding changes left
  untold by design would have set off Tower's "the Machine Manager is not listening" notification
  after 15 minutes. A tracked request's change counts from when a message became due.

**Kinds the issue does not name, now riding:** `tracked` (Track pressed), `cause` (a stuck terminal's
new cause), `first` (a workspace's list looked at the first time), `unreadable` / `readable` (a
Decisions file), and `filed` of an item that does not wait on the person.

**Worth the owner's eye.** An answer or end on a request the owner *tracks* now rides too, so the
Machine Manager hears of it only with the next waking change. That follows the issue's list; flagged
at the gate rather than changed.

**Role text.** The Machine Manager's role has one copy in the repo, `codev-skeleton/roles/` (it is read
from `~/.codev/roles/` or the installed package, never a workspace's `codev/`). The afx skill that
describes the message is updated in all four copies, the command reference in both trees, arch.md.

**Replay.** A made-up day (`__tests__/fixtures/attention-day/changes.json`, 193 changes in the issue's
mix, generated once from a seeded script): 144 messages with the teller before this change (run on it),
48 after. 185 changes told; the other 8 ride, after the day's last waking change.

## 2026-12-18 — PR #2454, reviews

- **codex: REQUEST_CHANGES**, one point, right: a *new* waking change replaced a held message at once,
  skipping the 5 s gathering. Now only a change the held message already knew of (one that came to
  wake, or stopped waking) rewrites it at once; newer ones gather. Test added.
- **claude: APPROVE** (it reviewed the head just before the codex fix). Taken: an unwrapped skill line,
  and Tower's "not listening" notification now counts from when a waking change was found (a stuck one
  had been counted from two minutes later, so ~17 minutes against the documented 15). Declined:
  memoizing the weighed rows per tick. The old teller already read every untold row each tick, the set
  is a day's riding changes at most between waking messages, and a cache would be one more piece of
  state to keep fresh.
- For the gate, beyond tracked requests: "newly waiting" is a `filed` item only, so a request an
  agent answered (waits on the owner after) and an item whose ruling is lifted by hand both ride; the
  issue lists `answered` and `edited` as riding.
