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

## 2026-12-16: Spec words owed to the architect

- The spec now names two gaps the rule cannot see (commit 60ebdaf95): `afx peer off` under 4.0.0
  on a switch nobody had touched wrote nothing, so after the upgrade that switch reads on (remedy:
  run `afx peer off` once more; the release notes will say it); and on `main` builds only, a 2125
  deny that recorded nothing (an agent's, or one without the flag) leaves nothing for the rule to
  hold (remedy: `afx peer coordinator deny` once more; not in the release notes, since 2125 is in
  no release).

## 2026-12-16: Implement, phase 3 (routes)

- Types: `PeerCoordinatorResponse` gains `access` (`why`, `since`) and `sentence`, loses
  `bundleWhole`, `answer` and `reminder`; `PeerCoordinatorAnswerView` went with `answer`. The
  status, list (and so panel) and grants responses carry `coordinator`; `coordinatorReminder`
  went. `PeerCoordinatorAnswerResponse` lost `recorded`, `switchChanged` and `cloudReport`.
  `PeerListJson` carries `coordinator` (null from an older Tower). `CoordinatorAccessWhy` moved to
  codev-types as `PeerCoordinatorAccessWhy`.
- `coordinator-words.ts` holds every exact string the spec gives (commands, switch note,
  still-refused line, the confirmation, the refusals, connect's cannot-say line and subjects) and
  `coordinatorSentence`. `coordinatorReminderText` went. Tower composes `sentence` in
  `consent.ts` from the cached listing's subject; connect (phase 4) will call the same function.
- Routes: `POST /api/peer/coordinator` refuses a body not declared `application/json` (415) and a
  browser request not from the same origin (403 `CROSS_SITE`) before the body is read, answered
  through `refuseOversizedBody` so the client gets it while still sending. Written afresh; the
  #2388 branch was not read. `deny` is accepted from anyone and through the tunnel and always
  records. `allow` needs `humanApproved`, is refused through the tunnel, stores the bundle and
  never touches the switch. No role write needs the listing to name a coordinator any more, so
  none fetches it; each refuses `NOT_CONNECTED` without a registration, in the spec's words.
  Grant on the default stores the bundle first (reported changes are only what the grant named:
  the stored bundle changes nothing the role may do). Revoke on the default stores the bundle
  first, removes what is named; nothing left under this registration, or nothing named, records a
  no and removes every stored role grant; after a no it is refused `NOT_FOUND` with the denied
  sentence and writes nothing. On the Tower holding the role itself the refusal names the role,
  since its display says only that it is the coordinator.
- The phase boundary with phase 4: CLI reads of removed fields got only the change that compiles
  and says nothing false. `afx peer coordinator` and `afx peer list` lost the reminder (and the
  answer line) with nothing yet in its place; `afx tower status` lost the reminder; `codev doctor`
  lost its coordinator check entirely, which is phase 4's whole change there. Connect's question
  stays until phase 4, but it no longer says a yes turns messaging on, a yes no longer prints
  "Remote messaging is on", and with the switch off it prints the still-refused line. A deny's
  output always says the no is recorded.
- Tests: `spec-2402-words.test.ts` (9, every string byte for byte), `spec-2402-routes.test.ts`
  (40, the route over HTTP: deny four ways, allow, 415 and `CROSS_SITE` with the database
  unchanged, grant and revoke on the default, revoke after a no, `NOT_CONNECTED` for all four role
  writes, `access`/`sentence` row by row). The plan named `peer-coordinator.test.ts` for these, but
  it holds no route tests; the route tests lived in `peer-commands.test.ts`, which I updated where
  the old route behaviour was asserted. Updated as well: `coordinator-consent`, `tower-cloud-cli`,
  `peer-routes-wiring`, `afx-json-2263`, `doctor`. Single files only, all passing.
- Not yet updated, by plan: `peer-connect.e2e.test.ts` imports `checkCoordinatorReminder`, which
  is gone, and the walkthrough asserts the question; both are phase 6's (excluded from the unit
  suite). The panel template still reads `coordinatorReminder`, which is now absent, so it shows
  nothing there; phase 5 replaces it.
