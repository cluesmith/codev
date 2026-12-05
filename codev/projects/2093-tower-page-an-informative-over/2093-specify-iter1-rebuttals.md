# Spec 2093, iteration 1: responses to review

Both reviewers asked for changes. Each point was checked against the code before acting. All were
accepted; none is disputed. Commit `0dd169c0d`.

## Codex

| Point | Response |
|---|---|
| Partial token failures undefined and unrepresentable | **Changed.** Token states are now per harness source, not per cell (R3): all read → figures; any first pass running → every cell "reading…"; some read, some not → the read sources' sums under a heading naming them ("Tokens · 24 h · Codex only") with the missing one's reason in the note; none read → "not known". "All" is always the sum of the rows, in the same state. R10's contract now carries `tokens.state` and per-harness rows; the per-row `tokensReason` is gone. |
| R4 contradicts the input paths; `USER via` messages travel by the mailbox | **Changed.** Verified: `write(data, 'external')` records every external writer, the raw write route included. The count is now taken in `handleUserInput` (live clients only) by applying the pure `stripTerminalReplies` itself; the gate's `write()`, `inputSeq`, `lastInputAt` and `WriteOrigin` are explicitly unchanged (R4, Constraints, a risk row, a test that the gate's tests pass unchanged). `USER via` messages are a separate count taken when Tower accepts them. |
| The Agents source claim is wrong (`builderCount`/`summary` include finished builders) | **Changed.** Verified. The Agents cell is now derived from the architect nodes (live architects, each node's unfinished `builders`, exited agents left out), with the working count equal to `activity.working`; a unit test pins it. |
| "Since <time>" cannot be derived with no input | **Changed.** Tower writes a coverage row (NULL workspace, 0 inputs) for every block it runs through, so the oldest row is the record's start across restarts and with no input. |
| Token-window edges: absent vs unreadable directories, partial file failures, bucket granularity, path normalization | **Changed.** A missing directory is "no records"; an unlistable one makes the source unreadable; an unopenable file or bad line is skipped and counted in the note. The window is 240 six-minute blocks (both columns), per-block sums cached. Paths compared after resolving symbolic links, and on Windows in `workspaceKey()`'s spelling. Tests added for each. |
| Scope larger than the framing | **Changed.** The Problem Statement now names the background work; Open Question 4 offers the owner a stated cut (R4 and R5 to a 4.0.x, the columns saying "not read in this release"); the phases will be ordered so that cut is clean. The agents' memory series and its per-minute process-table read are cut. |

## Claude

| Point | Response |
|---|---|
| 1. Codex baseline contradicts the first-read rule | **Changed.** The first read's baseline is the last `token_count` before the window (read back from where the binary search lands), zero when none; per-block sums hold each line's growth over the previous one. Test: a session begun days earlier counts only its growth inside the window. |
| 2. The input seam does not exist in the stated shape | **Changed.** Same as Codex's second point: counted in `handleUserInput` with its own call to the pure filter; no new `WriteOrigin`, no edit to the gate's hot path. |
| 3. The table is a migration (v23) with two tests pinning v22 | **Changed.** Named in R4 and the Constraints, with both tests. |
| 4. Quota has no data path; no "reading…" state | **Changed.** R5 now requires the same pass to keep, per harness, the newest Codex `rate_limits` (with `plan_type`) and the newest Claude limit rejection; R7 and the contract add "reading…" and "not known" states. |
| 5. Dedup scope, window alignment, "All" with a null row, cache eviction | **Changed.** Seen ids per file expire with their blocks; the window snaps to 240 blocks including the in-progress one; "All" follows the source states (no per-row nulls remain); blocks leaving the window and files older than it are dropped from the cache. |
| 6. Scope; cut candidates | **Partly changed.** Open Question 4 offers the owner the cut you describe. Of the three cut candidates: the agents' memory series is **cut**. The per-kind tooltip is **kept**: cached input dominates the totals, and without the split a reader would take the figure for fresh work; it costs three numbers per block. Claude's last limit is **kept**: the issue asks for "the last limit message seen" by name, and it is the only quota fact Claude gives. |
| 7a. "The Site Manager never reads them" overstates enforcement | **Changed.** R9 now says what is enforced: no agent-facing surface carries them (`afx site`, the Site Manager's tools and role); an agent holding Tower's key could still call the read or open `global.db`, as for any of Tower's state. |
| 7b. Naming collides with `/api/overview` | **Changed.** The read is `GET /api/site/usage`, answering `SiteUsageReport`. |
