# spir-2125 thread

## 2026-12-08 — Specify

- Spawned on issue #2125 (account's coordinator: mail accepted at connect; reads of another Tower).
- Architect notes received: contract with the service goes through them as a table, nothing built on
  it until confirmed; say "the account's coordinator" in public; never touch the live Tower or a real
  cloud account. Later: issue #2126 renames site -> machine / Site Manager -> Machine Manager; use the
  new names in new text, rename nothing in code until told #2126 merged.
- Spec draft decisions: grant on the role (named per request by a new statement field
  `fromTowerRoles`), bound to the registration it was made under; one grant model with subject
  (Tower | coordinator role) x capability (mail | read | read-decisions); new mail scope
  `every-architect`; reads ride `kind: query` with new `what` values (machine, agents, decisions), so
  the relay needs no change; allowlisted projections in codev-types; 64 KiB cap kept with
  whole-workspace trimming + `--workspace`.
- Contract proposal (C-1..C-10) is in the spec; sent to the architect for the service conversation.

## 2026-12-08 — Spec review round 1 (codex, claude: both REQUEST_CHANGES, design accepted)

- Service answered the contract via the architect: C-1, C-4..C-10 agreed; C-2 reworded (the service
  decides the holder; set only in the owner's signed-in session; no Tower-key or PAT route); C-3 adds
  "a coordinator that does not exist yet is never stated or listed"; 64 KiB answer cap will not rise.
  Rows final at the owner's spec approval; C-4/C-5 readers may be planned, built only after approval.
- Applied: every read is paged (opaque cursor; decisions page by whole items, restart on file change);
  field bounds fixed in the spec; partial role grants handled (messages name current capabilities;
  reminder keyed on a person's answer); out-of-order holder observations ignored (display only);
  consent text says architects may act on coordinator mail; read deadline -> refused `busy`;
  connect checks Tower before asking and the answer call names its registration; agent-run `deny`
  cannot silence the reminder; discovery answers carry `reads`; #2126 fallback; key-amplification risk.

## 2026-12-08 19:44Z — spec-approval approved by the owner (decision main-168: approve)

- Spec as written; replies to the coordinator stay out of scope. `porch approve` run by me.
- Architect's plan asks: (a) contract rows C-1..C-10 are FINAL; the shared vectors (C-10) go in the
  FIRST plan step, and the architect gets the commit hash as soon as it is pushed (the service side
  builds against that file at that commit); (b) CORRECTED by the architect at 19:44:41Z: NOT in the owner's review trial; follow porch's
  reviews as it runs (plan round, per-phase reviews, PR review). Keep today's names (site) in code until told #2126 merged.

## 2026-12-08 — Plan written (after context refresh)

- Seven phases: (1) contract roles + C-10 vectors (hash to the architect once pushed); (2) grant model:
  subjects x capabilities, every-architect, registration binding, migration v25 holding all new
  schema; (3) coordinator at the receiver: per-request check 3, held-mail roles in the remote-sender
  JSON, remembered holder + change log, discovery union + `reads`; (4) consent: `afx peer
  coordinator`, connect question (injected I/O, section 5 as one decision function), reminder on five
  surfaces + panel; (5) reads at the receiver: codev-types shapes/allowlists/bounds, peer/reads.ts
  projection + pages + stateless cursors, capability checks, 4 s `busy`; (6) reads from the asker:
  paging/join, strict validation, `afx site --tower|agents|decisions`; (7) docs both trees + the
  end-to-end walkthrough.
- #2126 not merged: everything in code/wire keeps `site` names (`what: "site"`).
- Flagged for review: the `site` read's agents act as the inner entries of their workspace for page
  splits; long paths in cursors use prefix + hash (512-char cursor bound vs 1 024-byte paths).

## 2026-12-08 — Plan review iteration 1

- codex REQUEST_CHANGES, claude COMMENT. All taken except two optional cuts (rebuttal file).
- Biggest changes: the reads phase split into three (one-page receiver / one-page asker + commands /
  pages), giving eight phases; cursors now HMAC-signed with a key in global.db and a 10-minute age;
  resume after a removed workspace resends, never skips; terminal confirmation for `deny`; the
  `towerRegister` http→https rewrite gets a loopback exemption (adjacent fix, so connect can reach the
  stand-in); `peer_grants` new columns carry DDL defaults so `rebuildTable` works.

## 2026-12-08 — Plan approved (main-171)

- Owner approved with the architect's three additions, now in the spec and plan: (1) everything
  another Tower receives uses the new names from the first commit (`what: "machine"`,
  `machineManager` in the remote reads; the spec's Assumptions line corrected); only local commands,
  routes and report types keep "site" until #2126 / PR #2130 merges; (2) the PR carries a hand-run
  pty transcript of the connect question and Peers panel screenshots (desktop + phone) from a scratch
  Tower; (3) a release notes entry in docs/releases/UNRELEASED.md.
- The migration takes the next free number when the architect says to merge main.

## 2026-12-08 — Main merged (rename, PR #2130); phase 1 contract_roles under way

- Merged origin/main at 681fbfcdb with no conflicts (this branch held only spec/plan/thread then).
  Applied the rename map to the spec and plan: local names are now `afx machine`, `/api/machine*`,
  `MachineStatus` etc.; the rename took migration v25, so mine is v26 (spir-2104 holds 26 on its
  branch: renumber at merge if it lands first). The worktree had no node_modules; installed from the
  lockfile.
- Phase 1: `fromTowerRoles` is the only optional statement field (`STATEMENT_FIELD_RULES` stays the
  thirteen required; `isRoleList` checks the optional one). Listing `roles` read on self and entries,
  a second coordinator is `bad-listing`. 25 new statement vectors + 17 `listingCases`, generated in a
  scratch script with node:crypto and cross-checked in Python (0 problems). Stand-in gains
  `designation`, `setCoordinator(account, towerId|null)`, `setDesignation`, `rolesOf`.
- Vectors commit 5b8842a8d pushed and its hash sent to the architect (the service side builds
  against it). Phase 1 review: codex COMMENT, claude APPROVE; only notes (a doc comment, the plan's
  constant name, a comment on `knownRoles`). The vectors file did not change, so no new hash.

## 2026-12-08 — Phase 2 grant_model

- Migration v26: `peer_grants` is rebuilt only when it lacks `subject`. Its columns are one
  exported text (`PEER_GRANTS_COLUMNS`), so v21's `PEER_SCHEMA`, v26's rebuild and a fresh install
  share a single definition. The other tables get gated `ADD COLUMN`s, and `peer_coordinator_changes`
  comes from the shared text. Everything runs in one transaction. The upgrade test uses a real 4.0.0
  database (`createReleaseDb('4.0.0')`), and a forced failure inside v26 leaves no partial step.
- Check 3 lives in the caller's `GrantsConsidered {towerId, coordinatorUnder}`. `coordinatorUnder`
  is the registration under which the verified statement named the sender coordinator, or null. A
  role grant counts only when it equals the grant's own `registration`, which covers the plan's
  `registration` argument. Until phase 3 every caller passes null, so no role grant admits
  anything yet.
- `every-architect` is named `every architect` in output, the way `all` is named `everything`, so
  that "may message every architect on this Tower" never doubles a phrase.
- `grant --coordinator` refuses with NOT_CONNECTED or NO_COORDINATOR (none, or self, after one
  more fetch), and with REGISTRATION_CHANGED if the registration moved during that fetch. Writing
  the grant again under R′ rebinds the same row (`registration` is not in the key) and records the
  answer `grant`.
- The role's `releasedWaiting` on revoke is 0 until phase 3, which records which mail the role
  admitted. `coordinatorNow` stays null until phase 3 remembers a holder, as the plan says.
- Inert until later phases: read grants (the read routes are phase 5) and the role matching
  anything (phase 3).
- Checks: build passes and the full unit suite passes (13156). Two older "is not the newest step"
  pins (v22, v23) now assert greater-than, so the next migration doesn't churn them. Peer e2e: on
  the first run, `peer-walkthrough.e2e.test.ts` step 9 was held `busy` at devvm's delivery gate,
  right after the full suite, with load near 7. Run alone twice it passed 7/7 both times. It's the
  render gate's timing, which this phase doesn't touch: a flaky test, named for the review.
- Phase 2 review: codex APPROVE with no issues; claude APPROVE. Claude found test-only type drift
  (tsc excludes `__tests__`, so CI can't see it): two `grant()` helpers still typed against
  `PeerGrantKey`, the panel e2e's `PeerGrantView` fixture, and, found while checking that, two
  harnesses without `registration()`. All fixed and checked with a scratch tsconfig over the peer
  test files (0 errors). The nits are fixed too: the reason for fetching again on `self` is
  commented and pinned by a test (and no fetch happens when another Tower is named); the reason a
  role grant's withdrawal scans every peer is commented; and `afx peer grant mbp --coordinator` is
  now refused as two subjects (`subjectFromWords`, tested) instead of "not an address".

## 2026-12-08 — Phase 3 coordinator_receiver

- Check 3 is live. `grantsConsideredFor(towerId, roles, registration)` makes the
  `GrantsConsidered`. The receiver and discovery read the registration once per request
  (`currentRegistration()` = `listingScope`, or null when not connected or deregistered). The
  coordinator role counts only when the verified statement's `fromTowerRoles` names it and
  `sameOwner` holds. `admittingSubject` records 'tower' when any Tower grant admitted the request,
  and 'coordinator' only when the role alone did.
- Held mail: `MailboxRemoteSender.roles`, checked against the role rule in `checkRemoteSender`
  and stored only when non-empty. `remoteMailAllowed`/`withdrawRemoteMail` now take the
  registration and use the stored roles, so mail admitted under the role stays covered after the
  role moves (the e2e checks this across a restart of b) until the role's grants are revoked. On
  revoke, `releasedWaiting` for the role is `countReleasedWaitingFromCoordinator`
  (`json_each` over the roles).
- The holder memory: `peer_settings.coordinator_*` plus `peer_coordinator_changes`, written in
  one transaction (`rememberCoordinator`). `observeCoordinator` orders by `issuedAt` for
  statements and by arrival for listings, ignores an older observation, and reads the memory only
  under the same registration; `forgetListingUnlessFor` forgets it on re-registration. A listing
  without `self.roles` (an older cloud) is not observed. The memory is only displayed: grants.ts
  doesn't import coordinator.js, and a structural test pins that receiver.ts and discovery.ts
  import only `observeCoordinator`, `notCoordinatorDetail` and `describeCoordinatorChange`.
- Section 9's refusal detail ("Codev Cloud does not name <slug> as the account's coordinator")
  applies when the remembered holder sends without the role and a role grant exists under the
  current registration. The e2e shows it naturally: right after the stand-in moves the role, b
  still remembers mbp.
- Discovery answers from the union of grants. A peer with only read grants gets `addresses: []`
  plus `reads`. Answers carry `reads` (a new wire field, unknown names dropped, a non-list is a
  tower-error); `afx peer show` prints a reads line (null means the peer's Codev is older).
- Record: `peer_records.admitted_by` is written; `query_what`/`answer_size` columns and the
  aggregate key are in place, but their values come with phase 5's reads. `afx peer log`
  interleaves the coordinator changes (`*` lines) and marks entries the role alone admitted.
- Small tightening: observation and the detail test for `includes(PEER_COORDINATOR_ROLE)`
  rather than "any known role", so a second role later can't be mistaken for the coordinator.
- Test-side drift fixed along the way: `peer-contract` `RequiredField` (phase 1), `peer-list`'s
  cloud deps without `registration` (phase 2), and a `stand-in-relay.test` narrowing.
- `afx peer show` now ends with a reads line, so the peer-discovery and walkthrough e2e
  expectations gained "Nothing on devvm that this Tower may read." Carry to phase 8: the
  walkthrough example in `resources/commands/agent-farm.md` (both trees), under `afx peer show
  devvm`, needs that line, and the `afx peer show` row should say it prints what may be read.
- Unit harnesses caught by the full suite: `tower-tunnel.test.ts`'s cloud-wiring mock gained
  `currentRegistration`, and `issue-2126-retired-names-adoption.test.ts`'s receiver deps gained
  `registration`. Full unit suite: 13199 passed.
- Phase 3 review: codex REQUEST_CHANGES, claude APPROVE. Codex's finding was real. Held
  coordinator mail kept its roles but not the registration they were vouched under, so a role
  grant rebound under a new registration (possibly another account) would have covered the old
  account's coordinator mail again. Fixed: `remote_sender.registration` is stored with the roles,
  and the roles count only under that registration. A regression test runs the real grant route.
  Claude's notes, also fixed: a listing is observed when roles appear on self or any Tower (the
  rule `cachedCoordinator` uses); discovery's `admittedBy` comes from the grants that put
  something in the answer; `forgetListingUnlessFor` says what it dropped and the log names it.
  Carry to phase 8: the walkthrough must assert a real delivery of coordinator mail into a live
  prompt. The phase-3 e2e reaches `held/no-profile` only, and gate delivery rests on the unit
  fixture.
- Lesson for me: don't edit the tree while a consult lane is still reading it. The claude lane
  flagged my codex fix as a tree change mid-review.
- Found by re-running the coordinator e2e: `afx peer log` printed a coordinator change above
  the entry of the very request whose statement it came from when both shared a millisecond, as
  if the change followed it. A statement's change is timed by `issuedAt`, which is never after
  that request's receipt, so at equal times the entry now comes first. The e2e passed twice after
  the fix.
- Owner wording ruling (via the architect, 2026-12-09): people-facing text says "messages", never
  "mail". The only new branch text that broke it was the grant route's "'mode' is for mail grants",
  now "message grants". Text already on main (`modeSentence`, "Mail is delivered directly") is
  issue #2145's. Main is to be merged before the PR, between phases, renumbering v26 then.
- Phase 3 iteration 2: codex APPROVE (no issues), claude APPROVE. Phase 3 done; porch advanced to
  phase 4 (consent). Claude's minor notes, carried forward: (1) `countReleasedWaitingFromCoordinator`
  ignores the stored registration, so the revoke note could count released coordinator messages
  vouched under a previous registration. Fix at the start of phase 4 by matching
  `$.registration` to the current one, reviewed with phase 4. (2) `afx peer log` names the
  coordinator case and never the Tower one; reconsider when phase 5 extends that line for reads.
  (3) Held coordinator messages wait while this Tower holds no registration, as designed.

## Phase 4: consent (2026-12-09)

- Started with phase 3's carry-forward (1): `countReleasedWaitingFromCoordinator` now counts only
  released messages vouched under the registration Tower holds now (1baae8f01).
- Built: GET/POST `/api/peer/coordinator`; section 5's table as `decideAtConnect` in
  `commands/coordinator-consent.ts`; `afx tower connect --allow-coordinator | --deny-coordinator`;
  `afx peer coordinator [allow | deny]`; the reminder on `afx tower status`, `afx peer list`,
  `afx peer coordinator`, `codev doctor` and the Peers panel; one listing call by the running
  Tower after each `auth_ok` that states a relay; the stand-in's redeem route. The may-sentence
  and reminder words live in `peer/coordinator-words.ts`, shared by routes and CLI.
- Readings of the spec, kept small and recorded in the commit: `--deny-coordinator` is carried out
  even when the whole bundle exists (an explicit no is never ignored); a no a person gave under
  this registration is not asked again at connect (`--reauth` keeps the registration), unless an
  option is given; a no at `afx peer coordinator allow` changes nothing and names `deny`; allow
  adds or rebinds only the bundle's keys and leaves other role grants alone; the running Tower is
  polled only once a coordinator is named, so nobody is asked a question whose answer can't be
  stored; with the whole bundle and the switch off, connect says nothing arrives until `afx peer on`.
- Adjacent fix, named in the commit: connect turned every `http://` URL into `https://` unless
  the host *started with* "localhost", so a loopback `http://127.0.0.1` cloud (the stand-in) was
  unreachable and `http://localhost.example` stayed plain http. `connectServerUrl` keeps http only
  on loopback, by the rule the peer calls use.
- `codev doctor` asks the Tower only when `CODEV_TOWER_PORT` resolves; the doctor tests mock the
  Tower client so nothing reaches port 4100. The e2e checks doctor's line through
  `checkCoordinatorReminder` against the scratch Tower rather than a whole `doctor()` run, which
  would read the environment of every shellper on the machine.
- Merged main at 736a8dc5a (PR #2133, workspace export/import), which took migration v26: this
  spec's migration is now v27. All conflicts were mechanical; told the architect.
- Phase 4 verification: build and unit suite pass (13848); `peer-connect.e2e.test.ts` 7/7 against
  two scratch Towers and the stand-in; Playwright peers suite 19/19. The e2e found two things
  beyond my own expectations: the stand-in gave a second new `devvm` the taken name `devvm-2`
  (now the first free `-n`), and `connectAction` called `process.exit` inside its `try`, so a
  stubbed exit was reported as an error and exit 1 (it was so before this spec too; the exit now
  follows the try). The panel's reminder shows its command as code, like the panel's others.
  Screenshots at 1280 and 390 come from that Playwright case (`peers-panel-coordinator-*.png`);
  regenerate them for the PR in phase 8.
- Phase 4 review, iteration 1: codex REQUEST_CHANGES, claude APPROVE.
  - Codex (fixed): a yes relied on the cached listing when it named a coordinator, so a role
    moved or cleared since could still be allowed. The route now fetches the listing again
    (within budget) before every yes, and refuses when the latest names none or this Tower; the
    CLI asks `GET /api/peer/coordinator?refresh=1` before the question, so the question names the
    Tower holding the role now. Tests: cached mbp → latest none / self / devvm.
  - Claude (non-blocking, done): the refresh is now explicit (`?refresh=1`, `getPeerCoordinator({
    refresh })`) instead of a discarded `getPeerTowers()`; the coordinator's name travels in the
    connect actions, so no cast.
  - FOR THE PR BODY (phase 8), claude's note: name as deviations from section 5's table that
    `--deny-coordinator` is honoured when the bundle is whole, and that a no recorded under the
    current registration suppresses the question at connect (`denied-before`).
  - Not changed (intended): `bundleWhole` can be true beside "may not message it" on a Tower with
    no architects; the spec asks for what it may do now.
- Phase 4's fetch after `auth_ok` changed what older e2e saw: a Tower's first listing is now the
  one fetched when its tunnel came up, and the 10-second budget serves it. Three e2e files assumed
  the first GET was the first fetch: peer-coordinator (named the coordinator after the start;
  `startTwoTowers({ coordinator })` now names it before), peer-receive (first GET may be fresh or
  `recent`), and the walkthrough (mbp's list showed devvm offline at step 1; setup waits until it
  shows devvm online). All eleven two-Tower e2e files pass.
- Flaky (pre-existing, Spec 1967 phase 9 / #2034): peer-send.e2e "the receiving Tower restarts
  with mail waiting for it" once held the message `busy: no-region-end` on the gate; it passed on
  the next run. Untouched by this spec (the gate). Name it in the review's Flaky Tests.
- Flaky (pre-existing): session-manager.test.ts "applies crashLoopFallback after repeated fast
  failures" timed out at 30 s in porch's full unit run after the phase 4 rebuttal; passes alone.
  Shellper auto-restart, untouched here. Name it in the review's Flaky Tests.
- Phase 4 review, iteration 2: codex APPROVE, claude APPROVE. Claude's non-blocking notes:
  - CARRY TO PHASE 5 (fix in place): `grant --coordinator` refreshes only 'when-unnamed' while a
    yes now refreshes always; section 7 says both are refused against the latest listing. Make
    grant --coordinator use 'always' too.
  - CARRY TO PHASE 5: `not-said` comes from `self.roles` alone in consent.ts/listingAtConnectOf,
    from self plus entries in peer-list.observeCoordinator: share one predicate.
  - FOR THE PR BODY (deviations, spec-literal): the `unreadable` connect row exits 0 even when an
    explicit --allow/--deny-coordinator could not be carried out (unlike `tower-unavailable`);
    `--deny-coordinator` with no coordinator named records nothing and prints nothing.

## Between phases 4 and 5 (2026-12-09)

- Merged main at e56a4081d (#2148's "messages" wording for Spec 2104's text, #2154's porch
  wording). Two conflicts, both mechanical: cli.ts (my --read/--read-decisions options beside
  main's "messages" help) and peer.ts (my grant output with main's `modeSentence(mode, true)`).
  Test expectations now say "Messages are delivered directly." The store's invariant error says
  "a message grant". No dependency changes.

## Phase 5: reads_receiver (2026-12-09)

- Context refresh at the consent → reads_receiver boundary (architect-directed). Carry-forwards
  done first, in e1d862e7b: `grant --coordinator` reads the latest listing always, as a yes does;
  one predicate (`speaksOfRoles` in contract.ts) for "the listing says nothing of roles", used by
  consent, connect, peer-list and the grant route's reading.
- The reads at the receiving Tower: `codev-types/peer-reads.ts` holds the shapes and one rule table
  (`PEER_READ_RULES`) that both halves read; `peer/reads.ts` projects, cleans, bounds and orders
  (receiving side) and checks a page (asking side, for phase 6). Capability, shared 10/min limit,
  workspace, 4 s build deadline (`busy` + retryAfterSec 10), one page, `too-large` past the cap.
  The same projection answers the local `GET /api/peer/read`.
- Choices made here, for the reviews to see:
  - `workspace` resolves as a message's address does (running first, then on record), and narrows
    by workspace key. Resolved after the limit is taken, so a bad name counts against it.
  - `busy` is a refusal only for a query: S reads a message refused `busy` as tower-error, so a
    message can never be wrongly refused as final; a held `busy` stays the message's reason.
  - A read whose build fails in time is not answered (as any receiver failure: the cloud says
    no-answer), and its record keeps the read's name and admitting subject. A failure after the
    deadline is logged by class only.
  - A narrowed machine read keeps the machine-wide fields whole and lists only that workspace in
    `workspaces`, `memory.byWorkspace` and each volume's `workspaces`.
  - `afx peer log` names a read ("query agents from mbp"); discovery reads as before ("query from
    mbp"); a refused busy read says "too busy to answer a read", a held busy message "held (busy)".
- Surprise: the machine reads leave out workspaces in a temp directory (test artifacts), so a
  two-Tower e2e listed none. The reads e2e gives devvm its own TMPDIR rather than changing that
  rule. And devvm's 10 queries a minute from one peer: the e2e restarts devvm between its halves.
- Measurement (scratch Tower, one workspace, the stand-in's forward to the answer): machine 121 ms
  (1 475 B), agents 3 ms (595 B), decisions 2 ms (381 B).
- Noticed, not touched: issue-2126-retired-names-adoption.test.ts has two type errors from before
  this phase (tests are not typechecked by the build).
- Phase 5 review, iteration 1: codex REQUEST_CHANGES, claude APPROVE. Both codex points fixed:
  every query's answer size is recorded, refusals included (section 8; only the counted
  rate-limited row and an unanswered read have none); a time that does not exist (30 February,
  24:00) is refused by the asker and never moved by the receiver (`Date.parse` normalised it).
  From claude's notes: a machine-wide value outside its bound now fails as `ReadOutOfBound` naming
  the field's path (never the value), logged at the receiver; one source for the read
  capabilities (codev-types `PEER_READ_CAPABILITIES`); the aggregate-key comment corrected; a page
  serialised once. FOR THE PR BODY's test map: the plan's `peer-records.test.ts` counted-row key
  coverage is in peer-storage-migration.test.ts and peer-discovery.test.ts.
- Phase 5 review, iteration 2: codex APPROVE, claude COMMENT. Claude found a real one, fixed in
  place: a builder porch does not drive (a `task-*`/`worktree-*` worktree, or one spawned before
  its status.yaml) has `protocol`, `phase` and `protocolPhase` as '' locally; the 1-byte minimum
  of a name dropped the whole builder from the `agents` read, uncounted and unlogged. Those three
  are now `string | null` on the wire (null for the local ''), as `issueId`, `spawnedByArchitect`
  and `blockedGate` already were in the same bound row. FOR THE PR BODY (a shape choice the spec
  leaves open): the three are nullable. A side effect of the general rule: an over-long phase is
  now null rather than leaving its builder out. The e2e has a real soft builder on devvm.
  Claude's other notes, no change: a machine-wide ReadOutOfBound leaves the read unanswered (the
  asker hears no-answer; no refusal reason fits, and the log names the field); the coordinator
  detail masking the capability detail is section 9's wording.
- Full unit run after that fix, at load average 24: 19 failures in four consult-launcher files
  (claude-cli.test.ts, agy-auth-cache, agy-lane-model, bugfix-2049-agy-failure-reasons), all
  "Worker forks emitted error" or stub binaries that could not start (exit 127); six files did not
  run. All four pass alone (174 tests). Load, not this change: the review's Flaky Tests names them.

## Phase 6: reads_asker (the asking Tower, `afx machine --tower`)

- `classifyRelayAnswer` takes `expect` for a query ('addresses', or a read's name): a read's
  answered body is checked as an envelope only (`read` as asked, `next` null or a cursor,
  `unlisted` a non-negative integer, the object a plain object); anything else is `tower-error`.
  A query with no `expect` throws: no default. A status-200 answer's size rides on the
  classification, so `Sender` records `answer_size` (discovery too, now with `query_what`
  'addresses').
- `Sender.read()` shares `show()`'s checks (`ask()`), then `validateReadPage`: a page that does
  not fit is refused whole as `invalid-answer` (this Tower's refusal), naming the field and never
  its value, with a WARN log; the outbound record keeps what happened on the wire (answered, its
  size). Refusal words per spec section 7; a missing capability names `afx peer grant <self>
  --read|--read-decisions`, or `afx peer coordinator allow` when this Tower's latest listing names
  it coordinator.
- `GET /api/peer/read` with `tower`: the read plus `remote {tower, readAt, pages, complete}`; a
  refusal is 403 `REMOTE_REFUSED` with the reason, message and the other Tower's printable detail.
  The local unknown workspace changed from `404 NOT_FOUND` to `404 NO_SUCH_AGENT`, so the SDK can
  tell it from a Tower too old to have the route (any other 404 is that).
- `afx machine [--tower] [--workspace] [--json]`, `afx machine agents`, `afx machine decisions`.
  Commander 12 hands options the parent declares to the parent even after a subcommand's name, so
  the subcommands read `optsWithGlobals()`; `allowExcessArguments(false)` makes `afx machine
  bogus` an error rather than a bare `afx machine`. Scratch-tested before wiring.
- `renderMachineStatus` moved to `commands/machine-render.ts` (re-exported from `machine.ts`) so a
  test can spy on it under ESM; it takes a view whose unread fields are optional, and prints
  nothing for a field a read leaves out. The local report prints as before (spec-2041 tests pass
  unchanged).
- Decisions FOR THE PR BODY:
  - JSON prints the read's object (plus `remote`); `unlisted` shows only in the human output.
  - A page with `next` is incomplete in this phase (`more-pages`, exit 1); phase 7 follows them.
  - A workspace name that is not an address component is refused before any call, even with
    this Tower's own name.
  - `--tower <own name>` reads locally, without `remote`.
- Stand-in relay: a `rewrite-answer` fault (forged answers, and an older receiver that refuses a
  `what` it does not know) for the e2e.
- Porch's tests check for phase 6 failed on a machine change, not this phase's code: Homebrew
  upgraded node at 13:30 on 2026-12-09, 26.3.1 to 26.15.0. Under 26.15.0, alone and every time:
  canvas-relay.test.ts "matches the same file spelled differently" (a `nested/../doc.md` spelling
  resolves to /var/…, `doc.md` to /private/var/…), and stand-in-relay.test.ts's 7 uncaught
  ERR_INTERNAL_ASSERTION in node:internal/js_stream_socket doWrite (also with the previous commit's
  stand-in). Under 26.3.1 both pass with this branch (88 tests). The reads e2e passed under 26.15.0,
  so real tunnels work. Asked the architect: node back to 26.3.1, the check run under 26.3.1, or
  fixing both tests here.
- Architect's ruling (in words, 2026-12-09): run porch's check alone with Node 26.3.1 first on
  PATH, and say in the PR which Node the local runs used and why; fix neither test here. The
  canvas one is not the Node upgrade: canonicalFilePath mishandles a path through a directory
  that does not exist, passing only when an earlier run left TMP/nested behind (bugfix-2160 fixes
  it). The stand-in assertion is #2161 (bugfix-2161): a Node security fix changed close handling,
  in the test's own fake Tower; the real TunnelClient is not exposed (preliminary).
  FOR THE PR BODY: local runs from phase 6 on used node 26.3.1 for porch's checks, for this reason.
- Phase 6 review, iteration 1: codex REQUEST_CHANGES, claude APPROVE. Codex: `busy` was accepted
  for a discovery query too; it is now a read's refusal only (a discovery or message refused
  `busy` is `tower-error`), with a contract test. From claude's notes, fixed in place: the read
  fixtures had `phase`/`protocolPhase` reversed against real porch state. Kept: `unlisted` stays out
  of `--json` (spec-literal; FOR THE PR BODY), and the SDK's ten-page timeout (plan-literal).
  FOR PHASE 7: (a) `PeerMachineWorkspace` and `PEER_READ_RULES.machine` need the `continued` mark
  before a machine workspace is split across pages; without it, the asker drops the mark as
  unknown and the join replaces the workspace where it should append. (b) Remove `readRefusal`'s
  `too-large` wording, or keep it on purpose, when the receiver's refusal goes.
- Phase 6 review, iteration 2: codex APPROVE, claude APPROVE, no issues. Claude's notes, no change:
  a read refused with a message-only reason (`dismissed`, `mismatch`, `expired`) fits the contract
  and prints the general "Refused by X: <reason>." words, as discovery does today; `remote.pages`
  is 1 until phase 7 counts pages.

## Phase 7: reads_pages (pages, signed cursors, the asker's join)

- Receiving side (`peer/reads.ts`): `pageRead` fills a page with whole entries by exact JSON byte
  accounting (each entry stringified once; a list of n entries adds n−1 commas), against the cap
  less the envelope, the machine-wide fields and room for a 512-character cursor; the final page is
  measured again and a page over the cap throws (`ReadUnpageable`), as does an entry that cannot
  fit an empty page. A workspace that does not fit whole is split when its shell and at least one
  inner entry fit; otherwise the page ends after the last whole workspace.
- The `machine` read's per-workspace entries outside `workspaces` (memory by workspace, each
  volume's paths) go on the page of the workspace whose path range holds them: (the path before,
  its own path], the last one's to the end. So a memory entry for a workspace that is not listed
  still arrives, once. A continued workspace carries only what lies past its own path.
- Cursor: version, read, 8-byte filter hash (none and a name kept apart), issue time (uint32 s),
  16-byte SHA-256 of the last workspace's path + its first 96 bytes, then the last inner entry
  (architect/builder: 16-byte hash of its order key + first 48 bytes; item: position + 16-byte hash
  of the file version), HMAC-SHA-256 tag cut to 16 bytes, base64url. The longest (1 024-byte path,
  256-byte id) is 279 characters. Refused `malformed` with a `detail`: not made here (tag, parse,
  non-canonical base64url, an inner kind that does not fit the read), another read or filter, or
  more than 10 minutes from now either way.
- The key: `readCursorKey` in `store.ts`, read first, else one statement that keeps a key already
  there (`COALESCE`), then read back; a row it makes leaves the switch off.
- The file version on the cursor is the SHA-256 of the local read's `version` string (which is
  itself the file's SHA-256), so the cursor does not depend on its spelling.
- Asking side: `Sender.read` follows `next` (one `ask` per page, so each is checked and recorded),
  at most `READ_MAX_PAGES` = 10 (the receiver's per-peer limit, and what the SDK's read timeout
  allows); joins with `joinReadPages`. After a first page, a refusal returns what arrived with
  `incomplete {reason, message}`; a receiver's `malformed` there is worded as its refusal of the
  cursor (with its detail), not "older than reads".
- `joinReadPages`: machine-wide values, `generatedAt` and `unlisted` from the first page;
  per-workspace lists joined by path; inner entries keyed (machine agents by kind + order key);
  decision items appended (a continued page holds the items after the last sent, of one version);
  marks dropped; the lists put back in section 6's order.
- Route and CLI: `remote.pages` counts the pages joined, `readAt` is the first page's arrival;
  `pageTimes` (each page's arrival, ISO) is a top-level field of the route's answer, not in
  `--json`. `afx machine` adds "(pages at …)" to the line naming the Tower when the pages are more
  than a minute apart; an incomplete read says "only N page(s) arrived" before why.
- FOR THE PR BODY (choices the spec leaves open):
  - each page's time is its arrival at the asker, not the page's `generatedAt` (the `machine`
    read has none); the joined `generatedAt` is the first page's;
  - a read stops at 10 pages (`too-many-pages`, incomplete), the receiver's limit per minute;
  - the cursor's age is checked both ways (a clock moved back over 10 minutes refuses it too);
  - the 10-page stop makes a longer read unreachable, not slow: `--workspace` narrows `machine` and
    `agents`, but one workspace's decisions past 10 pages (some 600 long open items) has no
    narrower filter;
  - each page builds the whole read again (the machine read's later pages cost what its first
    does, about 200 to 330 ms on the e2e's 401 workspaces), so a 10-page read is 10 builds;
  - the `machine` read (local `--workspace`/`--tower` shape, and remote) leaves out memory counted
    for a workspace it does not list, such as one in a temp directory: section 6's paging rule over
    the table's "as is". Its bytes stay in `fleetRss`.
- From the phase 6 notes: `continued` added to `PeerMachineWorkspace` and its rule; the
  `too-large` read wording removed with the receiver's refusal (a read is never refused too-large
  now); `remote.pages` counts pages; an incomplete read still exits 1.
- Fixed in place: type errors in phase 6's tests (machine-commands' projections untyped as their
  read; peer-discovery's route fake without `read`). Tests are not typechecked by the build; the
  touched test files were checked with a scratch tsconfig.
- Measurement (e2e, scratch Tower with 401 workspaces on record and a 120-item decisions file;
  each page from the stand-in's forward to devvm's answer): machine 4 pages (64 780, 65 134,
  65 134, 13 026 B; 333, 206, 165, 192 ms), agents 2 (65 185, 64 536 B; 42, 7 ms), decisions of one
  workspace 2 (64 591, 56 450 B; 77, 45 ms). A full page sits within 400 B of the cap; each page
  rebuilds the whole read, so the machine read's later pages cost what the first does. The
  `[measure]` lines print only with vitest's `--disableConsoleIntercept`.
- Not reachable through a real projection, so tested at the unit level only: `pageRead` throwing
  for an entry that cannot fit (the receiver's catch logs and answers nothing).
- Phase 7 review, iteration 1: codex REQUEST_CHANGES, claude APPROVE.
  - Codex (fixed): the per-workspace entries of a workspace the read does not list (memory is
    counted by shellper, so a temp-directory workspace or one a bound left out can have some) were
    sent by path range, against section 6's "hold only that page's workspaces"; many of them would
    all fall on one page and could make the read unpageable. `projectMachine` now keeps only the
    entries of listed workspaces (so the local read, in the remote shape, leaves them out too), and
    `pageRead` sends each workspace's entries with its first part; an entry naming no listed
    workspace throws. New test: 3 000 such entries (about 400 KB) are left out, every page is under
    the cap, the joined read equals the projection.
  - Claude, non-blocking: the first paging e2e made 8 queries against devvm's 10 a minute with no
    restart; it now restarts devvm before each read. The 10-page stop and the per-page rebuild are
    in the PR-body list above.
- Merged origin/main (b76ac7cba): one conflict, main's #2156 lines in `renderMachineStatus` (a
  stopped workspace shows its line only), ported to `machine-render.ts`, where phase 6 moved the
  renderer. After #2156 a stopped workspace is on no volume, so the e2e's machine read is 3 pages
  (65 144, 65 171, 11 161 B); agents and decisions unchanged. All 14 reads e2e tests pass.
- Phase 7 review, iteration 2: codex APPROVE, claude APPROVE. Added before it: a test for a read
  stopped by this Tower taking the other's name between pages (`registration-changed`), the one new
  error path without its own test. Claude's notes, no change: an empty last page is possible when
  the workspaces after the cursor's were removed (harmless; the join takes it); `cost <= room` in
  `pageRead` is not dead, it ends a page at a workspace with no inner entries whose shell does not
  fit; the `_restarted` binding stays.

## Phase 8: docs and walkthrough

- Docs committed (04ff817e5): the afx skill (four identical copies), both architect and builder
  roles (the coordinator question is a person's, beside the `afx peer on`/`grant` rule), the
  command reference in both trees, CLAUDE.md/AGENTS.md and the four template copies, the three
  cheatsheets, README and docs/tips (one paragraph each), arch.md (section 10), and UNRELEASED.md
  as its own section. Not changed, judged so: the Machine Manager role (teaches neither grants
  nor connect). Skill and root-doc hash lists regenerated
  (additive).
- `peer-coordinator-walkthrough.e2e.test.ts`: the five paths in 7 tests, all passing alone (about
  45 s). A fresh machine is made by deactivating devvm's workspace, stopping it, giving its old
  registration's stand-in row another name, and removing `cloud-config.json` and the database.
  The CLI-newer-than-Tower path uses a local server that answers as a Tower from before this spec
  (healthy, and a text/plain 404 for anything else).
- Migration number (architect, 2026-12-10): spir-2136 also numbers its owner_settings step v27 and
  will likely merge first. Main is at 26 today. At each merge of main, check
  `GLOBAL_CURRENT_VERSION` there and take the next free number; if 2136's v27 is in, mine becomes
  v28, tested against a database already at 27 as well as one at 26. A step at a number a Tower
  already holds is skipped silently. A renumber touches: `migrations.ts` (the step, its comment,
  `GLOBAL_CURRENT_VERSION`), arch.md section 10 ("Migration v27"), the "is not the newest step"
  tests (issue-2126-migration-v25, spec-2041-migration-v22, spec-2093-migration-v23,
  spec-2104-migration), `peer-storage-migration.test.ts`, and the comment in
  `send-architect-identity.test.ts`; then `git grep -w v27` for anything left.
- PR evidence, recorded on three scratch Towers (ports 14182-14184, their own HOME, agent-farm and
  socket dirs) and the stand-in relay with mbp designated and a device sign-in that approves at
  once: `codev/reviews/2125-messaging-between-towers-accep/connect-question.txt`, the real `afx`
  binary under `script(1)` in a pty, answered y on buildbox and n on labbox; and `peers-desktop.png`
  / `peers-phone.png` (1280 and 390 px, Playwright's Chromium, the panel route unmocked) of devbox,
  connected off a terminal with neither option, so it shows the coordinator row, "may not message
  or read this Tower" and the reminder. Checked by eye and by grep: no machine path, account or
  e-mail. mbp is a stand-in record with no Tower behind it, so the panel shows it offline.
- `docs/faq.md` teaches `afx tower connect`, so it got the same sentence as README and tips (my
  first pass had judged it to have no peer content).
- Phase 8 review, iteration 1: codex REQUEST_CHANGES, claude APPROVE.
  - Codex (fixed): the skill and command reference said "the owner sets" the coordinator; C-2 says
    the service decides, and it changes only in the owner's signed-in session. Reworded in all six
    copies.
  - Codex (rebutted): "connect does not ask again after a recorded no" is not in section 5's table.
    The spec's test list (line 747) says `--reauth` does not ask again, which only adds anything if
    it covers a no; the reminder treats a no as an answer under the registration (section 4);
    `peer-connect.e2e` tests it. FOR THE PR BODY: section 5's table has no row for a recorded no;
    connect follows line 747 (beside `--deny-coordinator` honoured when the bundle is whole).
  - Claude (minor, taken): the walkthrough's docblock says path 5 is four of section 9's six rows
    (the other two are how Towers released before this spec behave); the command reference's
    capability refusal carries `On devvm:`; a v27 renumber must also change arch.md.

## Review phase (2026-12-10)

- Phase 8's last three notes taken (skill `On devvm:` ×4 + hashes; walkthrough order docblock;
  renumber checklist above). Fixed in place: two type errors from main in
  issue-2126-retired-names-adoption.test.ts.
- Review written; cold lessons added (tests not typechecked, `Date.parse` normalising, startup
  traffic vs e2e, per-phase reviews' yield, Commander 12 options, fixed sleeps).
- Architect (in words): a flaky NEW test is a finding. peer-walkthrough.e2e is Spec 1967's, but
  the cause was a test timing assumption shared with this project's walkthrough, peer-send and
  peer-receive: a fixed 600 ms sleep from the composer write, while the gate's 250 ms output
  settle runs from the echo. Repro without load (echo slowed to 450 ms a chunk): old 2/3 held
  busy/composer-redraw, new 3/3 delivered. Fixed with drawScreen/drawCleanClaude in
  helpers/two-towers.ts (bfce38429); the four files pass alone at load 25-67.
- The --reauth/recorded-no reading stays on the owner's list in the PR body, citing spec line 747.
