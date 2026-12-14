### Iteration 1 Reviews
- codex: REQUEST_CHANGES — The phase is well-tested overall, but the stand-in does not exactly implement the switch-state wire contract.
- claude: APPROVE — Stand-in relay faithfully and independently implements C's half of the contract (all nine adjacent check-order pairs, the counting rules, and the answer checks), the two-Tower harness correctly reuses `startTower` with verified env/DB/config wiring, and the e2e exclusion is structurally guaranteed; only minor test-helper ergonomics remain.

### Builder Response to Iteration 1
# Phase 2, iteration 1: response to review feedback

Codex: REQUEST_CHANGES (1 point). Claude: APPROVE (HIGH), with five minor observations. Each
point was checked against the contract (spec, Wire Contract, revision 4) and the code before
acting.

Both lanes report the working tree changing during the review, naming
`codev/plans/1967-tower-to-tower-messaging-stage.md`. That was me: the architect asked, while the
reviews ran, that a limit of the harness be written down under what waits for `verify-approval`
(below). No consultant wrote to the tree.

## Disputed: `PUT /api/peer/state` accepts a body with a field it does not know (codex 1) — NOT CHANGED

Codex reads section 2's "a body that is not this object" as "a body with any key besides
`remoteMessaging`", and asks that `{"remoteMessaging":"on","later":true}` be `400 malformed`.

The contract says the opposite, in its general rules (section 0, above section 1): "Receivers
ignore fields they do not know, everywhere in this contract. A change of meaning raises the
protocol version." C is the receiver of this body, so it ignores `later` and records "on". The
same rule covers the handshake's `peer` field, the statement (the shared vector "an unknown field:
verified (receivers ignore fields they do not know)", agreed with the cloud) and R's answer.
Refusing one here alone would make the switch-state report the one message in the contract that a
later, additive field breaks, which is what the rule exists to prevent.

"A body that is not this object" keeps its meaning under that reading: a body that is not a JSON
object carrying `remoteMessaging` as `"on"` or `"off"`. The stand-in answers 400 to all of those,
and the test already lists them: not JSON, `[]`, `{}`, `null`, `"on"`, `"maybe"`, `true`, and an
empty body.

The test was written with `later: true` on purpose, to pin the rule. So that the reading cannot be
missed again:

- `handleState` now says, at the check, that a field it does not know is ignored as section 0
  requires, and that the 400 is for a body that is not the object;
- the test is renamed "answers 204 and records the switch …, ignoring a field it does not know
  (section 0)".

## Claude's observations — all ACCEPTED, changed

1. **`writeRecordUnchecked` changed the account every Tower on it shares.** Confirmed: a
   statement takes the sender's owner fields from `sender.account`, so breaking one Tower's
   record broke its peers' statements too, and the test worked around it by hand. Owner fields
   written unchecked now go to that Tower's own `ownerOverride`, which only the statements it
   sends use; `restoreRecord(towerId)` puts back the slug C last wrote by its rules and the
   account's owner fields. New test: with one Tower's record broken, its calls are
   `500 cloud-error` while the other direction of the pair is forwarded with the account's
   fields, and after the restore the first direction is forwarded again (under a slug renamed
   before the break, so the restore is shown to return C's last checked write). The step 9 test
   now restores through `restoreRecord`.
2. **`rotateKey`'s [r5] behaviour had no test.** New test: replacing the key closes the session
   (`session()` becomes `null`, a relay call to it is `503 tower-offline`), the old key is `401`,
   the new key authenticates, and the next connection gets a new secret.
3. **`lastIssued` was keyed by recipient only.** Now keyed `<from>><to>`. New test: two senders
   to one recipient, and the `replay-statement` fault replays the pair's own last statement, not
   the other sender's.
4. **`forward.answer` was not kept on the `tower-error` path.** It now keeps what had arrived
   when C stopped reading: status and headers, and the body read before the size went over the
   cap (empty when the headers failed). The 502 test checks the recorded status for every case
   and that no recorded body is over 65 536 bytes.
5. **Wall time not recorded.** Measured and recorded in the fix commit and the thread:
   `stand-in-relay.test.ts` and `seeded-generator.test.ts` together run in about 1.4 s (57
   tests), against the plan's one-minute budget for all of layer A's additions. Phase 1's
   commits did not record it either; its files are left as they are.

## Also recorded this round, at the architect's direction

- The plan's phase 2 section and its scenario table now say that a restarted test Tower ends the
  terminals of its temp-directory workspaces, so layer B shows the database, `peer_outbox` and
  `peer_accepted` surviving and delivery resuming to an agent activated again, but not mail
  reaching a terminal that itself survived the restart. That waits for the real-Tower walkthrough
  at `verify-approval`. The harness's workspaces stay in the temp directory.


### Iteration 2 Reviews
- codex: REQUEST_CHANGES — The harness is strong overall, but the switch-state stand-in imposes an undocumented body limit that violates the wire contract.
- claude: APPROVE — The stand-in independently and faithfully implements C's half of the contract (all nine check-order pairs, the section 7 counting rules, the section 6 answer checks, every fault later phases need), the two-Tower harness correctly reuses `startTower` with verified env/DB wiring and a clean teardown report, the e2e exclusion is structurally guaranteed, and all five accepted iteration-1 fixes landed; only cosmetic/documentation nits remain.

### Builder Response to Iteration 2
# Phase 2, iteration 2: response to review feedback

Codex: REQUEST_CHANGES (1 point, new; iteration 1's unknown-field point is not raised again).
Claude: APPROVE (HIGH), agreeing with iteration 1's rebuttal after checking the spec text, with
seven minor observations. Nothing is disputed this round.

## Codex 1: `PUT /api/peer/state` is read with a 4 096-byte cap the contract does not set — ACCEPTED, changed

Confirmed. The contract's size constants are the message text (49 152), the statement header
(4 096), the payload (102 400) and the answer (65 536); section 7 says "The sizes and times are
protocol constants (above), not limits C sets", and none is given for the switch-state body. The
stand-in's cap was its own, and with section 0's unknown-field rule it refused a valid report
whose unknown field was long. A new limit would be a contract change to agree with the cloud,
which this phase does not make.

- `handleState` reads the body whole; the header comment says the stand-in sets no size limit
  on this body, and why.
- Test: a report of "off" with an unknown field of 20 000 characters (over 4 096 bytes) answers
  204 and the listing shows "off". The 400 cases are unchanged.

## Claude's observations

1. **Empty `x-codev-peer-to` is `400 malformed`, not listed among the readings** — changed: the
   header's list of readings now says a missing or empty `x-codev-peer-to` is malformed rather
   than `404 unknown-tower` at step 5.
2. **`handleState` counts before the 400, so a flood of malformed reports never gets a 429** —
   not changed. It is the documented order (a bad body before the limits, as the relay answers
   its header checks before its limits), and the review notes it is self-consistent.
3. **`answer-delay` does not count against `relayTimeoutMs`** — changed (documentation): the
   fault's description says the delay starts after R's answer is in, and that a forward held
   past the timeout uses `answer-late` or a short `relayTimeoutMs`.
4. **`inFlight` counts calls that fail before step 2** — documented, not changed. What a test
   checks with it is how many calls S has open to R at once, which includes calls C then
   refuses; the doc comment now says so, and that a call naming no recipient, or not of kind
   `message`, is not counted.
5. **A one-time `replay-statement` or `wrong-secret` fault can be spent on a call that then
   answers 503** — changed: the `tower-offline` re-check now runs before any forward fault is
   taken.
6. **No `enableConnectProtocol` on the stand-in's HTTP/2 client** — not changed: nothing proxies
   a WebSocket through the tunnel here, and the header already says the `/t/` proxy is left out.
7. **Slugs unique per account, not globally as in today's cloud** — not changed: the stand-in
   models the target state (codev-cloud #22), as the review agrees.

Tests: `stand-in-relay.test.ts` and `seeded-generator.test.ts`, 57 passing, about 1.4 s.


### IMPORTANT: Stateful Review Context
This is NOT the first review iteration. Previous reviewers raised concerns and the builder has responded.
Before re-raising a previous concern:
1. Check if the builder has already addressed it in code
2. If the builder disputes a concern with evidence, verify the claim against actual project files before insisting
3. Do not re-raise concerns that have been explained as false positives with valid justification
4. Check package.json and config files for version numbers before flagging missing configuration
