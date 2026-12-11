# aspir-2225: a shell on the machine, from Tower's machine page

## 2026-12-11: specify

- The issue's design assumes a shell's record with no workspace fits the table. It does not: the
  table's CHECK allows that only for the Machine Manager. Told the architect, who agreed to a step
  that relaxes the CHECK and changes nothing else. Number 30, or 31 if the Attention tab's step
  reaches main first; settled at the merge.
- The danger in this work is not the new code but the readers of the records. The Machine Manager's
  reconnect takes every record with no workspace as its own and ends all but the first, so a machine
  shell would be ended at the next Tower start.
- Found on the way: a workspace shell is not given `CODEV_TOWER_PORT`, so `afx` in one on a Tower off
  the default port talks to the default one. In the spec as an adjacent fix.
- Spec written: shells live in the left pane beside the Machine Manager, in a strip with New shell.
- The architect read the spec and changed two things: an ended shell goes from the list and its
  record is deleted (no Remove, no "ended" entry); and the control is "+ Shell", as in a workspace's
  dashboard, not "New shell". Both in the spec. So the risk moves: deleting a record on a lost
  connection, or on Tower stopping, would lose a running shell. The spec says neither is an end.

## Plan written (2026-12-11)

Four phases: the records (database step and every reader), Tower (the module and routes), the page (the
strip), the proof (browser, documents, CI). The records come first because they are the part that can
lose someone's work.

Two decisions the spec left open:

- A machine shell has one id for its terminal, its session process and its row.
- Tower deletes a shell's row only on the session manager's `session-exit`, a process provably gone, or
  a refused identity. The terminal's own `exit` event also fires when Tower only lost the connection,
  so it is not used.

Two readers would do harm today and change in phase 1: the startup reconcile and the Machine Manager's
own lookup both take every row with no workspace as the Machine Manager's. Start would have adopted a
shell as the Machine Manager.

Holding for the architect's word before the plan's review round.

## The architect's word on the plan: go on (2026-12-11)

Changes: "+ Shell" has no `aria-label`; with no machine shell there is no strip, only "+ Shell" in the
Machine Manager's line, and the phone's button keeps its name; `signalRecordedProcess` (PR #2222) is
the only way a shell's process may be signalled; main is merged with that PR before
`tower-terminals.ts` is touched and before phase 1 is marked done.

One case that left open: the last shell ends by itself while chosen. With no strip there is nothing to
choose, so the Machine Manager is shown at once, with "Shell 1 has ended." until the person clicks or
types in the pane.

## Plan reviewed; phase 1 begun (2026-12-11)

Plan review: Codex and Claude both COMMENT; answers in
`codev/projects/2225-machine-page-open-a-shell-on-t/2225-plan-iter1-rebuttals.md`. The architect answered
my two questions: Close on a connected shell goes through `stopTerminal` (the whole tree);
`signalRecordedProcess` only where Tower holds no connection, and the code says so in one sentence where
Close chooses. The last shell ending by itself goes back to the Machine Manager with the ended line.

Phase 1 so far, uncommitted: step 30 (schema CHECK, `rebuildTable`), `isMachineManagerSession` /
`isMachineShellSession`, `persistedMachineManagerRows` by type, the step-number tests moved to 30, and
`spec-2225-migration-v30.test.ts`. The ten migration test files pass (163 tests). Waiting on PR #2222
before touching `tower-terminals.ts`.

## Phase 1 finished (2026-12-11)

- PR #2222 (the signalling fix) merged into main at 15:52 UTC; main merged here before
  `tower-terminals.ts` was touched. The two test files held back until then run again (the
  architect lifted the exclusion), and since #2222 a unit test that signals a process it did not
  start fails by design.
- Readers table re-checked against the merged code: #2222 changed only how the reconcile signals
  a swept workspace row (`signalRecordedProcess`) and no reader's choice of rows. One reader the
  table missed, `afx workspace recover`, goes through `getTerminalSessionsForWorkspace`, so it is
  workspace only.
- The reconcile now hands the Machine Manager only its own rows (`isMachineManagerSession`) and
  keeps and logs a machine shell's until phase 2's module takes it. Its hook is renamed
  `adoptMachineManagerSessions`, since it no longer gets every machine-scope row.
- Tests: every reader `spec-2041-machine-scope-readers` covers now runs with a machine shell's
  row too (husk sweep, per-workspace readers, the worktree prune, the machine-status memory
  figure, workspace removal, `afx manager attach` with Tower down, canonicalization, whoami,
  builder lookup, the reconcile). A Start with two machine shells' rows present (one dead, one
  alive) leaves both untouched; against the old query that test fails, the rows deleted.
  `workspaceShellpers` (machine-status) and `recordedMachineManagerSession` (manager) are
  exported for those tests.
- Database step is still 30: the Attention tab's step has not reached main.
- The #2199 test's Machine Manager row said `type: 'shell'`, which only the old CHECK made
  harmless; it says `'machine-manager'` now.

## Phase 2: machine shells in Tower (2026-12-11)

Two commits, one plan phase (the deviation the state file recorded): the module, types and wiring;
then the routes, with the adjacent `CODEV_TOWER_PORT` fix for workspace shells.

- `servers/machine-shells.ts` holds every machine shell's terminal, session process and record under
  one id, and runs open, close, rename and each reconnect one at a time.
- A record goes only on the program's exit (the session manager's `session-exit`), a session process
  provably gone or refusing its identity at reconnect, or a Close. A lost connection makes the shell
  `unreachable` with the reason, retried at most every 30 seconds when listed; Tower stopping deletes
  nothing.
- Close on a connected shell goes through `stopTerminal` (whole tree); a shell Tower cannot connect
  to is refused as UNREACHABLE, and Close signals no recorded pid. The one sentence saying so is
  where Close chooses.
- `DELETE /api/terminals/<id>` on a machine shell goes to the same Close, so no route drops the record
  of a shell still running; `PATCH .../rename` renames among machine shells, keeping the number.
- The terminal list and the list Codev Cloud is sent leave machine shells out; no read another Tower
  makes names them (`PEER_READ_NAMES` unchanged).
- Adjacent fix: a workspace shell was never told its Tower's port, so `afx` inside one on a Tower not
  on 4100 reached the wrong Tower. Both ways it starts now set `CODEV_TOWER_PORT`.
- Phase 1's reconcile test asserted the "Keeping N machine shell rows" log that this phase replaces;
  it now asserts the hand-off to the machine shells, and that either owner's reconcile throwing
  leaves the other its rows.
- Tests for the three readers the plan marked "None; test" that need a machine shell in memory: the
  session log sweep keeps an open shell's log (its id is among the terminals Tower holds); a machine
  shell on claude's sign-in screen (claude run by hand in it) has no screen profile and is never
  restarted; owner time counts a machine shell's input for no workspace.
- End-to-end, on a scratch Tower with `/bin/sh` (9 tests): open, `pwd` is the home, the environment
  printed by the shell; a second; nothing workspace-shaped, and the sources of another Tower's three
  reads hold neither ids nor names; a Tower restart keeps both (same ids, processes, screens) and the
  Machine Manager; restarting the Machine Manager leaves them; exit while running, exit while Tower is
  stopped and a killed session process all leave no record; `afx rename` (the built CLI) inside one
  reaches this Tower; Close ends a background child too, and a second Close is NOT_FOUND; no key, a
  wrong key and a bad Host answer exactly as the workspace shell route does, and the tunnel's marker
  with the key is accepted.
- Deviation: the e2e does not reach the terminal limit. Tower's limit is fixed at 100 with no
  override, so reaching it would start 100 shells on the machine. The limit's refusal is covered by
  the module test (a real terminal manager at a small limit) and the route test (503, the sentence).
- The e2e's first two runs failed on the test itself: `/bin/sh` here is bash, whose history expansion
  read `!"` in the typed line as a history event. The line now ends with `$!`.
- An exited shell's session process stays until the next start's orphan sweep, as every exited
  shell's does (the session manager unlinks its socket; #905, #1198). Not changed here.
