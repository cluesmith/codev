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
