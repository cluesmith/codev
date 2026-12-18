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
