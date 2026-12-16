# Review: The coordinator question as something the owner presses on the Attention tab, also through Codev Cloud

## Summary

When Codev Cloud names a coordinator for the account and no person has answered for it on this Tower,
the Attention tab of the Tower's page now asks the question with two buttons. Allow takes a second,
confirming press; Deny takes one. Both work at the Tower's own address and through Codev Cloud's address.
To allow that, `POST /api/peer/coordinator` is no longer refused through the tunnel. This reverses
Spec 2125 for this one answer, on the owner's ruling. In its place the route takes only a JSON body and
refuses a request a browser marks as cross-site. Every answer is recorded with the way it came
(`cloud`, `page`, `command`). The work was five plan phases, one PR.

**New exposure** (from the spec's threat model). **Codev Cloud, or whoever controls it, can now say yes
without opening a shell. Anything driving the owner's signed-in browser can press the buttons.** Every
other act refused through the tunnel stays refused. No agent answers the question, and that is a rule
the role texts and the `afx` skill state, not something the code can prove. Every answer through Codev
Cloud's address is recorded as such.

## Spec Compliance

- [x] With a coordinator named and no answer under the registration Tower holds, the Attention tab shows
      the question above everything else on it, naming the coordinator, with Allow… and Deny (Phase 4;
      real report in Phase 5's end-to-end test).
- [x] Allow… shows the confirming words naming the coordinator and what is granted. Only "Allow <name>"
      sends the yes; Cancel (or Escape) sends nothing and brings the question back (Phase 4,
      `CoordinatorQuestion.test.tsx`, Playwright).
- [x] A yes from the page does what `afx peer coordinator allow --a-human-explicitly-approved-this` does.
      It is the same route and transaction, with the same refusals and codes (Phase 2 route tests;
      Phase 5 end to end).
- [x] A Deny from the page does what a person's `afx peer coordinator deny` does (Phase 2; Phase 5).
- [x] Both work through Codev Cloud's address (the tunnel's mark) and under its path prefix (Phase 2
      route tests with the mark; Phase 4 Playwright and Phase 5 end to end through the prefix stand-in).
- [x] The question goes once answered and comes back after a new registration. The Attention label's
      count includes it, and the Overview lists it first (Phases 3 and 4; Phase 5 step 4).
- [x] A request without `humanApproved: true` neither allows nor records a no, locally and through the
      tunnel (Phase 2, `peer-commands.test.ts`).
- [x] Nothing on the page but "Allow <name>" and Deny sends `POST api/peer/coordinator`, each with
      `humanApproved: true`. A source test over `apps/web/src` holds it (Phase 4).
- [x] A body not declared JSON is `415`, and `application/json; charset=utf-8` is admitted. A
      `Sec-Fetch-Site` other than `same-origin`, `same-site` included, is `403 CROSS_SITE`; absent is
      admitted, as the CLI's is. There is a test each (Phase 2).
- [x] Each answer is kept with its way. `afx peer coordinator` prints it, `afx peer log` has a line for
      it, and Tower's log line names it. An answer through the tunnel is always `cloud`. The command
      reference says what the record does and does not prove (Phases 1, 2, 5).
- [x] Through Codev Cloud, the Peers panel's note says the coordinator question is the exception,
      answered on the Attention tab (Phase 4).
- [x] Every other act refused through the tunnel is still refused through it, held by one table test
      through Tower's real dispatch (Phase 2, `peer-routes-wiring.test.ts`).
- [x] The question is in this Tower's own `GET /api/machine/decisions` and never in a peer's read of
      it (Phase 3).
- [x] With the field absent (an older Tower) or `null`, nothing new shows (Phases 3 and 4).
- [x] The reminder names the Attention tab beside the command in `afx tower status`, `afx peer list`,
      `codev doctor` and the Peers panel, which still shows the command in its code face (Phase 2).
- [x] The command reference and the `afx` skill in both trees describe the page's question and its use
      through Codev Cloud. The role texts, the agent-rule templates and the skill still say an agent
      never answers, and now name the page's buttons among the routes it never uses (Phase 5).
- [x] On two trial Towers with the stand-in cloud, the question shows and Allow with its confirming
      press grants the bundle. The question goes, and the coordinator's read that was refused now
      answers. Deny is checked the same way, and a new registration asks again (Phase 5,
      `spec-2388-coordinator-question.e2e.test.ts`).
- [x] Pictures of the question and of the confirming press at 390 px and 1440 px, under a path prefix,
      from the real path: `codev/reviews/aspir-2388/phase5-{390,1440}-{1-question,2-confirming}.png`
      (Phase 5).

## Deviations from Plan

- **Phase 2.** Tower's log line uses the same words as the CLI (`answerViaWords`): "(at this machine,
  with the command)" and "(on this Tower's page at its own address)". The plan had shorter forms. This
  way one function words the answer for every surface. A role grant's answer reads "at this machine"
  alone, because its line already names the command. Fixed in place: `afx tower connect`'s line about an
  earlier no said "A person at this machine said no", which is no longer true of a no given on the page
  or through Codev Cloud. It now names the way when Tower knows it.
- **Phase 2.** The route test through Tower's real dispatch lives in `peer-routes-wiring.test.ts`, as
  planned. It needed two stubs it had not used before: the notification service and
  `runStartupTasksAtCutover`.
- **Phase 3, changed after the PR review.** Phase 3 made a cloud config file Tower cannot read fail the
  decisions read (500, naming the file and why) rather than show no question. The architect decided
  against that at the gate: the owner's items must not go away because another file cannot be read. Now
  the cloud config is read first, alone. When it cannot be read, the read keeps every item, carries no
  question, and `coordinatorQuestionUnknown` names the file and the reason. The Attention tab shows that
  as the first of its notes, and `afx machine attention` prints it. Any other failure while the question
  is built still fails the read. A route test reads a real corrupt file with an open item.
- **After the gate.** PR #2399 (Machine views' optional Start/Stop/Add) merged first, and main was
  merged into this branch once, keeping both sides of `DecisionsPanel.tsx`. The question posts under the
  page's base, never a workspace's base (`workspaceBase`), since it belongs to no workspace; a panel
  test holds that.
- **Phase 3.** The plan's risk row promised one timing by hand of the question's cost on the 2-second
  read, written in the thread. It was missed in Phase 3 and done in Review: about 80 µs per build on a
  scratch in-memory database (two config reads, 20 workspaces). The design stands.
- **Phase 4.** The pure module is `coordinatorQuestionWords.ts`, not the plan's `coordinatorQuestion.ts`,
  which differs only in case from `CoordinatorQuestion.tsx` and is the same file on macOS and Windows.
- **Phase 4.** A no that Tower takes but does not record as a person's (`recorded: false`) keeps the
  question with a line. It is not counted as a success. The page always sends the marker, so this
  should not happen; the page checks the result instead of assuming it.
- **Phase 4.** The block is keyed by registration and coordinator. If the coordinator moves while the
  owner is confirming, a fresh question shows, never "Allow <old name>" over new words.
- **Phase 4.** Playwright's request record does not show the browser's `Sec-Fetch-Site`, so the browser
  test does not assert its value. One post goes unmocked to the throwaway Tower's real route and gets
  past the JSON and cross-site checks to the real `NOT_CONNECTED` refusal. That shows Tower admitted it.
- **Phase 4.** The plan said Phase 4 takes no pictures. Ten were taken at 390 px for the architect's
  phone read (`codev/reviews/aspir-2388/phase4-390-*.png`). That read produced one change: while
  confirming, the confirming words stand in place of the short question instead of below it.
- **Phase 5.** The plan called the e2e file "on demand only", but CI's Tower Integration job runs every
  e2e file. It is now `describe.skipIf` on the `playwright` library's Chromium being installed, so it is
  reported as skipped in CI and runs wherever Chromium is installed.
- **Phase 5.** The pictures sit in `codev/reviews/aspir-2388/` beside Phase 4's, not in the plan's
  `codev/reviews/2388-…/`, so every picture for this project is in one folder.
- **Phase 5.** `docs/releases/UNRELEASED.md`'s "Upgrading" line was edited here (one sentence). It had
  first been left to the architect's changelog workflow.
- **Review.** On the PR review, the registration answered on the page moved from the Attention panel to
  the Machine view, which lays it over the one report every part draws from. The plan had put it in the
  panel (Phase 4, "the block stays hidden while the report's question names the registration just
  answered"), which left the Overview and the label behind.

## Consultation Feedback

Consultation is configured for two reviewers in this repository (`porch.consultation.models`: codex,
claude). Gemini is not configured, so no Gemini lane ran. ASPIR runs no review per plan phase. The PR
rounds' full answers are in `codev/projects/2388-*/2388-review-iter*-rebuttals.md`.

### Specify Phase (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: The Critical open question (can the press be told from an agent's request?) blocked
  building with no gate behind it. → **Addressed**: the architect read the finding and decided (build as
  specified, the press as protected as today's flag). That decision is now in the spec's preamble,
  Constraints and threat model.
- **Concern**: The Overview line and the `415`/`CROSS_SITE` checks were optional in Open Questions but
  required elsewhere. → **Addressed**: both are in, with a test each, on the architect's word.
- **Concern**: The cross-site claim was stronger than the protection. → **Addressed**: the threat model
  now says exactly what each check holds and when it does not. No `Origin` check was added, because
  through the tunnel Tower sees its own rewritten `Host` and has nothing to compare with.
- **Concern**: The log wording presented a forgeable marker as provenance. → **Addressed**: the spec now
  says what the record proves (a tunnel answer is always `cloud`) and what it does not (`page` and
  `cloud` may be a local process; no record proves a person).
- **Concern**: Does `application/json; charset=utf-8` count? → **Addressed**: yes, with a test.
- **Concern**: Cut the source wording? → **Rebutted**: the architect asked for the record. Its claim is
  scoped instead.

#### Claude (REQUEST_CHANGES)
- **Concern**: The blocking open question had no default. → **Addressed**, as Codex's first point.
- **Concern**: The Peers panel's note through Codev Cloud becomes false. → **Addressed**: one sentence
  names the coordinator question as the exception.
- **Concern**: A mistaken Deny cannot be undone from the page. → **Rebutted** (stated, not changed): the
  issue gives a confirming press to Allow alone and the architect's rule is least UI. The spec, the docs
  and the gate report say the remedy is `afx peer coordinator allow`.
- **Concern**: Refusing `same-site` against Tower's localhost CORS allowance. → **Rebutted**: every host
  that can use the route is same-origin with it; refusing `same-site` is intended.
- **Concern**: "This turns remote messaging on" is false when it is already on. → **Addressed**: the
  report carries the switch's state, and the sentence shows only while it is off.
- **Concern**: Focus and screen-reader announcement. → **Addressed**: focus moves to Cancel and back;
  the line is a polite live region, a refusal an alert.
- **Concern**: The 2-second cadence and the cost of the view. → **Addressed**: the spec says the build
  makes no cloud call; it was timed in Review (about 80 µs).
- **Concern**: Existing tests pin today's words. → **Addressed**: a Risks row, and the pinned words were
  updated in the same commits.

### Plan Phase (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: Phases 1–3 started before #2376 and PR #2379 merged, against the spec. → **Addressed**:
  the spec and plan now say the branch takes `main` when they merge and Phase 4 waits for it. Phase 4
  started after both had merged (PR #2379, then PR #2387) and `main` was merged in.
- **Concern**: Phase 1's required `PeerLogResponse.coordinatorAnswers` broke its build until Phase 2.
  → **Addressed**: the log's types moved to Phase 2 and the field is optional.
- **Concern**: The spec's scenario 20 (two presses at once) was in no phase. → **Addressed**: Phase 2
  (two allows through the tunnel) and Phase 5 (two real pages).
- **Concern**: Phase 4's mocked Playwright and Phase 5's real run overlap. → **Rebutted** (partly): the
  mocked suite is what CI's dashboard-e2e runs; Phase 5 now checks only what mocks cannot.

#### Claude (COMMENT)
- **Concern**: Phase 3 omitted files that would break (`machine-decisions.test.ts`'s `Exclude`,
  `tower-routes.test.ts`'s key list, the type test). → **Addressed**: named and changed.
- **Concern**: Scenario 20. → **Addressed**, as Codex.
- **Concern**: `peer-storage-migration.test.ts`'s prune `toEqual`, and the "newest step" test. →
  **Addressed** in Phase 1.
- **Concern**: `packages/types/src/index.ts` re-exports by name. → **Addressed**.
- **Concern**: A read in flight could bring the answered question back. → **Addressed**: the block stays
  hidden while the report names the registration just answered; a component test holds it.
- **Concern**: No words for a role grant's answer in `afx peer log`. → **Addressed**.
- **Concern**: The browser work is doubled. → **Addressed** (partly): Phase 5 checks only what mocks
  cannot; its pictures are of the real path.
- **Concern**: Smaller notes (the endpoint type, the row key's place, the source test's breadth, the
  timing, Deny's log line order). → **Addressed**, all taken.

### PR Review (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: After a successful answer the panel hid the question at once, but the Overview line and
  the Attention label kept it until a later read succeeded. If that read failed they stayed stale, and
  the Overview line led to a hidden question. → **Addressed**: `MachineView` now keeps the registration
  answered on this page, and lays `withoutAnsweredQuestion` over the decisions snapshot once. The
  Overview, the label and the panel draw from that one report. A new `MachineView` test goes through a
  successful POST, a stale read, a failed read and a new registration. It fails with the Overview put
  back on the raw report.

#### Claude (APPROVE, with comments)
- **Concern**: A corrupt `cloud-config.json` now fails the Attention read (500). → **Rebutted** in
  round 1 (no fallback that would show "no question" when it could not be read), then **Addressed** on
  the architect's decision at the gate: neither a 500 nor a silent "no question". The read keeps every
  item and says why the question could not be told (see Deviations, Phase 3).
- **Concern**: The label counted the question for one read after the panel hid it. → **Addressed**
  together with Codex's concern.
- **Concern**: `CROSS_SITE` refuses `same-site`, so a Codev Cloud page on another subdomain than the
  tunnel path would be refused. → **N/A** here (the spec refuses `same-site` on purpose); added to
  Follow-up Items for the cloud side to confirm.
- **Concern**: `PEERS_SUITE`'s comment did not name the new suite. → **Addressed**.
- **Concern**: The release notes could give the feature its own bullet. → **Addressed** on the
  architect's call at the gate: one bullet of its own beside the coordinator lines.
- **Concern**: The question block, focused from the Overview's line, showed no focus ring. →
  **Addressed**: ringed while it holds that focus (`data-linked`), as a stuck terminal's card is.

### PR Review (Round 2)

#### Codex (APPROVE)
- No concerns raised.

#### Claude (APPROVE)
- No blocking concerns. Advisory, for the architect: if the corrupt-config 500 is revisited, a third
  option is to report the failure as a note in the decisions report, which is neither a 500 nor a
  silent "no question". → **Addressed**: the architect chose that option at the gate.
- Notes on `answeredUnder` never clearing for the page's life, the order of `via`'s `400` before the
  marker check, and the `415` before the body is read. Each was confirmed deliberate. → **N/A**: no change.

## Lessons Learned

### What Went Well

- Stopping at the threat model before building. The finding (the press is exactly as strong as today's
  flag) went to the architect in the spec. The architect's read added the record of which way an answer
  came, which became the most useful thing after the fact.
- One function behind both the reminder and the question (`currentCoordinatorView`). They cannot
  disagree, and the report test checks agreement in every state.
- The end-to-end test on two real trial Towers through the prefix stand-in, with nothing mocked between
  the page and Tower. It proved the path the owner will take: the page, through the tunnel's mark, to
  the grants, and to the coordinator's read answering.
- Pictures at phone width sent to the architect mid-build caught the doubled question while confirming,
  before the PR.

The PR review caught one thing the tests had not: state about the question kept in one part of the view
(the panel) while two other parts (the Overview, the label) drew from the raw report.

### Challenges Encountered

- **The flaky tunnel test** (issue #2392) failed Phase 3's suite once under load. It passed alone three
  times and on the rerun. It was left as it is and is named below.
- **Missed hash regeneration**: the Phase 5 doc edits changed the `afx` skill and the root-doc
  templates. Porch's suite failed three parity tests until `generate-skill-hashes` was run.
- **A selector of my own** in the first end-to-end run matched "Nothing needs your attention." twice
  (the Overview and the Attention section). It was scoped to the Attention section; the rerun passed
  5 of 5.
- **A harness default**: the tower-routes harness answered `undefined` for the cloud config, which the
  real reader never does, and a throwing stub leaked between tests. It now sets the real empty answer.
- **CI found two faults the local runs did not.** Three type errors were in web test files, which only
  `apps/web`'s second type check (`tsconfig.test.json`) reads. And CI's Tower Integration job runs every
  `*.e2e.test.ts`, the browser e2e included, on a runner with no Chromium. The type errors are fixed. The
  e2e suite is now skipped where Chromium is not installed, as the plan's "on demand only" meant; it
  still ran here, 5 of 5.

### What Would Be Done Differently

- Do the plan's promised measurements in the phase that promises them, and write them in the thread
  there. The Phase 3 timing slipped to Review.
- Run `generate-skill-hashes` as the last step of any phase that edits a skill or a root-doc template.

### Methodology Improvements

- The plan template could carry a line for "measurements promised in Risks", so a phase's `porch done`
  reminds the builder of them.
- `porch done` could print a one-line hint when the staged diff touches a shipped skill or root-doc
  template and the hash files are unchanged.

## Architecture Updates

- Routed: cold — `codev/resources/arch.md`, The account's coordinator (Spec 2125). "Consent stays on the
  machine" no longer held. Its last sentence ("Answers are refused through the tunnel") was replaced by
  a new entry: the answer is the one peer act taken through the tunnel, with the JSON and cross-site
  checks, the person marker unchanged, the rule that keeps agents out, and the new exposure.
- Routed: cold — the same section, two new entries: the question on the page (`coordinatorQuestion` on
  this Tower's own decisions read, built from `currentCoordinatorView`, drawn by the Attention panel,
  posted only through `postCoordinatorAnswer`), and which way an answer came (migration v36, what the
  record proves and does not).
- Routed: cold — State Management: a line for migration v36. Routes table: the
  `/api/machine/decisions` row now names `coordinatorQuestion` and finishes its sentence. It had stopped
  at "the Machine Manager's".
- Hot tier unchanged: this is subsystem detail of peer messaging, not a cross-cutting fact every
  builder needs, and `arch-critical.md` is at its cap.

## Lessons Learned Updates

- Routed: cold — Security — [From 2388] Opening a key-guarded route to a proxy that stamps the key takes
  away what the key did against other sites; put a JSON-only body and a `Sec-Fetch-Site` check in its
  place, and say what each holds.
  - Applies when: a route that grants or changes access becomes reachable through Codev Cloud's tunnel;
    does not apply when: the route only reads.
  - Came from: something that went right (asked for in the spec's review).
- Routed: cold — Security — [From 2388] A marker only the trusted side can strip gives a record that is
  true in one direction; record the risky direction from it and say the other is self-reported.
  - Applies when: recording where a request came from by a header a proxy stamps; does not apply when:
    the source is proven cryptographically.
  - Came from: something that went right.
- Routed: cold — Process — [From 2388] Check a plan's new file names against their folder without
  regard to case.
  - Applies when: a plan names new files beside existing ones; does not apply when: the folder is new.
  - Came from: something that went wrong (caught at file creation).
- Routed: cold — Testing — [From 2388] A test harness's default for a stubbed reader is what the real
  reader returns in the empty case.
  - Applies when: a shared harness stubs a reader many tests use; does not apply when: each test sets its
    own answer.
  - Came from: something that went wrong.
- Routed: cold — Testing — [From 2388] `apps/web`'s `check-types` is two type checks; run
  `pnpm check-types` there, not `tsc -p .`.
  - Applies when: web test files change; does not apply when: only server code changes.
  - Came from: something that went wrong (caught by CI).
- Routed: cold — Testing — [From 2388] Every `*.e2e.test.ts` runs in CI's Tower Integration job, which
  installs no browser; a plan that calls an e2e file on demand says how it stays out of CI.
  - Applies when: an e2e file needs something CI's job lacks (a browser, a harness); does not apply
    when: it needs only built Towers.
  - Came from: something that went wrong (caught by CI).
- Routed: cold — Documentation — [From 2388] The same `generate-skill-hashes` also writes
  `shipped-root-doc-hashes.ts` for the templates' `CLAUDE.md` and `AGENTS.md`; run it after the last doc
  edit, before `porch done`.
  - Applies when: a phase edits an `afx` skill copy or an agent-rule template; does not apply when: only
    `codev/`'s own docs change.
  - Came from: something that went wrong (three parity tests failed in porch's suite).
- Hot tier unchanged: none of these is cross-cutting enough to displace a current hot lesson.

## Flaky Tests

- "a local reset after a whole answer, fast, 40 MiB"
  (`packages/codev/src/agent-farm/__tests__/bugfix-2161-tunnel-stream-failures.test.ts`), issue #2392.
  In Phase 3's whole suite, under load, it got a 502 where it expects a 413. It passed alone 3 of 3 and
  on the rerun. This change touches no tunnel stream code. Left running, not skipped.

## Follow-up Items

- **A stronger proof that a person pressed** (out of this issue by the architect's decision): a statement
  Codev Cloud signs per request naming the signed-in person, verified with the tunnel session's secret
  (a change to the cloud's contract), or a platform authenticator (WebAuthn with user verification,
  enrolled per address).
- **A mistaken Deny** is undone only with `afx peer coordinator allow`, at the machine or in a shell
  through Codev Cloud's address. That is by the issue's choice; a page undo would need the owner's word.
- **Notifications**: none falls out of the existing mechanism. Spec 2296's changes are found per
  workspace in each decisions file, and the question is laid over the machine report after them. None
  was built, as the issue says.
- **The real Codev Cloud** was not part of any test (the stand-in only). Whether its proxy passes
  `Sec-Fetch-Site` is the cloud's; the JSON check holds either way, as the spec says. Codev Cloud's own
  page mounting the Machine view gets the question with no new props; it was not run here. Before
  relying on that host, the cloud side should confirm that its page is same-origin with the path it
  posts to. A page on another subdomain would be `same-site`, and the route refuses `same-site` on
  purpose.
