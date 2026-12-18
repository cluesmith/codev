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
