# Plan: Connecting to Codev Cloud gives the account's coordinator its access, with no question

**Specification**: [codev/specs/2402-connecting-to-codev-cloud-give.md](../specs/2402-connecting-to-codev-cloud-give.md)

## Executive Summary

The spec's Approach 1: a rule over what is already stored, read in one place. Two reads change.

- The grants considered for a request. `listGrants(db, grantSubjectsOf(considered))` is called in
  three places today (`receiver.ts` for arriving mail, `receiver.ts` `remoteMailAllowed` for held
  mail, and `discovery.ts` for queries and reads). All three move to one function that adds the
  role's grants by the rule.
- The switch. `readRemoteMessaging` in `store.ts` is the one function every reader goes through.

Everything else follows from those two reads:
- the routes stop asking and start recording a no for anyone;
- connect stops asking and prints one line;
- the displays print one sentence that Tower composes;
- the panel gains one control;
- the docs say what is true now.

No migration: the rule reads `remote_messaging(_changed_at)`, `coordinator_answer(_at, _scope)`
and the role's `peer_grants` rows, all of which exist.

Order: the guard tests come first, as the architect asked, and are watched failing against a
deliberately wrong rule. Then the rule, the routes, the CLI, the panel, end to end, and the docs.
Each phase is one commit. The build and the unit suite pass at each.

The phases ship together, in one PR, and are not separately shippable. After Phase 2 alone, an
agent's `afx peer coordinator deny` removes stored grants but records no answer (today's
`denyCoordinator` records only with `humanApproved`), so the rule gives the bundle straight back.
Phase 3 makes every deny record.

**Suite slot.** Porch's implement check runs the whole unit suite (`npm test -- --exclude='**/e2e/**'`)
at each `porch done`. Before each `porch done`, ask the architect for the suite slot (air-2401 shares
it), and check that the 1-minute load is under 30. End-to-end and Playwright runs are on demand,
with the same two checks.

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "guards", "title": "Guard tests for what must never happen"},
    {"id": "rule", "title": "The rule: the role's grants and the switch, read in one place"},
    {"id": "routes", "title": "Routes and contracts: a no for anyone, allow at the machine, the sentence"},
    {"id": "cli", "title": "CLI: connect's one line, the coordinator commands, the displays"},
    {"id": "panel", "title": "Peers panel: the sentence and Turn off for this machine"},
    {"id": "e2e", "title": "End to end on two Towers and the stand-in cloud"},
    {"id": "docs", "title": "Docs, role texts, skills, release notes, both trees"}
  ]
}
```

## Phase Breakdown

### Phase 1: Guard tests for what must never happen

**Dependencies**: None

#### Objective

Pin down what must never happen before any behaviour changes: an ordinary Tower or another owner's
coordinator admitted by a default; a no or an off that stops holding. The tests are written
against the functions the admission paths share, so the later phases cannot route around them.

#### Files to Create / Modify

- Create `packages/codev/src/agent-farm/__tests__/spec-2402-guards.test.ts`.

#### Deliverables

- [ ] Tests that drive the real receiver (`createReceiver` with a temporary database), discovery
      (`answerQuery`), the three reads and `remoteMailAllowed`. Statements are built as the
      existing receiver tests build them (`peer-receiver.test.ts`, `peer-discovery.test.ts`,
      `peer-reads.test.ts` helpers).
  - G1. A same-owner statement **without** the role is refused `no-grant` on all four paths, on a
    Tower with a registration, no answer and no role grant. That is the state where the new default
    applies.
  - G2. A statement **with** the role and `sameOwner: false` is refused `no-grant` on all four
    paths, in the same state.
  - G3. A no recorded under the current registration refuses a role statement on all four paths.
    It keeps refusing when the statement comes from another Tower id (the role moved), and after an
    observation that the account names nobody, followed by one naming a Tower again.
  - G4. The no still refuses after the database is closed and reopened (a restart). It also still
    refuses when the database was rewritten as Codev 4.0.0 left it plus the 2125-era answer row, and
    when the registration is the same server and Tower id spelled with a trailing slash (as
    `--reauth` writes it).
  - G5. A switch at 0 with a `remote_messaging_changed_at` refuses everything `remote-off` after a
    reopen. A switch at 0 with no time, or no `peer_settings` row, is asserted only where today's
    meaning and the new one agree: nothing is admitted without a grant or the role.
  - G6. With a no recorded, a role statement is refused whatever role grants a test inserted
    directly under an older registration. Stale rows never count.
- [ ] **Watched failing against a wrong rule.** Locally, not committed, swap in a rule that admits
      every same-owner Tower by default, then one that ignores `remote_messaging_changed_at`, then
      one that drops the registration from the no. Run the file against each, see G1, G5 and
      G3/G4 fail in turn, and record the failures in the thread. The committed file passes on the
      code as it stands.

#### Acceptance Criteria

- [ ] The guard file passes on this phase's commit and fails against each wrong rule, as recorded in
      the thread.
- [ ] Build and unit suite pass.

#### Test Plan

Unit, on a temporary database. No Tower, no network.

### Phase 2: The rule: the role's grants and the switch, read in one place

**Dependencies**: Phase 1

#### Objective

The heart of the spec. The role's grants that count are decided by the spec's rule table, in one
function that every admission path reads. The switch reads on when nobody ever touched it.

#### Files to Create / Modify

- Create `packages/codev/src/agent-farm/peer/coordinator-access.ts`, the rule's one home. It
  imports only `store.ts` and `codev-types`, so `grants.ts` and `consent.ts` can both import it
  without a cycle (`consent.ts` already imports `grants.ts`).
  - `COORDINATOR_BUNDLE` and `ROLE_GRANTS` move here from `consent.ts`, which re-exports them for
    the routes until Phase 3.
  - `coordinatorAccess(db, registration)` returns `{ grants, why, since }`:
    - `grants` holds the stored role grants under this registration, or the bundle as unstored
      `PeerGrant` values bound to this registration;
    - `why` is `not-connected | denied | this-machine | connecting`;
    - `since` follows the spec's definition.
  - `roleHasDefault(db, registration)`: no answer and nothing stored under it. Phase 3's grant and
    revoke read it.
- `packages/codev/src/agent-farm/peer/grants.ts`: `grantsFor(db, considered)` returns the sending
  Tower's stored grants plus, when `considered.coordinatorUnder` is set,
  `coordinatorAccess(db, coordinatorUnder).grants`. `grantSubjectsOf` keeps its one remaining use
  (route writes) or goes.
- `packages/codev/src/agent-farm/peer/consent.ts`: `coordinatorMay` reads `coordinatorAccess`.
  `coordinatorView` **keeps its response shape in this phase**. `bundleWhole`, `answer` and
  `reminder` are still computed as today, so the routes, CLI and panel build and their tests run
  unchanged. Phase 3 changes the contract.
- `packages/codev/src/agent-farm/peer/receiver.ts`: `decide` and `remoteMailAllowed` call
  `grantsFor`.
- `packages/codev/src/agent-farm/peer/discovery.ts`: `answerQuery` calls `grantsFor`.
- `packages/codev/src/agent-farm/peer/coordinator.ts`: `notCoordinatorDetail` asks whether the
  rule gives the role anything under this registration, instead of whether a stored role grant
  exists.
- `packages/codev/src/agent-farm/peer/store.ts`: `readRemoteMessaging` reads by the spec's switch
  table.
- `packages/codev/src/agent-farm/peer/switch.ts`: `setSwitch` compares against what the switch
  reads, so `off` on an untouched switch writes 0 with the time. Its header comment says what is
  true now.
- Existing tests that assumed a fresh database reads off, or that the role has nothing until a yes.
  Found by running the unit suite: `peer-receiver.test.ts`, `peer-discovery.test.ts`,
  `peer-reads.test.ts`, `peer-coordinator.test.ts`, `peer-inbox.test.ts`, `peer-pipeline.test.ts`,
  `peer-outbox.test.ts`, `peer-sender.test.ts`, `peer-grants.test.ts`,
  `peer-storage-migration.test.ts`, `spec-2041-peer-seam.test.ts`,
  `spec-2041-machine-scope-readers.test.ts` (it writes `peer_settings` directly), and any other
  the run names. One example is `peer-reads.test.ts`, which asserts that `remote_messaging: 0`
  means off. Each
  is changed to state the switch it means (turned off with a time, or untouched) rather than
  relying on the old default.

#### Deliverables

- [ ] `coordinatorAccess` and `grantsFor`, with every admission path on them.
- [ ] The switch rule and `setSwitch`'s write on an untouched switch, which withdraws held remote
      mail and reports `off` as a change. Those two side effects are in the route (`putSwitch`),
      keyed on `change.changed`, which is now true.
- [ ] Unit tests in `spec-2402-rule.test.ts`:
  - each row of the rule table;
  - each 2125-era row shape of the spec's table, including a workspace removed with
    `removeGrantsForWorkspace` under the role's only grant (nothing), and a yes followed by
    removing every role grant (nothing);
  - the bundle never stored by reading;
  - held mail delivered under the default and withdrawn when a no is written;
  - the switch table, and `setSwitch` on an untouched switch;
  - **nothing written by reading**: after admitting the coordinator by default, answering a
    discovery query and a read, observing a role move, and opening a 4.0.0-shaped database, the
    test reads `peer_grants`, `peer_settings.coordinator_answer*` and
    `peer_settings.remote_messaging*` directly. No role row, no answer, and the switch columns are
    exactly as they were.

#### Acceptance Criteria

- [ ] A same-owner statement naming the role, on a connected Tower with no answer and no role
      grant, is admitted to every architect (`deliver`) and for all three reads. It is refused for
      a builder, a shell and the Machine Manager.
- [ ] Phase 1's guards still pass unchanged.
- [ ] Build and unit suite pass.

#### Test Plan

Unit, temporary databases. The admission paths are driven through their real functions.

### Phase 3: Routes and contracts: a no for anyone, allow at the machine, the sentence

**Dependencies**: Phase 2

#### Objective

The Tower routes and the shared types match the spec: `deny` for anyone and through the tunnel,
`allow` at the machine without touching the switch, grant and revoke that store the bundle first,
the JSON and cross-site checks, and one composed sentence for every display.

#### Files to Create / Modify

- `packages/types/src/api.ts`:
  - `PeerCoordinatorResponse`: `access` and `sentence` added; `bundleWhole`, `answer` and
    `reminder` gone.
  - `PeerTowersResponse` and `PeerStatusResponse`: `coordinator` added, `coordinatorReminder`
    gone.
  - `PeerGrantsResponse`: `coordinator` added.
  - `PeerCoordinatorAnswerResponse`: `recorded`, `switchChanged` and `cloudReport` gone.
  - `PeerCoordinatorRequest`: doc comment.
- `packages/types/src/afx-json.ts`: `PeerListJson` (it omits and re-declares `coordinatorReminder`
  today) gains `coordinator` instead.
- `packages/codev/src/agent-farm/peer/coordinator-words.ts`: the spec's exact words and one
  pure `coordinatorSentence({ subject, maySentence, why, since, remoteMessaging, includeConnectingWhy })`.
  It composes subject, may sentence, why, command and switch note. Tower calls it with the cached
  listing's subject and `includeConnectingWhy: true`. Connect calls it with the fresh listing's
  subject and `false`, from the running Tower's `access.why`, `access.since`, `maySentence` and
  `remoteMessaging`, so the two cannot drift. `<time>` is `new Date(ms).toISOString()`, the format
  `peer.ts`'s `at()` prints.
  Constants: the turn-off command, the undo command, the switch note, the still-refused line, the
  confirmation. `coordinatorReminderText` goes.
- `packages/codev/src/agent-farm/peer/consent.ts`: `coordinatorView` returns `access` and
  `sentence`; `isBundleWhole`, the reminder's conditions and the re-exports of the bundle go.
- `packages/codev/src/agent-farm/servers/peer-routes.ts`:
  - `refuseUnlessSameOriginJson` (written afresh from the #2388 pattern: media type without
    parameters, case-insensitive; `Sec-Fetch-Site` present and not `same-origin` refused) runs on
    `POST /api/peer/coordinator` before the body is read.
  - `deny` is accepted through the tunnel and always records the no.
  - `allow` needs `humanApproved`, is refused through the tunnel, no longer calls
    `coordinatorRegistration` or `setSwitch`, and stores the missing bundle grants.
  - `postGrants` for the role drops the named-coordinator refusal, stores the bundle first while
    the role has the default, and records `grant`.
  - `postRevoke` for the role:
    - with a no recorded, refused `NOT_FOUND` with the denied sentence and nothing written;
    - otherwise, the grants it chooses from are what the role has now: the stored role grants, or,
      while the role has the default, the bundle as if stored. Today's `chosen.length === 0` →
      `404 NOT_FOUND` check (`peer-routes.ts`) moves to read that set, so `revoke --coordinator
      --read-decisions` on the default is not refused before the bundle is stored;
    - it stores the bundle first while the role has the default, then removes what is named;
    - nothing left, or nothing named, records a no and removes what is stored;
    - else records `grant`;
    - all in one transaction with the withdrawal.
  - Every role write refuses `NOT_CONNECTED` without a registration.
  - `getTowers`, `getStatus` and `getGrants` add `coordinator`.
  - The route header comment says what is true now.
- `packages/sdk/src/tower-client.ts`: the types it returns, and doc comments.
- Tests: `peer-coordinator.test.ts` (routes over HTTP against a temporary database, as today),
  `peer-routes-wiring.test.ts`, `afx-json-2263.test.ts`, and `tower-routes.test.ts` where they read
  the removed fields.

#### Deliverables

- [ ] The routes and types above.
- [ ] Route tests:
  - `deny` with and without `humanApproved`, locally and with the tunnel mark, always recorded;
  - `allow` without `humanApproved` refused, and refused with the tunnel mark; with it, the bundle
    stored, the switch untouched, and a no cleared;
  - `415` for a form-encoded body and `403 CROSS_SITE` for `cross-site`, `same-site` and `none`,
    each leaving the database unchanged; `application/json; charset=utf-8` accepted; no
    `Sec-Fetch-Site` accepted;
  - `grant --coordinator --all` on the default storing bundle plus `all`;
  - `revoke --coordinator --read-decisions` on the default storing the bundle less
    `read-decisions`, and revoking the rest recording a no;
  - revoke after a no refused, with nothing written;
  - `NOT_CONNECTED` for every role write without a registration;
  - `access` and `sentence` for every rule row and with the switch off.
- [ ] Words tests (`coordinator-words`): every exact string in the spec, byte for byte.
- [ ] The PR body says the JSON and `CROSS_SITE` checks guard only `POST /api/peer/coordinator`,
      as the spec scopes them. `PUT /api/peer/switch` with `off` and `POST /api/peer/grants/revoke`
      were already accepted through the tunnel and stay as they are: a decision, not an oversight.

#### Acceptance Criteria

- [ ] The route tests and words tests pass.
- [ ] Build and unit suite pass.

#### Test Plan

Unit and HTTP-level route tests on a temporary database, as `peer-coordinator.test.ts` does today.

### Phase 4: CLI: connect's one line, the coordinator commands, the displays

**Dependencies**: Phase 3

#### Objective

Nothing asks a question. Connect prints its one line and exits 0. `afx peer coordinator allow`
confirms at a terminal. Every display prints Tower's sentence.

#### Files to Create / Modify

- `packages/codev/src/agent-farm/commands/coordinator-consent.ts`:
  - The question, `questionLines`, `QUESTION_PROMPT`, `decideAtConnect`'s question rows,
    `askQuestion`, `carryOutAllow` and `DENY_CONFIRMATION` go.
  - `coordinatorAtConnect` follows the spec's order:
    1. self;
    2. Tower cannot say, with `<reason>`;
    3. the composed sentence (`coordinatorSentence`), with the connect-time subject from the fresh
       listing and the why `by connecting` left out.
  - Steps 2 and 3 apply to **every listing outcome except `self`**: `named`, `none`, `not-said`,
    `no-relay` and `unreadable`. Today's `decideAtConnect` returns before checking the running
    Tower for the last four. That short-circuit goes, so the running Tower is asked, with the
    take-up wait, in those cases too.
  - It exits 0, or 1 only for a `--deny-coordinator` that could not be carried out.
  - A Tower whose coordinator response lacks `access` (a 2125-era build) is "older".
  - The file's header comment says what is true now.
- `packages/codev/src/agent-farm/commands/tower-cloud.ts`:
  - `allowCoordinator` and `humanApproved` options go;
  - `--deny-coordinator` checks before sign-in that Tower is running (the existing health call
    `getTunnelStatus`/Tower client), refusing with the spec's words.
- `packages/codev/src/agent-farm/cli.ts`: `--allow-coordinator` and connect's
  `--a-human-explicitly-approved-this` go from `afx tower connect` and from the `.conflicts([...])`
  list that names them. The `afx peer coordinator` descriptions say what is true now.
- `packages/codev/src/agent-farm/commands/peer.ts`:
  - `afx peer coordinator` prints `sentence`;
  - `allow` confirms at a terminal with the spec's words, needs the flag off one, and prints the
    still-refused line when the switch reads off;
  - `deny` asks nothing and needs no flag;
  - `afx peer grants` and `afx peer log` print the sentence first (when connected and not self);
  - `afx peer list` keeps the coordinator's row, as the spec's display table says: the row's
    second line becomes `* the account's coordinator: <may sentence>: <why>`, built from the
    `coordinator` the list's response now carries. The reminder line goes;
  - the reminder lines (`reminderLines`) go.
- `packages/codev/src/agent-farm/commands/peer-status.ts`: `afx tower status` prints `sentence` in
  place of the reminder.
- `packages/codev/src/commands/doctor.ts`: the coordinator reminder lines go.
- `packages/codev/src/agent-farm/peer/sender.ts`: the read refusal's hint for a sender that holds
  the role becomes `On <name>: afx peer coordinator`, which shows why.
- Tests: `coordinator-consent.test.ts` (rewritten to the connect order), `tower-cloud-cli.test.ts`,
  `air-2108-connect-options.test.ts`, `air-2108-headless-connect.test.ts`,
  `bugfix-2193-connect-retry-cli.test.ts`, `peer-commands.test.ts`, `peer-sender.test.ts`,
  `doctor.test.ts`, `machine-commands.test.ts` where they assert the reminder or the question.

#### Deliverables

- [ ] The CLI above.
- [ ] Tests:
  - every connect case, at a terminal and off one, exits 0 with its line;
  - `--deny-coordinator`: refused before sign-in with Tower stopped; recorded with Tower running;
    exit 1 with the not-turned-off message when the call fails;
  - `--allow-coordinator` and connect's `--a-human-explicitly-approved-this` rejected as unknown
    options;
  - `allow`: the confirmation (`y` and `yes` go on; Enter, other text and end of input print
    `Nothing was changed.`); refused off a terminal without the flag; the still-refused line with
    the switch off;
  - `deny` with no terminal and no flag records;
  - no output anywhere contains the reminder or the question.

#### Acceptance Criteria

- [ ] No command asks about the coordinator. Connect exits 0 in every case without
      `--deny-coordinator`.
- [ ] Build and unit suite pass.

#### Test Plan

Unit tests with injected terminal streams, Tower client and listing, as the existing consent and
connect tests do.

### Phase 5: Peers panel: the sentence and Turn off for this machine

**Dependencies**: Phase 3

#### Objective

The panel shows Tower's sentence and one control that turns the coordinator off for this machine,
locally and through Codev Cloud's address, asking once inline.

#### Files to Create / Modify

- `packages/codev/templates/tower.html`:
  - The reminder block (`peersCoordinatorReminder`) goes.
  - A coordinator section shows `coordinator.sentence`.
  - It shows **Turn off for this machine** when connected, not self and not `denied`.
  - The control expands an inline confirmation with the spec's words and **Turn off** / **Cancel**.
  - **Turn off** sends `POST ./api/peer/coordinator` through `authFetch` with
    `Content-Type: application/json` and `{ answer: 'deny', registration }`, the registration the
    panel was drawn with.
  - It shows a refusal in the route's words, and on `REGISTRATION_CHANGED` asks for a reload.
  - It redraws from the response.
  - The file's comment that the panel is read-only is changed. No browser dialog is used.
- Tests:
  - `peer-panel-template.test.ts` (the template's strings and handlers);
  - `packages/codev/src/agent-farm/__tests__/e2e/peers-panel.test.ts` (Playwright, under
    `playwright.peers.config.ts`):
    - phone width first, then desktop;
    - the sentence and the control;
    - Cancel changes nothing;
    - Turn off asks once, then shows the denied sentence and the undo command with no control;
    - the panel drawn as through Codev Cloud (`viaTunnel: true`), with its requests carrying the
      mark the tunnel client stamps (`x-codev-tunnel-proxy`, added by Playwright's request
      routing): the control is shown and Turn off is accepted. The peers harness
      (`playwright.peers.config.ts`) starts one local Tower and no tunnel, so a real tunnel is
      exercised in Phase 6, not here;
    - screenshots saved in `codev/reviews/2402-connecting-to-codev-cloud-give/`.

#### Deliverables

- [ ] The panel change and its tests, and the screenshots.

#### Acceptance Criteria

- [ ] The Playwright peers suite passes at both widths, locally and as through the tunnel.
- [ ] Build and unit suite pass.
- [ ] The dashboard browser suite is dispatched once on the gate head
      (`gh workflow run dashboard-e2e.yml --ref builder/aspir-2402`), and the run is named in the PR.

#### Test Plan

Template unit test; Playwright against the isolated peers harness (`e2e/peers-isolation.ts`). It
never touches port 4100.

### Phase 6: End to end on two Towers and the stand-in cloud

**Dependencies**: Phases 2 to 5

#### Objective

Every success criterion in the spec, run for real: two scratch Towers, the stand-in relay over
loopback, the CLI's own commands, delivery through the real render gate.

#### Files to Create / Modify

- `packages/codev/src/agent-farm/__tests__/peer-coordinator-walkthrough.e2e.test.ts`, rewritten.
  Paths:
  1. **Fresh connect, off a terminal**: exit 0 and the line; `alpha`'s message delivered; its three
     reads answered.
  2. **Connected before this version, untouched**: the database rewritten as Codev 4.0.0 left it
     (`rewriteAsRelease`). Run twice: switch untouched, and switch on by a person. Delivered and
     answered after the upgrade, with no command.
  3. **A recorded no survives the upgrade**, and **a switch turned off survives the upgrade**:
     refused `no-grant` and `remote-off`.
  4. **Deny, restart, `--reauth`, allow**:
     - deny off a terminal with no flag: refused;
     - after a restart: refused;
     - after `--reauth`: refused, and the line says turned off;
     - allow at a terminal (stream pair) after `y`: answered.
  5. **The role moves**: `setCoordinator` to a third Tower record `gamma`. `gamma`'s request,
     originated with `relay.forward(beta, { fromTowerId: gamma })`, is delivered; `alpha`'s
     message is refused. A no recorded first refuses `gamma` too.
  6. **Never by default**:
     - an ordinary same-account Tower record, forwarded: `no-grant`;
     - another account's Tower record named coordinator of that account (`addAccount`, `addTower`,
       `setCoordinator`), forwarded: `no-grant`.
  7. **Narrowing holds**: `revoke --coordinator --read-decisions` across a restart; revoking the
     rest records a no.
  8. **After an upgrade**: `afx tower status` shows the sentence.
  9. **The turn-off through a real tunnel**: `relay.tunnelRequest(beta, …)` sends
     `POST /api/peer/coordinator` down `beta`'s live tunnel, as the cloud's `/t/` proxy does, and
     Tower's tunnel client stamps its mark:
     - `deny` as JSON with `Sec-Fetch-Site: same-origin` is accepted, and the coordinator's next
       message is refused;
     - `cross-site` gives `403 CROSS_SITE`, a form body gives `415`, and `allow` gives
       `403 NOT_OVER_TUNNEL`, each leaving the role as it was.
  10. **Nothing written by connect, upgrade or a role move**: after path 1, after path 2 (the
      untouched-switch run), and after a role move made while `beta` still has the default (before
      any deny or allow), the test opens `beta`'s `global.db` read-only. It checks there is no role
      grant, no coordinator answer, and a switch with no `remote_messaging_changed_at`. After a turned-off switch and a new
      registration (a fresh connect under a new Tower id), the switch is still off with its time.
- `peer-coordinator.e2e.test.ts` and `peer-connect.e2e.test.ts`: changed where they assert the
  question, the reminder or the off default.

#### Deliverables

- [ ] The rewritten walkthrough and the updated e2e files, passing. Their run is recorded in the
      thread.

#### Acceptance Criteria

- [ ] `pnpm exec vitest run --config vitest.e2e.config.ts` on the three files passes after
      `pnpm build`, with the suite slot and load checked first.
- [ ] Build and unit suite pass.

#### Test Plan

On demand, as the walkthrough's header says. The harness isolates each Tower: its own
`CODEV_AGENT_FARM_DIR`, `SHELLPER_SOCKET_DIR`, `HOME` and port, and never port 4100. Nothing runs
from my folder or scratch dirs afterwards.

### Phase 7: Docs, role texts, skills, release notes, both trees

**Dependencies**: Phases 3 and 4 (the words are final)

#### Objective

Every text says what is true now, in both trees and the byte-identical twins, with the risk stated
plainly and the upgrade written into the release notes.

#### Files to Create / Modify

Found by `grep -rn "coordinator question\|allow-coordinator\|deny-coordinator\|coordinator allow\|coordinator deny\|coordinatorReminder"`
over the repo, outside specs, plans, reviews, projects and state:

- Root `CLAUDE.md` and `AGENTS.md` (twins).
- `codev/templates/CLAUDE.md`, `codev/templates/AGENTS.md`, `codev-skeleton/templates/CLAUDE.md`,
  `codev-skeleton/templates/AGENTS.md` (twins in each folder).
- `codev/roles/architect.md`, `codev/roles/builder.md`, `codev-skeleton/roles/architect.md`,
  `codev-skeleton/roles/builder.md`.
- `.claude/skills/afx/SKILL.md`, `.codex/skills/afx/SKILL.md`,
  `codev-skeleton/.claude/skills/afx/SKILL.md`, `codev-skeleton/.codex/skills/afx/SKILL.md`.
- `codev/resources/commands/agent-farm.md`, `codev-skeleton/resources/commands/agent-farm.md`.
- `codev/resources/cheatsheet.md`, `codev/templates/cheatsheet.md`,
  `codev-skeleton/templates/cheatsheet.md`.
- `docs/releases/UNRELEASED.md`:
  - the 2125 entries rewritten to what ships;
  - an **Upgrading** part naming both changes for a connected 4.0.0 Tower (the coordinator's
    default; an untouched switch reading on, so earlier Tower grants count), each with its
    turn-off command.
- `codev/resources/arch.md`: the "account's coordinator" section. "Consent stays on the machine"
  becomes the rule, the switch rule, a no bound to the registration, and the panel's control
  through the tunnel.

#### Deliverables

- [ ] The texts above, with the spec's role-text paragraph and risk paragraph in their words.
- [ ] A check that the twins are byte-identical (`cmp`), and `governance-sweep.test.ts` passes
      (root `CLAUDE.md`/`AGENTS.md` byte-identical, the skill identical across the two trees).
- [ ] A repo-wide grep shows no tracked file outside specs, plans, reviews, projects and state
      saying the coordinator question is a person's, or naming `--allow-coordinator`. The grep
      uses `git grep`, so untracked spawn files (`.builder-role.md`, `.builder-prompt.txt`) are not
      read; those are regenerated at spawn. `--deny-coordinator` stays where it is documented
      on purpose (the command reference, the skill, the release notes).

#### Acceptance Criteria

- [ ] The grep is clean, the twins are identical, and build and unit suite pass.

#### Test Plan

The grep and `cmp`, recorded in the thread; the unit suite, which includes any skill and twin
checks.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| Many existing tests assume a fresh database reads off | High | Low | Phase 2 changes each to state the switch it means; the guards stay as written |
| A display reads stored rows and misses the default | Medium | Medium | All displays read `coordinatorView`, which reads `coordinatorAccess`; Phase 3 route tests cover every rule row |
| The stand-in cannot state another owner's coordinator by a relay call | Known | Low | It is stated with `forward`, as the spec's Assumptions say |
| The whole unit suite at each `porch done` collides with air-2401's run | Medium | Low | Ask the architect for the slot before each `porch done` |
| Doc copies drift | Medium | Low | One grep, `cmp` on the twins, both trees edited in the same commit |

## Documentation Updates

Phase 7: role texts, templates, skills, the command reference, cheatsheets, release notes and
`arch.md`, in both trees. `lessons-learned.md` is decided at review.
