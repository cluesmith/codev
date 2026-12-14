# aspir-2269 thread: Attention page requests to a workspace's main architect

## Specify (2026-12-14)

- Read the question path end to end: `servers/decisions/thread.ts`, `routes.ts`,
  `db/attention-thread.ts`, `commands/attention.ts`, the views (`DecisionsView`, `AskForm`,
  `Thread`), the landing page's `DecisionsPanel`, and `docs/workspace-views.md`.
- Merged origin/main (the hide-by-type conversation view PR) before writing: clean.
- Design, as written in the spec:
  - A request is a thread in `attention_thread` under a Tower-made id `request.<8 hex>`. The dot
    cannot be in an architect name, so it cannot collide with a `<architect>-<n>` item id. The id is
    random, so the Windows path canonicalization can never merge two requests.
  - The owner's words are questions on it (recordQuestion, inbox, render gate), addressed to
    `main`. The architect answers with the existing `afx attention answer`.
  - Done is a row in a new insert-only table, `attention_request_done` (migration v32 in merge
    order), not a new kind in `attention_thread`: widening that CHECK is a table rebuild, and older
    readers would misread a `done` row.
  - The owner's side has its own routes (`GET/POST api/decisions/requests`, `…/requests/done`),
    answering the open requests rather than the file's document, so a workspace without a
    decisions file can take requests.
- Where the code disagrees with the issue (in the spec): there is no secret check, only the note.
  A workspace with no decisions file has no Attention tab. The reply uses a new route, not `ask`.
  The counts that are about one workspace add requests only where its Attention view exists. And
  #2248's superseding means `main` asks back inside its answer.
- The architect's answers (2026-12-14), from the three hardest points I sent: no Attention tab
  for a workspace without a decisions file. The new insert-only Done table, yes. One default
  changed: Done while the request still waits for main sends main a one-line `DONE <id>` notice
  through the inbox and gate. No notice when main's answer was the last entry, and a later answer
  is still refused `request-done`. The `request.<8 hex>` id, the lint and the new route are agreed,
  as are the note without a check, asking back inside the answer, and VS Code read-only. The PR
  must list what changed in the views' props and routes for the embedding page, and say an install
  runs migration v32.
- I sent the three points from the main root by mistake; I corrected it from the worktree. Every
  afx command goes from here.
- Spec review round 1 (codex, claude) is running in the background.
- Spec review round 1: codex REQUEST_CHANGES, claude COMMENT. Changes made:
  - A new request's id is drawn again until unused, inside the transaction.
  - A repeated press of a new request is resolved by its press id first (`askedBefore` compares
    item ids, which a new request mints per press).
  - The owner may reply while main owes an answer.
  - A repeated press after Done answers as the first did.
  - Any registered architect may answer, as for items.
  - The parser problem `reserved-id` is dropped: the lint, plus the overlay keeping such an item off
    the request path, is enough.
  - A tab whose file cannot be read has no form; requests are then on the landing page.
  - An older afx answering a request records the answer and then fails to print.

## Plan (2026-12-14)

- Six phases, one commit each: request storage (table v32, record/reply/done functions, removal,
  canonicalization); Tower routes, messages, overlay and counts; CLI, lint and the architects' docs
  in both trees; the shared Attention view with the dashboard host; the landing page; browser
  acceptance on a scratch Tower.
- Acceptance's `main` is `agent-stand-in.mjs … claude`, which draws Claude's empty composer so the
  render gate delivers. It makes no model call, and its `input.jsonl` shows what main received. The
  offline case uses `architect-stub.mjs`, whose prompt the gate does not know.
- Issue 2268 has not merged yet. Merge main when it does, and before Phase 6's screenshots.
- Plan review round 1 (codex and claude both REQUEST_CHANGES), all taken in. Done's notice decision
  is made inside the Done transaction. Both request routes refuse an item id. Held reply drafts live
  in the ruling store, sharing one key space and one HeldDrafts. The landing page gets a separate
  requests patch, not patchedReport. The request-id predicate is in codev-types, with a literal copy
  in the views held to it by a test. The counts take a normalized key. Phase 2 is split, giving
  seven phases. The offline e2e also checks delivery once main is back.

## Implement: Phase 1, request storage (2026-12-14)

- The request-id predicate (`REQUEST_ID_PREFIX`, `isRequestId`) is a runtime export of codev-types,
  beside `DECISIONS_API`.
- New table `attention_request_done` via migration v32. The four tests that pinned v31 as the newest
  step now say v32 follows.
- `recordQuestion`'s insert became a shared `insertQuestion`. `recordRequest`, `recordRequestReply`,
  `recordRequestDone` (returns `owed`, decided in its own transaction), `readRequests` and
  `waitingRequestCount` sit beside it. `recordAnswer` now runs in an immediate transaction. For a
  request id it refuses `request-unknown` or `request-done`.
- Workspace removal counts `requestsEnded`. Canonicalization moves Done rows with UPDATE OR IGNORE
  and reports a duplicate.
- The worktree had no node_modules. I installed from the local pnpm store with `--offline`, so
  nothing was downloaded.
- Seven more tests pinned v31 as the newest migration (v22, v23, v25, v26, v28, v30, v31, the peer
  chain, the send-identity source check). All now name v32.
- Flaky, pre-existing: `servers/conversation/__tests__/record-reader.test.ts` ("a very long line >
  reads the same entries both ways…" hit its 5 s timeout, plus "following the tail > agrees with one
  read…"). It failed once in the full suite at load 32 and passed alone on re-run. This work does not
  touch conversation code.
- Phase 1 passed porch's checks on the second run. The first run failed two `check pr` tests
  (`check-pr-mechanics.test.ts`, `stub-bin.test.ts`), each a 10 s beforeEach timeout building the
  stub binaries at load 25 to 28. Both pass alone. They are pre-existing and load-sensitive, and are
  named for the review.
- At the Phase 1 → 2 boundary porch issued a context refresh. I listed only the task titles and then
  called `porch next` again, which moved past the boundary, so the refresh did not run. It is
  recorded as consumed; the work goes on.

## Implement: Phase 2, Tower request routes and messages
- The three request routes are in, plus the request branches of answer, thread and ask. They read
  no decisions file. A reply or Done on an item id is refused `invalid-request` before anything is
  recorded.
- Deviation: the `DecisionsAnswerResponse` widening (document | thread) moved to Phase 4, beside the
  SDK reader and the CLI that consume it. Widening it here would break the CLI's answer command
  between commits. The route already answers a request with `{ ok, thread }`. Until Phase 4 an
  installed afx records such an answer and then fails to print it, which is the "older afx" case in
  the spec.
- The send-limit check on a request's message cannot be reached by any text the 10 000-character
  limit allows (at most 30 KB against 48 KB). It is kept, as `ask` keeps its own, and is untested.

## Implement: Phase 3, requests on every read and in the counts
- `GET api/decisions` and each workspace of `GET /api/machine/decisions` carry `requests`, a
  workspace with no Decisions file included. The document's `version` covers them, so the view's
  poll (which keeps its last document while the version is unchanged) sees a new request, an
  answer, a reply and a Done. The machine read keeps its requests beside `open`, whose version
  stays the file's and its items' threads.
- The overlay is split: `withItemThreads` (items, any document shape, used by the machine read)
  and `withThreads` (the workspace document: items plus requests). A file item whose id begins
  `request.` gets no recipient and no recorded thread. An item with a duplicate id keeps its
  recorded thread, as before.
- Counts: `attention.waiting` and `openDecisions` add the requests waiting on the owner only where
  they already hold a number. The waiting count is passed as a function, read only then. Requests
  that cannot be read make the count unknown (null, and a reason on `/api/machine`), never a count
  without them.
- Deviation: Tower's thread reader moved from tower-routes to machine-decisions
  (`towerThreadReader`), with `towerWaitingRequests` beside it. The overview, `/api/machine` and the
  routes now key a workspace in one place. `towerWorkspaceAttention` reads the count itself rather
  than taking it as a parameter.
- `MachineStatusSources` gains a required `waitingRequests`. Every test stand-in gives it.

## Implement: Phase 4, command line, lint and the architects' docs
- `afx attention requests` lists the workspace's open requests: those waiting on `main` first, then
  those waiting on the owner, each oldest first. Each line gives the id, whom it waits on (with the
  latest question's number when `main` owes an answer), when it started, and the first line of the
  owner's latest words. With none it prints "No open requests." It reads from any terminal through
  the SDK's new `getDecisionRequests`.
- `afx attention answer` on a request id reads the request's thread from Tower's answer and says
  "the owner sees it in the request's thread". `show` prints "(done)" for an ended request, and
  "(closed)" for an item as before.
- The `DecisionsAnswerResponse` widening deferred from Phase 2 is in: the type is document | thread,
  and the SDK's answer reader takes either shape. The CLI and the route now agree within one commit.
- Lint: an item id beginning `request.` is a finding, in a file of items and in the decisions file.
  `request-3` and `main-12` pass.
- Docs in both trees: decision-protocol.md gains section 3f (what arrives, how to answer, asking
  back inside the answer, the reply heading, the DONE line, `afx attention requests`). The doc test
  checks the 3f message, the reply heading and the DONE line against `requestMessage` and
  `requestDoneNotice`, so the doc cannot drift from what Tower sends. Also: one line in the
  architect role, `### afx attention requests` and a Requests paragraph in agent-farm.md, and the
  four afx skill copies (their hash history regenerated).
- The CLI test now runs `afx attention requests` through the real command parser. Its tower-client
  mock became partial to allow that.

## Implement: Phase 5, the Attention view: form, Requests group, dashboard host
- #2268 was still open at the start of this phase (its PR not merged), so main was not merged in. The
  new view tests check only what this work adds: the entries handed to `Thread`, reply, Done. Nothing
  of `Thread`'s own drawing. Main must have #2268 before Phase 7.
- The workspace's own Attention tab now has the form ("Ask <workspace>'s main architect", the
  no-secrets line under the box, Send), and a Requests group under it, above the kind groups. Each
  request is a card: its id muted, its title (the first line of the owner's first words), its
  thread, a reply box ("Ask main", placeholder "Your reply") and Done. The header's "N waiting" and
  the group's count include requests whose last word is main's.
- A host without the new actions shows requests read-only, and a document with no `requests` shows
  neither the form nor the group. The dashboard's host (`createDecisionsHost`) implements both
  actions, so the Tower page's per-workspace hosts have them for Phase 6. The VS Code host does not.
- Reply drafts live in the ruling store (its optional fifth argument, `{ requests, onRequests }`).
  A reply whose request leaves is held at the top: "This request was ended, so your reply was not
  sent." It is never sendable. Done with a reply still typed holds the reply the same way. Done is
  disabled while a reply is in flight.
- Deviation: the host members are `sendRequest?` and `endRequest?`, not `request?` as the spec had
  it. The VS Code webview's host class already has a private `request` helper. Private is
  compile-time only, so at runtime the view would have taken that helper for the action: the panel
  would have shown a form that cannot send. An embedding page's host class could have the same
  helper. `pnpm --filter codev-vscode check-types` caught it. Spec (Contracts → Host) and plan are
  updated, and a view test holds that a host's own `request` member shows no form.
- Deviation: the form's hook is `useRequestForm.ts`, not `requestForm.ts`. The plan's name differs from
  `RequestForm.tsx` only in case, and the two collide on a case-insensitive file system.
- `reconcile` now treats items and replies apart: items when a document or a reason it is gone is
  known, replies when the requests or that reason are known. So the landing page (Phase 6) can pass
  a workspace's requests with no decisions document.
- `apps/web` `api.ts`: the fetch-and-parse and the refusal mapping are shared between the document
  routes and the new requests routes (`callDecisions`, `refusalOrError`), so both read responses
  the same way.
- `docs/workspace-views.md` (the shipped folder's README): the two optional host members, the fifth
  store argument, read-only rendering without them, nothing shown without `requests`, the three
  routes, `request-unknown` and `request-done`, and that `decisionsApi` stays 1.
- Not yet seen in a browser: the form, cards and held reply are styled with `--codev-wv-*` tokens
  only. Phase 7 renders them on a scratch Tower, phone width first.
- `apps/web`'s suite on this machine's default Node (26) fails 256 tests in 22 files untouched by this
  work (terminal, agent pane, prefs): `localStorage` is undefined there, since Node 26's own global
  replaces jsdom's. Under Node 22, CI's version, the whole suite passes (112 files, 1953 tests).
  Run it with a Node 22 first on PATH.
- Phase 5's first `porch done` failed on two pre-existing, load-sensitive timeouts, in files this work
  does not touch: `commands/consult/__tests__/claude-cli-lane.test.ts` ("a default successful
  review": hook timed out in 10 s) and `commands/check/__tests__/check-pr-readonly.test.ts`
  (Scenario 23: the stub `pr-view` timed out after 20 s). Both pass alone (99 tests). Named for the
  review's Flaky Tests; the check was run again.
- Phase 5's re-run check passed (build 32 s, tests 787 s).
- At the Phase 5 → 6 boundary, on the architect's word, main was merged in (#2268's thread fold, PR
  #2273, 97559ebf6). The only conflict was the views' `index.ts`, where both sides added exports; both
  kept. The `afx` skill files merged on their own, and the skill hash list was regenerated after the
  merge commit (run before it, the generator dropped two hashes from main's side of the history; after
  it, it only adds the merged copy's). A request's card now passes its id to `Thread`, so a request's
  thread folds and shows the pending word as an item's does; two view tests hold that.

## Implement: Phase 6, the landing page: selector, request rows, counts
- The Tower page's Attention panel has the request form under its heading: "Ask [workspace]'s main
  architect", one box, the no-secrets line, Send. The selector lists the running workspaces whose
  `main` is registered, by name. With one it is chosen; with several it starts on "Choose a
  workspace" and Send stays disabled until one is picked; a pick whose workspace leaves the read is
  forgotten, so Send waits again (the words stay). With none, one line: "No running workspace has a
  main architect." A Tower whose read carries no requests shows no form.
- The selector is named "Workspace to ask" for a screen reader, not "Workspace": the panel's list menu
  already has that name, and two controls with one name could not be told apart (a test caught it).
- Every running workspace's open requests are rows of a Requests group above the kind groups, oldest
  first across workspaces: the workspace (linking to its Attention tab), the first line of the owner's
  first words, the age since it was first asked, and where it stands ("waiting for main" with the
  pending word as an item's row shows it, "answered", or "main did not get it"). A row opens in place
  to the request's card (thread, reply, Done) through the same portal slots as an item's card.
- "Where it stands" follows Tower's `waitingOn`, not the item rule (latest unanswered question): the
  owner may reply before main answers, and if main then answers the latest question, the request
  waits on the owner although an earlier question has no answer. The row and the counts agree.
- Counts: the panel's "N waiting", the menu's counts, the tab label, the tree chips and the Overview
  add the requests waiting on the owner. A workspace with only a request is in the menu (count 0 when
  it waits on main) and counts toward the two a menu needs. A lone request opens, as a lone item does.
  The Overview's Attention block lists the requests waiting on the owner after the items, kind
  "Request", within the five and "and N more"; a line opens its row.
- After a send, a reply or a Done, the returned requests go into a requests patch for that workspace
  alone (beside the ruling's document patch, both dropped on the next read, which is asked for at
  once). It sets `requests` and nothing else, so an unreadable file's note stays. The document patch
  now strips the document's own `requests` rather than copying it into `open`.
- Fix in the views (`rulingState.ts` `replyTarget`): with `gone: 'file-missing'` every reply was held.
  On the landing page a workspace with no decisions file gets that `gone` while its requests are read
  apart from the file, so every reply typed there would have been held on the next read. Now a missing
  file holds a reply only when the requests are not known (the tab, whose requests go with its
  document); a stopped workspace still holds it. A view test pins `reconcile`; a panel test types a
  reply in a no-file workspace across a read. README updated.
- New views exports for the landing page: `requestTitle`, `waitsOnOwner` (for the PR's list of
  changes for the embedding page).
- `reportShapes`: a decisions workspace's optional `requests` is checked down to each entry; a read
  without it (older Tower) still passes.

## Implement: Phase 7, browser acceptance on a scratch Tower
- New suite `packages/codev/src/agent-farm/__tests__/e2e/spec-2269-requests.test.ts`, in
  `playwright.decisions.config.ts` (`REQUESTS_SUITE`, which the default config ignores). `main` is the
  claude stand-in (`helpers/agent-stand-in.mjs`, installed by `installAgentStandIns`, named by absolute
  path in `shell.architect`): it draws a prompt the render gate knows and records every line it is
  sent. The test answers for `main` through the answer route, as the Attention tab suite does. Four
  scenarios, each on a phone (390 px) and then a desktop (1440 px):
  - The Tower page: the selector, send, `main` receives `REQUEST <id> #1`, the pending word, the
    answer, the owner's reply (`#2` reaches `main`), the second answer folded behind "2 earlier
    questions and answers" (#2268), Done. The row leaves, the thread route says `open: false`, `main`
    gets no DONE line (its answer was last), and the decisions file is byte-identical.
  - The workspace's Attention tab: the same path, and the form has no selector.
  - `main` offline: a shell keeps the workspace running and `DELETE api/tabs/architect` closes main's
    terminal (main stays registered). The request shows "Not yet with main: main is not running";
    nothing reaches the stand-in. `/api/launch` starts main again, the held message is delivered, the
    pending word shows. Done while main owes the answer sends it the DONE line.
  - A workspace with no decisions file: the selector offers it, its request shows on the Tower page
    (answered, then a reply, then Done with the DONE line), and its dashboard has no Attention tab.
  - Every scenario checks there is no sideways scroll.
- Run locally with `CODEV_TEST_ISOLATION=1`: the scratch Tower is then under a test runner and runs no
  harness CLI for its sign-in check, so the real `claude` on this machine is never run. (A browser-suite
  Tower is otherwise not "under test" and checks the harnesses on PATH at start.) CI has no claude.
- Two things the run showed about the page, not the feature:
  - When `main` starts again, the dashboard selects its new Architect tab; the test goes back to
    Attention.
  - The stand-in records what it is sent without drawing it, so Tower's on-screen check (#1584) calls
    each delivery unconfirmed and the Tower page shows a toast for 4 s. Screenshots wait for it to go.
- Bug found and fixed (adjacent, pre-existing): a text box drawn while hidden was left with no height.
  `useFitHeight` measured on mount, on its text changing and on a window resize, and a box measured in
  a hidden panel (`display: none`) gets 0. On the Tower page opened on its Overview, the Attention
  panel is drawn behind it once the first read lands, so the new request form's box, and a lone item's
  "Ask main" box (Spec 2209, opened by itself, Spec 2045 R3), were squashed to their padding when the
  owner opened Attention, the hint cut off, until they typed. On main the item's box had this already.
  Fix: `useFitHeight` also observes the box's width (`ResizeObserver`, where there is one) and fits it
  a frame after the width changes, which it does when the box is shown; a height change alone (its own
  fit) is ignored. New `packages/workspace-views/src/__tests__/fitHeight.test.tsx` (4 tests; 3 fail
  without the fix), and the suite's first scenario opens the Tower page on its Overview, waits for the
  panel to be drawn hidden, opens Attention and checks no box in the panel is drawn shorter than what
  it holds (it named both boxes before the fix).
- Screenshots in `codev/reviews/2269-attention-page-send-a-request-/`, phone first: the selector, a
  sent request ("Sending to main…"), a pending one (the pending word), an answered thread folded, the
  held request, the tab's answered thread, the no-file workspace.
- Flaky, pre-existing: `bugfix-2210-refresh.test.ts` ("Refresh makes the program redraw at an unchanged
  size, from any window") failed once in a full run of the decisions config (the size holder had not
  moved within its 10 s poll); it passed alone three times in a row. Named for the review.
- Locally: views 473 tests pass, apps/web 2012 (Node 22), check-types clean for the views, web and VS
  Code packages.

## Review (2026-12-14)

- PR #2285. The review document, arch.md (requests in State Management and the Attention View) and six
  cold lessons are in.
- PR review round 1: codex REQUEST_CHANGES, claude APPROVE. Codex's first run failed because the model was
  at capacity, and it was run again. Fixed in b1efe0f23: a reply on an ended or unknown request is
  refused as such before `main` is looked for, and a poll no longer reads ended requests' rows.
- The first dashboard run (49233843343) failed on two mistakes in tests, both mine, fixed in 27169a428:
  - The no-decisions-file fixture had no `codev/`, so launching it ran `npx codev adopt`. That works
    only where codev is installed, which is why it had passed locally. The launch helper now fails if
    a launch adopts the folder.
  - An existing test (`spec-2045-machine-view`, S10) found the panel's "Workspace" menu by a name that
    was not exact, and so also found the new "Workspace to ask" selector.
- The second dashboard run (49241623735, on 27169a428) passed. Every check on the PR passed on d28393840,
  the head the human approved.
- The "Tests" runs for this branch sat unstarted in GitHub's queue for up to 80 minutes. I cancelled the
  three for superseded heads; the current head's run started about ten minutes later.
- The human approved the `pr` gate (relayed by the architect, 09:14 UTC).

## Verify, before the merge (2026-12-14)

- Ran the head's own build: its Tower on a scratch port with its own state and socket folders, a
  browser on the Tower page at 390 px as the owner, and the head's `afx` as `main`. `main`'s program is the
  claude stand-in. No code has changed since 27169a428. The browser suite answers through the route,
  so this is the first run in which `main` answers with the real command. `verify-approval` was not asked.
- What I saw:
  - The owner sent a request. `main` received `REQUEST <id> #1` with the owner's words and the command
    to answer it. `afx attention requests` listed it as waiting on main.
  - That same command, run as printed with a file, recorded the answer, and the thread on the page showed
    it. The tab read 2 with the answer in (the request and one open item), and 1 once the owner replied.
  - `main` received `#2` and answered it. The page folded the first exchange behind "2 earlier questions
    and answers".
  - Done took the row away. `afx attention requests` said "No open requests.", `afx attention show` printed
    the whole thread marked "(done)", and a late answer was refused with exit 1. `main` got no DONE line,
    because its answer was last.
  - A second request ended before any answer sent `main` its DONE line.
  - `afx attention lint` reported an item id beginning `request.`.
  - The decisions file was byte-identical afterwards, and nothing was left running.
- Seen, not changed: the refusal reads "The owner ended request request.<id>", with the word doubled. It
  is in the review's follow-ups, since a code change now would need a new read of the PR.
- Main has moved since the approval. A test merge is clean, and the merged skill hash list keeps every
  hash from both sides.
- Left: porch's final record, then the merge of exactly the head it names, once `codev check pr` says CLEAR.
