# aspir-2402 thread: connecting gives the account's coordinator its access, with no question

## 2026-12-16: Specify

- Read Spec 2125 sections 2 to 5, the peer code (grants, consent, receiver, store, connect, routes)
  and the Peers panel in `templates/tower.html`.
- The heart is one rule, in the one function that already decides which grants are considered for
  a request: the role's grants that count are nothing (no registration, or a recorded no), the
  stored role grants (a choice made at this machine: never widened), or the yes bundle, unstored.
- A switch nobody touched (`remote_messaging` 0 with no time) reads on; one turned off (0 with a
  time) stays off. `afx peer off` on an untouched switch must now write.
- No migration: every fact the rule reads already has a column or row.
- A narrowing (`revoke --coordinator`) stores the bundle first, so it does not fall back to the
  default; a narrowing to nothing is a no. A no needs no flag (it would undo itself otherwise);
  `allow` needs the flag and no longer turns the switch on.
- `--allow-coordinator` removed; `--deny-coordinator` kept, refused before sign-in if Tower is not
  running.
- The panel's control (Turn off for this machine) works through the cloud address; the route gains
  the JSON and CROSS_SITE checks from the 2388 branch, re-written on main (that branch untouched).

## 2026-12-16: Spec reviewed, plan written

- Spec review: Codex COMMENT, Claude REQUEST_CHANGES. Claude found a real hole: a revoke after a
  deny stored the bundle and cleared the no. Closed (a revoke with a no recorded changes nothing).
  The connect table now has a real order (self, Tower cannot say, then the composed sentence).
- The architect sent five changes during the round, all taken:
  - the stricter rule: any answer or stored grant means exactly what is stored, nothing stored is
    nothing;
  - released 4.0.0 Towers do change on upgrade, and the release notes must say both changes;
  - the undo is the short `afx peer coordinator allow`, confirmed at a terminal;
  - allow with messaging off says it is still refused;
  - after an upgrade, `afx tower status` and the panel carry the sentence.
- The stand-in states another owner's coordinator only through `forward`: relay calls between
  accounts are refused at its step 5. The spec's Assumptions now say so.
- Plan: seven phases. Guard tests first, then the rule, routes, CLI, panel, e2e, docs. Plan review
  running.

## 2026-12-16: Implement, phase 1 (guards)

- `packages/codev/src/agent-farm/__tests__/spec-2402-guards.test.ts`: 16 tests, G1 to G6, driven
  through the real receiver (`createReceiver`, which hands queries to `answerQuery`) on a global.db
  in a temporary file (a restart is a reopen), and `remoteMailAllowed` for held mail. Four paths each:
  mail, discovery, the `machine`/`agents`/`decisions` reads, held mail. G1 has a positive control
  (the same Tower with Tower grants is admitted), so its refusals are the rule's, not the fixture's.
  G4 and G5 each include a database built as Codev 4.0.0 left it (`createReleaseDb`) and brought up
  by the production migration runner.
- Passes on the code as it stands (the 2125 rule): 16 of 16.
- Watched failing against three deliberately wrong rules, applied locally as a patch over
  `grants.ts`, `receiver.ts`, `discovery.ts` and `store.ts` (never committed; reversed with
  `git apply -R`, and a grep found nothing left):
  - W1, the default given to every same-owner Tower (roles ignored when choosing the grants
    considered): 3 failed, all G1 (mail answered `held` instead of `refused`, and held mail
    deliverable).
  - W2, the switch read as on whatever its stored time: 2 failed, both G5 (the role's mail answered
    `held` instead of `refused remote-off`, after a reopen and after the 4.0.0 upgrade). I moved
    the test's switch-state check after the paths, so the failure shows on the requests.
  - W3, the no's registration dropped (the answer compared with the stored role grants'
    registration, so with nothing stored the no matches nothing and the bundle comes back): 7
    failed, G3 (3), G4 (3: restart, 4.0.0 upgrade, `--reauth` with a trailing slash) and G6.
- Found on the way: the worktree had no `node_modules`; installed with `pnpm install --offline
  --frozen-lockfile` (from the local store, nothing downloaded). `peer-read-fixtures.ts` has type
  errors (`predatesOutputFix` missing), which nothing typechecks; not this phase's.

## 2026-12-16: Implement, phase 2 (the rule)

- `peer/coordinator-access.ts` is the rule's one home: `coordinatorAccess(db, registration)` gives
  `{ grants, why, since }` by the spec's table (not connected; a no under this registration; an
  answer or stored grants under it, exactly what is stored; else the bundle, unstored, bound to the
  registration). `COORDINATOR_BUNDLE` and `ROLE_GRANTS` moved there; `consent.ts` re-exports them
  for the routes until phase 3.
- `grants.ts` `grantsFor(db, considered)`: the sending Tower's stored grants plus, when the
  statement named the role, what the rule gives it. The three admission sites (receiver mail,
  held mail, discovery and reads) read it; `grantSubjectsOf` had no other use and went.
  `notCoordinatorDetail` asks the rule. `coordinatorView` keeps its shape; its `may` is the rule's.
- The switch: `readRemoteMessaging` reads 0 with no time, or no row, as on. `setSwitch` already
  compared with what the switch reads, so `off` on an untouched switch now writes 0 with the time
  and is a change; `putSwitch` already withdraws on every `off` and reports a change, so the route
  needed nothing.
- The guards pass unchanged on the new rule (16/16). `spec-2402-rule.test.ts`: 32 tests (the rule
  row by row, every 2125-era row shape, admission by the default through the real receiver and
  delivery path, held mail, the switch table and the route, nothing written by reading, a 4.0.0
  database opened).
- Existing tests: 10 files assumed a fresh database reads off or the role has nothing until a yes.
  Each now states the switch it means (turned off by a person, with a time) or the answer it means.
  `peer-commands.test.ts`'s harness starts with the switch turned off by a person; its "a fresh
  install" test now reads on with an untouched switch. Six 2125 coordinator display and allow tests
  there now expect what the rule gives by default, beside the reminder and the question that phases
  3 and 4 remove.
- Not yet: the whole unit suite (the architect's slot); single files only, all passing.

## 2026-12-16: Spec words owed to the architect

- The spec now names two gaps the rule cannot see (commit 60ebdaf95): `afx peer off` under 4.0.0
  on a switch nobody had touched wrote nothing, so after the upgrade that switch reads on (remedy:
  run `afx peer off` once more; the release notes will say it); and on `main` builds only, a 2125
  deny that recorded nothing (an agent's, or one without the flag) leaves nothing for the rule to
  hold (remedy: `afx peer coordinator deny` once more; not in the release notes, since 2125 is in
  no release).

## 2026-12-16: Implement, phase 3 (routes)

- Types: `PeerCoordinatorResponse` gains `access` (`why`, `since`) and `sentence`, loses
  `bundleWhole`, `answer` and `reminder`; `PeerCoordinatorAnswerView` went with `answer`. The
  status, list (and so panel) and grants responses carry `coordinator`; `coordinatorReminder`
  went. `PeerCoordinatorAnswerResponse` lost `recorded`, `switchChanged` and `cloudReport`.
  `PeerListJson` carries `coordinator` (null from an older Tower). `CoordinatorAccessWhy` moved to
  codev-types as `PeerCoordinatorAccessWhy`.
- `coordinator-words.ts` holds every exact string the spec gives (commands, switch note,
  still-refused line, the confirmation, the refusals, connect's cannot-say line and subjects) and
  `coordinatorSentence`. `coordinatorReminderText` went. Tower composes `sentence` in
  `consent.ts` from the cached listing's subject; connect (phase 4) will call the same function.
- Routes: `POST /api/peer/coordinator` refuses a body not declared `application/json` (415) and a
  browser request not from the same origin (403 `CROSS_SITE`) before the body is read, answered
  through `refuseOversizedBody` so the client gets it while still sending. Written afresh; the
  #2388 branch was not read. `deny` is accepted from anyone and through the tunnel and always
  records. `allow` needs `humanApproved`, is refused through the tunnel, stores the bundle and
  never touches the switch. No role write needs the listing to name a coordinator any more, so
  none fetches it; each refuses `NOT_CONNECTED` without a registration, in the spec's words.
  Grant on the default stores the bundle first (reported changes are only what the grant named:
  the stored bundle changes nothing the role may do). Revoke on the default stores the bundle
  first, removes what is named; nothing left under this registration, or nothing named, records a
  no and removes every stored role grant; after a no it is refused `NOT_FOUND` with the denied
  sentence and writes nothing. On the Tower holding the role itself the refusal names the role,
  since its display says only that it is the coordinator.
- The phase boundary with phase 4: CLI reads of removed fields got only the change that compiles
  and says nothing false. `afx peer coordinator` and `afx peer list` lost the reminder (and the
  answer line) with nothing yet in its place; `afx tower status` lost the reminder; `codev doctor`
  lost its coordinator check entirely, which is phase 4's whole change there. Connect's question
  stays until phase 4, but it no longer says a yes turns messaging on, a yes no longer prints
  "Remote messaging is on", and with the switch off it prints the still-refused line. A deny's
  output always says the no is recorded.
- Tests: `spec-2402-words.test.ts` (9, every string byte for byte), `spec-2402-routes.test.ts`
  (40, the route over HTTP: deny four ways, allow, 415 and `CROSS_SITE` with the database
  unchanged, grant and revoke on the default, revoke after a no, `NOT_CONNECTED` for all four role
  writes, `access`/`sentence` row by row). The plan named `peer-coordinator.test.ts` for these, but
  it holds no route tests; the route tests lived in `peer-commands.test.ts`, which I updated where
  the old route behaviour was asserted. Updated as well: `coordinator-consent`, `tower-cloud-cli`,
  `peer-routes-wiring`, `afx-json-2263`, `doctor`. Single files only, all passing.
- Not yet updated, by plan: `peer-connect.e2e.test.ts` imports `checkCoordinatorReminder`, which
  is gone, and the walkthrough asserts the question; both are phase 6's (excluded from the unit
  suite). The panel template still reads `coordinatorReminder`, which is now absent, so it shows
  nothing there; phase 5 replaces it.

## Phase 4: cli (2026-12-16)

- Connect asks nothing. `coordinatorAtConnect` now has no terminal at all (the `io` dependency
  went from its deps, so no case can ask), prints one line in the spec's order (self, then Tower
  cannot say with its reason, then the sentence with the connect-time subject and without "by
  connecting") and exits 0. The running Tower is asked, with the take-up wait, for every listing
  outcome but `self`, the old short-circuit for `none`/`not-said`/`no-relay`/`unreadable` gone. A
  coordinator answer without `access` is a Tower older than this command.
- `--deny-coordinator` is checked before sign-in: no Tower answering here is refused with the
  spec's words, and a 404 (older Tower) counts as running, so it is refused after the connect with
  exit 1 and the not-turned-off message. With the listing naming this Tower, the no is still
  carried out and said under the role's own subject (`ROLE_SUBJECT`), like the route's denied
  sentence on the coordinator itself.
- `--allow-coordinator` and connect's `--a-human-explicitly-approved-this` are gone (unknown
  options now). A decision of mine: `afx peer coordinator deny` keeps
  `--a-human-explicitly-approved-this` hidden and ignored, so a habit from Spec 2125's docs still
  turns the role off instead of failing as an unknown option.
- `afx peer coordinator`: who, then Tower's sentence; on the coordinator itself the self line
  alone. A Tower whose response lacks `access` is refused as older. `allow` confirms at a terminal
  with the spec's question (y/yes go on, anything else and end of input print `Nothing was
  changed.`), needs the flag off one, prints the sentence with the switch left out and then the
  still-refused line when the switch reads off. `deny` asks nothing, needs no flag, prints Tower's
  sentence (undo command included), how many grants went and released mail still waiting. Neither
  fetches the listing any more.
- Displays: `afx peer grants`, `afx peer log` and `afx tower status` print the sentence first
  when connected and not the coordinator (`sentenceFirst`, in the words module, shared by status
  and peer). `afx peer log` makes a second GET for it rather than changing the log contract; a
  Tower without the route shows the log without it. `afx peer list`'s coordinator row adds the
  why. With nothing stored, the no-grants line no longer says "no Tower may message this Tower"
  while the role may: it says the coordinator may, as said above. The grant command's switch note
  is the spec's rewording. The sender's read-refusal hint for a sender holding the role is now
  `afx peer coordinator`, which shows why. `displaySentence` moved from `consent.ts` to the words
  module so `allow` can compose it.
- Tests (single files, all passing): `coordinator-consent` (27, rewritten), `tower-cloud-cli` (27:
  deny refused before sign-in, recorded, exit 1 on a failed call; one line and exit 0),
  `air-2108-connect-options` (6: the two removed options rejected as unknown),
  `bugfix-2193-connect-retry-cli` (9), `peer-sender` (108), `peer-commands` (100: the coordinator
  section rewritten; grants and log tests now expect the sentence first),
  `air-2108-headless-connect` (34: connect now asks the running Tower after an unreadable listing
  too, on the mocked unused port). Run again unchanged and passing: `spec-2402-routes` (40),
  `spec-2402-words` (9), `afx-json-2263` (60), `peer-routes-wiring` (9), `doctor` (54),
  `machine-commands` (21). `codev doctor` had nothing left to change (phase 3 took its check).
- For phase 6: the e2e files still pass `{ io }` to `towerRegister`, which connect no longer reads.

## Phase 5: panel (2026-12-16)

- Phase 4's porch done passed (build ✓, unit suite ✓); the architect read 67b925082: nothing to change.
- The panel: the reminder block went; `peersCoordinatorSection` shows Tower's `coordinator.sentence`
  (its commands in code) and **Turn off for this machine** while connected, not self and not
  denied, through Codev Cloud too. It asks once inline with the spec's words (Turn off / Cancel),
  no browser dialog; Turn off posts `{ answer: 'deny', registration }` as JSON through `authFetch`
  under the registration the panel was drawn with, redraws from the answer, drops any panel answer
  requested before the no (generation bump) and asks for the panel again so the rows agree. A
  refusal is shown in the route's words; `REGISTRATION_CHANGED` adds a reload ask; no answer, or
  an answer in an unknown form, says to reload to see whether it was turned off (never called a
  failure or a success). The control's state survives the 30-second redraw and resets when the
  panel is drawn under another registration. A Tower older than the sentence shows nothing.
- Deviation from the plan, for the Playwright suite: the peers harness's throwaway Tower holds no
  Codev Cloud registration, so an accepted Turn off there is Tower's answer route-mocked. Unmocked,
  the real route takes the browser's own request (locally, and with the tunnel's mark added to it)
  as far as the registration and refuses `NOT_CONNECTED`, which the panel shows in its words. A
  real accepted no, through a real tunnel, is phase 6's.
- Tests: `peer-panel-template.test.ts` (19, passing alone). `e2e/peers-panel.test.ts` rewritten
  for Spec 2402 (phone width first, then desktop), run alone on a scratch Tower (its own port,
  home, agent-farm and socket folders, stopped and removed by the teardown): 19 of 19.
- The first run found a real fault, not a stale test: a fresh unregistered Tower's untouched switch
  now reads on, so the Spec 1967 rule "shown when registered or the switch is on" would have put a
  Peers section on every never-connected Tower, with nothing in reach (and turning on an untouched
  switch writes nothing, so a person's `afx peer on` cannot be told apart). The section is now shown
  by the registration alone (e819e34dc); the architect kept it and asked for a line in the spec's
  Peers panel part (836dfc5df). A page quiet before the upgrade stays quiet; the section appears
  on connecting.
- Pictures: under load one element screenshot came out blank (the Machine view above the panel
  grew while it was taken; the test passed). Rerun once the neighbouring suites were through, with
  no timing changed: all seven drawn. Looking at them found one fixture Tower never sends (the
  through-Codev-Cloud test had the switch off but a sentence without the switch note); that test
  now keeps the switch as drawn elsewhere. Saved in `codev/reviews/2402-connecting-to-codev-cloud-give/`:
  `peers-panel-coordinator-{390,1280}`, `peers-panel-turn-off-asked-{390,1280}`,
  `peers-panel-turned-off-{390,1280}`, `peers-panel-turned-off-via-cloud-390`.
- Not changed: the off sentence's time is printed as ISO 8601, as the peer CLI prints every time
  today; the sentence is one string Tower composes for the CLI, `afx tower status` and the panel.

## Phase 6: e2e (2026-12-16)

- After the refresh, porch handed phase 6. First the architect's two asks, taken with it:
  - **The sentence's time** reads `2026-12-16 18:30 UTC` (the date and the minute, in UTC) in the
    CLI, `afx tower status` and the panel; `afx peer log` keeps ISO 8601. The spec line says so now.
    A unit test pins the format; every test that expected the ISO form was changed (8b5208d7f).
  - **Panel keyboard focus**: opening the question puts the focus on Cancel; Cancel puts it back on
    Turn off for this machine; the 30-second redraw keeps it on the same control and takes none it
    did not hold (focus outside the panel stays there). One more case, the same fault: a refused
    Turn off left the focus nowhere (the button was disabled while it was sent), so it now goes back
    to Turn off for this machine. Four Playwright tests; run against the template before the fix,
    all four fail (`toBeFocused`: inactive), and pass after (e1e89b905).
  - Seeing the retaken pictures showed the new date breaking at its hyphen at 390 px ("2026-" /
    "12-16"); the panel keeps the time on one line (a `nowrap` span, text unchanged). Peers panel
    suite 23/23 alone on a scratch Tower; all seven pictures retaken and checked (c31e8cef5).
- **The walkthrough**, rewritten for Spec 2402 (`peer-coordinator-walkthrough.e2e.test.ts`, alpha
  and beta, gamma/studio/omega as stand-in records), eight paths in an order that keeps the default
  for 1 to 5: fresh connect off a terminal (exit 0, the line, delivered and three reads answered,
  nothing written); the 4.0.0 upgrade with the switch on by a person and never touched (delivered
  and answered, nothing written, `afx tower status` shows the sentence); the role moving at the
  default (gamma delivered, alpha refused, nothing written); never by default (an ordinary Tower,
  another owner's coordinator); the turn-off through a real tunnel (`CROSS_SITE`, `415`,
  `NOT_OVER_TUNNEL` each leaving the default, then a same-origin JSON deny accepted and the
  coordinator refused); the no across a restart and a turned-off switch across a 4.0.0 database,
  then a new registration that keeps the switch off with its time; an agent's deny across a move,
  the role taken away and given again, a restart and `--reauth`, then allow refused off a terminal
  and answered after a confirmed `y`, then a revoke of everything after that yes giving nothing; and
  narrowing on a new registration (`--read-decisions` across a restart, then the rest, recorded as a
  no). 8/8 alone. Two facts the first runs taught, both as the spec says, so the tests now say them:
  a remote-off refusal records no `query_what` (the switch is checked before the payload is read);
  and a no stays stored under the registration it was given under, binding nothing after a new one.
- `peer-connect.e2e` rewritten (no question; the sentence and no reminder on every surface after
  the upgrade; `--allow-coordinator` unknown; `--deny-coordinator`, then `--reauth` keeping the no;
  a new Tower id back to the default; Tower not running: deny refused before sign-in, the cannot-say
  line, then the default once Tower runs): 6/6. `peer-coordinator.e2e`: one line changed (on the
  default the grant stores the bundle first, so `--architects` "already may"): 5/5.
- Beyond the plan's list, since CI runs every `*.e2e.test.ts`: four older files assumed a fresh
  Tower's switch reads off. `peer-entry-point` (auth states on; its reconnect test now turns the
  switch off, which is reported), `two-towers-harness`, `cross-workspace-addressing` (a person turns
  it off before the refused send) and `peer-walkthrough` (step 1 reads on; steps 2 and 3 "was
  already on"). Each passes alone.
- The whole tower e2e suite once, on the architect's slot (porch e2e excluded, as CI runs it): 70 of
  71 files passed, 471 of 481 tests passed (8 skipped as written). The two failures were in
  `peer-surfaces.e2e`. `afx peer log` now prints the coordinator's sentence first (the spec's surfaces
  table), and that test read the not-verifying mark at line 0. It fails before waiting for its held
  message to be accepted, so the flood test after it queued behind that message and counted no
  refusals. It now expects the sentence, then the mark; the file passes alone, 7 of 7.
- For phase 7: `resources/commands/agent-farm.md` (~line 1744, "it starts off, on a fresh
  install…") and the `afx` skill (~line 363, "starts off") say the switch starts off, in both trees.

## Phase 7: docs (2026-12-16)

- Release notes were done early in phase 6 (5cffabdac); not redone.
- Rewritten to "connecting is the yes", with the spec's role-text paragraph and, in the command
  reference and the `afx` skill, its risk paragraph in its words:
  - root `CLAUDE.md`/`AGENTS.md`; `templates/CLAUDE.md`, `templates/AGENTS.md` and
    `templates/cheatsheet.md` in both trees; `codev/resources/cheatsheet.md`;
  - `roles/architect.md` and `roles/builder.md` in both trees;
  - the `afx` skill (`.claude` and `.codex`, both trees): the switch reads on untouched, the
    coordinator paragraph, the command list, `--json`'s `coordinator` field, the read refusal now
    naming `afx peer coordinator`, and connect's one line with `--deny-coordinator` only;
  - `resources/commands/agent-farm.md` in both trees: the switch, the human-only paragraph, every
    `afx peer` row that named the question or the reminder, the coordinator section (the rule as a
    table), the panel's one control, the JSON example, connect's options and its one line, and
    `afx tower status`'s sentence;
  - `codev/resources/arch.md`: "Consent stays on the machine" became the rule; the switch and
    panel bullets above it no longer say the switch starts off or the panel shows by the switch.
- Found by a wider grep than the plan's: `README.md`, `docs/faq.md` and `docs/tips.md` still said
  connect asks the question. Rewritten in the same words.
- The skill and template changes needed the shipped hashes regenerated
  (`generate-skill-hashes`); `skill-refresh.test.ts` named it.
- Grep: `git grep -n -i "coordinator question\|allow-coordinator\|coordinatorReminder"` outside
  specs, plans, reviews, projects and state, tests excluded: no hits. `--allow-coordinator`
  remains only in the two tests that prove it is an unknown option. `--deny-coordinator` stays
  where it is documented (command reference, skill, release notes).
- `cmp`: root `CLAUDE.md` = `AGENTS.md`; the skill identical in all four copies; both roles, both
  templates and the templates cheatsheet identical across the trees.

## Review (2026-12-16)

- Re-read the whole diff against the spec after the refresh. One defect of this branch's own,
  fixed in place (0cbaeb466): on the Tower holding the role itself, `afx peer coordinator deny` and
  `allow` printed only "This Tower is your account's coordinator.", saying nothing of the no or
  yes just recorded. `roleChangeSentence` (words module) now answers every change to the role with
  the role as subject: both commands and the route's denied-revoke refusal (connect's
  `--deny-coordinator` already did). New test watched failing against the old line, then passing;
  `peer-commands`, `spec-2402-routes`, `spec-2402-words`, `coordinator-consent`: 178 of 178;
  `tsc --noEmit` clean.
- Nothing puts an item on the Attention tab: checked by reading the diff (no Attention code
  touched); no test asserts it, and the review says so.
- No Windows dispatch: the diff touches no process spawning, shells, paths, terminals, shellper,
  Tower lifecycle or install scripts.
- Lessons routed cold (five, `[From 2402]`, in Security, Architecture and Testing); no hot-tier
  change (both hot files at cap; the behaviour is in the always-on root CLAUDE.md/AGENTS.md).
- Flaky, left running: `a call in flight when it turns off: its answer is dropped`
  (`spec-2093-quota-setting.test.ts`, afterEach `rmSync` ENOTEMPTY). Named in the review and PR.

## Took main once, at the gate (2026-12-16)

- PR #2421 (architect role text, Issue #2416) merged first; on the architect's word, `main` merged in
  (a merge commit, 948107b04's tree): it also brought PR #2406 (`apps/web` conversation pane,
  read-only setting) and PR #2412 (Bugfix #2407, which fixes the flaky test named in the review).
- No conflicts. Role and decision-protocol twins identical across the trees; no old coordinator
  wording came back; the shipped hashes did not move (regenerated, no diff: they cover skills and
  the template root docs, not roles).
- Single files run: `air-2416-started-report`, `skill-refresh`, `templates`, the role-text tests
  (`bugfix-527`, `spec-1280`, `spec-2209`, `bugfix-1902`, `issue-2126`, `bugfix-1910`, `spec-1229`)
  and `spec-2093-quota-setting`: 230 of 230.
- The merge brings page code the dashboard workflow tests (`apps/web` conversation pane, run by its
  conversation specs), not ours: `tower.html` is untouched by it. So dashboard run 49906480210, on
  the head before the merge, does not cover the merged head.

## Verify: the PR's head running (2026-12-17)

- The owner approved the pr gate (relayed by the architect); recorded with `porch approve`.
- Built the head (c2111a49c, `npm run build` in `packages/codev`: passed) and ran it, never against
  the live Tower:
  - The built `afx`, with a scratch `HOME`, agent-farm and socket folders:
    - `afx tower connect --help` lists `--deny-coordinator` ("Turn the account's coordinator off for
      this machine as it connects") and no `--allow-coordinator`;
    - `afx tower connect --allow-coordinator` exits 1 with `error: unknown option '--allow-coordinator'`;
    - `afx peer coordinator --help` reads "who it is, what it may do here and why, and how to turn it
      off or back on"; `afx peer coordinator deny --help` reads "Turn your account's coordinator off
      for this machine, and record the no (anyone may)", with no flag to pass.
  - Two trial Towers built from the head and the stand-in cloud (`peer-coordinator-walkthrough.e2e`
    and `peer-connect.e2e`): 14 of 14 in 69 s. The eight paths ran: a fresh connect off a terminal
    exits 0 with the one line, and the coordinator's message is delivered and its three reads
    answered with no other step; a 4.0.0 database upgraded the same; the role moving; an ordinary
    Tower and another owner's coordinator refused; the turn-off through a real tunnel (`CROSS_SITE`,
    `415`, `allow` refused, then a same-origin JSON deny accepted); a no and an off surviving the
    upgrade; deny, restart, `--reauth`, allow; narrowing. Connect: no question, the sentence and no
    reminder on every surface after the upgrade, `--deny-coordinator` kept across `--reauth`.
- Nothing left running from this folder or the scratch folders afterwards.
