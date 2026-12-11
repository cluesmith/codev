# Specification: A shell on the machine, opened from Tower's machine page

Issue #2225. Protocol: ASPIR.

Words used here:

- **machine page**: Tower's own page, with the Machine Manager on the left and the Overview,
  Decisions, Workspaces and Machine tabs on the right.
- **left pane**: the Machine Manager's half of that page.
- **machine shell**: a shell opened from that page, belonging to no workspace. What this spec adds.
- **workspace shell**: a shell opened in a workspace's dashboard. Exists today.
- **session process**: the detached process that holds a terminal while Tower restarts (a
  "shellper" in the code).

## Problem Statement

The owner asked: "we need the ability to add shells to the machine manager side. open a shell on the
user's machine."

A person who reaches a machine only through Tower (from a phone, through Codev Cloud) can open a
shell only inside a workspace. To do anything about the machine itself they must pick a workspace
they don't mean and open a shell there. On a machine with no workspace they can't open one at all.

## Current State

- A workspace's dashboard opens shells in that workspace. They survive a Tower restart, show again
  after a reload, and are named Shell 1, Shell 2, and so on.
- The machine page's left pane shows one terminal, the Machine Manager's, with a line saying its
  state and a Start button when it is not running. On a phone, one half of the page shows at a time,
  behind two buttons, **Machine Manager** and **Tabs**.
- Tower records every terminal in one table. A row with no workspace is machine scope, and today
  only the Machine Manager may have one: the table's own rule refuses any other. Checked: inserting
  a shell with no workspace fails with
  `CHECK constraint failed: (type = 'machine-manager') = (workspace_path IS NULL)`.
- The Machine Manager treats every machine-scope row as its own: at Tower's start it keeps the first
  that answers and ends the rest.

## Desired State

### What the person sees

**With no machine shell**, the left pane is as it is today plus one control, **+ Shell**, in the line
that says the Machine Manager's state. The line is no taller and the terminal no smaller while the
state fits beside it; a long state (Not ready's explanation, a long failure) may wrap a line or two
more at desktop width, having less room beside + Shell. At phone width a long state has a row of its
own either way. (Measured in the browser in phase 4; the architect accepted this over placing
+ Shell by measurement in script.) The phone's button keeps its name, **Machine Manager**.

**The strip** appears with the first shell and goes when the last one ends. Across the top of the
left pane: **Machine Manager**, then each machine shell by name, then **+ Shell**, which has moved
here from the Machine Manager's line. Choosing an entry shows its terminal below. The entries
scroll sideways when they don't fit; the control always stays visible. A long name is cut
with an ellipsis. While a shell is chosen and the Machine Manager is not running, its entry says its
state in the words its own line begins with (Starting, Not ready, Not started, Stopped, Off, Failed).

**+ Shell** opens a shell, chooses it and puts the cursor in it. It has the wording and look of the
control a workspace's dashboard has for the same act. Its title is "Open a shell on this machine"; it
has no `aria-label`, so its accessible name is what is seen. It is off while a shell is being opened.
If that fails, a line under the strip (or under the Machine Manager's line, with no strip) says why, and
nothing is listed.

**Under the strip**, one line about the chosen terminal. The Machine Manager's is today's, unchanged.
A machine shell's, whose strip is by definition there:

| The shell is | Its line and control | Below it |
|---|---|---|
| running | "Shell 1", **Close** | its terminal |
| unreachable | "Shell 1: " and the reason, no control | nothing |
| gone from the list while chosen | "Shell 1 has ended.", no control | nothing |

**Close** asks in that line first, as Stop does on this page: "Close Shell 1? Anything running in it
ends.", **Close** and **Cancel**, the focus on Cancel. Cancel, Escape, or the focus leaving puts the
line back. After closing, the entry to the left is chosen. If it fails, the line says why and the
shell stays listed.

**A shell that has ended goes from the list by itself**, at the next read, on every device. A page
that had it chosen says "Shell 1 has ended." until the person chooses another entry or opens a
shell; that line is the page's own, and a reload forgets it. If it was the last shell, the strip has
gone and only the Machine Manager is left to choose: it is shown at once, with "Shell 1 has ended."
under its line until the person clicks or types in the pane. Without it, a shell that exits at once
(a broken startup file) would look as if + Shell had done nothing.

**Phone width** (below 768 px): the same, inside the half that shows the Machine Manager. While there
is a machine shell that half's button is named **Manager and shells**. The terminal there has the on-screen keys (Esc, Tab, Ctrl) every terminal has on a phone.

**Remembered.** The chosen entry is remembered per browser and chosen again after a reload. If it is
no longer listed by then, the Machine Manager is chosen. Only the chosen terminal is connected, so one that
is not on screen sends no size and takes none.

**Independent of the Machine Manager.** Machine shells work whatever state it is in: off, failed or
waiting for a sign-in.

### What a machine shell is

1. **Program.** The shell a workspace shell runs, started the same way: on POSIX `$SHELL`, with no
   arguments; when Tower's environment has no `$SHELL`, the account's own login shell. On Windows,
   the `shell.shell` setting of the machine's configuration or its default; no project's
   configuration is read.
2. **Where.** The person's home directory: that of the account Tower runs as (`$HOME`, or
   `USERPROFILE` on Windows). Not the Machine Manager's own directory.
3. **Environment.** Tower's own, less everything a workspace shell also loses (the Claude Code
   session markers; a builder's, an architect's workspace's and the Machine Manager's marks), less
   `CODEV_ARCHITECT_NAME`. Added: `SHELLPER_SESSION_ID` (its id, which `afx rename` uses),
   `TOWER_PORT` and `CODEV_TOWER_PORT` (this Tower).
4. **Number and name.** Each shell has a number, one more than the highest among the machine shells
   listed, else 1, and keeps it whatever it is renamed to. The list is ordered by it. A number that
   has gone from the list may be used again. Its first name is "Shell N"; if another shell has been
   renamed to that, the next number free of such a clash is taken. `afx rename <name>` inside the
   shell renames it under the rules a workspace shell's name follows, unique among machine shells.
   Tower opens, closes and renames machine shells one at a time, so two opened at the same moment
   get different numbers and two renamed at the same moment different names.
5. **Persistence.** Held by a session process, so it outlives Tower. Its id, which is also its
   terminal's, stays the same across restarts.
6. **Not relaunched.** When the shell exits, it has ended. Tower never starts it again.
7. **Size.** The same terminal and the same connection every other terminal uses, so the rule that
   one window holds a terminal's size (Spec 2202) covers it with nothing added. That rule is in
   PR #2213, which is to merge before this one; until it does, machine shells size as every
   terminal on this page does now.
8. **Pasted images** are not taken, as in the Machine Manager's terminal: there is no workspace to
   put them in.

### States

- **running**: Tower holds its terminal.
- **unreachable**: its process is alive but Tower could not connect to it. Tower tries again when the
  list is read, at most once every 30 seconds (it holds a lost connection's terminal that long), and
  it becomes running, or ends. It can't be closed
  meanwhile: Tower signals no process it has not identified. The reason given names the process, so a
  person can end it from another shell.

**Ended** is not a state but the end of the record: the shell's process has exited, or is provably
gone (no such process, or its number now belongs to another). Its record is then deleted, whether
that happened while Tower ran, while Tower was stopped (found at its next start), or with the
machine (so after the machine restarts, the list is empty). Nothing else is an end: Tower stopping,
or losing its connection to a shell that still runs, deletes nothing.

What is stored: one row per machine shell, type `shell`, no workspace, its number as the role
(`shell-1`), its name as the label; deleted when it ends.

### Requests

All under Tower's key and Host check, like every other route. Ids are Tower's.

```
MachineShell = { id: string, name: string, state: "running" | "unreachable", reason?: string }
```

`id` is also the terminal's id for the existing terminal connection, usable while `running`. `reason`
is present only for `unreachable`.

| Request | Success | Refusals |
|---|---|---|
| `GET /api/machine-shells` | 200 `{ "shells": MachineShell[] }`, by number | 503 `STARTING_UP` |
| `POST /api/machine-shells` (no body) | 201 `{ "shell": MachineShell }` | 503 `STARTING_UP`, 503 `MAX_SESSIONS`, 500 `SHELL_FAILED` |
| `DELETE /api/machine-shells/<id>`: closes it | 204 | 404 `NOT_FOUND`, 409 `UNREACHABLE`, 503 `STARTING_UP`, 500 `SHELL_FAILED` |

A refusal's body is `{ "error": "<code>", "message": "<sentence shown to the person>" }`. An id that is
not a listed machine shell's is `NOT_FOUND`: one that has ended, or the Machine Manager's.

Two existing requests by id take a machine shell too. `PATCH /api/terminals/<id>/rename` renames it,
as it does a workspace shell. `DELETE /api/terminals/<id>` does exactly what
`DELETE /api/machine-shells/<id>` does, with the same answers, so no route drops the record of a shell
that is still running. The rest (its output, its size) act on any terminal's id and need no change.
`GET /api/terminals`, the list, leaves machine shells out, as it does the Machine Manager,
so nothing that expects workspace terminals sees one.

The page reads the list on loading, every 5 seconds while it is visible, after each action, and when
a terminal's connection says it is gone. So a second device shows a new shell within 5 seconds.

### When things go wrong

| What happens | What the person gets |
|---|---|
| Tower is at its limit (100 terminals of every kind; one that has just ended counts for 30 seconds more) | "Tower has 100 terminals open, its limit. Close one and try again." The count is checked before anything is started. |
| The shell can't be started (no home directory, no session process) | "Could not open a shell: " and the reason. Nothing is listed or left running. |
| Its record can't be saved | As above; what was started is ended. |
| Close can't end its process | The reason; the shell stays listed. |
| Already closed on another device | It goes from the list, as one that has ended. No error. |
| Tower is stopped or restarting | The page keeps the last list. With a strip, or when the list has never been read, it says "Could not read the shells: " and the reason; known to have no shell, it says nothing more than today. The terminal shows it is reconnecting, as it does today. Both recover by themselves. |
| Tower is starting and has not reconnected its terminals yet | `STARTING_UP`: the page keeps the last list and reads again. Never taken for ended by mistake. |
| The shell exits while Tower is stopped | It is gone from the list once Tower is back. |
| Tower dies between starting a shell and recording it | It is a session process with no record, which Tower's existing startup sweep deals with. |
| Background work a shell left behind after exiting on its own | Left running, as in any terminal. |

### Machine scope: the rule for every reader

A machine-scope row is the Machine Manager's if its type is `machine-manager`, and a machine shell's
if its type is `shell`. Everything that reads the terminal records falls in one of four groups, and
each reader is named in the plan with which:

- **Takes machine shells**: the startup reconnect's machine-scope branch; the reads above; the sweeps
  that end unrecorded session processes or delete logs, for which a machine shell counts as recorded.
- **Takes the Machine Manager only**: everything of its own (start, stop, reconnect, its state and
  `afx manager`). Today these read any machine-scope row; they will ask for the type. Without this, a
  machine shell would be ended at the next Tower start.
- **Takes workspaces only**: a workspace's terminals, names, counts and tabs; the startup passes that
  drop a row whose workspace has gone or is temporary; the sweeps and commands that act on a workspace
  or a builder. They never see a machine shell.
- **Leaves machine-scope terminals out**, the Machine Manager already and now machine shells: the
  list of terminals, the list sent to Codev Cloud, the addresses messages go to.

Typing in a machine shell counts in the owner's time as typing to the Machine Manager does: as the
owner's input, for no workspace.

### Access

No new exposure and no new permission. Whoever can open Tower's page can already open a shell in any
workspace, as the same user of the same machine, and from it reach everything a machine shell does.

- The new routes pass through the one check every route does. Without the key, or with a Host Tower
  does not accept, they are refused with the same answer the workspace shell route gives. Through
  Codev Cloud they work, as the workspace shell route does; that is the point of the feature.
- Nothing about a machine shell is public: no route that works without the key names one.
- **Another Tower** reads this machine only through its one entry point, whose reads are a fixed list
  (what is on the machine, its agents, its decisions). None of those sources carries a machine shell,
  which is why the list is a read of its own. So another Tower neither lists nor reaches one.
- Agents can't message one: it has no address.
- A machine shell's terminal log is kept and swept as every terminal's is.

### The database step

The table's rule becomes: a row with no workspace is the Machine Manager's or a shell's; a row of any
other type has a workspace; the Machine Manager's never has one. Agreed with the architect.

- No column, no table and no row is changed. The database can't alter a rule in place, so the table is
  rebuilt with its rows and its two indexes, in one transaction: if it fails, the old table and its
  rows are as they were, and Tower reports the failure as it does for any step today.
- Number 31: the Attention tab's step (Spec 2209) reached main first and took 30.

### What going back a version does

An older Tower can read the newer database: it has the same tables and columns. But it does not know
what a machine shell is, and hands every machine-scope row to its Machine Manager. The person sees:

- The left pane shows one of those terminals as the Machine Manager. It may be one of their shells.
- Every other machine shell, and the Machine Manager itself if a shell was taken in its place, is
  ended, with whatever was running in it.

This happens only when a newer database is kept on a hand downgrade. Installs here put back the copy
of the database taken before the upgrade, which has no machine shells in it. A person going back by
hand should close their machine shells first.

### One adjacent fix

A workspace shell is not told which Tower it belongs to (`CODEV_TOWER_PORT`), though every other
session is, so `afx` in a workspace shell of a Tower that is not on the default port talks to the one
that is. The same line fixes both shells, and is in this work.

### Not in scope

- The Machine Manager opening shells by itself. VS Code. A shell on another machine.
- **A command for it.** The issue allows one if small. Left out: a person at a command line already
  has a shell on the machine.
- Renaming from the page; a machine's name in its shells' names.

### Where this differs from the issue, and why

1. **A database step.** The issue says only that rows carry no workspace; the table refuses such a
   row today. Agreed with the architect.
2. **No fallback.** When its session process can't be started, a workspace shell opens anyway as one
   that dies with Tower. A machine shell fails with the reason instead: the issue requires that it
   survive a restart.
3. **Where Close asks.** The issue says "in the row". The strip holds only names, so the question is
   asked in the chosen shell's own line, in place, with no dialog.
4. **Ended shells are not kept.** The issue says one shows as ended and can be removed. The architect
   changed this: an ended shell has no screen or exit code worth listing, and a row of them to remove
   one by one is clutter.
5. **+ Shell, not New shell.** The architect changed this too, so that the two pages read alike.
6. **No strip until there is a shell.** The issue says "a strip naming what is there". The architect
   changed this: with no shell it would name one thing and tell the person nothing.

## Success Criteria

In a browser on a scratch Tower, at 390 × 844 and at desktop width, with screenshots of no shells and
of two:

- [ ] With no shell there is no strip, the phone's button is "Machine Manager", and nothing but
      + Shell was added: with a short state, every other part of the page is where it would be
      without it, at the same size; with a long state at desktop width, only the state's own
      wrapping changes (its line grows by the lines it adds, the terminal shrinks by as much).
- [ ] The strip and "Manager and shells" appear with the first shell and go with the last.
- [ ] + Shell opens a terminal; `pwd` prints the home directory.
- [ ] + Shell again opens Shell 2; after a reload both are listed and each shows its screen.
- [ ] After a Tower restart both are running, with the same ids and their screens.
- [ ] Close asks first; Cancel keeps it; Close ends its processes (checked by process, not by the
      page) and it goes from the list.
- [ ] A shell that exits goes from the list, one that exited while Tower was stopped included. A page
      that had it chosen says so in one line.
- [ ] The entry chosen before a reload is chosen after it; if its shell has gone, the Machine Manager.
- [ ] All of the above behind a path prefix.
- [ ] The page does not scroll sideways at 360 px with five shells listed, and + Shell is visible.

On any Tower:

- [ ] Starting or restarting the Machine Manager or Tower ends no machine shell, and opening or
      closing a machine shell does not touch the Machine Manager.
- [ ] The startup passes that drop stale rows leave a machine shell's row alone.
- [ ] At the terminal limit, + Shell gives the plain message and starts nothing.
- [ ] Without the key, and with a Host that is not allowed, the three new requests are refused with
      the answer the workspace shell route gives.
- [ ] No answer to another Tower's read, and nothing sent to Codev Cloud, holds a machine shell's id
      or name; `GET /api/terminals` does not list one.
- [ ] `afx rename` inside a machine shell renames it, keeping its number; a name another machine shell
      has gets "-1" added, as in a workspace.
- [ ] `DELETE /api/terminals/<id>` on a machine shell keeps the record of one that can't be ended.
- [ ] A workspace shell is told its Tower's port (the adjacent fix).
- [ ] The environment a machine shell runs in has none of the variables named above as removed and
      all those named as added.
- [ ] The database step keeps every row of every type byte for byte, and the indexes; a failed step
      leaves the old table.
- [ ] The Windows workflow and the dashboard workflow pass on the branch.

## Constraints

- A live process is never signalled on uncertainty: the existing rules for reused process numbers and
  for sessions that don't answer apply unchanged.
- Every URL the page uses is relative to the page.
- Tests never touch the live Tower: own port, state directory and socket directory; stand-ins for
  agents.

## Assumptions

- PR #2213 (one window holds a terminal's size) and PR #2222 (a test fix) merge first, and main is
  merged here before the PR. (PR #2223, the other test fix, has merged.)
- A terminal limit of 100 is enough for machine shells too.

## Solution Approaches

### 1. Machine-scope rows, shown in the left pane (recommended)

As above. Reuses the terminal, the session process, the scope the Machine Manager already has, and
the pane's own code. Cost: every reader of the records must tell the two kinds of machine-scope row
apart, and the table's rule must be relaxed.

### 2. A hidden workspace for the home directory

Shells there would be workspace shells, with no database step. Rejected: the home directory would
become a workspace to everything that lists, counts, messages, starts, stops or removes one, and each
would need an exception to hide it.

### 3. A fifth tab, "Shells", on the right

Rejected: the owner asked for "the machine manager side", and a shell on the right would hide the
Overview it might be opened to act on.

### 4. Other ways to store it

A table of its own, or a new type of row. Rejected: both still need a database step, and a separate
table would be missed by every sweep that must know a machine shell's process is in use, which is the
dangerous direction to be wrong in.

## Open Questions

- **Critical**: none.
- **Important**: none. (The step's number was settled at the merge: 31.)
- **Nice to know**: none.

## Test Scenarios

1. **Readers**: each reader of the terminal records, given a machine shell's row beside a
   Machine Manager's and a workspace's.
2. **Startup**: live machine shells reconnect, keep their ids and are not swept; one whose process is
   gone, or whose process number was reused, goes with no signal sent; one that exited while Tower was
   stopped goes; one that can't be reached is kept; Tower stopping deletes none.
3. **Routes**: every row of the request table, and the two existing requests by id; two opens at once; close twice; `NOT_FOUND` for the
   Machine Manager's id; key and Host refusals compared with the workspace shell route's; through a
   path prefix.
4. **Failure**: at the limit; home missing; record not saved; a process that will not end.
5. **Database step**: on a database of today's shape with rows of every type; on a fresh one; with a
   failure in the middle; run twice.
6. **End to end on a scratch Tower**, with a stand-in shell where a real one is not needed: create,
   list, type, restart Tower, reconnect, close; processes checked each time.
7. **Browser**: the success criteria at both widths and behind a prefix; the Machine Manager off;
   a list that can't be read; two pages open on one Tower; keyboard use of the strip and the question.
8. **Existing tests** of the left pane, the phone switch and the Machine Manager still pass, changed
   only where the button's name changed.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|---|---|---|---|
| A reader is missed and ends or drops a machine shell | Medium | High: lost work | The plan lists every reader; a test per reader; the end-to-end restart test |
| The table rebuild loses rows | Low | High | The rebuild used by two earlier steps, in one transaction; tested with every type; the architect runs it on a copy of a real database |
| Two database steps collide on a number | High | Low | Agreed rule: first to main takes 30 |
| The strip leaves too little room on a phone | Medium | Medium | One line high; screenshots at 390 × 844 |
| Terminal-size work (PR #2213) changes the terminal under this | Medium | Low | Uses the shared terminal unchanged; main merged before the PR |
| A hand downgrade ends shells | Low | Medium | Said above and in the review |

## References

- Issue #2225.
- Spec 2041: the Machine Manager, its pane and machine scope. Spec 2045: the machine page's Stop.
- Spec 2202 / PR #2213: one window holds a terminal's size.
- Spec 1967: what another Tower may read.
