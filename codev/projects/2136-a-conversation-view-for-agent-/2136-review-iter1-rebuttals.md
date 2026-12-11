# Spec 2136, PR review round 1: rebuttal

Both lanes reviewed PR #2172 at 04a9287c0 with an empty diff. GitHub could not build one while the
PR conflicted with main, so each read the files on disk. After the merge the PR merges cleanly, so the
next round sees the diff.

## Codex — REQUEST_CHANGES

1. **The PR conflicts with main.** Changed. Main is merged in (5aa4e6312). The conflicts were two
   test-infrastructure files from bugfix-2055 (the file viewers through the prefix), and both are
   resolved as unions:
   - `packages/codev/playwright.config.ts` ignores both `FILE_VIEWER_SUITE` and `CONVERSATION_SUITE`;
   - `prefix-stand-in.ts` takes both `towers` (this branch) and `csp` (main), and applies main's
     `options.csp ?? CLOUD_CSP` on every answer.

   Main is still at migration 26, so this branch's v27 stands. After the merge:
   - the type check is clean;
   - the real-Tower conversation suite passes (43 passed, 3 skipped; 7.8 min) on a rebuilt dashboard
     and Tower;
   - GitHub reports `mergeable: MERGEABLE`;
   - Windows ran on the new head (48468186734) and failed 4 tests:
     - one assertion was mine: `'/'` as a HOME holding the person's home. On Windows, `/` is the root
       of the current drive (`D:` on the runner), not of the person's (`C:`), so the guard was right
       to accept it. The test now uses the person's own drive root, `parse(person).root`;
     - the other three were `peer-pipeline.test.ts`, the Windows-flaky test already named in the
       review's Flaky Tests.
2. **SC1.28 is unchecked.** Disagree that it blocks this round. SC1.28 is the owner's own look at the
   final build. The architect asked that no Tower be started for it yet: they are asking the owner from
   which device he would open it, and they wrote that the Codev Cloud trial may serve as his look. Both
   parts of that trial have run and passed, part 2 through staging's real edge. SC1.28 stays open for
   the owner, and the review and the PR say so.

## Claude — REQUEST_CHANGES

1. **(Blocker) the conflict with main.** Changed, as above. It was not the migration number.
2. **`AgentPane`'s `sizeless` assumes the harness is known at the first render.** Changed: the comment
   says what holds and what does not.
   - `/api/state` gives the harness with the tab for an agent Tower has identified.
   - A tab whose harness Tower names only later (an agent just started) sizes its terminal once when
     it mounts, as before. `App.agent-pane-off.test.tsx` covers a harness that arrives later.
   - I did not hold the size for an unknown harness: a terminal Tower never identifies would then
     never be sized.
3. **The conversation stream ignores backpressure.** Not changed here; added to Follow-up Items and to
   the PR's Known limitations. `/api/events` does the same, the 64-stream cap bounds it, and a fix
   belongs to both streams at once.
4. **(Nit) the replay guard accepts a HOME holding the person's home.** Changed: `--home` is refused when
   it is or holds the person's home. The test now covers `/` and a parent folder (4293d55f7).
5. **The PR body leaves out two follow-ups.** Changed: the 12 pre-existing apps/web test type errors and
   the real-Tower fixtures naming 2.1.340 are now in the PR's Known limitations.
6. **SC1.28 must use the final head.** Agreed; noted for whoever runs it.
7. **`Connection: keep-alive` on HTTP/2.** No change: the reviewer notes it is correct for Tower's
   `node:http`.
