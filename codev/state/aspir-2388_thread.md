# aspir-2388 thread

## 2026-12-16 — Specify

Brief from the architect: the owner chose the clickable coordinator question, knowing it reverses
Spec 2125's tunnel refusal for this one answer. Security change; the threat model is the part read
hardest. If the page's press cannot be told from an agent's request any better than today's flag,
say so in the spec and stop for the architect's read before building.

What I read: `POST /api/peer/coordinator` (tunnel refusal, `requireHuman`, the registration binding),
`isOverTunnel` (a header test, used only to refuse; a local process can set the header), every
other tunnel refusal, the Attention tab (Machine view, `api/machine/decisions`), and the rulings
route, which takes no person marker at all.

Finding, written into the spec's threat model: the page's press can carry the same
`humanApproved: true` the CLI's flag sends, and the code can refuse what lacks it, but nothing in the
code tells a person's press from a process running as the owner that sends the same body, or that
drives the owner's browser. So the press is exactly as strong as today's flag (more than the rulings,
which have nothing). Doing better needs something outside this issue (a cloud-signed per-request
statement, or WebAuthn). Told the architect; building waits for the read.

Design in the spec: the question rides on this Tower's own `GET /api/machine/decisions` as
`coordinatorQuestion` (never in a peer's read), the Attention panel draws it, the answer goes to the
existing route with the tunnel refusal lifted for it alone, plus two small guards against another
site (JSON-only body, `Sec-Fetch-Site` must be `same-origin` when present).

Sequencing: #2376 (PR #2387) and PR #2379 are still open; implementation takes main after they merge.

## Plan (16 Dec)

The architect read the threat model: build as specified. Their decision is that the press is as
protected as today's command (a marker plus a rule agents follow), and stronger proofs stay out.
They added two things, both now in the spec:
- a record of which way each answer came (`command`, `page`, `cloud`), kept with the answer and
  printed in `afx peer coordinator` and `afx peer log`;
- the gate report leads with the two new exposures.

The spec's review (codex, claude) asked for changes; all were taken (rebuttal file in the project folder).

Plan: five phases, one commit each.
1. Storage: migration v36, the `via` column and the answers' history.
2. The route: tunnel opened for this answer only, the JSON and cross-site checks, the record, and
   the CLI lines.
3. The report: `coordinatorQuestion` on this Tower's own Attention read.
4. The page: the question, the confirming press, the count, the Overview line, the Peers note.
5. The trial-Tower path end to end with pictures, and the docs in both trees.

Phase 4 waits on `main` taking PR #2387 and PR #2379; both still open as of the plan.

## Implement, Phase 1: storage (16 Dec)

The plan's reviewed version reached the branch inside porch's phase-transition commit:
- `git add` refused the git-ignored review transcripts, so my own commit never ran;
- porch then committed the files I had staged with `status.yaml`.

Content is all there; only the commit message is porch's.

Phase 1:
- migration v36 adds `peer_settings.coordinator_answer_via` (NULL for an answer from before) and the
  `peer_coordinator_answers` history, in one transaction;
- the store writes the standing answer and its history line together, and refuses a way outside
  `command`/`page`/`cloud`;
- the history is pruned with the record, and the standing answer is kept;
- the route still records `command` everywhere; Phase 2 derives the real way.

The worktree had no `node_modules`: `pnpm install --frozen-lockfile --offline` (local store only,
nothing downloaded), then the codev package's workspace dependencies built.

## Implement, Phase 2: the route, its record and the CLI (16 Dec)

Picked up after a context refresh at the phase boundary.

`POST /api/peer/coordinator`:
- no longer refused through the tunnel; every other tunnel refusal is untouched, and one table test
  through Tower's real dispatch holds all nine (switch on, grant to a Tower, grant to the role, inbox
  release, notification, machine-wide Attention history, import, cutover, shutdown);
- refuses before reading the body: `415 UNSUPPORTED_MEDIA_TYPE` unless the media type is
  `application/json` (any case, parameters allowed), and `403 CROSS_SITE` when `Sec-Fetch-Site` is
  present and not `same-origin` (`same-site` and `none` included). The refusal names the header's value;
- records the way: the tunnel's mark gives `cloud` whatever the body says, `via: 'page'` gives `page`,
  neither gives `command`; any other `via` is `400`. Tower's log line ends with the way in parentheses.

`GET /api/peer/log` carries `coordinatorAnswers` in the rows' window, and none with `?tower=`.
`afx peer coordinator` ends the answer line with its way (nothing for an answer from before v36), and
`afx peer log` interleaves a starred line per answer. The reminder's second line names the Attention tab.

Decisions on wording, mine:
- Tower's log line uses the same words as the CLI (`answerViaWords`): "(at this machine, with the
  command)" and "(on this Tower's page at its own address)", where the plan said the shorter "at
  this machine" and "on this Tower's page". One function answers the question for every surface.
- A role grant's answer reads "at this machine" alone: its line already names the command.
- Fixed in place: `afx tower connect`'s line about an earlier no said "A person at this machine said
  no". That is no longer true of a no given on the page or through Codev Cloud. It now names the way
  when Tower knows it.

The wiring test needed two stubs it never used before: the notification service (the route asks for
it before its tunnel check) and `runStartupTasksAtCutover` in the cron stub (the import route's deps
reach it). The docs that quote the reminder wait for Phase 5, as planned.

## Implement, Phase 3: the question in this Tower's Attention report (16 Dec)

Picked up after a context refresh at the phase boundary.

`GET /api/machine/decisions` now carries `coordinatorQuestion` (`MachineCoordinatorQuestion` in
codev-types: the coordinator's name and Tower id, the registration the answer names back, the switch's
state), or `null`:
- `coordinatorQuestion(view)` in `peer/consent.ts` is set exactly while the view shows the reminder,
  so the condition stays in `coordinatorView`. A view showing the reminder without a coordinator
  named under a registration throws: that would be a bug, never a question to no one.
- `currentCoordinatorView(deps)` in `peer-routes.ts` is now the one function behind both
  `GET /api/peer/coordinator` and the decisions route, so the two cannot disagree. It reads only the
  database and the cloud config file; no call to Codev Cloud.
- `withCoordinatorQuestion` lays it over the page's own read, after the stuck terminals. A peer's
  `decisions` read is still built from `towerPeerReadSources`, never from this route, and its
  projection keeps only its own fields anyway. Tests hold both.
- The web shape accepts the field absent, `null` or well formed, and refuses a malformed one.

My decision: a cloud config Tower cannot read now fails the decisions read (500, naming the file and
why) instead of showing no question. A question shown as none when it could not be read is the
failure the review checklist names. The cost: with a broken `cloud-config.json` the Attention tab and
`afx attention` fail until the file is fixed (its message says how). Before this change they did not
read the file. Easy to reverse if the architect prefers it the other way.

Tests:
- new `spec-2388-question-report.test.ts`: scenario 7 case by case, plus agreement with the reminder
  in every state; scenario 8 through `buildRead`;
- `peer-routes-wiring.test.ts`: the route through the real dispatch, locally and through the tunnel,
  a peer's read of the same Tower without it, and a person's no clearing it;
- `tower-routes.test.ts`: the page read's exact key list, plus the error path above.

The tower-routes harness had returned `undefined` for the cloud config by default, which
`readCloudConfig` never does, and one test's throwing stub leaked into the tests after it. Its
`beforeEach` now sets the real "never registered" answer, `null`.

Phase 3's `porch done`: build passed; the unit suite had 1 failure of 18,982. "A local reset after a
whole answer, fast, 40 MiB" (`bugfix-2161-tunnel-stream-failures.test.ts`) got a 502 where it expected
a 413. Its file passes 3 of 3 runs alone, and this change touches no tunnel code. The machine was
loaded (the suite took 818 s, against 611 s for Phase 2). The architect
filed it as issue #2392: it goes under Flaky Tests in the review and the PR, and the test stays as it is.
porch did not advance. The architect gave the rerun a go for when the 1-minute load is under 15.

## Implement, Phase 4: the question on the Attention tab (16 Dec)

Picked up after a context refresh at the phase boundary. Waited for PR #2387 (issue 2376) to merge, as
ordered; merged `origin/main` after it (clean, no conflicts; migration v36 is still free on main).

What the page does now:
- The question is a block first in the Attention section, above the request form: the coordinator's
  name, what a yes allows, Allow… and Deny. Allow… swaps in the confirming words (the switch sentence
  only while remote messaging is off) with "Allow <name>" and Cancel. The focus goes to Cancel; Cancel
  or Escape puts the buttons back with the focus on Allow….
- While an answer is on its way both buttons are disabled and the pressed one says "Allowing…" or
  "Saying no…". A refusal is Tower's own message as an alert, and the focus returns to the pressed
  answer's button. A transport failure, or an answer that is neither Tower's success nor its refusal,
  says politely that the answer may not have been taken.
- On success the block goes at once, the section keeps the focus, and the Attention read runs again. A
  read already in flight that still asks under the registration just answered does not bring it back.
  A new registration's question shows.
- The post: `postCoordinatorAnswer` in `lib/api.ts`, under the panel's base with the pane's key. A
  source test holds that the route is named only there, that the post is called only from the block,
  and that `humanApproved` is written only in the body's one builder.
- Counted with what waits: the header, the menu's "All", the tab label (from the list, or added to
  `/api/machine`'s sum on the #2250 fallback), and a first Overview line (kind "Coordinator") that
  lands on the block. The workspace menu narrowed to one workspace hides it.
- The Peers note through Codev Cloud gains: "The account's coordinator question is the exception:
  answer it on the Attention tab."

Deviations from the plan, mine:
- The pure module is `coordinatorQuestionWords.ts`, not `coordinatorQuestion.ts`. The plan's two names
  differ only in case from `CoordinatorQuestion.tsx`, which collides on macOS and Windows file systems.
- A no that Tower takes but does not record as a person's (`recorded: false`) keeps the question and
  says so, rather than counting as a success. The page always sends the marker, so this should not
  happen; the result is checked instead of assumed.
- The block is keyed by registration and coordinator, so a coordinator that moves mid-confirmation
  shows a fresh question, never "Allow <old name>" over new words.

Playwright (`spec-2388-coordinator-question.test.ts`, in the Peers suite; 8 cases at 390 and 1440 px,
through the prefix stand-in with the tunnel's mark). One post goes unmocked to the throwaway Tower's
real route: it gets past the tunnel, the JSON check and the cross-site check to the real
`NOT_CONNECTED` refusal, and that is the line the page shows. Playwright's request record does not show
the browser's `Sec-Fetch-Site`, so the test does not assert its value; the 409 shows Tower admitted
the request.

Runs, on the architect's go: the Peers suite (65 passed, after fixing my own teardown race, a decisions
read still in flight at context close); the web suite (130 files, 2618 passed, 1 skipped).

Looked at the page myself at 390 px, plain and `?pane=both`, through the stand-in, with made-up names:
the question, after Allow… (the confirming words), after the yes taken, after Deny, and Tower's
refusal. The pictures are in `codev/reviews/aspir-2388/phase4-390-*.png`. I fixed one thing they
showed: the block's empty live regions had added space under the buttons (flex gaps), so its parts are
now spaced by margins.

Phase 4 follow-up, on the architect's read of the phone pictures (the page is right, one change):
after Allow… the question was asked twice, the short one and then the confirming words. While
confirming, the confirming words now stand in place of the short question. Checked by the component
test, the file's web tests (90 passed) and the Playwright confirming case at 390 and 1440 px (no full
suite, as the architect said). The pictures are retaken.

## Implement, Phase 5: the docs (16 Dec)

Both trees. The command reference has a new part, "The question on the page", with the record table
and what it proves (the spec's words). It also covers the page as the one act the proxy carries in,
the mistaken Deny undone only by `afx peer coordinator allow`, the new reminder, and the log's answer
lines. The `afx` skill (four identical copies), the role texts, the agent-rule templates, the root
`CLAUDE.md`/`AGENTS.md` (still byte-identical) and the cheatsheets now name the page and its buttons
among the routes no agent uses. No text weakens the rule. Every claim was checked against the code
(the answer line, the log's answer line, the `--peer` filter, deny's effect).
Left alone: `docs/releases/UNRELEASED.md`. Its "Upgrading" line still says a person at that machine
runs `afx peer coordinator allow`. The release notes are the architect's own changelog workflow, on
its own branch, so I named it to the architect instead of editing it here.
Tests that read these docs: 23 files, 563 passed.
Later the "Upgrading" line was edited here after all (one sentence: a person answers on the
Attention tab of that Tower's page, also through Codev Cloud, or with `afx peer coordinator allow`).

## Implement, Phase 5: the headline path end to end (16 Dec)

New `spec-2388-coordinator-question.e2e.test.ts`, on demand only (`vitest.e2e.config.ts`). Two
scratch Towers (a `atlas-studio` holds the coordinator role, b `garden-tower`), the stand-in relay
with designation on, a prefix stand-in in front of b with the tunnel's mark, and Chromium from the
`playwright` library. Nothing is mocked between the page and Tower. The five steps:
1. b's own report asks the question at 390 and 1440 px; Allow… puts the confirming words in place
   of the short question; a's `machine` read of b is refused.
2. Two pages on b: "Allow atlas-studio" on one takes the question from it at once and from the other
   at its next read; b's switch is on, the role is granted, one POST went through the prefix (200),
   and a's read of b answers.
3. `afx peer coordinator` on b says the yes came "through Codev Cloud's address"; `afx peer log` has
   the line.
4. b registers again (new Tower id): the question is back; no person has answered under the new
   registration.
5. Deny: the no is recorded through Codev Cloud's address, the role's grants are gone, the tab says
   nothing needs attention, and a's read of b is refused naming `afx peer coordinator allow`.

Run once after the build: the first run failed on my own selector ("Nothing needs your attention."
is on both the Overview and the Attention section, so a page-wide text match found two). Scoped it
to the Attention section; the rerun passed, 5 of 5, about 22 s of tests. The harness's stop report
was empty (no processes, shellpers, paths, relay). Nothing is left running from my folder.

Pictures of that real run (made-up names), phone first: `codev/reviews/aspir-2388/phase5-390-1-question.png`,
`phase5-390-2-confirming.png`, `phase5-1440-1-question.png`, `phase5-1440-2-confirming.png`. I looked
at all four: the question with Allow… and Deny, then the long confirming words with "Allow
atlas-studio" and Cancel, the short question gone. Deviation, mine: they sit beside Phase 4's
pictures in `codev/reviews/aspir-2388/` rather than the plan's `codev/reviews/2388-…/`, so every
picture for this project is in one folder.

Acceptance greps: the four `afx` skill copies are identical; the root `CLAUDE.md` and `AGENTS.md`
are byte-identical (the templates' pair differs only in its title line, as on main); no doc, skill or
role text still says the question is answered only at the machine.

porch done's unit suite (on the architect's go) failed 3 tests in 2 files, my own miss: the Phase 5
edits changed the `afx` skill and the root-doc templates, and I had not regenerated the shipped
history (`pnpm --filter @cluesmith/codev generate-skill-hashes`). Regenerated (one new version each
for the skill and for the templates' `CLAUDE.md`/`AGENTS.md`); the two files pass, 45 of 45.

## Review (16 Dec)

Picked up after a context refresh at the boundary.

- Migration v36 is still free: `origin/main` is at v35, and main has not moved since the Phase 4 merge.
  No open PR adds a migration. PR #2399 (Machine views' optional Start/Stop/Add) also changes
  `DecisionsPanel.tsx` and `MachineView.test.tsx`; whichever merges second takes the other.
- The plan's Phase 3 risk row promised one timing by hand of what the question adds to the Attention
  read. It was not done in Phase 3. Done now, on a scratch in-memory database (no Tower): building the
  question, with two reads of a cloud config file and a world of 20 workspaces, takes about 80 µs.
  At a 2-second cadence that is nothing, so the question keeps using `coordinatorView` as built.
  The world in that timing was a stand-in in memory; Tower's own reads its workspaces from `global.db`.
- `codev/resources/arch.md`: "Consent stays on the machine" no longer held. The answer is now the one
  peer act taken through the tunnel, with the JSON and cross-site checks. The page's question and the
  record of which way an answer came get their own entries, plus a line for migration v36 and the
  decisions route's row (which had stopped mid-sentence).

PR #2400 opened; porch's PR review, round 1 (codex, claude):
- Codex asked for one change, and it was right: after a successful answer the panel hid the question,
  but the Overview line and the Attention label kept it until a later read succeeded (forever, if that
  read failed). The answered registration now lives in `MachineView`, laid over the one report every
  part draws from. A new view test holds it through a stale read and a failed read, and fails with the
  fix taken out.
- Claude approved, with comments. The focus ring on the block when the Overview lands on it, and the
  Peers suite's comment, are fixed. The corrupt cloud config failing the Attention read is kept as
  decided and named at the gate. The `same-site` question for a cloud page on another subdomain is a
  follow-up for the cloud side.
- The web files touched pass: 5 files, 282 tests.

PR review, round 2: both approve (codex: no concerns; claude: no blocking ones).

CI on the PR found two faults of mine that the local runs did not:
- Three type errors in web test files. `apps/web`'s `check-types` also type-checks `tsconfig.test.json`,
  and I had run only `tsc -p .`. Fixed; `pnpm check-types` in `apps/web` and the vscode extension's
  check-types are clean, and the touched web files pass (109).
- CI's Tower Integration job runs every `*.e2e.test.ts`, mine included, with no browser installed.
  The plan had called the file "on demand only". It is now skipped where the `playwright` library's
  Chromium is not installed. Checked with an empty browsers folder: 1 file skipped, 5 tests skipped.
  Installing Chromium in that job instead, so the real path runs in CI, is the architect's call.

## After the gate (16 Dec): main merged, the unreadable cloud config, the release note

The architect held the owner's item for one push, so the owner approves the head that merges:
- **Main merged once**, after PR #2399 (and PR #2398 under it). Two conflicts, both in
  `DecisionsPanel`: its header comment and its props, plus one in its test file. Both sides kept. The
  coordinator question still posts under the page's base (`baseUrl`), never a workspace's base
  (`workspaceBase`, new in #2399), since it belongs to no workspace. A new panel test holds that with a
  host's `workspaceBase` given.
- **A cloud config Tower cannot read** no longer fails the Attention read (the architect's decision on
  the point I had kept). The route reads the config first, alone. When that throws, the read keeps every
  item, carries no question, and `coordinatorQuestionUnknown` gives the file and the reader's reason.
  Only that read is caught: anything else failing while the question is built still fails the route, and
  a test holds that too. The tab shows it as the first of its notes, never narrowed away and counted
  nowhere. `afx machine attention` prints it as its first line. `afx attention tracked`, which reads the
  same route, now succeeds and prints nothing about the question, since it lists only tracked requests.
  The test the architect asked for reads a real corrupt file with the real reader, with an open item.
  Cost: one more read of the small config file per Attention read.
- **Release notes**: one bullet of its own beside the coordinator lines.
- No Chromium in CI's Tower Integration job (the architect's call); the e2e stays on demand.
- Runs before the push (the suite slot was mine): the web suite, 130 files (2638 passed, 1 skipped); the
  codev unit suite, 794 files passed and 18 skipped (18959 tests passed); the build; and the Peers
  Playwright suite on a throwaway Tower, 65 of 65, the coordinator-question cases included. Type checks
  clean: `apps/web`'s `pnpm check-types` and the codev package's `tsc`.
