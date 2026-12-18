# Review: Architect-owned Attention follow-ups

## Summary

An architect can open a follow-up, post independent news and end it. The owner can read, reply and mark it done in the existing Tracking group; Tower queues a reminder to the opener at most once. Three implementation phases delivered durable storage, workspace commands and inbox wiring, then the browser surfaces and metadata-only machine reads.

## Spec Compliance

- [x] **Open and news (storage, commands):** valid scoped id; optional initial text; two additions remain in order without a question number or an owner turn.
- [x] **Permissions and reserved prefix (commands):** opener-only writes from an architect terminal, builder and Machine Manager refused, and items under the reserved prefix rejected by lint and barred from asking there.
- [x] **Reply, Done and history (storage, commands):** owner reply and owner Done enqueue to the opener, not to the hub by default. Owner Done notifies once, and architect Done needs no notice. Ended threads remain readable and cannot take new posts. Removal and archive tests cover kept threads and reminder state.
- [x] **Due (storage, commands):** stand-in time and file-backed reopen tests cover pending due work, no duplicate after restart, rollback if enqueue fails, and no reminder after ending. The mounted sweep also checks registration and running/copy status.
- [x] **Tracking (peer-and-tracking):** Playwright ran on an isolated built Tower, using stand-in agents. At 390px first and then 1440px, both existing groups showed one tracked request and two follow-ups, one overdue. No horizontal scrolling; the owner still had the same one waiting item and nothing new in the responding count. Reply, later news and Done exercised the actual page.
- [x] **Read boundaries (peer-and-tracking):** active metadata on local and peer CLI reads; existing request contracts unchanged. The peer test splits an individual workspace over pages and continues after the cursor's follow-up ends.
- [x] **Documentation:** mirrored decision protocol, architect role, command reference and CLI skill; regenerated shipped skill hashes.

Pictures, phone first: [Tower](2462-attention-an-architect-can-ope/tracking-tower-390.png) · [Workspace](2462-attention-an-architect-can-ope/tracking-workspace-390.png)  
Desktop: [Tower](2462-attention-an-architect-can-ope/tracking-tower-1440.png) · [Workspace](2462-attention-an-architect-can-ope/tracking-workspace-1440.png)

**Before and after, machine Attention** (`workspaces[]`; other existing fields omitted):

```text
Before, local   { items, requests: [{ id, qa, waitingOn, trackedAt?, code, setAside }], … }
Before, --tower { items, ownWords?, … }                 # no requests
After, local    { …same, followups: [{ id, architect, title, owes, dueAt, openedAt, latestNewsAt }] }
After, --tower  { …same, followups: [{ id, architect, title, owes, dueAt, openedAt, latestNewsAt }] }
```

Both projections show active follow-ups only. `dueAt` and `latestNewsAt` may be null, and no posts or QA are present on a follow-up. The local authenticated page paths are separate: workspace `GET …/api/decisions` (and `…/requests` updates) carries `requests.followups`; the Tower page's `GET /api/machine/decisions` carries top-level `followups` per workspace. Those local page payloads contain the thread as requests do.

**Database:** v36 → v37 adds only the follow-up and post tables and indexes. No prior table or row is changed by the migration. The v36 reader leaves those tables untouched, does not see the rows as requests or items, and cannot open, edit, remind or archive them; already-queued inbox entries are ordinary mail it can still handle. An archive containing follow-ups requires a reader that knows that section: the old exact-shape archive validator refuses it rather than accepting and dropping the rows.

## Deviations from Plan

- The route lifecycle tests extend the existing decisions request fixtures instead of setting up a second equivalent HTTP fixture. The scheduler has its own small test file.
- Plan review recommended smaller units for peer and page work after Porch loaded the three phase ids. The branch kept the loaded phases and exercised the peer and page units independently.
- The repository config skips the aggregate Review e2e command. Ran the relevant real Playwright Decisions suite explicitly; the dashboard workflow is dispatched once on the gate head, as instructed.
- At the first PR gate, Tower Integration Tests caught a stale exact-object expectation in `peer-reads.e2e.test.ts`. Porch's implementation check runs the unit config, which excludes `*.e2e.test.ts`, and the aggregate Review e2e check was disabled. The receiving-Tower test now opens a follow-up and posts news locally, checks the seven metadata fields in the relayed read, and confirms that the post sentinel does not cross.

## Consultation Feedback

### Specify Phase (Round 1)

- **Codex — REQUEST_CHANGES. Addressed:** defined field limits and peer paging, lost-cursor behavior, removed and transferred workspaces, and owner Done with no current opener registration. Kept peer coverage as explicitly requested.
- **Claude — REQUEST_CHANGES. Addressed:** separated the two local page payloads from the CLI and peer projections; defined stopped-workspace reminders, both owner counts, reserved-prefix inertness, answer arity, and history shape. **Rebutted:** suggestions to rename the command, change the obligation wording or defer peer coverage did not match the issue and architect's confirmed contract.

### Plan Phase (Round 1)

- **Codex — COMMENT. Addressed:** listed strict archive validation seams; isolated peer and UI tests. Retained the availability check the architect required.
- **Claude — COMMENT. Addressed:** pinned shared card/thread mode, lookup before request routing, missing-registration and ended-show coverage, distinct thread and summary types, and cursor/file mutation semantics. Kept the already loaded phases and dropped the fragile planner-output assertion while retaining the partial SQLite index.
- **Gemini — N/A:** the workspace's configured ASPIR consultation lanes are Codex and Claude.

### PR Review (Round 1)

- **Codex — REQUEST_CHANGES. Addressed at gate sequencing:** the dashboard workflow must run once on the gate head, not on the interim head the review saw. The local Playwright pass does not replace that dispatch; link its run with the gate evidence.
- **Claude — APPROVE. Addressed:** made the missing-number and list hints clear, aligned follow-up news refusal logging, checked the reply-to-inbox size bound, compared due workspaces by workspace key, and clarified that ended follow-ups are read in CLI history. Workspace page History remains unchanged.

## Lessons Learned

### What Went Well

Separate storage and a narrow type let the peer read carry less data than the authenticated dashboard without changing how existing requests work. Testing identical successive news posts caught the distinction from de-duplicated answers to questions.

### Challenges Encountered

The initial full run hit unrelated PTY launch failures. The files passed in isolation and the full check passed in the low-load retry. The final implementation check first found a deterministic, stale exact-shape expectation on a production peer route; extending that fixture to assert actual metadata and exclude the ended row resolved it.

### What Would Be Done Differently

Capture and inspect the screenshot at the first viewport before collecting the next. In scrollable panes, a full-page or element screenshot can still show only the visible part of a long group. Increasing capture height without changing the verified viewport width made the complete group visible.

### Methodology Improvements

For a protocol-controlled data contract, include both the exact-shape production route fixture and the receiving-Tower integration test in phase-level focused tests, as well as the projection and join tests.

## Architecture Updates

- Routed **cold**: described the separate durable follow-up tables and inbox claim, and the distinction between authenticated page thread data and the metadata-only CLI/peer read. Existing HOT state and inbox invariants already apply; no HOT change.

## Lessons Learned Updates

- Routed **cold** under Testing: **[From 2462]** nested-pane screenshots can clip expanded cards even when captured full-height. Applies to nested scrolling panes, not a list scrolled by the document itself. The first phone capture exposed the problem (went wrong).

## Flaky Tests

The initial durable-storage full unit run had 35 failures below. Most raised `posix_spawnp failed`; shellper cases instead reported missing child startup information or a process that never started. All passed in a focused rerun and in the complete low-load retry. No test was excluded or edited for these failures.

| Existing test file | Observed failing cases |
|---|---|
| `session-manager.test.ts` | 9; create/attach, kill, restart fallback and stderr tail tests; child startup failed. |
| `shellper-survive-parent-exit.test.ts` | 2; survives parent exit and tears down the PTY child; missing child info / child never started. |
| `bugfix-1813-session-tree.test.ts` | 2; ends a separately sessioned child and a stopped spawn-helper; spawn failed. |
| `bugfix-2164-replay-no-frame.test.ts` | 5; replay recovery and nudge delivery; spawn failed. |
| `bugfix-2199-nudge-arm.test.ts` | 5; nudge after adopt and its exclusions; spawn failed. |
| `bugfix-2221-recorded-process.test.ts` | 1; ends the terminal Tower started with no shellper; spawn failed. |
| `bugfix-2427-standin-delivery.test.ts` | 6; stand-in PTY delivery, non-submission and interrupt cases; spawn failed. |
| `spec-2104-cutover.test.ts` | 1; Enter keeps No and y cuts over; spawn failed. |
| `spec-2104-trust.test.ts` | 4; trust-offer cases driven on a terminal; spawn failed. |

## Follow-up Items

None required for the feature. The PR gate, exact-head runtime verification and any live install remain separate protocol decisions.
