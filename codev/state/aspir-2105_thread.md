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
