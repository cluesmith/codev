# Spec 2410, PR review iteration 1: answers to the reviews

Both reviewers asked for changes. Three of the points are about the gate head, which is not final yet: the
architect has said the head goes to the gate only once issue #2417's fix (PR #2423) has merged and been taken
into this branch, because R13.5 checks it "with issue #2417 in main". The rest are changed in commits
`f09cca2d6` (main merged), `a24e22665` (skill hashes), `fdfe1f113` (code) and `e1d0cae2b` (review).

## Codex (REQUEST_CHANGES)

1. **SC-R13 has not run and no owner's word is recorded.** Agreed that it is unmet, and it stays a merge
   condition. It is not something this branch can do alone: R13 starts a real Codex, which only the owner's
   word allows. The architect files it as its own Attention item once the head is final, with the exact list
   of what it starts and reads. `contract-versions.ts` stays empty until it passes.
2. **SC-PAGE-6 not checked on the gate head.** Agreed: the dashboard browser suite is dispatched once on the
   gate head and linked in the PR, as the review says. Dispatching it now would spend the run on a head that
   will move when #2417 comes in.
3. **Both e2e suites ended with a failure and only the fixed tests were rerun.** Agreed: both suites run
   whole again on the gate head, on a slot from the architect (whole-suite runs are one at a time among the
   architect's builders). Both failures were this branch's own tests, and both passed alone after their fixes.
4. **The PR conflicts with main (`lessons-learned.md`).** Changed: main merged in; both sides' lessons kept;
   the skill hashes regenerated for main's afx skill (its skill-refresh test passes). GitHub now reports the
   PR mergeable.
5. **The Windows run on the gate head is not recorded.** Agreed, as 2: dispatched on the gate head and linked.

## Claude (REQUEST_CHANGES)

1. **The branch does not merge into main.** Changed, as Codex 4.
2. **Neither e2e suite has a whole clean run on the final head; SC-PAGE-6.** Agreed, as Codex 2 and 3.
3. **SC-R13.** As Codex 1.
4. **A harness in the table without the page's words throws at render; the test pinned a literal list.**
   Changed: the test now holds that `PROGRAM_WORDS` and `CONVERSATION_HARNESSES` have exactly the same keys,
   and that each harness's words name its row. I kept the throw: a harness the page offers the view for,
   with no words, is a programming error to catch in a test, not a case to draw with another program's words.
5. **`legacyCall` is wider than R6.4's list (`shell_command`, `args.cmd`).** Changed: named under the
   review's Deviations (phase 2), with why (both from memory of Codex's tools, to be confirmed by R13 or the
   format check; a wrong guess only changes the card).
6. **`launchProgram()` split a quoted path with spaces.** Changed: a leading quoted path, in double or
   single quotes, is one program, read as `detectHarnessFromCommand` reads the line; tests for a Windows
   path under `Program Files`, a macOS path with a space, and a quoted bare name.
7. **Two orphaned doc comments.** Changed: the stale R7.6 comment in `program.ts` is gone, and `idleText`'s
   comment is back above `idleText` in `MachineManagerPane.tsx`.
8. **A tab open across `afx codex-view` keeps its start-up case until it reconnects.** Not changed: the spec
   asks for no liveness there, and the text the tab shows tells the person to start a new agent, which opens
   a new stream.
