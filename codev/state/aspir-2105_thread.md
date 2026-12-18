# aspir-2105 thread: remote messaging reaches the Machine Manager

## 2026-12-18: Specify

Brief from the architect: keep to the design in the issue's last comment; spend consultation on
the trust boundary; merge main and regenerate the afx skill hash before the gate (PRs 2454 and
2456 also touch it); gate report in Problem / Root cause / Fix / Testing form.

Spec written. Decisions made in the spec, flagged for the architect:
- An older receiving Tower is told apart by its answer (`not-addressable` for a Machine Manager
  `to`, `malformed` for a Machine Manager `from`), which a current Tower never gives to a payload
  it built. New reason `peer-too-old`. No wire version change, no cloud change.
- The coordinator's earlier yes is carried by one data migration: each stored role
  `every-architect` mail grant gets a `manager` twin (same mode, registration, times). No table
  shape changes (scope has no CHECK).
- Discovery gains a top-level `manager` field, never an `addresses` entry (older askers refuse a
  whole answer with an address outside the wire rule).
- Senders with no agent identity are let through, as for every remote address today; builders
  are refused under the builder rule.
- `codev doctor` has no coordinator line today, so nothing to reword there.

The architect answered the four choices (15:51): all stand. Conditions: the migration is
idempotent, touches coordinator rows only and logs its count; the gate names the database version
before and after (36 → 37); the PR says what the build before does with a `manager` row (expected:
its grant reads throw) and how to recover; a test pins that a current Tower whose Machine Manager
is off or not running never answers something its sender reads as `peer-too-old`.

Spec review (codex, claude: both REQUEST_CHANGES, all taken): the may-sentence composition rule
pinned (O, M, merged or "O and M"); migration sources widened to `every-architect` and `all`;
`no-profile` among held reasons; builder refusal words pinned; more tests.

## 2026-12-18: Plan

Plan review (codex, claude: both REQUEST_CHANGES, all taken). Two real finds:
- `peer_grants`' primary key has no `registration`, so the role holds at most one `manager` row.
  The migration writes at most one, under the most recently updated source's registration.
- A Machine Manager sender's outbox row has `from_workspace_path = 'unknown'` (NOT NULL column),
  so its late notices and waiting mail went nowhere. Decided with no shape change: the row is the
  Machine Manager's when its stored `from_address` is `manager`; notices go to machine scope;
  `GET /api/peer/outbox?scope=machine`; `afx inbox` in its terminal lists them.

PR #2456 (quota read) touches contract.ts, grants.ts, sender.ts, coordinator-words.ts, reads.ts:
merge main before the gate.

## 2026-12-18: Implement, phase grants

Committed as 1f1e2ca48. The `manager` scope (types, store, matcher, targets, readback), the
coordinator's 4-grant bundle and the composed may sentence, `ALLOW_CONFIRMATION` and the CLI help,
and migration v37 (`mirrorCoordinatorManagerGrant`, data only, 36 -> 37, no shape change).

Things a later reader would want to know:
- `afx peer grant --coordinator manager` needed `subjectFromWords` to read the bare word `manager`
  as an address: with `--coordinator`, a first word without a colon was taken as a Tower.
- The receiver keeps `RecipientLookup` on workspace recipients in this phase (the union lands with
  delivery in phase 2), so nothing reaches the Machine Manager yet.
- The stored DDL comment on `peer_grants.scope` is left as v27 wrote it: it is part of the table's
  stored SQL, and a fresh install must match a migrated one. The JSDoc above it names `manager`.
- `afx peer grants` widens its MAY MESSAGE column for `manager (the Machine Manager)`; one test that
  asserted a padded line now pads by that width.
- Two coordinator e2e walkthroughs and the Peers panel fixture are updated for the 4-grant bundle;
  they run in phase 5. Step 8 of the walkthrough now revokes `--architects` (still `grant`, the
  Machine Manager left) and then `manager` (the no).
- Phase 4 note: `codev-skeleton/templates/cheatsheet.md` and the command reference still say the
  bundle is "every architect here".
- Worktree had no node_modules: installed with `pnpm install --offline --frozen-lockfile` (local
  store only, nothing downloaded).

## 2026-12-18: Implement, phase receiver

A message from another Tower to the Machine Manager here is read, admitted under a `manager`
grant only, stored in machine scope and delivered through the gate as a local send to it is.
Discovery answers gain `manager` (yes with live, or no with `no-grant` / `no-such-agent`).

Decisions a later reader would want:
- `RecipientLookup` is a union: a workspace agent (`workspaceRunning`), the Machine Manager found
  (`live`, `holdNote()` read when asked), or not found with an optional `detail`. Step 13 for the
  Machine Manager is `resolveRemoteMachineManager` in tower-messages.ts: none or off is
  `no-such-agent` in the local send's words, so nothing is held where nothing will deliver it.
  Every other state is found, and held mail carries its hold note as the answer's `detail`
  (any held answer except `held-for-release`; nothing beside the gate's reason while running).
- Discovery checks the grant first, then step 13, so the asker learns nothing about the Machine
  Manager's existence without a grant. A `manager` grant that answers counts in `admittedBy`.
- The discovery encoder puts `manager` in the envelope with `reads`: never trimmed.
- Codev 4.0.0's `site-manager` kind as `to` stays `not-addressable`, now with detail saying the
  sending Tower is older; as `from` it stays `malformed`.
- Adjacent fixes in this phase: `afx inbox release` threw on a machine-scope row (written when
  no remote mail could be machine scope); it now releases it and drains `(null, 'manager')`.
  `findHeldSenders` now leaves remote rows out: the sender is on the other Tower, which was told
  in its answer. Before, a remote row (no local sender) was skipped with a "sender ?" log line on
  every notice pass; no agent was told either way.
- `peer-contract-vectors.json` (shared with Codev Cloud) is left unchanged: its vectors are
  statement checks, and none covers a payload's recipient.
- Phase 3 still to do: sender.ts outbox `address` and the outbound Machine Manager sender; the
  outbound tests in spec-2041-peer-seam.test.ts change then.

Tests: spec-2105-receiver.test.ts (49), inbox listing and release of a remote machine-scope row in
peer-inbox.test.ts, contract tests for both new shapes. The 67 peer/inbox/frame unit files pass.
