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
