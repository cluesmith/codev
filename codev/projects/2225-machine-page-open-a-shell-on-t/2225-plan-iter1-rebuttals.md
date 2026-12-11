# Plan review, round 1: answers

Both reviewers: COMMENT. Both warned that the tree changed during their run: the writer was this
builder, starting phase 1's database step while they ran. Neither reviewer wrote anything.

## Codex

1. **Renames run one at a time with opens and closes.** Agreed; the plan already serialises them
   (phase 2, module). Tests for concurrent renames and a rename between an open and a close go in
   `spec-2225-machine-shells.test.ts`.
2. **Re-read when a terminal says its session is gone; clearing "Shell N has ended" on a click or key.**
   Added to phase 3, with tests.
3. **Dependencies understated.** Phase 1 now names PR #2222. PR #2213 is already merged into this branch
   (5d18dbce8), so it is no dependency.
4. **The `sqlite_master` check and the bundle sizes go beyond the spec.** Kept. The architect asked
   for the step to be tested for indexes and triggers left intact; the sizes are the cost
   measurement the plan checklist asks for.

## Claude

1. **Phase 1's dependency.** Fixed, with what happens if PR #2222 does not merge in time.
2. **Invariant 12 false from phase 1.** Moved: `arch.md` Invariant 12 and `arch-critical.md` change in
   phase 1.
3. **The "gone" read.** Added (Codex 2).
4. **Four sentences with no test.** Each is named in `MachinePane.test.tsx`'s list.
5. **POSIX `machineShell` differs from `workspaceShell()`.** Said, with the reason; `workspaceShell()` is
   left alone.
6. **The adjacent fix's fallback.** It gains `CODEV_TOWER_PORT` only. `TOWER_PORT` and
   `SHELLPER_SESSION_ID` serve `afx rename`, which a non-persistent shell cannot keep.
7. **Split phase 2.** Done as two commits within the phase, not as two phases: the architect has asked to
   hear when "step 2" is done, and the numbering they use stays.
8. **A third copy of the reconnect.** The model is named (`adoptSessions`), with `capRingSeed` and
   `{ mirrorSeed, adopted: true }`. Nothing is extracted: the copies differ in restart options and in
   what a failure means, and that difference is where the risk is.
9. **Citation.** Fixed to `pty-session.ts:603-608`, and the difference from the Machine Manager's
   `watchExit` is noted.
10. **The strip entry while the Machine Manager runs or is unread.** No word in either.
