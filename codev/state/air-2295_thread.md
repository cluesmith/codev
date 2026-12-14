# air-2295: a Responding count beside Waiting (Issue #2295)

## What the pages said before (a throwaway Tower, phone width, the stand-in as `main`)

One open decision, then a request sent to `main`, then its answer:

- No count had the unanswered request in it. Tab label, heading, Overview, the workspace's chip,
  `openDecisions`, `attention.waiting` and `afx machine` all stayed at 1 on the send and went to 2 on
  the answer.
- It was *worded* as waiting in four places. It sat in the list headed "everything waiting on you, by
  kind, oldest first"; its row's state was "waiting for main" and its card's "Waiting for main's
  answer" (both only for a screen reader or a resting pointer; the eye saw "Considering…"); and
  `afx attention requests` said "waiting on main for an answer to question 1".
- Nothing anywhere said how many requests were being answered.

## Decisions

- Responding is the issue's own rule, `waitingOn` the architect. So a request held at the inbox, or
  whose message was dismissed, counts there too; its row says which ("not yet with main", "main did
  not get it") rather than "main is responding".
- New fields are optional and separate: `attention.responding` on the overview, and `openRequests:
  { waiting, responding }` per running workspace on `GET /api/machine`. `attention.waiting` and
  `openDecisions` mean what they did.
- Fixed in place: off Overview and Attention, the Tower page's labels come from `/api/machine`, whose
  `openDecisions` is null for a workspace with no decisions file. Such a workspace's answered request
  was in the label on one tab and gone from it on the next. `openRequests` is given for it, so the
  label now holds.
- A question on a decision *item* still says "asked, waiting for web": it is not a request, and the
  item itself does wait on the owner.
- What another Tower may read (`afx machine --tower`) is an allowlist, and it is unchanged.

## The architect's decisions (14 December), after the finding

The owner saw it "At the top of the attention page". The number there was right; the line under it,
"everything waiting on you, by kind, oldest first", with the unanswered request as the first row below
it, is what called the request waiting. I had written a first version before the architect asked for
the finding first; I said so and held until they answered.

- The top line says "1 waiting · 1 responding", each only when it is not zero. So "0 waiting" is gone.
- The line under it no longer says everything waits on the owner.
- The requests being answered sit below everything that waits on the owner: an answered request in the
  Requests group at the top, one being answered in a Responding group under the kinds.
- Any answer counts as complete. An early "on it" moves the request to waiting; there is no "not final".
- The count line takes a third word (Stuck, #2294) without rework: one list of words in `counts.ts`.

Moving a card has one cost: it is drawn anew in the other group, and an owner typing a follow-up there
lost the cursor mid-word. `RequestCard` now hands the focus and the cursor to the new box.

## Where this meets #2294 (Stuck; the per-workspace count)

Its worktree has no spec or code yet. Both touch `machine-decisions.ts`, `machineTree.ts`,
`overview.ts` and the tab labels. The count words live in one file, `workspace-views/.../counts.ts`, and
each chip is a field of its own (`respondingChip`), so dropping the per-workspace count is dropping a chip. #2299's Tracking list goes
at the bottom, after the Responding group.

## Checks

- The first dashboard suite on GitHub failed on two browser tests of the machine view that I had not run
  here: they expected "Attention · 0 waiting" and an overview with no `responding`. Both now expect the
  new behaviour. A change to words on the Tower page needs the Machine Manager config's suite, not only
  the suite of the feature.
- Porch's test check was cut off once at its 30 minutes with the machine under heavy load; every
  failure in it stopped at its own time limit, and the tests that had failed in the same way just
  before all passed when run alone. Run again in its turn, the whole suite passed (15 minutes), and
  that run is the one porch's implement phase advanced on.
- On Node 26 the dashboard's unit tests failed in bulk here on an undefined `localStorage` (243 of
  them). With `NODE_OPTIONS=--no-experimental-webstorage`, which turns off Node's own global, only one
  test of this change was left failing. I did not run them on unchanged code.

## Review

PR #2306. Codex and Claude both found the feature sound and asked for changes. Fixed: a check in the VS
Code harness that still looked for "0 waiting"; the reason requests could not be read, which was dropped
for a workspace with no readable decisions file; the record of the reply box being typed in, which was
never cleared when its request left the list. That record cannot be cleared in the old card's own
cleanup: React runs it before the new card has read the record, so it is cleared just after the commit.

Not taken: counting requests only for a workspace with no file, not for one whose file cannot be read.
The decisions read counts such a workspace's requests too, so the label would have changed from tab to
tab. The comment said otherwise and is corrected; a test now holds the two reads to the same numbers.

Every branch that changes the afx skill records the hash of its own version of it, so two of them merged
one after the other leave the merged version unrecorded and a test fails on main. Before the gate, main
was merged in and `generate-skill-hashes` run: nothing changed. To do again before the merge if main's
afx skill has moved by then (#2290 changes it too).

The dashboard suite passed on the last commit that changes code, and the PR's checks on the merge of main
after it. At the `pr` gate, waiting for the owner's word.

## A dismissed request waits on the owner

Claude's second review asked whether a request `main` never got should count as responding. The
architect's ruling: one whose message was dismissed waits on the owner, who must ask again or end it;
one still on its way stays under Responding. The rule is Tower's alone (`waitsOnOwner` in
`db/attention-thread.ts`, sent as `waitingOn`), so the counts and groups followed without a change in
the views. Two places had taken "waits on the owner" to mean "answered" and now ask the thread itself:
the landing page's row and `afx attention requests`.

A limit that was there before: the inbox forgets a message 30 days after it is settled, and Tower then
reads its question as delivered. A request left dismissed that long goes back to "main is responding".

In one local run the browser scenario "with main offline … main started again" failed once on a desktop:
the Attention view left the page while the test waited in it. Six more runs passed. The likely cause is
in the test: the dashboard shows `main`'s new terminal when it appears, and the test goes back to
Attention once, perhaps before that. Left running.

The owner approved the `pr` gate on the condition that this correction is reviewed and green. #2302 (the
fix for #2290) reached main first, so main is merged here and the skill hashes regenerated: the merged
afx skill was a version neither branch had recorded. The last reviews and checks run on that head, and
porch's approval waits for the architect's word on it.

## Close

The owner approved PR #2306 (main-283), and the architect read the final head and accepted it. Both
reviewers approve it, and the dashboard suite and every check pass. After it come only a corrected
comment in `machine-decisions.ts`, this entry and porch's record; then the merge.

Left for #2294: Stuck does not carry requests; it is one more word in `counts.ts`. #2299's Tracking list
goes below the Responding group.
