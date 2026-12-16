# aspir-2402 thread: connecting gives the account's coordinator its access, with no question

## 2026-12-16: Specify

- Read Spec 2125 sections 2 to 5, the peer code (grants, consent, receiver, store, connect, routes)
  and the Peers panel in `templates/tower.html`.
- The heart is one rule, in the one function that already decides which grants are considered for
  a request: the role's grants that count are nothing (no registration, or a recorded no), the
  stored role grants (a choice made at this machine: never widened), or the yes bundle, unstored.
- A switch nobody touched (`remote_messaging` 0 with no time) reads on; one turned off (0 with a
  time) stays off. `afx peer off` on an untouched switch must now write.
- No migration: every fact the rule reads already has a column or row.
- A narrowing (`revoke --coordinator`) stores the bundle first, so it does not fall back to the
  default; a narrowing to nothing is a no. A no needs no flag (it would undo itself otherwise);
  `allow` needs the flag and no longer turns the switch on.
- `--allow-coordinator` removed; `--deny-coordinator` kept, refused before sign-in if Tower is not
  running.
- The panel's control (Turn off for this machine) works through the cloud address; the route gains
  the JSON and CROSS_SITE checks from the 2388 branch, re-written on main (that branch untouched).

## 2026-12-16: Spec reviewed, plan written

- Spec review: Codex COMMENT, Claude REQUEST_CHANGES. Claude found a real hole: a revoke after a
  deny stored the bundle and cleared the no. Closed (a revoke with a no recorded changes nothing).
  The connect table now has a real order (self, Tower cannot say, then the composed sentence).
- The architect sent five changes during the round, all taken:
  - the stricter rule: any answer or stored grant means exactly what is stored, nothing stored is
    nothing;
  - released 4.0.0 Towers do change on upgrade, and the release notes must say both changes;
  - the undo is the short `afx peer coordinator allow`, confirmed at a terminal;
  - allow with messaging off says it is still refused;
  - after an upgrade, `afx tower status` and the panel carry the sentence.
- The stand-in states another owner's coordinator only through `forward`: relay calls between
  accounts are refused at its step 5. The spec's Assumptions now say so.
- Plan: seven phases. Guard tests first, then the rule, routes, CLI, panel, e2e, docs. Plan review
  running.

## 2026-12-16: Implement, phase 1 (guards)

- `packages/codev/src/agent-farm/__tests__/spec-2402-guards.test.ts`: 16 tests, G1 to G6, driven
  through the real receiver (`createReceiver`, which hands queries to `answerQuery`) on a global.db
  in a temporary file (a restart is a reopen), and `remoteMailAllowed` for held mail. Four paths each:
  mail, discovery, the `machine`/`agents`/`decisions` reads, held mail. G1 has a positive control
  (the same Tower with Tower grants is admitted), so its refusals are the rule's, not the fixture's.
  G4 and G5 each include a database built as Codev 4.0.0 left it (`createReleaseDb`) and brought up
  by the production migration runner.
- Passes on the code as it stands (the 2125 rule): 16 of 16.
- Watched failing against three deliberately wrong rules, applied locally as a patch over
  `grants.ts`, `receiver.ts`, `discovery.ts` and `store.ts` (never committed; reversed with
  `git apply -R`, and a grep found nothing left):
  - W1, the default given to every same-owner Tower (roles ignored when choosing the grants
    considered): 3 failed, all G1 (mail answered `held` instead of `refused`, and held mail
    deliverable).
  - W2, the switch read as on whatever its stored time: 2 failed, both G5 (the role's mail answered
    `held` instead of `refused remote-off`, after a reopen and after the 4.0.0 upgrade). I moved
    the test's switch-state check after the paths, so the failure shows on the requests.
  - W3, the no's registration dropped (the answer compared with the stored role grants'
    registration, so with nothing stored the no matches nothing and the bundle comes back): 7
    failed, G3 (3), G4 (3: restart, 4.0.0 upgrade, `--reauth` with a trailing slash) and G6.
- Found on the way: the worktree had no `node_modules`; installed with `pnpm install --offline
  --frozen-lockfile` (from the local store, nothing downloaded). `peer-read-fixtures.ts` has type
  errors (`predatesOutputFix` missing), which nothing typechecks; not this phase's.

## 2026-12-16: Implement, phase 2 (the rule)

- `peer/coordinator-access.ts` is the rule's one home: `coordinatorAccess(db, registration)` gives
  `{ grants, why, since }` by the spec's table (not connected; a no under this registration; an
  answer or stored grants under it, exactly what is stored; else the bundle, unstored, bound to the
  registration). `COORDINATOR_BUNDLE` and `ROLE_GRANTS` moved there; `consent.ts` re-exports them
  for the routes until phase 3.
- `grants.ts` `grantsFor(db, considered)`: the sending Tower's stored grants plus, when the
  statement named the role, what the rule gives it. The three admission sites (receiver mail,
  held mail, discovery and reads) read it; `grantSubjectsOf` had no other use and went.
  `notCoordinatorDetail` asks the rule. `coordinatorView` keeps its shape; its `may` is the rule's.
- The switch: `readRemoteMessaging` reads 0 with no time, or no row, as on. `setSwitch` already
  compared with what the switch reads, so `off` on an untouched switch now writes 0 with the time
  and is a change; `putSwitch` already withdraws on every `off` and reports a change, so the route
  needed nothing.
- The guards pass unchanged on the new rule (16/16). `spec-2402-rule.test.ts`: 32 tests (the rule
  row by row, every 2125-era row shape, admission by the default through the real receiver and
  delivery path, held mail, the switch table and the route, nothing written by reading, a 4.0.0
  database opened).
- Existing tests: 10 files assumed a fresh database reads off or the role has nothing until a yes.
  Each now states the switch it means (turned off by a person, with a time) or the answer it means.
  `peer-commands.test.ts`'s harness starts with the switch turned off by a person; its "a fresh
  install" test now reads on with an untouched switch. Six 2125 coordinator display and allow tests
  there now expect what the rule gives by default, beside the reminder and the question that phases
  3 and 4 remove.
- Not yet: the whole unit suite (the architect's slot); single files only, all passing.
