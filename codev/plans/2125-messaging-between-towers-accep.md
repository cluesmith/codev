# Plan: The account's coordinator — mail accepted at connect, and reading another Tower with afx

**Specification**: [codev/specs/2125-messaging-between-towers-accep.md](../specs/2125-messaging-between-towers-accep.md)
(approved 2026-12-08, decision main-168). Issue #2125. Builds on Specs 1940 and 1967.

## Executive Summary

The spec chose: a grant on the coordinator **role**, named per request by a new statement field
(A1); reads as `kind: query` with new `what` values, needing nothing from the cloud (B1); a separate
`read-decisions` capability (C1); the 64 KiB answer cap kept and every read paged (D1); and a
non-interactive connect told nothing that connects, grants nothing and exits non-zero (E1).

The work runs in seven phases. Each is one commit and each builds only on earlier phases:

1. **The wire.** The contract reads `fromTowerRoles` and `roles` (C-4, C-5), and the shared vectors
   (C-10) are added. This is first because the service side builds its half against the vectors file
   at this commit (the architect's standing order).
2. **The grant model.** Subjects (a Tower, or the coordinator role), capabilities (`mail`, `read`,
   `read-decisions`), the `every-architect` scope and registration binding, with their storage
   (one migration, v25) and the grant commands.
3. **The coordinator at the receiving Tower.** Each request is checked against its own verified
   statement. Held mail records the roles it arrived with. The Tower remembers which Tower holds the
   role and logs changes. Discovery uses the union of grants and answers with `reads`.
4. **Consent.** `afx peer coordinator`, the question at `afx tower connect`, the reminder on every
   surface the spec lists, and the Peers panel.
5. **Reads at the receiving Tower.** The allowlisted projections, bounds, pages and cursors, the
   capability checks, the 4-second deadline, the record, and the local read route.
6. **Reads from the asking Tower.** Following pages, strict validation, refusal wording, and
   `afx site --tower`, `afx site agents`, `afx site decisions`.
7. **Docs and the full walkthrough.** Docs, skills and role files in both trees, and the end-to-end
   acceptance walkthrough across scratch Towers.

**Names.** Issue #2126 (the site → machine rename) had not merged when this plan was written. Until
the architect says it has, everything this plan adds uses today's names: the `afx site` command
family, the `/api/site*` routes, the `site` read on the wire (`what: "site"`, the spec's `machine`),
the Site Manager, and `siteManager` in shapes. Once #2126 merges, main is merged into this branch
and #2126's map is applied to what this branch added. The wire value is renamed only if that happens
before this PR (spec, Assumptions). New prose for people says "machine" and "Machine Manager".

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "contract_roles", "title": "The coordinator role on the wire, and the shared vectors"},
    {"id": "grant_model", "title": "Grant model: subjects, capabilities, every-architect and registration binding"},
    {"id": "coordinator_receiver", "title": "The coordinator at the receiving Tower: per-request check, held mail, holder record, discovery"},
    {"id": "consent", "title": "Consent: afx peer coordinator, the question at connect, the reminder and the Peers panel"},
    {"id": "reads_receiver", "title": "Reads at the receiving Tower: projections, bounds, pages, capabilities and deadline"},
    {"id": "reads_asker", "title": "Reads from the asking Tower: paging, strict validation and the afx site commands"},
    {"id": "docs_walkthrough", "title": "Docs, skills and role files in both trees, and the end-to-end walkthrough"}
  ]
}
```

## Conventions for every phase

- **Tests and safety.** Tests use scratch Towers on their own ports, databases and directories, and
  Spec 1967's stand-in relay (`__tests__/helpers/stand-in-relay.ts`) launched through the two-Towers
  harness (`__tests__/helpers/two-towers.ts`). In-process CLI runs use the harness's `vi.mock`
  pattern (`towerClientModuleFor`, `dbModuleFor`). No test touches port 4100, `~/.agent-farm`, a real
  Codev Cloud account, or the built `afx` binary against the default port. At most 3 workers,
  injected clocks, Spec 1967's load rules.
- **Checks.** Porch's per-phase checks run `npm run build` and
  `npm test -- --exclude='**/e2e/**'`. `*.e2e.test.ts` files are excluded there by
  `packages/codev/vitest.config.ts`, so each phase also runs its own e2e files in the background
  (`npx vitest run --config vitest.e2e.config.ts <files>`) before `porch done`. CI's "Tower
  Integration Tests" job runs every e2e file on the PR, and `dashboard-e2e.yml` runs the Peers
  Playwright config.
- **Packaging.** No new dependency in any phase. `codev-types` gains one source file
  (`peer-reads.ts`, phase 5) exported from `src/index.ts`. The vectors file already ships under
  `fixtures/*` (`packages/types/package.json` exports and `files`). No lock-file change.
- **Isolation (#1189).** Shared shapes, read names, bounds and allowlists live in `codev-types`. The
  SDK's new client methods stay environment-agnostic, with no runtime dependency. The core/sdk
  boundary tests run in every phase that touches either.
- **The one module that speaks the contract.** Only `peer/contract.ts` builds or reads the envelope
  (headers, statement, payload, answer). The structural test in `peer-contract.test.ts` enforces
  this. `peer/reads.ts` (phase 5) holds the read projections and their validation, which are payload
  content, and contains no header name or status mapping.
- **Commits.** `[Spec 2125][Phase: <id>] feat: …`, staged by explicit path. The thread log
  `codev/state/spir-2125_thread.md` is updated at each phase boundary and committed.

---

## Phase Breakdown

### Phase 1: The coordinator role on the wire, and the shared vectors

**Dependencies**: None (the spec is approved, so the C-4/C-5 rows are final and may be built).

#### Objective

The Tower reads the two new contract fields exactly as the contract states them, and the shared
vectors pin that reading for both halves. The service side starts building against the vectors file
at this commit.

#### Files to Create / Modify

- `packages/types/src/peer-wire.ts`:
  - `PeerStatement.fromTowerRoles?: string[]`.
  - `PeerListing.self.roles?` and `PeerListingTower.roles?: string[]`.
  - `PEER_ROLE_PATTERN` (`^[a-z][a-z0-9-]{0,31}$`), `PEER_MAX_ROLES = 8`, and
    `PEER_COORDINATOR_ROLE = 'coordinator'`.
- `packages/types/src/index.ts`: re-export the new names.
- `packages/codev/src/agent-farm/peer/contract.ts`:
  - **Statement reader.** `fromTowerRoles` is optional. When present it must be an array of at most 8
    distinct strings, each matching the pattern; otherwise the request is `not-verified` at step 4.
    The verified statement carries the array as given. `statementRoles(statement)` returns the known
    roles, so absent reads as `[]` and an unknown role is ignored (C-4).
  - **Listing reader.** `readPeerListing` reads `roles` on `self` and on each entry by the same rule.
    It returns `bad-listing` when a value breaks the rule or when more than one Tower in the listing
    (self included) holds `coordinator`. Absent reads as `[]` (C-5).
  - `listingCoordinator(listing)` returns `'self' | { towerId, slug } | null`.
- `packages/types/fixtures/peer-contract-vectors.json`:
  - New statement cases in `cases`, all with fresh `statementId`s:
    - verified: `fromTowerRoles` absent, `[]`, `["coordinator"]`, and an unknown role (verified,
      ignored);
    - not verified at step 4, one case per way of breaking C-4's rule: not an array, 9 entries, a
      repeated name, an upper-case name, a name of 33 characters, an empty string, a non-string
      entry, and `null`.
  - Each new verified case carries `"rolesRead"` (the roles R takes from it). Existing cases are
    unchanged.
  - A new top-level array `listingCases`, each entry `{ name, listing (base64url of the bytes), fits,
    coordinator }`. It covers:
    - fits: no `roles` anywhere; `roles: []`; self as coordinator; one entry as coordinator; an
      unknown role;
    - does not fit: two coordinators (self and an entry; two entries); `roles` breaking the rule on
      `self` and on an entry.
  - `$comment` gains one sentence describing both.

  The new cases are generated in a scratch script under `tmp/` (not committed) with `node:crypto`,
  independently of `contract.ts`, and every HMAC and hash is cross-checked once in Python (stdlib,
  `-I`). This is how the 1967 vectors were made.
- `packages/codev/src/agent-farm/__tests__/peer-contract-vectors.test.ts`: run `listingCases`
  through `readPeerListing`. Check `rolesRead` through `statementRoles`. Assert coverage: every rule
  breach of C-4 appears once for statements and once for listings.
- `packages/codev/src/agent-farm/__tests__/peer-contract.test.ts`: unit cases for the optional field,
  `statementRoles`, the listing rule and the two-coordinator refusal.
- `packages/codev/src/agent-farm/__tests__/helpers/stand-in-relay.ts`: the stand-in learns the
  designation behind an option, so existing tests are unchanged:
  - `designation: true` puts `fromTowerRoles` in statements (appended after the thirteen fields) and
    `roles` in listings;
  - `setCoordinator(towerId | null)` moves the role;
  - with the option off it is a cloud that predates the designation.
- `packages/codev/src/agent-farm/__tests__/stand-in-relay.test.ts`: the stand-in issues the new
  verified cases byte for byte (with the option on), and its field rules refuse the new step-4 cases.

#### Deliverables

- [ ] Types and contract readers for C-4 and C-5.
- [ ] The vectors file with the C-10 cases, generated independently and cross-checked.
- [ ] The stand-in states roles when asked.
- [ ] **After the commit is pushed: `afx send architect` the commit hash** (standing order). If a
      review round changes the vectors file, send the new hash and what changed.

#### Acceptance Criteria

- [ ] Every new vector case passes through `contract.ts` with its verdict and named step.
- [ ] Every existing case still passes unchanged.
- [ ] A listing with two coordinators, or with `roles` outside the rule, is `bad-listing`. One
      without `roles` reads as no coordinator.
- [ ] The structural test still finds no other production file speaking the contract.
- [ ] Build and unit tests pass.

#### Test Plan

Unit tests: `peer-contract.test.ts`, `peer-contract-vectors.test.ts`, `stand-in-relay.test.ts`. No
e2e: no Tower behaviour changes yet, because nothing reads the roles.

---

### Phase 2: Grant model: subjects, capabilities, every-architect and registration binding

**Dependencies**: Phase 1 (listing roles, for "the latest listing names a coordinator").

#### Objective

One grant model with a subject (a Tower, or the coordinator role) and a capability (`mail`, `read`,
`read-decisions`). Mail grants gain the `every-architect` scope. A role grant is bound to the
registration it was made under. A person manages all of it with `afx peer grant | revoke | grants`.
Every existing grant keeps its meaning.

#### Files to Create / Modify

- `packages/codev/src/agent-farm/db/schema.ts`: `PEER_SCHEMA` gains everything this project stores,
  in one place:
  - `peer_grants` gains `subject` (`'tower' | 'coordinator'`), `capability`
    (`'mail' | 'read' | 'read-decisions'`) and `registration` (the listing scope
    `'<server URL> <tower id>'` for a role grant, `''` for a Tower grant). For a role grant,
    `peer_tower_id` is `''`. For a read capability, `workspace_path`, `scope`, `architect` and `mode`
    are `''`. The new primary key is
    `(subject, peer_tower_id, capability, workspace_path, scope, architect)`. `registration` is not
    in the key: a person's yes, or `grant --coordinator`, rebinds a stale role grant to the current
    registration instead of adding a second row.
  - `peer_towers.roles` (JSON array, `NOT NULL DEFAULT '[]'`) and `peer_settings.listing_self_roles`
    (JSON array, nullable). These are the latest listing's roles.
  - `peer_settings` columns for the remembered holder: `coordinator_tower_id`, `coordinator_slug`,
    `coordinator_observed_at` and `coordinator_scope` (written from phase 3).
  - `peer_settings` columns for the person's answer: `coordinator_answer`
    (`'allow' | 'deny' | 'grant'`), `coordinator_answered_at` and `coordinator_answer_scope`
    (written from phase 4).
  - The table `peer_coordinator_changes` (`id`, `at`, `from_tower_id`, `from_slug`, `to_tower_id`,
    `to_slug`, `source` = `'statement' | 'listing'`; written from phase 3).
  - `peer_records` gains `query_what`, `answer_size` and `admitted_by` (`'tower' | 'coordinator'`).
    These are written from phases 3, 5 and 6.
- `packages/codev/src/agent-farm/db/migrations.ts`: **migration v25** applies these changes, in one
  transaction.
  - `peer_grants` is rebuilt with `rebuildTable` (v22's helper) only when it lacks `subject`. Every
    existing row is copied as `subject='tower'`, `capability='mail'`, `registration=''`.
  - Each `ADD COLUMN` is gated on `PRAGMA table_info`. The new table comes from the shared text.
  - A database still below v21 gets the new shape from v21's `PEER_SCHEMA`, and v25 then finds the
    columns present and skips them. The v24 comment describes the same interplay.
  - If main has taken v25 by merge time, this migration is renumbered. Its gating is by column
    presence, so renumbering is safe.
- `packages/codev/src/agent-farm/peer/store.ts`:
  - `PeerGrant` and `PeerGrantKey` gain `subject`, `capability` and `registration`.
  - `putGrant`, `removeGrant` and `listGrants` take the new key. `listGrants` gains a filter for
    "Tower X or the role".
  - `writeListing`/`readListing` carry roles. `CachedListing` gains `selfRoles` and per-tower
    `roles`, and `listingCoordinator` is read off the cache.
- `packages/codev/src/agent-farm/peer/peer-list.ts`: `refresh` writes the listing's roles.
- `packages/codev/src/agent-farm/peer/grants.ts`:
  - `GrantSubject = { kind: 'tower'; towerId } | { kind: 'coordinator' }`.
  - `grantCovers` handles `every-architect`: every architect registered in its workspace, never a
    builder, shell or Site Manager, resolved at arrival.
  - `matchGrant(grants, considered, recipient, world, registration)` takes the grants considered for
    a request (check 3 is the caller's) and keeps only `mail` grants, and only role grants whose
    `registration` equals the current one. Hold still wins.
  - New `grantsAllow(grants, capability, registration)` for reads.
  - `resolveGrantTargets` accepts `--architects` (every architect, every workspace) and the read
    flags.
  - `describeGrant` gains a reason a role grant matches nothing ("made under an earlier registration
    of this Tower"), and the subject's words ("the account's coordinator, now mbp" once phase 3
    remembers a holder; until then "the account's coordinator").
- `packages/codev/src/agent-farm/peer/receiver.ts`, `peer/discovery.ts`: call sites move to the new
  `matchGrant` signature. Behaviour for Tower subjects is unchanged (proven by the existing suites).
- `packages/types/src/api.ts`:
  - `PeerGrantScopeName` adds `'every-architect'`.
  - `PeerGrantView` gains `subject`, `capability`, and `coordinatorNow: string | null`. `scope` and
    `mode` become nullable (null for a read capability).
  - `PeerGrantRequest` and `PeerRevokeRequest` gain `coordinator?`, `architects?`, `read?` and
    `readDecisions?`. `tower` becomes optional, and exactly one of `tower` and `coordinator` is
    given.
  - `PeerGrantResponse` and `PeerRevokeResponse` name the subject.
- `packages/codev/src/agent-farm/servers/peer-routes.ts`: grant, revoke and grants accept the new
  subject and capabilities.
  - `grant --coordinator` is refused (`NO_COORDINATOR`, 409) unless the latest listing names a
    coordinator other than this Tower, and its grants are bound to the registration Tower holds.
  - `grant --coordinator` records the person's answer (`'grant'`) in the same transaction. This is
    one of the spec's answers.
  - `revoke` with only `--read` or `--read-decisions` removes those capabilities only. With nothing
    named it removes every grant of the subject.
  - Withdrawal runs in the same transaction as today. `humanApproved` and `NOT_OVER_TUNNEL` apply
    exactly as for Tower grants.
- `packages/sdk/src/tower-client.ts`: request and response types follow (no new method).
- `packages/codev/src/agent-farm/commands/peer.ts`, `packages/codev/src/agent-farm/cli.ts`:
  - `afx peer grant (<tower> | --coordinator) [<address>… | --workspace <name> | --architects |
    --all] [--read] [--read-decisions] [--deliver | --hold] --a-human-explicitly-approved-this`.
  - `afx peer revoke` takes the same subjects and capability flags.
  - `afx peer grants` lists subject, capability and, for mail, recipients and mode, with "matches
    nothing" reasons.

#### Deliverables

- [ ] Migration v25 and the store, matcher, routes and CLI for the grant model.
- [ ] Tests (below).

#### Acceptance Criteria

- [ ] A database copied from today's schema (v24) with Tower grants (every scope, both modes) and
      held remote mail upgrades so that every grant reads back meaning exactly what it meant.
- [ ] An upgraded database holds no role grant.
- [ ] `every-architect` covers each architect of two workspaces, including one registered after the
      grant. It does not cover a builder, a shell or the Site Manager.
- [ ] A Tower grant with `--read` admits no mail. A mail grant carries no read capability.
- [ ] A role grant made under registration R matches nothing once the Tower holds R′, and
      `afx peer grants` says why. A yes or `grant --coordinator` under R′ rebinds it.
- [ ] `grant --coordinator` is refused when the latest listing names no coordinator or names this
      Tower.
- [ ] `afx peer revoke --coordinator --read` removes reads and keeps mail. `afx peer revoke
      --coordinator` removes all of the subject's grants.
- [ ] Every existing peer test passes unchanged.
- [ ] Build and unit tests pass.

#### Test Plan

- `peer-storage-migration.test.ts`: v24 → v25 on a populated database; a fresh install equals an
  upgraded one (schema compared); v20 → latest.
- `peer-grants.test.ts`: the matcher across subjects, capabilities, `every-architect` and
  registration binding.
- `peer-routes-wiring.test.ts` and `peer-commands.test.ts`: grant, revoke and grants over HTTP
  against a temporary database, including the refusals and the human flag.
- Existing suites (`peer-receiver`, `peer-discovery`, `peer-inbox`, `peer-pipeline`, the e2e peer
  files) run unchanged as the "nothing else changes" proof.

---

### Phase 3: The coordinator at the receiving Tower: per-request check, held mail, holder record, discovery

**Dependencies**: Phases 1 and 2.

#### Objective

Mail from the coordinator is admitted by a role grant exactly when its own verified statement says
`coordinator` and `sameOwner` is true (the spec's checks 1 to 4). Held coordinator mail survives
restarts and withdrawal like any held mail. The Tower remembers and logs who holds the role.
Discovery answers from the union of grants and says what may be read.

#### Files to Create / Modify

- `packages/codev/src/agent-farm/peer/receiver.ts`:
  - **Check 3.** The grants considered are the sender's Tower grants plus, when
    `statementRoles(statement)` contains `coordinator`, the role grants bound to the current
    registration. `ReceiverDeps` gains `registration(): string | null`, the listing scope read per
    call.
  - The answer records `admitted_by` (`tower` | `coordinator`).
  - When no grant admits a request, a role grant exists, and the sender is the remembered holder
    whose statement lacks the role, the refusal's `detail` is "Codev Cloud does not name <slug> as
    the account's coordinator" (spec section 9).
  - `remoteMailAllowed` admits a row that arrived from the coordinator (its stored roles) when a role
    grant still covers it under the current registration. It does not require the sender to still
    hold the role. `withdrawRemoteMail` follows.
- `packages/codev/src/agent-farm/db/types.ts`, `db/mailbox.ts`: `MailboxRemoteSender` gains
  `roles?: string[]`, validated by the C-4 rule on write and read. Absent means `[]`, which is every
  row stored before this. An older Tower reading a newer row drops the field, because
  `checkRemoteSender` builds a fresh object. No column is added.
- New `packages/codev/src/agent-farm/peer/coordinator.ts`: the remembered holder.
  - `observeCoordinator(db, observation, scope)` with the spec's ordering rule. Statements are timed
    by `issuedAt`, listings by arrival. An older observation is ignored.
  - A change writes `peer_coordinator_changes` and the `peer_settings` columns in one transaction. A
    listing naming none is recorded as "names no coordinator now".
  - A new registration forgets the memory, as the listing cache is forgotten.
  - `coordinatorNow(db, scope)` serves the displays.
  - **Authorization never reads this module.** A test asserts that `receiver.ts` admits on the
    statement alone.
- Callers of `observeCoordinator`: `receiver.ts` (each verified same-owner statement naming the role,
  before the switch check, so the record stays current while the switch is off) and
  `peer-list.ts` (each listing written).
- `packages/codev/src/agent-farm/peer/discovery.ts`:
  - The grants considered are the same union as check 3.
  - A peer holding only read grants is answered with no addresses.
  - The answer gains `reads` (the reads the asker may make: `site`, `agents`, `decisions`).
  - `answerQuery`'s "no grant at all" refusal counts read grants as grants.
- `packages/codev/src/agent-farm/peer/contract.ts`:
  - `encodeDiscoveryAnswer(addresses, reads)` adds `reads`.
  - `readAnswerBody` reads `reads` when present (a list of names; unknown names are dropped) and
    reports `null` when absent. Older askers drop it, as their reader keeps known fields only.
- `packages/types/src/peer-wire.ts`: `PeerAnswer` (answered) gains `reads?: string[]`.
- `packages/codev/src/agent-farm/peer/sender.ts`, `servers/peer-routes.ts`, `commands/peer.ts`:
  - `PeerShowResponse` gains `reads: string[] | null`.
  - `afx peer show` prints what may be read, or that the peer does not say (an older Tower).
- `packages/codev/src/agent-farm/peer/records.ts`, `peer/surfaces.ts`:
  - The inbound record writes `admitted_by`.
  - `GET /api/peer/log` returns `coordinatorChanges` in the log's window (a new array, so
    `PeerLogEntry` is unchanged for older clients).
  - `afx peer log` interleaves them by time as their own lines ("the account's coordinator is now
    devvm, was mbp").
- `packages/types/src/api.ts`: `PeerLogEntry.admittedBy`, and `PeerLogResponse.coordinatorChanges`.

#### Deliverables

- [ ] Check 3 for mail, held-mail roles, the holder record and log, discovery union and `reads`.
- [ ] Tests (below).

#### Acceptance Criteria

- [ ] A role grant admits a message only with `fromTowerRoles` containing `coordinator` and
      `sameOwner: true`.
- [ ] The same message with `[]`, absent, `["other"]` or `sameOwner: false` is refused `no-grant`,
      stores nothing, and is recorded.
- [ ] Hold wins across a Tower grant (`hold`) and the role grant (`deliver`) for one recipient.
- [ ] When the stand-in gives the role to another Tower, that Tower is admitted and the first is not.
      The change is a line in `afx peer log`. A rename of the coordinator changes nothing.
- [ ] A delayed statement from the former holder, issued before the listing that named the new
      holder arrived, records no change back. It is still admitted or refused on its own statement.
- [ ] Held coordinator mail survives a restart of the receiving Tower and is delivered. After the
      role grants are revoked, it is held for release.
- [ ] Coordinator mail is persisted first and delivered through the render gate under the per-agent
      then per-terminal locks, by the existing delivery path.
- [ ] Discovery under the role grant lists every architect and no builder.
- [ ] Discovery under read-only grants answers with no addresses and with `reads`. An older-asker
      reader (today's `readAnswerBody` shape) drops `reads`.
- [ ] Build and unit tests pass, and the phase's e2e files pass.

#### Test Plan

- Unit: `peer-receiver.test.ts` (check 3 with crafted statements, the mixed-version detail,
  `remoteMailAllowed` with stored roles), new `peer-coordinator.test.ts` (ordering, change log,
  forgetting on re-registration, a structural assertion that authorization does not import
  `coordinator.ts`), `peer-discovery.test.ts` (union, `reads`), `peer-inbox.test.ts` (stored roles
  round-trip).
- E2e: new `peer-coordinator.e2e.test.ts` on the two-Towers harness with the stand-in's designation
  on.
  - The role is moved with `setCoordinator`. A third Tower exists only as a stand-in record whose
    requests are crafted with the stand-in's `forward()`.
  - It covers delivered mail, the `[]`/absent/`sameOwner: false` refusals, the move and its log line,
    hold-wins, and held mail across a Tower restart.

---

### Phase 4: Consent: afx peer coordinator, the question at connect, the reminder and the Peers panel

**Dependencies**: Phases 1 to 3.

#### Objective

A person says yes or no on the machine: at `afx tower connect` (every form), or with `afx peer
coordinator allow` on a machine already connected. A yes turns the switch on and adds the yes bundle
in one transaction, bound to the registration Tower holds. The reminder appears until a person
answers.

#### Files to Create / Modify

- `packages/codev/src/agent-farm/servers/peer-routes.ts`:
  - **`GET /api/peer/coordinator`** makes no cloud call. It returns:
    - the coordinator as last learned (`named` with name and id, `none`, `not-said` for a cloud
      without the designation, or `self`);
    - the registration Tower holds (`serverUrl`, `towerId`);
    - what the role may do here now, from the current-registration role grants, with its sentence;
    - whether and how a person answered under the current registration;
    - the reminder text or `null`.
  - **`POST /api/peer/coordinator`** takes `{ answer: 'allow' | 'deny', humanApproved?,
    registration }`.
    - It is refused over the tunnel (`NOT_OVER_TUNNEL`).
    - It is refused `REGISTRATION_CHANGED` (409) when `registration` is not the one Tower holds now.
    - `allow` needs `humanApproved`. It refreshes the listing within its budget, then refuses when
      the latest listing names no coordinator or names this Tower. In one transaction it turns the
      switch on, adds the missing grants of the bundle (removing nothing), rebinds stale role grants,
      records the answer, and withdraws per today's rule. The switch-change report goes to the cloud
      as `afx peer on` does.
    - `deny` removes every role grant (with withdrawal). It records the answer only with
      `humanApproved`; without it, access is removed and the reminder stays.
- `packages/types/src/api.ts`: `PeerCoordinatorResponse` and `PeerCoordinatorRequest`.
  `PeerStatusResponse` gains `coordinatorReminder: string | null`, so `afx tower status` and
  `codev doctor` need no cloud call. `PeerTowersResponse` and `PeerListedTowerView` mark the
  coordinator and what it may do as coordinator. The panel response inherits these.
- `packages/sdk/src/tower-client.ts`: `getPeerCoordinator()` and `answerPeerCoordinator(request)`.
- `packages/codev/src/agent-farm/peer/cloud-wiring.ts`: after each `auth_ok` stating an available
  relay, one `list.refresh('on-demand')`, within the existing call budget. Its failure is logged and
  does not affect the connection.
- New `packages/codev/src/agent-farm/commands/coordinator-consent.ts`: the question, as a module with
  injected I/O (input stream, output, `isInteractive`), Tower client and listing fetcher.
  - Holds the question text (spec section "What the person sees"), the yes test (`y`/`yes`, any
    case), and the "may do now" sentence for each combination of the three role grants.
  - Implements section 5's table as one ordered decision function, so each row is a unit test.
- `packages/codev/src/agent-farm/commands/tower-cloud.ts`: `towerRegister` gains
  `allowCoordinator` and `denyCoordinator`, used after `writeCloudConfig` and `signalTower`.
  1. Both options together are refused before sign-in, and so is `--allow-coordinator` without
     `--a-human-explicitly-approved-this`.
  2. Read the listing with the new key: a `CloudClient` in the CLI process over the just-written
     registration (`relayStated` false), classified by `contract.ts`.
  3. Check that Tower takes the registration: poll `GET /api/peer/coordinator` every 250 ms for up
     to 10 s until it names the registration just written. A 404 is an older Tower. No answer means
     Tower is not running.
  4. Apply section 5's rows. Exit codes follow the spec (non-zero for the non-interactive case with
     a coordinator named, a refused or failed answer call, or an option that could not be carried
     out).
- `packages/codev/src/agent-farm/cli.ts`:
  - `afx tower connect` (and its hidden `register` alias) gains `--allow-coordinator`,
    `--deny-coordinator` and `--a-human-explicitly-approved-this`.
  - `afx peer coordinator [allow | deny] [--a-human-explicitly-approved-this]`. `allow` at a terminal
    asks the same question. Off a terminal it needs the flag.
  - `afx tower status` prints the reminder (`commands/peer-status.ts`).
- `packages/codev/src/agent-farm/commands/peer.ts`: `peerCoordinator`, `peerCoordinatorAllow` and
  `peerCoordinatorDeny`. `afx peer list` marks the coordinator, says what it may do here, and prints
  the reminder.
- `packages/codev/src/commands/doctor.ts`: an information line (never a failure) from
  `GET /api/peer/status`'s `coordinatorReminder` when Tower runs, and nothing when it does not.
- `packages/codev/templates/tower.html`: the Peers panel marks the coordinator's row, says what it may
  do here, and shows the reminder. Names from the route are text, never markup, as the panel does
  today.
- `packages/codev/src/agent-farm/__tests__/helpers/stand-in-relay.ts`: `POST
  /api/towers/register/redeem` (a test token → a new Tower id, key and slug on the account), so
  connect redeems for real against the stand-in. Only the device sign-in is replaced in tests, by
  mocking `lib/device-sign-in.js` (an external service).

#### Deliverables

- [ ] Routes, SDK methods, the consent module, connect options, `afx peer coordinator`, the reminder
      on `afx tower status`, `afx peer list`, `afx peer coordinator`, `codev doctor` and the panel.
- [ ] Tests (below), including Playwright for the panel.
- [ ] The PR (phase 7) dispatches the Windows workflow: the question reads whether stdin and stdout
      are terminals, which differs on Windows.

#### Acceptance Criteria

- [ ] At an interactive input: `y`, `yes` and `YES` grant; `n`, Enter, `maybe` and end of input do
      not, and leave the switch untouched.
- [ ] Non-interactive: `--allow-coordinator --a-human-explicitly-approved-this` grants;
      `--deny-coordinator` records a no; neither (with a coordinator named) grants nothing, records
      nothing, prints that the Tower is connected, and exits non-zero; `--allow-coordinator` alone and
      both options together are refused before sign-in.
- [ ] Each row of section 5's table behaves as written: no coordinator; this Tower is the
      coordinator; listing unreadable (stand-in down, bodyless 502, two coordinators); older cloud (no
      `roles`, no relay); Tower not running; an older Tower; whole bundle present; partial bundle.
- [ ] When Tower is not running at connect, nothing is asked or recorded, and the reminder appears
      once Tower runs.
- [ ] An answer naming a registration Tower does not hold is refused; nothing is granted, and connect
      exits non-zero naming `afx peer coordinator allow`.
- [ ] Re-registration with a new Tower id asks again. `--reauth` does not.
- [ ] A Tower upgraded with today's state shows the reminder on all five surfaces.
- [ ] After `afx peer coordinator allow` by a person, coordinator mail is accepted. After
      `afx peer coordinator deny` with the human flag, the reminder is gone. Without the flag, access
      is removed and the reminder stays.
- [ ] Partial role grants (`grant --coordinator --read` only): connect prints "may read this Tower;
      may not message it or read decisions" and asks. A yes adds the two missing grants. That grant
      alone counts as an answer.
- [ ] Every coordinator message names what it may do now, for each combination of the three role
      grants.
- [ ] One listing call per connect stating a relay (stand-in call counter).
- [ ] The panel's reminder and coordinator row are verified in Playwright.
- [ ] Build and unit tests pass, and the phase's e2e and Playwright files pass.

#### Test Plan

- Unit: new `coordinator-consent.test.ts` (each table row, the yes test, the sentences);
  `peer-routes-wiring.test.ts` (`/api/peer/coordinator` GET/POST: the human flag, tunnel refusal,
  registration mismatch, one transaction (a failure leaves no partial bundle), deny with and without
  the flag); `peer-commands.test.ts` (`afx peer coordinator`, `afx peer list` lines);
  `peer-cloud-wiring.test.ts` (the refresh after `auth_ok`); a doctor unit test of the information
  line; `air-2108-connect-options.test.ts` (extended: the new connect options reach `towerRegister`).
- E2e: new `peer-connect.e2e.test.ts`. `towerRegister` runs in process through the harness's CLI
  runner against the stand-in (real redeem, real listing) and a scratch Tower. The scratch Tower
  starts on a v24-shaped database for the upgrade case. It covers yes, no, non-interactive, not
  running, registration mismatch, re-registration vs `--reauth`, and the reminder via `afx tower
  status` and `codev doctor` against the scratch Tower.
- Playwright: `e2e/peers-panel.test.ts` (extended): coordinator row, what it may do, the reminder,
  through `playwright.peers.config.ts` with the panel route mocked, as the existing cases do.

---

### Phase 5: Reads at the receiving Tower: projections, bounds, pages, capabilities and deadline

**Dependencies**: Phases 2 and 3 (capabilities, the grant union, `admitted_by`).

#### Objective

A Tower answers the `site`, `agents` and `decisions` reads from allowlisted, bounded projections,
paged under the 64 KiB cap, to a peer holding the capability. It answers its own local command from
the same projection.

#### Files to Create / Modify

- New `packages/types/src/peer-reads.ts` (exported from `src/index.ts`):
  - the read names (`site`, `agents`, `decisions`) and the capability each needs (`read`, `read`,
    `read-decisions`);
  - the shapes `PeerSiteRead`, `PeerAgentsRead` and `PeerDecisionsRead`, exactly section 6's fields
    under today's names (`siteManager: { state, since }`);
  - each shape's field list as `as const` data (the allowlist that the projection fills and the
    validator checks);
  - the bounds table as constants;
  - the page envelope `{ v, outcome: 'answered', read, next, unlisted, <read>: … }`, `continued` and
    `restarted`;
  - the query payload `{ sentAt, what, workspace?, page? }`.
- `packages/types/src/peer-wire.ts`:
  - `PeerQueryPayload.what` widens to `'addresses' | PeerReadName`, with `workspace?` and `page?`.
  - `PeerReceiverRefusalReason` adds `busy` (read refusals only).
- `packages/codev/src/agent-farm/peer/contract.ts`:
  - `encodeQueryPayload(sentAt, read?)` and `readQueryPayload` take the new `what` values, a
    `workspace` that is an address component, and a `page` of at most 512 base64url characters.
    Anything else is `malformed`.
  - `encodeReadAnswer(page)` checks the cap and throws past it, as `encodeAnswerJson` does.
  - `encodeReceiverAnswer` allows `retryAfterSec` with `busy`.
  - `readAnswerBody` accepts `busy` with `retryAfterSec`.
- New `packages/codev/src/agent-farm/peer/reads.ts`, one module for both halves so they cannot
  drift:
  - **Projection.** `projectSite(SiteStatus)`, `projectAgents(SiteAgentsReport)` and
    `projectDecisions(SiteDecisionsReport)`.
    - Each fills section 6's fields one by one from the local read. Shells are dropped from
      `agents[]`.
    - `unreadable` is derived from `error !== null`.
    - Architects are ordered `main` first, then by name; builders by id; workspaces by `path` in byte
      order.
    - `askedAt` comes from `stamp.instant`.
  - **Cleaning and bounds.** Excluded code points are removed from every string (the list from
    `contract.ts`). A question or ruling longer than 1 000 code points is cut to 999 plus "…".
    Workspaces and volumes with paths over 1 024 bytes are left out and counted in `unlisted`.
    Values outside their bound are dropped by field rule, so a value never leaves outside its bound.
  - **Pages.** `pageRead(read, projection, { workspace, cursor })` puts as many whole entries in a
    page as fit under 65 536 bytes. Workspaces are the entries. Within a workspace the inner entries
    are its agents (`site`), its architects then builders (`agents`), or its items (`decisions`). A
    workspace whose inner entries do not all fit is split and continues on the next page with
    `continued: true`.

    Putting the `site` read's agents inside their workspace as its inner entries is this plan's
    reading of "agents stay with their workspace": they never leave their workspace, and a workspace
    with very many agents can still split, so every page makes progress. Reviewers please check this
    reading.

    The `site` read's machine-wide fields are on every page. Its per-workspace lists (`workspaces`,
    `memory.byWorkspace`, each volume's `workspaces`) hold only that page's workspaces.
  - **Cursor.** base64url of a compact JSON, at most 512 characters:
    - the read and a short hash of the `workspace` filter (a mismatch is `malformed`);
    - the last workspace, written whole when its path is at most 200 bytes, otherwise as a 160-byte
      prefix plus a 16-byte SHA-256;
    - the last architect or builder, in the same form with 64/48-byte limits;
    - for `decisions`, the item's position and the first 16 bytes of the file's SHA-256.

    Resume continues after the named entry in the current order. If a long-path workspace was
    removed between pages, the read continues after the first entry whose path's prefix is greater
    than the stored one. Only another workspace that shares a 160-byte prefix with the removed one
    can be skipped, which the spec's "a workspace changed between pages may not be seen" already
    covers.

    A changed decisions file restarts that workspace's items with `restarted: true`. A cursor that
    does not parse is `malformed`.
  - **Asker validation**, used by phase 6: `validateReadPage(read, body)` checks every listed field
    for presence, type and bound, booleans for `continued` and `restarted`, and no excluded code
    point. It returns the first field that does not fit, never its value. Unknown fields are dropped.
- `packages/codev/src/agent-farm/peer/discovery.ts` (query answering) and `peer/receiver.ts`:
  1. Steps 10 to 12 as today, with the new payload reader.
  2. The grant union. For a read, `grantsAllow(capability)`. Without it, refuse `no-grant` with
     `detail` naming the capability.
  3. Take the shared query limit (so a `busy` answer counts against it).
  4. Build within `min(4 000 ms, answerBy − now)`, reusing receiver.ts's `settlesWithin`; past that,
     refuse `busy` with `retryAfterSec`.
  5. A `workspace` matching nothing is refused `no-such-agent` with that said in `detail`.

  The query path becomes async for reads. `ReceiverDeps` gains `reads: { site(), agents(),
  decisions() }`, wired in `servers/tower-tunnel.ts` to the same `readSiteStatus` /
  `siteAgentsReport` / `readSiteDecisions` calls the `/api/site*` routes make.
- `packages/codev/src/agent-farm/peer/records.ts`: the inbound record writes `query_what`,
  `answer_size` and `admitted_by`.
- `packages/codev/src/agent-farm/servers/peer-routes.ts`:
  - **`GET /api/peer/read?read=site|agents|decisions[&workspace=<name>]`**, without `tower`: this
    Tower's own projection, whole (no cap applies locally). The `tower` parameter comes in phase 6.
  - The route deps gain the same three reads.
- `packages/codev/src/agent-farm/servers/tower-tunnel.ts`: wire the reads. Test-only
  `AF_TEST_PEER_READ_DELAY_MS`, honoured only under `NODE_ENV=test` and validated as
  `AF_TEST_PEER_BACKOFF_MS` is, delays a read for the deadline e2e.
- `packages/types/src/api.ts`: `PeerLogEntry.read` and `answerSize`.

#### Deliverables

- [ ] Shared read shapes and bounds, projections, pages and cursors, the receiving Tower's read
      answers, records, and the local read route.
- [ ] Tests (below).

#### Acceptance Criteria

- [ ] Each read's answer has exactly section 6's keys (recursive key-set comparison against the
      `codev-types` allowlists).
- [ ] With sentinel strings in every non-allowlisted source field, none appears in any answer: harness
      `plan`/`reason`/`error`, Site Manager `reason`/`harness`/`address`, `issueTitle`, `planPhases`
      titles, `needsInput` summaries, decision `bodyMarkdown`/`options`/`qa`/the ruled section, and
      every `*Reason`.
- [ ] Excluded code points in a workspace name and a question are removed.
- [ ] A question of 1 200 code points arrives cut to 1 000 code points, ending in "…".
- [ ] A workspace path over 1 024 bytes is not listed and is counted in `unlisted`.
- [ ] For a Tower with enough workspaces to pass 65 536 bytes, for each read:
  - no page exceeds the cap;
  - the pages join to the local projection exactly;
  - a split workspace is marked `continued`.
- [ ] One workspace whose decisions alone pass the cap arrives in consecutive pages of whole items.
      A file edited between pages restarts that workspace, marked `restarted`. A forged or stale
      cursor is refused `malformed`.
- [ ] `read` without `read-decisions` answers `site` and `agents` and refuses `decisions`;
      `read-decisions` alone does the reverse. A Tower grant with `--read` answers reads for that
      Tower only.
- [ ] A read that cannot be built in time is refused `busy` with `retryAfterSec` within the 5-second
      deadline, never left to a cloud 504.
- [ ] The eleventh query from one peer in a minute, read or discovery, is refused `rate-limited` with
      `retryAfterSec`.
- [ ] Every inbound read is recorded with its read name, outcome, size and admitting subject, and
      never its content.
- [ ] Build and unit tests pass, and the phase's e2e files pass.

#### Test Plan

- Unit:
  - new `peer-reads.test.ts`: projection key sets, sentinels, bounds, cleaning, ordering, pages
    against synthetic large reports, cursors (round-trip, forged, stale, filter mismatch, long-path
    hashing), and decisions restart;
  - `peer-contract.test.ts`: the payload reader and `busy`;
  - `peer-discovery.test.ts` / `peer-receiver.test.ts`: capability checks, shared limit, deadline
    with an injected slow read and a fake clock, `no-such-agent`;
  - `peer-routes-wiring.test.ts`: the local read route.
- E2e: new `peer-reads.e2e.test.ts`.
  - **Answers.** Two scratch Towers. Raw read queries are crafted through the stand-in's `forward()`
    (the asker CLI is phase 6). It checks answered reads and their exact key sets, and the capability
    refusals.
  - **Sentinels.** Sentinels are planted where a scratch Tower can hold them: an inert agent's
    terminal output, a transcript file under the scratch `HOME`, a mailbox body, an outbox body, a
    decision body, a builder's issue title and plan phase titles in its `status.yaml`. The test
    greps every answer's bytes for them.
  - **Deadline.** `AF_TEST_PEER_READ_DELAY_MS` produces `busy`.
  - **Pages.** Enough registered workspaces to page.
- **Measurement**: the e2e logs the elapsed time to build each read on a scratch Tower with its
  workspace count, and asserts every page's byte size ≤ 65 536.

---

### Phase 6: Reads from the asking Tower: paging, strict validation and the afx site commands

**Dependencies**: Phase 5.

#### Objective

An agent reads another of its owner's Towers with the same commands and shapes it uses locally.

#### Files to Create / Modify

- `packages/codev/src/agent-farm/peer/contract.ts`: `classifyRelayAnswer` gains
  `context.expect: 'addresses' | PeerReadName`.
  - For a read it checks the envelope: `read` equals what was asked, `next` is null or a cursor,
    `unlisted` is an integer, and the read's object is a plain object.
  - It passes the object on unvalidated for `reads.ts`. An envelope that does not fit is
    `tower-error`, as today.
- `packages/codev/src/agent-farm/peer/sender.ts`: `Sender.read(tower, read, workspace)`.
  - Uses `show()`'s name checks, state checks and registration-changed check.
  - Makes one query per page, follows `next`, and validates each page with `validateReadPage`. A page
    that does not fit refuses the whole read, naming the field.
  - Joins pages: continued workspaces merge, and a restarted workspace replaces what was held.
  - Records each page outbound with `query_what` and `answer_size`.
  - After a first page, a refusal returns what it has with `complete: false` and the reason.
  - Refusal words are `show()`'s, plus:
    - a missing capability names the command on the other Tower: `On buildbox: afx peer grant mbp
      --read`, or `afx peer coordinator allow` when this Tower holds the role per its own latest
      listing;
    - `malformed` from a receiver is "buildbox could not read this request: its Codev is probably
      older than remote reads. Upgrade Codev on buildbox.";
    - `busy` is "buildbox is too busy to answer this read now (busy); ask again in N seconds".
  - `owner@tower` is refused as stage 3. This Tower's own name reads locally.
- `packages/codev/src/agent-farm/servers/peer-routes.ts`: `GET /api/peer/read` with `tower`
  returns the joined read plus `remote: { tower, readAt, pages, complete }`, and on an incomplete
  read the refusal's reason and message. A first-page refusal is `REMOTE_REFUSED`, as `show` is.
- `packages/types/src/api.ts`: `PeerReadResponse` (the read's object, `remote?`, `incomplete?`).
- `packages/sdk/src/tower-client.ts`: `getPeerRead({ read, tower?, workspace? })`. The timeout allows
  the listing plus ten relay calls, because the receiving Tower answers at most ten queries a minute
  per peer, so a longer read ends incomplete by rate limit.
- `packages/codev/src/agent-farm/commands/site.ts`, `packages/codev/src/agent-farm/cli.ts`:
  - `afx site [--tower <tower>] [--workspace <name>] [--json]`, and the new subcommands `afx site
    agents [...]` and `afx site decisions [...]` (commander 12: the parent keeps its action).
  - `renderSiteStatus` takes a view in which every field the read leaves out is optional, so local
    and remote use the same renderer, and fields that are not read are not printed.
  - New `renderSiteAgents` lists "Waiting at a gate" first. New `renderSiteDecisions`.
  - A line names the Tower and when it was read, and each page's time when the pages differ by more
    than a minute.
  - `--json` prints the read object, plus `remote` when remote. The local `afx site --json` is
    unchanged.
  - Exits non-zero on any refusal or incomplete read.

#### Deliverables

- [ ] The asker, the route with `tower`, the SDK method, the three commands and their renderers.
- [ ] Tests (below).

#### Acceptance Criteria

- [ ] `afx site agents --json` and `afx site decisions --json` print the same object locally and,
      with `--tower`, remotely, apart from `remote`.
- [ ] `afx site --tower` uses the same renderer as `afx site`.
- [ ] An answer with a listed field missing, of the wrong type, out of bounds, or holding an excluded
      code point is refused whole, naming the field and not its value. An unknown field is dropped
      from both outputs.
- [ ] A page refused midway (the stand-in rate-limits the second page) prints the first page, says
      the read is incomplete and why, and exits non-zero; `--json` has `remote.complete: false`.
- [ ] An older receiver (a `what` it does not know) produces the "probably older" message and a
      non-zero exit. Offline, cloud unreachable, rate limited and switch off are refused, never held.
- [ ] A capability refusal names the command for each case (Tower grant, coordinator).
- [ ] `--workspace` naming nothing is refused `no-such-agent`.
- [ ] Every outbound read is recorded with its read name, outcome and size.
- [ ] Build and unit tests pass, and the phase's e2e files pass.

#### Test Plan

- Unit:
  - `peer-sender.test.ts`: paging, joining, `restarted`, validation failures, every refusal's words,
    against a fake cloud client;
  - `peer-contract.test.ts`: the read envelope;
  - a new `site-commands.test.ts`: renderer reuse (a spy on `renderSiteStatus`), JSON shapes, exit
    codes, and commander parsing of `afx site`, `afx site --tower x` and `afx site agents`.
- E2e: `peer-reads.e2e.test.ts` (extended to the asking side):
  - real two-Tower reads through the CLI runner;
  - local equals remote for `agents` and `decisions`;
  - forged answers from the stand-in (a field out of bounds, an excluded code point, an unknown field)
    are refused or dropped;
  - a midway rate limit gives an incomplete read;
  - a receiver stub that refuses an unknown `what` gives the "probably older" message.

---

### Phase 7: Docs, skills and role files in both trees, and the end-to-end walkthrough

**Dependencies**: Phases 1 to 6.

#### Objective

People and agents are taught the new commands, and agents are told the coordinator question is a
human's. The spec's headline paths are proven end to end on scratch Towers.

#### Files to Create / Modify

- Skills (four identical copies, kept identical): `.claude/skills/afx/SKILL.md`,
  `.codex/skills/afx/SKILL.md`, `codev-skeleton/.claude/skills/afx/SKILL.md` and
  `codev-skeleton/.codex/skills/afx/SKILL.md`. They teach `afx peer coordinator`, `--coordinator`,
  `--read`, `--read-decisions`, `--architects`, `afx site --tower`, `afx site agents` and
  `afx site decisions`. They state that answering the question, passing `--allow-coordinator`, and
  running `afx peer coordinator allow` are a human's acts, never an agent's.
- Role files: `codev/roles/architect.md`, `codev/roles/builder.md` and their `codev-skeleton/roles/`
  copies get the same human-only rule beside the existing `afx peer on` / `afx peer grant` line.
- Command reference: `codev/resources/commands/agent-farm.md` and
  `codev-skeleton/resources/commands/agent-farm.md`.
- `CLAUDE.md` and `AGENTS.md` (byte-identical), `codev/templates/CLAUDE.md` and `AGENTS.md`, and
  `codev-skeleton/templates/CLAUDE.md` and `AGENTS.md`. These are touched only where they list the
  human's peer acts (the cross-Tower row), to add the coordinator answer. This keeps the identity
  tests green.
- `codev/resources/arch.md` (Agent Farm Internals: messaging between Towers): the role grant, the
  capabilities, reads as queries, and pages. Routed per Spec 987 at review; the hot tier is
  unchanged unless review decides otherwise.
- New `packages/codev/src/agent-farm/__tests__/peer-coordinator-walkthrough.e2e.test.ts`:
  1. **Fresh machine, yes.** A scratch Tower connects with a yes while the stand-in names the other
     Tower as coordinator. With no further command, the coordinator's message to
     `afx://<tower>/<workspace>:architect` is delivered and its `site`, `agents` and `decisions`
     reads are answered.
  2. **Fresh machine, no.** The same with a no: the switch stays off, and mail and reads are refused
     `remote-off`.
  3. **Already connected.** A Tower upgraded on a v24-shaped database refuses as before, shows the
     reminder, and accepts after `afx peer coordinator allow`.
  4. **Revoke and off.** `revoke --coordinator --read` stops reads and keeps mail; `revoke
     --coordinator` stops both; `afx peer off` refuses everything and keeps the grants.
  5. **Mixed versions.** Each row of section 9's table: the stand-in without the designation; a
     receiving Tower that refuses an unknown `what`; and the CLI newer than its running Tower (missing
     routes → the restart message).

#### Deliverables

- [ ] Docs in both trees, the walkthrough e2e, and the doc tests green.

#### Acceptance Criteria

- [ ] The four skill copies are identical.
- [ ] CLAUDE.md equals AGENTS.md, and each template pair is identical.
- [ ] A repository-wide grep finds no doc teaching `afx peer grant` or `afx tower connect` without the
      new human-only rule where that rule applies.
- [ ] The walkthrough passes all five paths.
- [ ] The doc tests (`templates.test.ts`, `spec-1280-measurement-instrument.test.ts`,
      `framework-ref-audit.test.ts`, `bugfix-1902-prompt-sweep.test.ts`) pass.
- [ ] Build and unit tests pass, and every e2e file of this project passes.

#### Test Plan

The walkthrough e2e, the doc tests above, and a final run of the whole peer suite (unit and e2e, at
most 3 workers, in the background).

---

## Success Criteria → Tests

| Spec success criterion | Decisive test (file) | Phase |
|---|---|---|
| Fresh machine, yes | walkthrough path 1 (`peer-coordinator-walkthrough.e2e.test.ts`) | 7 |
| Fresh machine, no (no, Enter, end of input) | `coordinator-consent.test.ts`; walkthrough path 2 | 4, 7 |
| Non-interactive | `coordinator-consent.test.ts`; `peer-connect.e2e.test.ts` | 4 |
| Already connected, upgraded (reminder on all five surfaces; allow; deny) | `peer-connect.e2e.test.ts`; `peers-panel.test.ts` (Playwright); walkthrough path 3 | 4, 7 |
| The role, per request; role moves; log line | `peer-receiver.test.ts`; `peer-coordinator.e2e.test.ts` | 3 |
| Bound to the registration; answer naming another registration refused | `peer-grants.test.ts`; `peer-routes-wiring.test.ts`; `peer-connect.e2e.test.ts` | 2, 4 |
| Tower not running at connect | `coordinator-consent.test.ts`; `peer-connect.e2e.test.ts` | 4 |
| Only a person silences the reminder | `peer-routes-wiring.test.ts` (deny with and without the flag) | 4 |
| Capabilities (read vs mail vs read-decisions, refusal naming the command, recorded both sides) | `peer-grants.test.ts`; `peer-reads.test.ts`; `peer-sender.test.ts`; `peer-reads.e2e.test.ts` | 2, 5, 6 |
| Never read (sentinels; exact key sets) | `peer-reads.test.ts` (every source field); `peer-reads.e2e.test.ts` (scratch-Tower sources) | 5 |
| Strict asker | `peer-sender.test.ts`; `peer-reads.e2e.test.ts` (forged answers) | 6 |
| Same shape (JSON; same renderer) | `site-commands.test.ts`; `peer-reads.e2e.test.ts` | 6 |
| Deadline (`busy`, never a 504) | `peer-receiver.test.ts`; `peer-reads.e2e.test.ts` (`AF_TEST_PEER_READ_DELAY_MS`) | 5 |
| Pages (cap, join, split, decisions restart, midway refusal) | `peer-reads.test.ts`; `peer-reads.e2e.test.ts` | 5, 6 |
| Limits and record | `peer-discovery.test.ts`; `peer-reads.e2e.test.ts`; `peer-commands.test.ts` (log lines) | 3, 5, 6 |
| Revoke and off | `peer-routes-wiring.test.ts`; walkthrough path 4 | 2, 7 |
| Mixed versions (each row of section 9) | `peer-contract.test.ts`; `peer-receiver.test.ts`; walkthrough path 5 | 1, 3, 7 |
| Nothing else changes | every existing peer suite, unchanged; `peer-storage-migration.test.ts` | 2 onward |
| Mailbox rules | `peer-coordinator.e2e.test.ts` (persist-first, delivered through the gate) | 3 |
| Isolation and docs | core/sdk boundary tests; phase 7's doc tests and identity checks | all, 7 |
| Browser | `e2e/peers-panel.test.ts` via `playwright.peers.config.ts` | 4 |

## What is atomic, and what survives a restart

- **Migration v25** runs in one transaction: a failure leaves neither the rebuilt table, the columns,
  nor the marker.
- **A yes** (connect or `afx peer coordinator allow`) runs in one transaction: switch on, missing
  role grants added, stale ones rebound, the answer recorded, and held mail withdrawn per today's
  rule. A failure grants nothing. The switch-change report to the cloud is sent after the commit,
  as `afx peer on` does it.
- **A deny or revoke** removes the grants and withdraws held mail in one transaction (today's
  pattern).
- **A change of holder** writes the remembered holder and its change row in one transaction.
- **What survives a restart.** Role grants, answers, the remembered holder, the change log, held
  mail with its roles, and the record all live in `global.db`. Read cursors are stateless, so a page
  asked after a restart resumes. The query limit stays in memory, as today.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| Review changes the vectors after the hash went to the architect | Medium | Medium | Send the new hash with what changed. The vectors are generated independently and cross-checked before the first push |
| Main lands another migration numbered v25 before merge | Medium | Low | Merge main before the PR. The migration is gated on column presence, so renumbering is safe. The migration test covers v24 → latest |
| #2126 (the rename) merges mid-project | High | Low | Merge main and apply its map to this branch's additions, as the architect directs. The wire value is renamed only if that happens before this PR |
| Rebuilding `peer_grants` loses or changes a grant | Low | High | `rebuildTable` copies every row by column name in one transaction. The migration test compares every grant's meaning before and after on a populated v24 database |
| A large read misses the 4-second deadline on a loaded machine | Medium | Low | `busy` with `retryAfterSec`. The local reads are already cached (decisions by mtime, harnesses in the background). The e2e measures the build time |
| The long-path cursor fallback skips a workspace changed between pages | Very low | Low | Only a removed workspace whose path shares a 160-byte prefix with another can cause it. Documented; the spec already allows changes between pages |
| `site`-read agents treated as inner entries reads the spec differently than intended | Low | Low | Flagged for reviewers in phase 5. Every page still makes progress |
| TTY detection differs on Windows | Medium | Medium | Injected `isInteractive` in tests; the on-demand Windows workflow dispatched on the PR |
| An agent passes `--allow-coordinator` or answers the question | Low | High | The option needs the human flag; the question is asked only at a terminal; skills and role files forbid it (phase 7). The same convention as `afx peer grant` |
| Paged reads exhaust the query limit for an overseeing agent | Low | Low | Realistic machines fit one page. A midway rate limit is reported as incomplete, never silently truncated |

## Documentation Updates

Phase 7: the afx skill (four copies), the role files and command reference in `codev/` and
`codev-skeleton/`, the cross-Tower lines of CLAUDE.md/AGENTS.md and their templates, and
`codev/resources/arch.md`. Hot-tier changes (`arch-critical.md`, `lessons-critical.md`) are decided
at review, per Spec 987's routing.
