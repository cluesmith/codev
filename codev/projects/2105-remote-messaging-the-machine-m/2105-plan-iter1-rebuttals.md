# Plan 2105, iteration 1: answers to review

Both reviewers asked for changes. Every point was taken; the plan and the spec were revised in
commit "[Spec 2105] Plan with multi-agent review".

## Codex (REQUEST_CHANGES)

1. **Blocking: `peer_grants`' key has no `registration`, so "one twin per registration" cannot be
   stored.** Correct, and verified (`PRIMARY KEY (subject, peer_tower_id, capability,
   workspace_path, scope, architect)`). The role holds at most one row per scope. The spec and plan
   now say the migration writes at most one role `manager` grant: when sources exist and none is
   stored, under the registration of the most recently updated source (the one most likely current;
   one under another registration matches nothing, as every stale role grant does), hold if any
   source under it holds, times spanning those sources. `INSERT OR IGNORE` on the key makes the body
   idempotent by itself. Scenario 13 now covers sources under one and under two registrations. No
   shape change, so nothing goes back to the architect.
2. **The Phase 5 vitest command was wrong from the repository root.** Fixed: run from
   `packages/codev` in a subshell.
3. Nothing to cut: agreed.

## Claude (REQUEST_CHANGES)

1. **A Machine Manager sender's outbox row has no workspace, and its late notice and waiting mail
   would go nowhere.** Correct: the route stores `'unknown'` and `noticeToSender` cannot resolve it.
   Decided without a shape change: the column keeps what the route gives; the row is the Machine
   Manager's exactly when its stored sender address is `manager` (no other sender can have it). One
   predicate drives: the notifier (machine scope, `noticeToSender` with a `null` workspace stores it
   for `manager`), the surfaces (no workspace lists or counts these rows), a new
   `GET /api/peer/outbox?scope=machine`, and `afx inbox` in the Machine Manager's terminal. Added to
   the spec ("Its mail waiting on this Tower", a success criterion) and to phase 3 with tests, and to
   the e2e late-end case.
2. **Exact-list and source-text tests not named.** Added: `afx-json-2263.test.ts` (phase 3),
   `send-architect-identity.test.ts` and `spec-2410-migration-v36.test.ts` (phase 1).
3. **Harnesses whose `resolveRecipient` fake breaks under the widened type.** Added to phase 2:
   `peer-frame-invariant`, `peer-pipeline`, `spec-2402-guards`, `spec-2041-machine-scope-readers`,
   and any other the build names.
4. **`describeGrant`'s `matchesNothing` for `manager`.** Stated: always `null` except a stale role
   grant, whatever the Machine Manager's state, so the sentence does not change when it stops.
   In the spec, the plan (phase 1) and a test.
5. **Discovery's `admittedBy`.** The `manager` grants that made `manager` `yes` join
   `contributing`; spec line and phase 2 test added.
- **`store.ts` throw text**: named in phase 1.
- **`message-format.ts` types**: phase 2 now widens `remoteAddressOf` to `AgentAddress` and the
  reply route with it.
- **The stand-in already has `rewrite-answer`.** Thank you: scenario 6 is now a required e2e case,
  both halves (a message refused as an older Tower would, and a discovery answer without
  `manager`), and the hedged risk row is gone.
