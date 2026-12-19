# Plan: Remote messaging reaches the Machine Manager

**Specification**: [codev/specs/2105-remote-messaging-the-machine-m.md](../specs/2105-remote-messaging-the-machine-m.md)

## Executive Summary

The spec's design is fixed and its three carrying choices are taken: an older receiving Tower is
told apart by its answer (Approach 1a); a coordinator's earlier yes is carried by one data
migration (2a); discovery states the Machine Manager in a new top-level field (3a). No wire
version, no cloud change, no table shape change.

The work goes in the order the path is built, so every phase builds, passes its tests, and leaves
nothing half-wired:

1. **Grants**: the `manager` scope, the coordinator's bundle and words, the data migration. A
   person can grant and revoke it; nothing is delivered yet (the receiver still refuses the
   payload at step 12, as before).
2. **The receiving Tower** reads the Machine Manager address in a payload, admits mail to its own
   Machine Manager under a `manager` grant, delivers it through the mailbox, re-checks held mail,
   frames it, and states `manager` in its discovery answers.
3. **The sending Tower** lets architects and the Machine Manager send to `afx://<tower>/manager`,
   lets the Machine Manager send to remote architects, refuses builders, maps an older receiver's
   answer to `peer-too-old`, and reads `manager` in `afx peer show`.
4. **The words agents read**: the Machine Manager's role text, the afx skill (four copies) and the
   command reference (two trees).
5. **Two-Tower proof**: the end-to-end suite on two trial Towers and the stand-in relay.

The gate work (merge `main`, regenerate the skill hash, renumber the migration if a sibling took
37, the going-back check, the Peers panel screenshots and the dashboard browser suite) is in the
Review phase, listed under Documentation Updates and the phase 5 notes.

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "grants", "title": "Machine Manager grants, the coordinator's access and the data migration"},
    {"id": "receiver", "title": "Receiving Tower delivers to its Machine Manager and states it in discovery"},
    {"id": "sender", "title": "Sending Tower writes to and from a Machine Manager, peer-too-old, peer show"},
    {"id": "words", "title": "Machine Manager role text, afx skill and command reference"},
    {"id": "e2e", "title": "Two-Tower end-to-end proof"}
  ]
}
```

## Phase Breakdown

### Phase 1: Machine Manager grants, the coordinator's access and the data migration

**Dependencies**: None

#### Objective

`afx peer grant <tower> manager [--hold]` and `afx peer revoke <tower> manager` work for a Tower
and for `--coordinator`; no other scope covers the Machine Manager; the coordinator's bundle and
every display of its sentence include the Machine Manager; an earlier yes is carried by migration
v38.

#### Files to Create / Modify

- `packages/types/src/api.ts`: `PeerGrantScopeName` gains `'manager'`; doc of `workspacePath`
  (`null` for `manager` too).
- `packages/codev/src/agent-farm/peer/store.ts`: `PEER_GRANT_SCOPES` gains `manager`;
  `TOWER_WIDE_SCOPES` gains it (no workspace, no architect); the scope doc table.
- `packages/codev/src/agent-farm/peer/grants.ts`:
  - `GrantRecipient` becomes a union: today's workspace recipient, or
    `{ kind: 'machine-manager' }` (no workspace, no name).
  - `grantCovers`: a `manager` grant covers exactly the Machine Manager recipient; every other
    scope, `all` included, never covers it.
  - `targetOfAddress`: `manager` (bare, no tower) resolves to `{ scope: 'manager', workspacePath:
    null, architect: null }` instead of `NOT_GRANTABLE`; `GRANTABLE` words gain "this Tower's
    Machine Manager (manager)".
  - `describeGrant`: `manager` reads back as recipient `manager` (the Machine Manager), and its
    `matchesNothing` is `null` whatever the Machine Manager's state (only a stale role grant
    matches nothing), so `consent.ts`'s `applyingRoleGrants` keeps it and the sentence does not
    change when the Machine Manager stops.
  - Header table: the sixth scope.
- `packages/codev/src/agent-farm/peer/coordinator-access.ts`: `COORDINATOR_BUNDLE` gains role,
  mail, `manager`, `deliver`.
- `packages/codev/src/agent-farm/peer/consent.ts`: `messageWords` for `manager`; `coordinatorMay`
  composes `may.message` by the spec's three-step rule (O, M, merged or `O and M`).
- `packages/codev/src/agent-farm/peer/coordinator-words.ts`: `ALLOW_CONFIRMATION` says "every
  architect and the Machine Manager here".
- `packages/codev/src/agent-farm/cli.ts`: `afx peer coordinator allow` description; `afx peer
  grant` description names `manager`; `--all`'s help unchanged.
- `packages/codev/src/agent-farm/commands/peer.ts`: grant/revoke words where they list what a
  grant can name, if any repeat `GRANTABLE`'s list (checked by grep for "front door" / "--architects").
- `packages/codev/src/agent-farm/servers/peer-routes.ts`: no logic change expected (grant and
  revoke are generic over targets; `roleHasDefault` stores the bundle first). Verified by test.
- `packages/codev/src/agent-farm/db/migrations.ts`: `GLOBAL_CURRENT_VERSION` 37 → 38; migration
  v38 as the spec states. `peer_grants`' primary key is (subject, peer_tower_id, capability,
  workspace_path, scope, architect), without `registration`, so the role has at most one
  `every-architect`, one `all` and one `manager` row. The body, in one transaction with its marker:
  read the role's mail rows with scope `every-architect` or `all`; if none, or a role `manager` row
  exists, write nothing; else take the registration of the most recently updated of them, and among
  the sources under that registration the mode (hold if any holds), the earliest `created_at` and
  the latest `updated_at`; insert one row with `INSERT OR IGNORE` (the key makes a second insert a
  no-op, so the body is idempotent by itself, not only by the marker); log the count written (0 or
  1). Kept as a named function (`mirrorCoordinatorManagerGrant(db)`) so its test runs the body
  twice.
- `packages/codev/src/agent-farm/peer/store.ts`: the throw text at the tower-wide check names the
  third tower-wide scope.
- `packages/codev/src/agent-farm/db/schema.ts`: only the comment on `peer_grants.scope`, if it
  lists the values (no DDL change).

Tests:
- New `packages/codev/src/agent-farm/__tests__/spec-2105-grants.test.ts`: the matcher (manager
  covers only the Machine Manager; `all`, `every-architect`, `architects`, `front-door`,
  `architect` never cover it; hold wins across subjects), `resolveGrantTargets` (`manager` alone,
  beside an address, `afx://x/manager` refused as leaving this Tower, a builder still
  `NOT_GRANTABLE`), `describeGrant`, the store round trip of a `manager` row, the coordinator
  bundle, the four composition sentences word for word, `roleHasDefault` revoke of `manager`
  storing the bundle first (through the route handler as `peer-routes-wiring.test.ts` drives it).
- New `packages/codev/src/agent-farm/__tests__/spec-2105-migration.test.ts`: scenario 13 on a
  database built at v36 and run through `runGlobalMigrations` (the harness
  `spec-2178-migration.test.ts` uses), plus `mirrorCoordinatorManagerGrant` run twice.
- `describeGrant` of a `manager` grant: `matchesNothing` null with the Machine Manager off or
  absent (the world has no say), non-null only for a stale role grant.
- Updated: `peer-grants.test.ts`, `spec-2041-peer-seam.test.ts` (the `NOT_GRANTABLE` assertion
  becomes a grant), `peer-coordinator.test.ts`, `spec-2402-rule.test.ts` and every other file that
  asserts the bundle's may sentence (14 files found by grep for "every architect here and read this
  Tower"), `coordinator-consent.test.ts` for `ALLOW_CONFIRMATION`, the migration-version assertions
  (`send-architect-identity.test.ts`, which asserts the source text `GLOBAL_CURRENT_VERSION = 36`;
  `spec-2410-migration-v36.test.ts`, which asserts the current version equals its step; and any
  other found by grep for `GLOBAL_CURRENT_VERSION`), and
  `packages/codev/src/agent-farm/__tests__/e2e/peers-panel.test.ts` fixtures that carry the bundle
  sentence.

#### Deliverables

- [ ] The `manager` scope in types and store; grants, revoke and readback.
- [ ] The bundle's fourth grant and the composed may sentence everywhere it is printed.
- [ ] Migration v38 with its log line.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] Success criteria (spec): never widened; revoke alone; the migration criterion; the coordinator
      words criterion; no shape change and the version 37 → 38.
- [ ] `npm run build` and `npm test -- --exclude='**/e2e/**'` pass.

#### Test Plan

Unit tests above. Manual: none (nothing is delivered yet).

### Phase 2: Receiving Tower delivers to its Machine Manager and states it in discovery

**Dependencies**: Phase 1

#### Objective

A Tower of this version admits a message addressed `{ "kind": "machine-manager" }` under a
`manager` grant, delivers it to its Machine Manager through the mailbox and render gate, holds it
or refuses it exactly as the spec says, re-checks held mail, frames it with the reply line, reads a
Machine Manager sender, and states `manager` in every discovery answer.

#### Files to Create / Modify

- `packages/types/src/peer-wire.ts`: `PeerWireMachineManager = { kind: 'machine-manager' }`;
  `PeerMessagePayload.to: PeerWireAddress | PeerWireMachineManager` and `from:
  PeerWireSenderAddress | PeerWireMachineManager | null`. `PeerWireAddress` itself is unchanged, so
  `PeerDiscoveredAddress` can never carry the Machine Manager. The `answered` answer gains
  `manager?: PeerDiscoveredManager` (`{ reach: 'yes'; live: boolean } | { reach: 'no'; reason:
  'no-grant' | 'no-such-agent' }`).
- `packages/codev/src/agent-farm/peer/contract.ts`:
  - `readMessagePayload`: `to` or `from` exactly `{ "kind": "machine-manager" }` fits; the
    `site-manager` refusal stays, with the corrected `RETIRED_MACHINE_MANAGER_KIND_DETAIL`.
  - `encodeMessagePayload` accepts the same forms (used by phase 3; tested here for the round
    trip).
  - `readWireSenderAddress` (the mailbox's reader) accepts the Machine Manager sender.
  - `encodeDiscoveryAnswer(addresses, reads, manager)`: writes `manager` after `reads`, counted in
    the envelope the truncation budget is taken against, so it is never trimmed.
  - `readAnswerBody`: reads `manager` when present and fitting (a malformed one fails the answer,
    as any malformed known field does); absent stays absent.
  - The comments that say a Machine Manager is no payload address.
- `packages/codev/src/agent-farm/peer/receiver.ts`:
  - `RecipientLookup` carries the union `GrantRecipient`; step 13 for the Machine Manager:
    `no-such-agent` with the local wording in `detail` (none, or off); found otherwise.
  - Step 16: `enqueueRemote` with `workspacePath: null`, `toAgent: 'manager'`; `deliverWithin(null,
    'manager', ms)`; a `no-live-pty` or `busy` answer for the Machine Manager carries
    `machineManagerHoldNote(state)` as `detail` when it is not running.
  - `remoteMailAllowed`: a machine-scope row checks the Machine Manager recipient against
    `manager` grants instead of answering no.
  - `remoteAddressText`: a Machine Manager sender is `afx://<tower>/manager`.
  - `describe`/log lines unchanged in shape.
- `packages/codev/src/agent-farm/peer/discovery.ts`: `discover` computes `manager` from the grants
  considered and step 13 (the same matcher and resolver a message meets); the `manager` grants
  that made it `yes` join `contributing`, so `admittedBy` names the role when its grant answered. (A
  peer holding only a `manager` grant is already answered rather than refused: `discover` refuses
  `no-grant` only when no counted grant of any capability exists.)
- `packages/codev/src/agent-farm/servers/tower-messages.ts`: `resolveRemoteRecipient` takes the
  union and resolves the Machine Manager through `machineManagerPresence()` (none or off: not
  found with the local message; otherwise found, `live` from its terminal); the hold note reachable
  for the receiver.
- `packages/codev/src/agent-farm/servers/tower-tunnel.ts`: the receiver deps for the Machine
  Manager's presence/hold note, if not reachable through `resolveRecipient`.
- `packages/codev/src/agent-farm/servers/mailbox-wiring.ts`: `deliverRemoteWithin` takes
  `MailScope` (it already calls the `MailScope` serializer).
- `packages/codev/src/agent-farm/utils/message-format.ts`: `remoteAddressOf` returns
  `AgentAddress` (a workspace address, or `{ kind: 'machine-manager', tower }`) rather than
  `WorkspaceAgentAddress`, and `remoteSenderText`/`remoteReplyRoute`/`remoteReplyFooter` take it, so
  a Machine Manager sender is `afx://<tower>/manager` and is replied to by that address; a Machine
  Manager recipient replies by address like an architect.
- `packages/codev/src/agent-farm/db/mailbox.ts`: `checkRemoteSender` via the widened
  `readWireSenderAddress` (no change if it only calls it); `afx inbox` and release for a remote
  machine-scope row (verified by test; the machine-scope CHECK already admits `to_agent =
  'manager'`).

Tests:
- New `packages/codev/src/agent-farm/__tests__/spec-2105-receiver.test.ts` (the `peer-receiver.test.ts`
  harness with a stubbed `resolveRecipient` and `deliverWithin`): delivered; held `busy`,
  `no-profile`, `no-live-pty` with the note for stopped/starting/failed/not ready; held for release;
  `no-such-agent` for none and off with the local wording; `no-grant` under every non-`manager`
  scope; the role's `manager` grant under its registration; scenario 17's half that is the
  receiver's (no state yields `malformed` or `not-addressable`); held-mail re-check and withdrawal
  on revoke for a machine-scope row; the frame and reply line for an architect sender, a Machine
  Manager sender and `from: null`.
- `peer-contract.test.ts` / `peer-contract-vectors.test.ts`: the payload forms (to/from Machine
  Manager fit; extra keys, a workspace or a name on it are `malformed`; `site-manager` refused with
  the new detail); discovery `manager` encoded, never trimmed under truncation (scenario 19), read
  back; an answer with an unknown top-level field accepted with the rest intact.
- `peer-discovery.test.ts`: the three `manager` values; a peer with only a `manager` grant is
  answered; `admittedBy` is `coordinator` when only the role's `manager` grant answered.
- Updated: `spec-2041-peer-seam.test.ts`, `issue-2126-retired-names-adoption.test.ts` (the detail),
  `peer-receiver.test.ts` where it asserts the Spec 2041 refusal, `spec-2041-mailbox-machine-scope.test.ts`
  if it asserts no remote machine-scope rows, and the harnesses whose `resolveRecipient` fake is
  typed on `PeerWireAddress` (a build error under `strictFunctionTypes` once the parameter is the
  union): `peer-frame-invariant.test.ts`, `peer-pipeline.test.ts`, `spec-2402-guards.test.ts`,
  `spec-2041-machine-scope-readers.test.ts`, and any other the build names.

#### Deliverables

- [ ] Payload, receiver, discovery, frame and held-mail changes.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] The receiver's half of the success criteria: delivered, held (with reason and note), held for
      release, refused without a grant, `no-such-agent` for off or none, never `malformed` or
      `not-addressable` for a current Tower's Machine Manager, discovery `manager` values and
      truncation.
- [ ] Build and unit tests pass.

#### Test Plan

Unit tests above. The two-Tower proof is phase 5.

### Phase 3: Sending Tower writes to and from a Machine Manager, peer-too-old, peer show

**Dependencies**: Phase 2

#### Objective

From this Tower, an architect or the Machine Manager sends to `afx://<tower>/manager`; the
Machine Manager sends to remote architects; builders are refused; an older receiver's answer
becomes `peer-too-old`; `afx peer show` lists the Machine Manager and `--json` carries `manager`.

#### Files to Create / Modify

- `packages/types/src/afx-json.ts`: `REMOTE_REASON_CODES` gains `peer-too-old`; `PeerShowJson`
  gains `manager: PeerArchitectsReach | null` (`null` from a Tower older than the field).
- `packages/types/src/api.ts`: `PeerShowResponse.manager` (the reach the local Tower worked out,
  including `peer-too-old` for an answer without the field).
- `packages/codev/src/agent-farm/peer/sender.ts`:
  - Check 0: a Machine Manager recipient is no longer refused as text; the Machine Manager as
    sender is refused only for a recipient that is not an architect or a Machine Manager (`address`,
    with words saying it writes to architects and Machine Managers on other Towers).
  - Check 8: a builder naming a Machine Manager is refused `builder-rule` with the spec's sentence.
  - The payload `to`/`from` for the Machine Manager; `senderText` writes it `manager`.
  - `peerRefusalMessage`: `no-grant` for a Machine Manager recipient names `afx peer grant <own>
    manager`; `no-such-agent` names the Machine Manager; a `peer-too-old` message: "<tower> runs a
    Codev too old to carry the Machine Manager's address. Update Codev on <tower>; nothing was
    delivered."
  - `Sender.show`: reads `manager` from the answer and returns `PeerShowResponse.manager` and the
    extra address entry.
  - Remove `machineManagerNotDeliverableMessage` and `MACHINE_MANAGER_SENDS_LOCALLY_MESSAGE` (grep
    for every use).
- `packages/codev/src/agent-farm/peer/outbox.ts`: one function, `tooOldAnswer(row, answer)`,
  applied where an answer is taken for a row (before it is recorded and decided): a refusal by the
  receiver that is `malformed`, or `not-addressable` with a Machine Manager `to`, on a row whose
  stored `to`/`from` address is a Machine Manager's, becomes `{ outcome: 'refused', reason:
  'peer-too-old', decidedBy: 'receiver' }`. So the first answer, the late-end notice, the record and
  `afx inbox` all say the same.
- `packages/codev/src/agent-farm/peer/contract.ts`: `PeerLocalAnswerReason` gains `peer-too-old`.
- `packages/codev/src/agent-farm/servers/tower-messages.ts`: `peerSenderOf` states the Machine
  Manager's address as `{ kind: 'machine-manager' }` (it is `null` today); `isMachineManager` stays.
- The Machine Manager's outbox rows (the spec's "Its mail waiting on this Tower"). No shape change:
  `peer_outbox.from_workspace_path` stays `TEXT NOT NULL` and holds what the send route gives
  (`UNKNOWN_SENDER_WORKSPACE`, `'unknown'`); the row is the Machine Manager's exactly when its
  `from_address` is `manager`, by one predicate `isMachineManagerOutboxRow(row)` in
  `peer/store.ts` (or `surfaces.ts`).
  - `packages/codev/src/agent-farm/peer/cloud-wiring.ts`: `SenderNotifier`'s sender gains machine
    scope (`workspacePath: string | null`); `onEndedLater` passes `null` for the Machine Manager's
    rows.
  - `packages/codev/src/agent-farm/servers/mailbox-wiring.ts`: `noticeToSender` with a `null`
    workspace enqueues the notice in machine scope to `manager` (through `resolveAgentInRegistry({
    kind: 'machine-manager' })`; off or none: logged as no one to tell, as today's unresolvable
    sender is).
  - `packages/codev/src/agent-farm/peer/surfaces.ts`: `heldOutboxForWorkspace` and
    `countWaitingForPeer` leave the Machine Manager's rows out; a new
    `heldOutboxForMachineManager(db)` lists them.
  - `packages/codev/src/agent-farm/servers/peer-routes.ts`: `GET /api/peer/outbox?scope=machine`.
  - `packages/codev/src/agent-farm/commands/inbox.ts`: in the Machine Manager's terminal, the
    outbox group from that route (replacing "it sends to no other Tower"); `--json` likewise.
  - `packages/codev/src/agent-farm/servers/workspace-removal.ts`: unchanged (it asks per
    workspace, which now leaves the Machine Manager's rows out).
- `packages/codev/src/agent-farm/servers/peer-routes.ts`: `GET /api/peer/show` passes `manager`.
- `packages/codev/src/agent-farm/commands/peer.ts`: `peerShow` prints the Machine Manager line
  after the addresses and prints "Nothing on …" only when neither is reachable; `peerShowJson`
  adds the entry (`architect: false`) and `manager` (`yes`/`no`+reason/`peer-too-old`, the refusal's
  reach for a refused query, `null` when the local Tower's response has no `manager`).
- `packages/codev/src/agent-farm/commands/send.ts`: words for `peer-too-old` if the CLI maps codes
  to text there (checked by grep for `'not-addressable'` in the CLI).

Tests:
- New `packages/codev/src/agent-farm/__tests__/spec-2105-sender.test.ts` (the `peer-sender.test.ts`
  fakes): an architect and the Machine Manager reach the queue with the right payload; the Machine
  Manager to a remote builder refused `address`; a builder refused `builder-rule` with the sentence,
  no row, no call; `from: null` allowed; refusal words.
- `peer-outbox.test.ts`: `tooOldAnswer` over the table (Machine Manager `to` + `not-addressable` →
  too old; Machine Manager `from` + `malformed` → too old; `not-addressable` with a workspace `to` and
  a Machine Manager `from` → unchanged; `no-such-agent`, `held`, `no-grant` → unchanged; a row with
  no Machine Manager address → unchanged), the first answer and a late end both resolving
  `peer-too-old`.
- `peer-commands.test.ts`: `afx peer show` text and `--json` for each `manager` value, only the
  Machine Manager reachable, and a local Tower response without `manager` (→ `null`); existing
  fields unchanged.
- The Machine Manager's outbox: a late refusal of its row calls the notifier with machine scope and
  `noticeToSender` stores it for `manager` in machine scope; `heldOutboxForWorkspace('unknown')` and
  `countWaitingForPeer` leave its rows out; `GET /api/peer/outbox?scope=machine` lists them;
  `afx inbox` in its terminal prints them (`peer-inbox.test.ts`).
- Updated: `peer-sender.test.ts` and `spec-2041-peer-seam.test.ts` where they assert the Spec 2041
  refusals; `afx-json-2263.test.ts`, which asserts `REMOTE_REASON_CODES` as an exact list;
  `peer-send-cli.test.ts` if it lists reason codes.

#### Deliverables

- [ ] Sender, outbox mapping, peer show (route, CLI, JSON).
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] The sender's half of the success criteria: builder refused, Machine Manager as sender, `from:
      null`, `peer-too-old`, peer show text and JSON.
- [ ] Build and unit tests pass.

#### Test Plan

Unit tests above. The two-Tower proof is phase 5.

### Phase 4: Machine Manager role text, afx skill and command reference

**Dependencies**: Phase 3

#### Objective

What agents read matches what the code does.

#### Files to Create / Modify

- `codev-skeleton/roles/machine-manager.md` (the only copy): the remote send line, and the new
  paragraph that a message from another Tower is direction to weigh, never a gate or a person's
  approval, with its never-list unchanged by who asks.
- The afx skill, all four identical copies: `.claude/skills/afx/SKILL.md`,
  `.codex/skills/afx/SKILL.md`, `codev-skeleton/.claude/skills/afx/SKILL.md`,
  `codev-skeleton/.codex/skills/afx/SKILL.md`: the address table row for `afx://<tower>/manager`,
  the grant and revoke lines, and the `peer show --json` example's `manager` field.
- `codev/resources/commands/agent-farm.md` and `codev-skeleton/resources/commands/agent-farm.md`:
  the same.
- `packages/codev/src/lib/shipped-skill-hashes.ts`: regenerated with `pnpm --filter
  @cluesmith/codev generate-skill-hashes` (again after merging `main` in the Review phase).

Tests: the existing skill-hash test (`codev update` replacement) and any test that checks the four
copies are identical; a grep test is not added.

#### Deliverables

- [ ] Role text, skill, command reference, regenerated hashes.

#### Acceptance Criteria

- [ ] The four skill copies identical; the hash test passes; build and unit tests pass.

#### Test Plan

Read the changed sections once against the code; run the skill-hash test.

### Phase 5: Two-Tower end-to-end proof

**Dependencies**: Phases 1 to 4

#### Objective

The spec's scenarios run for real on two built trial Towers and the stand-in relay.

#### Files to Create / Modify

- New `packages/codev/src/agent-farm/__tests__/spec-2105-remote-manager.e2e.test.ts`, on
  `helpers/two-towers.ts` (`startTwoTowers({ machineManager: { a, b } })` with the
  `machine-manager-stub.mjs` stand-in, each Tower with its own `CODEV_AGENT_FARM_DIR`,
  `SHELLPER_SOCKET_DIR` and port, never port 4100, never a real harness). Cases: 1 delivered with
  frame and reply line; 2 held, then delivered when started; 3 held for release, then released; 4
  refused without a grant (`--all` only); 5 builder refused; 8 the reply round trip; 9 the Machine
  Manager as sender (architect and Machine Manager delivered, builder refused); 10 coordinator with
  an earlier yes (the bundle stored and the database stepped back to v36 then migrated, or the
  migration's body run on b's db before start) and 11 at the default, using the stand-in's
  coordinator role as `peer-coordinator.e2e.test.ts` does; 12 revoke alone; 16 off and none; 17
  never read as too old; 18 `from: null`; 6, required, both halves, with the stand-in relay's
  `rewrite-answer` fault (documented there as "one a receiver of another version would give"): a
  message to b's Machine Manager answered `not-addressable` and one from a's Machine Manager
  answered `malformed` both end `peer-too-old`, by `peer`, naming b, and the Machine Manager's late
  notice lands in its machine-scope mailbox; a discovery answer with `manager` removed gives
  `afx peer show b --json` `manager: { reach: "no", reason: "peer-too-old", by: "peer" }`.
- `helpers/two-towers.ts` / `helpers/stand-in-relay.ts`: only what the cases need (a Machine
  Manager stub on b).

Run on demand after `pnpm build`, never in porch's tests check, from `packages/codev`, only while
the 1-minute load is under 30:
`(cd packages/codev && pnpm exec vitest run --config vitest.e2e.config.ts src/agent-farm/__tests__/spec-2105-remote-manager.e2e.test.ts)`.

#### Deliverables

- [ ] The e2e file, passing.

#### Acceptance Criteria

- [ ] Every e2e case passes; nothing is left running from the worktree or scratch dirs afterwards.

#### Test Plan

The file above; the existing `peer-send.e2e.test.ts`, `peer-discovery.e2e.test.ts`,
`peer-coordinator.e2e.test.ts` and `spec-2041-send-manager.e2e.test.ts` run once to show no
regression.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| PR #2456 (quota read) lands with changes to `contract.ts`, `grants.ts`, `sender.ts`, `coordinator-words.ts` | High | Low | Merge `main` before the gate; resolve by keeping both; rerun unit tests |
| A sibling PR takes migration 37 | Low | Low | Renumber on merge; the version before and after is given at the gate |
| Widening `GrantRecipient` and the payload types breaks a consumer the compiler does not reach (string checks) | Med | Med | Grep for `workspacePath` uses on `GrantRecipient`, `payload.to.workspace`, `kind === 'architect'` in `peer/`; the receiver tests cover every branch |
| The may-sentence change breaks many asserted strings | High | Low | Grep for the bundle sentence across tests and fixtures; update in phase 1 |
| The Machine Manager's outbox rows are keyed by a workspace column it has no value for | Med | Med | One predicate on the stored sender address (`manager`), used by the notifier, the surfaces and the machine-scope outbox route; tested in phase 3 and by the e2e late-end case |

## Documentation Updates

- Role text, afx skill (four copies), command reference (two trees): phase 4.
- `codev/resources/arch.md` (Agent Farm Internals, remote messaging): the `manager` scope, the
  payload address, discovery's `manager`, `peer-too-old`, migration v38. Review phase.
- `codev/resources/lessons-learned.md`: what the review teaches. Review phase.
- PR body: what a person who upgrades sees and where; the database version before and after; what
  the build before this one does with a `manager` row and how to recover (checked by loading that
  build's grant store against a scratch database holding one, never the live global.db); what the
  other Tower needs before the first message passes.
- Review phase gate work: merge `main`; regenerate the skill hash; the Peers panel in a browser at
  phone width first, beside `main`'s, screenshots in `codev/reviews/2105-remote-messaging-the-machine-m/`;
  the dashboard browser suite dispatched once on the gate head
  (`gh workflow run dashboard-e2e.yml --ref builder/aspir-2105`).
