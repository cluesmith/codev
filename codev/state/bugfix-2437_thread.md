# bugfix-2437 thread

## Investigate (2026-12-17)

- Merged origin/main first, as the architect asked (PR 2436 touched `decisions/lint.ts`; it only exported `codeSpans`).
- Reproduced on a scratch copy of the issue's file: `afx attention lint` prints `0 to fix`, exit 0; the parser gives no items and no problems.
- Root cause:
  - `servers/decisions/parse.ts` `parseDecisions` takes items only from `###` headings inside a `## Open` section. Every other `###` heading is skipped without a word: no item, no file problem.
  - `servers/decisions/lint.ts` in decisions-file mode reports only the parser's `open-missing` and repeated Open/Ruled headings, then lints the parser's items, so an item it never read is never looked at.
  - `afx machine attention` (`commands/machine-render.ts`) prints no file problems at all today, even locally, where `GET /api/machine/decisions` carries them. The remote read between Towers (`PeerDecisionsWorkspace`) carries none either: per the issue, not widened here.
- Where the pages show a file's problems today: the workspace tab's `decisions-notice` lines (`DecisionsView`) and the Tower page's note lines (`DecisionsPanel` `NoteLine`), both worded by `DECISIONS_FILE_PROBLEM_TEXT`. Both use one code per line, with no room for ids, and the Tower page's report check (`reportShapes.ts`) refuses any code it does not list, so a new code needs a line there.
- Plan: a new file problem `items-outside-open` and an optional `outsideOpen: string[]` (the ids) on the document; lint gets one finding per such heading; the two pages word it with the ids in the places they already use; `afx machine attention` gets one line per file problem (locally). Fenced headings are already not headings in `grammar.ts`. Roughly 300 lines with tests: fits BUGFIX.

## Fix (2026-12-17)

- Did as planned. New file problem `items-outside-open`; the ids in `DecisionsDocument.outsideOpen` (optional, present only with the problem). The pages' fixed table `DECISIONS_FILE_PROBLEM_TEXT` became `decisionsFileProblemText(problem, outsideOpen)`, since the new words need the ids; its two users (workspace tab, Tower page notes) are the only ones.
- Also: neither page says "Nothing needs your attention." beside this note (it would contradict it). The CLI keeps "nothing waiting": it is a count, and the reader does not count hidden items, as the issue asks.
- `afx machine attention` had no line for file problems before: it now prints one per problem, on this Tower only (from `GET /api/machine/decisions`, which it already read for requests). The read between Towers (`PeerDecisionsWorkspace`) carries no file problems; not widened, as the issue says.
- Lint reports the finding only for a decisions file: in an item file, the `#`/`##` heading that puts an item outside is already a finding.
- Browser check on a trial Tower (decisions Playwright config, own port, scratch state and socket dirs): the new e2e test at 390 then 1440 wide. Screenshots in `codev/reviews/bugfix-2437/`. One look: on the phone the id can wrap at its hyphen ("main-" / "1."); left as is, ordinary wrapping.
- Every new test failed with the original sources put back (checked by swapping the files, no stash), and passes with the fix.

## PR (2026-12-17)

- PR #2438 opened. One review round, codex and gemini only (the architect's word: no claude lane this time). codex APPROVE, gemini APPROVE, no issues from either; nothing changed after.
- Porch's full package suite passed in the fix phase (under the suite lock, released after).
- CI on the PR's first head: Tower Integration Tests failed in `peer-reads.e2e.test.ts` (two tests compare the local attention JSON against the remote one, and the local one now carries each file's `problems`). The test's `asReadFromAnotherTower` now leaves `problems` and `outsideOpen` out too, as it already did requests and stuck terminals: the remote read carries no file problems, by design. Everything else was green, and the dashboard e2e passed on that head.
- Main then moved: Spec 2431 (PR #2434) merged and changed the same decisions files, so GitHub ran no checks on the PR (it conflicted). Merged origin/main, no rebase. The one conflict was in `DecisionsView.tsx` imports, where both sides were kept. Spec 2431 added an always-present, empty `decisions-done` status line, so my DecisionsView test's single `getByRole('status')` found two; it now uses main's `fileStatus()` helper. Re-ran the touched tests and the decisions tests on the merged head, all green, plus the two browser tests on a trial Tower. The screenshots in `codev/reviews/bugfix-2437/` are retaken from the merged head.

## Overview and `afx machine` (2026-12-18)

- The architect looked at the gate head and found the Tower page's Overview, the page shown on load, still said "Nothing needs your attention." under its Attention heading with a file whose only item is above `## Open`. Asked: wherever Attention is summed up across workspaces, never say nothing waits while a running workspace's file has such an item; say it in one line there.
- Checked each place named:
  - Overview's Attention block: said it. Now it lists the same note line as the Attention tab (`NoteLine`, exported from `DecisionsPanel.tsx`) and is empty only when no file has items outside `## Open`.
  - `afx machine`'s `attention:` line said `0 waiting`. The machine report's workspace now carries `outsideOpen` (absent with none), and the line names the items after the count, never `0 waiting` beside them. Another Tower's `machine` read copies its fields one by one and does not carry it: not widened, as with the decisions read.
  - `afx machine attention` said `(nothing waiting)` above its `file problem:` line; it no longer does while the file has items outside `## Open`.
  - The Tower page's Attention tab label and the workspace list's chips print nothing at zero (no "0", no words), so they never say nothing waits; left as they are.
- New tests (Overview model, the `attention:` line, the machine report field, `afx machine attention`) each failed on the previous head's sources and pass now. The browser test checks the Overview too, at 390 then 1440. Its committed picture is the Attention block alone, since the rest of the Overview shows the machine's own figures and sign-ins.
