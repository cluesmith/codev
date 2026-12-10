# Review: Messaging between Towers: the account's coordinator, accepted at connect, and reads of another Tower

## Summary

A Tower can now accept the account's coordinator in a single answer at `afx tower connect`, or
with `afx peer coordinator allow` on a machine that is already connected. An agent can also read
another of the person's Towers with `afx machine --tower` (the `machine`, `agents` and `decisions`
reads). These reads travel over the same vouched route as messages, are paged under the 64 KiB
answer cap and are checked strictly by the asker. The work shipped in eight plan phases. Grants
now have subjects (a Tower or the coordinator role) and capabilities (`mail`, `read`,
`read-decisions`), and a role grant is bound to the registration it was made under. Grants made
before the upgrade keep their meaning.

## Spec Compliance

Each criterion from the spec's Success Criteria, with the phase that delivered it and the test
that shows it.

- [x] **Fresh machine, yes** (phase 4; reads 5–7): walkthrough path 1
  (`peer-coordinator-walkthrough.e2e.test.ts`). A message is delivered through the real render
  gate, and all three reads are answered. The real `afx` binary answering y is in
  `connect-question.txt`.
- [x] **Fresh machine, no** (phase 4): the walkthrough's path 2 answers n. `peer-connect.e2e` tests
  Enter, and the consent unit tests cover end of input.
- [x] **Non-interactive** (phase 4): `peer-connect.e2e` covers connecting off a terminal with no
  option (connected, nothing recorded, exit 1) and `--allow-coordinator` with the human flag.
  `tower-cloud-cli.test.ts` refuses `--allow-coordinator` alone, and both flags together, before
  sign-in. `coordinator-consent.test.ts` covers the decision table.
- [x] **Already connected, upgraded** (phase 4): the walkthrough's path 3 starts from a real Codev
  4.0.0 database. `peer-connect.e2e` shows the reminder on all five surfaces. The Playwright Peers
  suite covers the panel.
- [x] **The role, per request** (phase 3): `peer-coordinator.e2e` admits the role and refuses `[]`,
  a missing field and `sameOwner: false` with nothing stored. It also covers the move to a third
  Tower, with a line in `afx peer log`.
- [x] **Bound to the registration** (phases 2–4): `peer-connect.e2e` asks again after
  re-registration, refuses an answer that names the old registration, and does not ask again
  after `--reauth`.
- [x] **Tower not running at connect** (phase 4): `peer-connect.e2e`. Nothing is asked or recorded,
  and the reminder appears once Tower runs.
- [x] **Only a person silences the reminder** (phase 4): `peer-commands.test.ts`. Off a terminal,
  `deny` without the flag removes access and leaves the reminder.
- [x] **Capabilities** (phases 2, 5, 6): `peer-grants.test.ts` (a read grant admits no mail, and a
  mail grant admits no read). `peer-reads.e2e` covers the refusal naming the grant to give and the
  record on both sides.
- [x] **Never read** (phase 5): `peer-reads.e2e` plants sentinels in every source the spec lists and
  checks that each answer's keys are exactly section 6's. `peer-reads.test.ts` does the same at
  the projection.
- [x] **Strict asker** (phase 6): `peer-reads.e2e` forges answers through the stand-in. Each forged
  answer is refused whole, the field is named without its value, and unknown fields are dropped.
  `peer-sender.test.ts` covers the same at unit level.
- [x] **Same shape** (phase 6): `machine-commands.test.ts`; `peer-reads.e2e` checks that
  `afx machine --tower` uses the local renderer.
- [x] **Deadline** (phase 5): `peer-reads.e2e` covers a read refused `busy`, with `retryAfterSec`,
  inside the deadline.
- [x] **Pages** (phase 7): four `peer-reads.e2e` cases on a Tower with 401 workspaces and a decisions
  file of 120 items:
  - every page is under the cap;
  - the joined read equals the local read;
  - an edited decisions file restarts its workspace;
  - a page refused midway leaves the read incomplete, with exit 1.
- [x] **Limits and record** (phases 3, 5, 6): `peer-discovery.test.ts` covers the 11th query in a
  minute, read or discovery. `peer-reads.e2e` records each read's name, outcome, size and
  admitting subject.
- [x] **Revoke and off** (phases 2, 3; walkthrough path 4): `peer-coordinator.e2e` covers the hold for
  release, and the walkthrough covers `--read`, `--read-decisions`, the full revoke and `off`.
- [x] **Mixed versions** (phases 3–8): the walkthrough's path 5 covers four of section 9's six rows
  at runtime. The other two rows describe how Towers released before this spec behave, which no
  code here runs. `peer-reads.e2e` covers a receiver that is older than reads.
- [x] **Nothing else changes**, with one caveat. The upgrade test runs on a real 4.0.0 database, and
  Tower grants behave as before. Every existing peer test passes. A few existing expectations
  were updated, because the output or timing really changed:
  - `afx peer show` now ends with a reads line.
  - Tower now fetches its listing after `auth_ok`, so three e2e files no longer assume the first
    GET is the first fetch.
  - The "messages" wording that main merged while this work was in progress.
- [x] **Mailbox rules** (phase 3; walkthrough): coordinator messages go through the mailbox, the gate
  and both locks. The walkthrough delivers them into a live prompt through the render gate. This
  was carried from phase 3, whose e2e only reached `held/no-profile`.
- [x] **Isolation and docs** (phases 5, 8): the shapes, allowlists and bounds are in
  `codev-types/peer-reads.ts`. Phase 8 taught the new commands in the skills (all four copies),
  both roles, the command reference in both trees, CLAUDE.md/AGENTS.md and their templates, the
  cheatsheets, the README, tips, the FAQ, arch.md and UNRELEASED.md.
- [x] **Browser** (phases 4, 8): the Playwright Peers suite (19/19) checks the coordinator row and the
  reminder, and the state after a yes. `peers-desktop.png` and `peers-phone.png` show devbox's
  unmocked panel.

## Deviations from Plan

The plan held in its phases and order. These are the changes and readings made along the way.
The architect's PR-body list repeats them.

- **Migration number.** The plan wrote v25. The machine rename (#2126) took v25 and workspace
  export/import (#2133) took v26, so this migration is **v27**. Main is still at 26 as of this
  review. spir-2136 also numbers a step v27. Whichever lands second is renumbered, and the
  checklist for that is in the thread.
- **Names (phase 1 on).** The plan was written before #2126 merged. After the owner's plan approval,
  everything another Tower receives uses the new names (`what: "machine"`, `machineManager`), and
  so do the local commands (`afx machine`, `/api/machine*`).
- **Consent (phase 4), spec readings:**
  - `--deny-coordinator` is carried out even when the whole bundle exists.
  - A no recorded under the current registration means connect does not ask again
    (`denied-before`). Section 5's table has no row for this; spec line 747 (`--reauth` asks
    nothing) and section 4 (a no is an answer under the registration) support it.
  - The `unreadable` connect row exits 0 even when an explicit option could not be carried out.
  - `--deny-coordinator` with no coordinator named records nothing and prints nothing.
- **Adjacent fixes (phase 4):**
  - Connect turned every `http://` URL into `https://` unless the host *started with*
    "localhost". It now keeps http only on loopback, by the rule the peer calls use.
  - `connectAction` called `process.exit` inside its `try`, so a stubbed exit was reported as
    exit 1. This predates the spec.
  - The stand-in gave a second new Tower a name that was already taken.
- **Reads at the receiver (phase 5):**
  - `busy` is a refusal reason for a read only.
  - A builder that porch does not drive has `protocol`, `phase` and `protocolPhase` as `null` on
    the wire. Before this, a 1-byte minimum dropped the whole builder from the `agents` read. The
    spec does not decide whether these fields are nullable.
  - `workspace` is resolved the way a message's address is.
- **Reads at the asker (phase 6):**
  - The local route's unknown workspace is now `404 NO_SUCH_AGENT` instead of `NOT_FOUND`, so the
    SDK can tell it apart from a Tower too old to have the route.
  - `renderMachineStatus` moved to `machine-render.ts`.
  - `unlisted` appears in human output only, never in `--json`, as the spec says.
  - `--tower <own name>` reads locally.
- **Pages (phase 7), choices the spec leaves open:**
  - Each page's time is when it arrived at the asker.
  - A read stops at 10 pages (`too-many-pages`), the receiver's per-peer limit for a minute.
  - A cursor's age is checked in both directions.
  - Each page rebuilds the whole read: 200–330 ms per page for `machine` across 401 workspaces.
  - The `machine` read leaves out memory counted for workspaces it does not list. Section 6's
    paging rule takes precedence over the table's "as is"; the bytes are still in `fleetRss`.
  - Past 10 pages, one workspace's decisions cannot be reached, because no narrower filter
    exists. That would take about 600 long open items.
- **Docs (phase 8):** `docs/faq.md` was added. The Machine Manager role is unchanged, because it
  teaches neither grants nor connect.

## Consultation Feedback

Two lanes ran in every round: Codex and Claude. The workspace's `.codev/config.json`, a gitignored
setting shared from the main checkout, narrows porch's lanes to these two, so Gemini gave no
verdict on this project. This
project was **not** in the owner's review-at-PR-only trial. Porch ran a review per plan phase. Every
`REQUEST_CHANGES` point below was resolved before the next round. No round had a `CONSULT_ERROR`.

### Specify (round 1)

#### Codex: REQUEST_CHANGES
- **Concern**: contract rows C-1..C-10 open → **Addressed**: the service agreed the contract (C-2 and C-3 reworded by it).
- **Concern**: partial coordinator grants mishandled → **Addressed**: the yes bundle is defined; messages name what is granted now; the reminder is keyed on a person's answer.
- **Concern**: truncation incomplete → **Addressed**: every read is paged with cursors; `--workspace` on all three reads.
- **Concern**: bounds left to the plan → **Addressed**: section 6's bounds table.
- **Concern**: out-of-order coordinator observations → **Addressed**: observations are timed and an older one is ignored; the observation is used for display only.
- **Concern**: the consent text said files "cannot be read" beside the decisions read → **Addressed**: reworded.

#### Claude: REQUEST_CHANGES
- **Concern**: the consent text understated what messages can make an architect do → **Addressed**.
- **Concern**: no answer for a read that cannot be built in time → **Addressed**: `busy` at 4 s.
- **Concern**: registration race at connect → **Addressed**: connect waits for Tower's registration, and the answer names it.
- **Concern**: `--json` parity contradiction → **Addressed**: parity for `agents`/`decisions` only.
- **Concern**: Tower not running → **Addressed**: checked before the question.
- **Concern**: `agents` allowlist not exhaustive → **Addressed**.
- **Concern**: a `deny` run by an agent silences the reminder → **Addressed**: only a person's `deny` is recorded as an answer.
- **Concern**: missing risk that the coordinator's key becomes high-value → **Addressed**: a risk row.
- **Concern**: no fallback if #2126 is not merged → **Addressed**.
- **Concern**: an asker cannot tell what it may read → **Addressed**: `reads` in discovery answers.
- **Concern**: `grant --coordinator` refusals unspecified → **Addressed**.
- **Concern**: HOW leaking into the spec → **Addressed**.

### Plan (round 1)

#### Codex: REQUEST_CHANGES
- **Concern**: forged cursors cannot be refused → **Addressed**: HMAC-signed cursors keyed in global.db, valid for 10 minutes.
- **Concern**: the prefix fallback could skip a workspace → **Addressed**: resume never skips, and the join replaces a resent workspace.
- **Concern**: `deny` lacks terminal confirmation → **Addressed**.
- **Concern**: counted rows lose the read fields → **Addressed**: the aggregate key gained `query_what` and `admitted_by`.
- **Concern**: "one listing call" contradiction → **Addressed**: two calls, stated.
- **Concern**: path-sensitive e2e command → **Addressed**.

#### Claude: COMMENT
- **Concern**: `rebuildTable` cannot set new columns → **Addressed**: DDL defaults.
- **Concern**: loopback http rewritten → **Addressed**: adjacent fix.
- **Concern**: import cycle from `settlesWithin` → **Addressed**: `peer/deadline.ts`.
- **Concern**: read-envelope typing → **Addressed**.
- **Concern**: `every-architect` wording → **Addressed**.
- **Concern**: phase 5 too large → **Addressed**: split into three phases, for eight in all.
- **Concern**: `busy`'s two meanings → **Addressed**.
- **Concern**: hand-maintained arrays → **Addressed**: a convention plus tests.
- **Concern**: suggested cut, the long-path cursor → **Rebutted**: the spec lists workspaces whose paths are up to 1 024 bytes, so the cut would drop listed ones.
- **Concern**: suggested cut, folding `peer_coordinator_changes` into `peer_records` → **Rebutted**: a separate table keeps the log interleave clear of the counted rows' key.

### Phase 1, contract_roles

- **Codex: COMMENT**. Notes only: a doc comment, the plan's constant name, a comment on `knownRoles`. → **Addressed**. The vectors file did not change.
- **Claude: APPROVE**. No concerns.

### Phase 2, grant_model

- **Codex: APPROVE**. No concerns.
- **Claude: APPROVE**. Concern: test-only type drift (`grant()` helpers, the panel fixture, harnesses without `registration()`) that CI cannot see, because tsc excludes `__tests__` → **Addressed**: checked with a scratch tsconfig, 0 errors. Nits: the self-refetch comment, the role-withdrawal comment, and `grant mbp --coordinator` refused as two subjects → **Addressed**.

### Phase 3, coordinator_receiver (rounds 1–2)

- **Codex R1: REQUEST_CHANGES**. Held coordinator messages kept their roles but not the registration they were vouched under. A role grant rebound under a new registration, possibly another account's, would have covered them again. → **Addressed**: `remote_sender.registration` is stored with the roles, and a regression test runs through the real grant route.
- **Claude R1: APPROVE**. Notes:
  - listing observation gated on `self.roles` → **Addressed**;
  - no real delivery in the e2e → **Addressed** in phase 8's walkthrough;
  - discovery's `admittedBy` → **Addressed**;
  - `forgetListingUnlessFor` → **Addressed**.
- **R2: Codex APPROVE, Claude APPROVE**. Claude's note on `countReleasedWaitingFromCoordinator` ignoring the registration → **Addressed** at the start of phase 4 (1baae8f01).

### Phase 4, consent (rounds 1–2)

- **Codex R1: REQUEST_CHANGES**. A yes relied on the cached listing, so a role moved since then could still be allowed. → **Addressed**: every yes fetches the latest listing, and the CLI refreshes it before asking.
- **Claude R1: APPROVE**. An explicit `?refresh=1` and no cast → **Addressed**. The deviations from the spec → listed above.
- **R2: Codex APPROVE, Claude APPROVE**. Two notes, both **Addressed** at the start of phase 5 (e1d862e7b): `grant --coordinator` should refresh always, and one roles predicate should be used. The spec-literal deviations are listed above.

### Phase 5, reads_receiver (rounds 1–2)

- **Codex R1: REQUEST_CHANGES**. Two points, both **Addressed**:
  - the answer size was not recorded for refusals;
  - `Date.parse` normalised impossible times (30 February, 24:00), which are now refused.
- **Claude R1: APPROVE**. Notes, all **Addressed**:
  - machine-wide out-of-bound values become `ReadOutOfBound`, naming the path;
  - one source for the read capabilities;
  - the aggregate-key comment;
  - each page serialised once.
- **Codex R2: APPROVE**. **Claude R2: COMMENT**. A builder that porch does not drive was dropped from the `agents` read → **Addressed**: the three fields are nullable. Two notes kept as designed → **Rebutted**: a machine-wide out-of-bound value leaves the read unanswered, and the coordinator detail masks the capability detail (section 9's wording).

### Phase 6, reads_asker (rounds 1–2)

- **Codex R1: REQUEST_CHANGES**. `busy` was accepted for a discovery query → **Addressed**: it is now a refusal for reads only, with a contract test.
- **Claude R1: APPROVE**:
  - read fixtures had `phase` and `protocolPhase` reversed → **Addressed**;
  - `unlisted` left out of `--json` → **Rebutted**: the spec says so;
  - the SDK's ten-page timeout → **Rebutted**: the plan says so;
  - two items for phase 7 (`continued`, the `too-large` wording) → **Addressed** there.
- **R2: Codex APPROVE, Claude APPROVE**. No issues.

### Phase 7, reads_pages (rounds 1–2)

- **Codex R1: REQUEST_CHANGES**. Per-workspace entries of workspaces that are not listed were sent by path range, which could make a read unpageable → **Addressed**: only listed workspaces' entries are kept, and a 3 000-entry test was added.
- **Claude R1: APPROVE**. The first paging e2e made 8 queries without a restart → **Addressed**.
- **R2: Codex APPROVE, Claude APPROVE**. Three notes, kept with reasons:
  - an empty last page is harmless;
  - `cost <= room` is live;
  - the `_restarted` binding stays.

### Phase 8, docs_walkthrough (rounds 1–2)

- **Codex R1: REQUEST_CHANGES**:
  - "the owner sets the coordinator" contradicted C-2 → **Addressed**: "Codev Cloud decides", in all six copies;
  - connect not asking again after a recorded no is not in section 5's table → **Rebutted**: spec line 747 and section 4 support it, and `peer-connect.e2e` tests it. Named above as a deviation.
- **Claude R1: APPROVE**. Notes, all **Addressed**:
  - path 5's docblock;
  - `On devvm:` in the command reference;
  - a renumber must also change arch.md.
- **R2: Codex APPROVE, Claude APPROVE**. Claude's three minor notes were all **Addressed** before the PR:
  - the renumber checklist was copied into the thread;
  - `On devvm:` was added on the skill's `afx peer coordinator allow` alternative, in all four copies, with the skill hashes regenerated;
  - the walkthrough's docblock now says its paths build on each other in order.

### PR review (round 1)

#### Codex: COMMENT
- **Concern**: the Windows workflow had not completed yet → **N/A** (not a code finding). The run is linked on the PR, and the head goes to the architect only once it is green.
- No correctness, security, spec or documentation issues.

#### Claude: APPROVE, with five notes
- **Concern**: migration v27 is gated on its `_migrations` marker. If another step also records 27 (spir-2136 numbers its step v27), this step is skipped whole on any database that ran the other one, and no test built from 4.0.0 would notice. → **Addressed**:
  - a new test in `peer-storage-migration.test.ts` fails when two steps record one number, or when the numbers have a gap or do not end at `GLOBAL_CURRENT_VERSION`. A merge that brings two v27s together now fails CI.
  - the migration's comment now says its number must be its own.
- **Concern**: read cursors are not bound to the asking Tower, so one peer's cursor works for another. No escalation today, because the capability check runs first. → **Addressed**: the asking Tower's id is signed with the cursor record as associated data, inside the HMAC but not stored. The format and length are unchanged. A cursor from any other Tower is refused `malformed`. Tests cover this at the projection and through the receiver: studio, granted the same read, cannot follow mbp's cursor.
- **Concern**: connect's exit codes are asymmetric (`unreadable` exits 0, `tower-unavailable` exits 1; `--deny-coordinator` with no coordinator prints nothing) → **N/A**: already on the owner's list in the PR body, as spec-literal readings.
- **Concern**: `GET /api/peer/read?tower=` has no `isOverTunnel` guard → **Rebutted**: deliberate, matching `/api/peer/show`. The tunnel rule refuses calls that change what this Tower allows (`afx peer on`, grants, the coordinator's answer). A read of another Tower changes nothing here or there, and the other Tower still checks the grant on every page. The one cost, spending this Tower's per-minute allowance at the other Tower, is the same one `afx peer show` already allows over that route.
- **Concern**: `machineExtrasByWorkspace` keys on `workspaceKey` → **N/A**: not reachable in practice, and it throws rather than paging wrongly.
- On the `denied-before` reading, Claude found the builder's reading the stronger one. It stays on the owner's list.

## Lessons Learned

### What Went Well

- **The contract went through the architect before any code.** Rows C-1..C-10 were agreed with
  the service, and the shared vectors were pushed in phase 1 with their hash sent on. The service
  side could build against a fixed file while this side built the rest.
- **The per-phase reviews found real defects.** Codex's `REQUEST_CHANGES` caught a real one in
  six of eight phases:
  - registration binding of held messages;
  - a stale listing behind a yes;
  - answer sizes, and impossible dates;
  - `busy` accepted for discovery;
  - entries of unlisted workspaces;
  - service-side wording.

  Claude's notes caught a builder dropped from the `agents` read and test-type drift. Most of
  these would have been hard to see in a single review of an 18 000-line PR.
- **One projection answers both the local and the remote read.** Parity between `afx machine` and
  `afx machine --tower` is structural. It is not something kept in step by hand.
- **The walkthrough uses the real CLI against scratch Towers and the stand-in relay.** It found
  three things beyond what the unit tests showed:
  - the taken-name bug in the stand-in;
  - `connectAction`'s `process.exit` inside `try`;
  - the startup listing fetch changing what older e2e files saw.

### Challenges Encountered

- **Migration numbers moved under the branch twice** (v25 → v26 → v27) as other projects merged.
  A third collision with spir-2136 is pending. Each renumber touches about ten files, so the
  checklist now lives in the thread.
- **Node upgraded itself mid-project.** Homebrew moved Node 26.3.1 → 26.15.0 on 2026-12-09, after
  which two tests outside this spec failed every time: the canvas path test (bugfix-2160) and
  the stand-in relay's `ERR_INTERNAL_ASSERTION` (#2161). On the architect's ruling, porch's
  checks from phase 6 on ran with Node 26.3.1 first on PATH, and neither test was fixed here.
- **Paging under a hard cap.** To keep every page under 65 536 bytes with room for a cursor, each
  entry's exact JSON byte cost had to be counted, the final page measured again, and workspaces
  split across pages. Codex's phase 7 finding showed that entries tied to unlisted workspaces
  could break this.
- **A flaky e2e that was really a test's timing assumption.** At the architect's prompting, a
  `busy` hold seen once was traced through the gate's code to a fixed sleep counted from the
  wrong event. That fixed sleep was in this project's own walkthrough too. A slowed echo program
  reproduced it without loading the machine. It is fixed in a shared helper (see Flaky Tests).
- **Tests are not typechecked by the build.** `tsc` excludes `__tests__`, so helpers and fixtures
  drifted from the new types without CI noticing. Each phase checked its touched test files with
  a scratch tsconfig.

### What Would Be Done Differently

- Take the migration number at the last merge before the PR, not at the start. Writing the
  renumber checklist on day one would have saved two rounds of grepping.
- Never edit the tree while a consult lane is still reading it. In phase 3, the claude lane
  flagged the codex fix as an unexplained tree change.

### Methodology Improvements

- **The review-at-PR-only trial has a data point here.** On this project, per-phase reviews caught
  a real defect in six of eight phases, and several (registration binding, stale listing) were
  security-relevant. That argues for keeping per-phase reviews on projects that cross a trust
  boundary.
- **Porch's build check could typecheck the test files a phase touches.** Test-only type drift came
  back in phases 2, 3, 6 and 7.
- **Porch's checks would benefit from a pinned Node** (or a recorded version in `status.yaml`), so a
  package-manager upgrade does not change a phase's result silently.

## Architecture Updates

- Routed: **cold**, `codev/resources/arch.md`, section 10 (Remote Messaging). A new subsection, "The
  account's coordinator, capabilities and reads (Spec 2125)", added in phase 8, covers:
  - where the code lives;
  - the role, stated per request;
  - the grant model of subject × capability and migration v27's rebuild;
  - consent on the machine and the derived reminder;
  - reads as queries through one projection, and the `busy` deadline;
  - signed-cursor paging and the asker's join.
- **Hot (`arch-critical.md`): no change.** It is at its cap of 10 facts. The coordinator and reads
  are subsystem detail for anyone working in `peer/`. They are not a cross-cutting fact every
  builder needs. The existing facts on inbox-first delivery and server/client isolation already
  cover the invariants this spec relies on.

## Lessons Learned Updates

- Routed: **cold**, Testing: `packages/codev`'s build does not typecheck `__tests__`, so test-only
  type drift builds up silently. Check the test files you touch with a scratch tsconfig (a `files:`
  list plus `typeRoots`).
- Routed: **cold**, Testing: `Date.parse` normalises impossible dates (30 February, 24:00) instead
  of failing. A validator that parses and re-serialises moves the time silently, so validate by
  round-trip equality.
- Routed: **cold**, Testing: new traffic at startup, such as a listing fetch after `auth_ok`, changes
  what older e2e files assume about the first call. Grep the e2e files for call-order assumptions
  when adding one.
- Routed: **cold**, Testing: a fixed sleep after a write measures from the wrong event. Wait on the
  event the system under test measures from (the echo, not the write). Reproduce a flake that only
  shows under load by slowing the one component the timing depends on, not by loading the machine.
- Routed: **cold**, 3-Way Reviews: per-phase reviews caught a real defect in six of eight phases on a
  trust-boundary project. Weigh that before dropping per-phase reviews for such work. The entry
  also notes that 2045's lesson (wait for every lane before changing the tree) came up again
  here, rather than adding it a second time.
- Routed: **cold**, Debugging: with Commander 12, an option the parent command declares goes to the
  parent even when written after a subcommand's name. Subcommands read `optsWithGlobals()`, and
  `allowExcessArguments(false)` makes an unknown subcommand an error.
- **Hot (`lessons-critical.md`): no change.** It is at its cap of 10, and none of these lessons
  outranks an existing entry.

## Flaky Tests

### Found on the first Linux CI run: devvm's workspace was where Tower does not list one

`peer-reads.e2e` and `peer-coordinator-walkthrough.e2e` first ran on Linux CI in the PR. 9 tests
failed with every machine read answering `workspaces: []`; they never failed on macOS. They put
devvm's workspace under `tmpdir()`, which is `/tmp` on Linux. `isTempDirectory` treats anything
under `/tmp/` as a temp directory on POSIX, and Tower leaves those out of its listings. On macOS
`tmpdir()` is under `/var/folders`, and giving devvm its own TMPDIR was enough there. This was not
flakiness and not a product fault: it failed every time on Linux, because of where the tests put
the workspace. The workspace (and the 401 the paging tests put on record) now goes where the other
e2e files put one Tower must list, a mkdtemp folder under `~/.agent-farm/test-workspaces`, removed
in afterAll (c09e6e96f). A workspace there has its terminals reconnected on a restart, so devvm's
restarts deactivate it first.

### Found and fixed: a timing assumption in the two-Tower e2e files, this project's new walkthrough included

`peer-walkthrough.e2e.test.ts` (Spec 1967's) "steps 1 to 9" failed once, in phase 2, on the first
run right after a full unit suite at load average ~7. Its message was held `busy` instead of being
delivered. It passed in every later run: twice alone straight after, then in phase 4 (all eleven
two-Tower files) and phase 8 (92/92 at 3 workers).

**The cause is in the test, not the product.** `peer-coordinator-walkthrough.e2e.test.ts` (this
project's new test), `peer-send.e2e` and `peer-receive.e2e` all share it. Each one:
1. draws a clean claude composer with a write to the recipient's terminal;
2. sleeps a fixed 600 ms, counted from the write;
3. expects the message delivered at the first attempt.

At a first attempt, the gate writes only onto a screen with no output for 250 ms
(`SETTLE_BEFORE_WRITE_MS`) and no input for 300 ms (`INPUT_SETTLE_BEFORE_WRITE_MS`). The echo of
the test's own write is output. If it takes more than about 350 ms to land, as under load, the
screen is still too recent. The gate then holds the message `busy` / `composer-redraw`.

**Why the product is right when this happens.** A `busy` hold is the gate refusing to write onto a
composer it cannot prove stable. The message is persisted, and its re-drain delivers it about a
settle later.

**Load-free repro.** Path 1 of the new walkthrough, with the echo program slowed to 450 ms per
chunk, three sends each:

| Version | Outcome |
|---|---|
| Fixed sleep (old) | 2 of 3 held `busy` / `composer-redraw` at the first attempt; delivered by the re-drain 318 ms and 641 ms later |
| `drawCleanClaude` (new) | 3 of 3 delivered at the first attempt |

**Fix.** `drawScreen` / `drawCleanClaude` in `helpers/two-towers.ts` waits for the echo itself,
then twice the longer of the gate's two settles. The two walkthroughs use it, and so do the claude
draws in `peer-send` and `peer-receive` that expect delivery at the first attempt.

The agy draws in those two files stay as they were. Each one feeds either an assertion of a hold
or a wait for eventual delivery.

### Pre-existing flaky tests

These were left running, not skipped. Each passes when run alone.

- `peer-send.e2e.test.ts`, "the receiving Tower restarts with mail waiting for it": once held
  `busy: no-region-end` at the gate (#2034, Spec 1967 phase 9). It passed on the next run.
- `session-manager.test.ts`, "applies crashLoopFallback after repeated fast failures": timed out
  at 30 s in porch's full unit run under load. This is shellper auto-restart, which this spec does
  not touch.
- Consult-launcher files under load (load average 24): `claude-cli.test.ts`,
  `agy-auth-cache`, `agy-lane-model`, `bugfix-2049-agy-failure-reasons`. They showed 19 failures:
  "Worker forks emitted error", or stub binaries exiting 127. All four pass alone (174 tests).

## Follow-up Items

- **Migration renumber.** If spir-2136's v27 merges first, this migration becomes v28 at the merge
  of main, tested against a database at 27 and one at 26. The checklist is in the thread.
- **Replies to the coordinator.** Out of scope by the owner's ruling at spec approval.
- **Decisions past 10 pages for one workspace.** These are unreachable because there is no
  narrower filter than `--workspace`. Raise this only if a real Tower comes near it (about 600
  long open items).
- **Per-page rebuild cost.** Each page builds the whole read again. A cache across pages would
  need care with the cursor's file version. Not needed at today's sizes.
- **Typecheck tests in CI** (see Methodology Improvements). Fixed in place here: two type errors
  from main in `issue-2126-retired-names-adoption.test.ts`. It imported `PeerStatement` from a
  module that does not re-export it, and passed `port: '1'` where a number is expected.
