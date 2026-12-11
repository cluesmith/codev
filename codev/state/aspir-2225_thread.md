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
