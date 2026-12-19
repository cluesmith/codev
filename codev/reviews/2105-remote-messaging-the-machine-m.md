# Review: Remote messaging reaches the Machine Manager

## Summary

An architect or the Machine Manager on one of a person's Towers can now write to the Machine
Manager on another (`afx send afx://<tower>/manager "…"`) and get its answer back. It works under
a new `manager` grant that no other grant covers, or under the account's coordinator, whose access
now includes the Machine Manager. Five plan phases (grants, receiver, sender, words, e2e) plus this
review. A data-only migration (global.db 37 → 38) carries an earlier yes to the coordinator, and a
Tower too old to carry the address is named (`peer-too-old`), never silently bypassed.

## Spec Compliance

- [x] Architect on A → `afx://b/manager` under `afx peer grant a manager` on B: delivered, REMOTE
      header and reply line; the reply reaches the architect (phases receiver, sender; e2e
      scenarios 1 and 8).
- [x] The Machine Manager on A writes to `afx://b/manager` and `afx://b/<workspace>:architect`; the
      reply line is `afx send afx://a/manager "…"`; a builder there is refused `address` (sender;
      e2e 9).
- [x] A builder's send to `afx://b/manager` is refused `builder-rule`, telling it to ask its
      architect; nothing stored or sent (sender; e2e 5).
- [x] The Machine Manager's message held at A and refused later: its notice reaches A's Machine
      Manager in machine scope; `afx inbox` in its terminal lists its waiting mail; no workspace
      count includes it (sender; e2e 6, the `from` half).
- [x] B's Machine Manager stopped or not ready: `held` with its hold note, delivered once ready;
      off or none: `no-such-agent` in the local words (receiver; e2e 2, 16, 17; unit for starting
      and failed).
- [x] `--hold`: `held`, `held-for-release`; `afx inbox release` delivers (receiver; e2e 3).
- [x] No `manager` grant (with `--all`, `--architects`, `--workspace`, a front door or an
      architect): `no-grant` (grants; unit 14; e2e 4).
- [x] `afx peer revoke a manager` removes only that grant; held mail moves to held for release
      (grants; e2e 12).
- [x] The coordinator at the default reaches it with nothing written; after an earlier yes, the
      migration covers it with no question; `revoke --coordinator manager` removes it alone; `deny`
      removes all (grants; e2e 10, 11, 12).
- [x] The migration writes at most one role `manager` grant under the most recently updated
      source's registration, hold winning, times spanning the sources; no Tower grant or other row
      touched; logs its count; nothing on a second run (grants; `spec-2105-migration.test.ts`, 18
      tests; e2e 10 on a real Tower).
- [x] Every display of the coordinator sentence says "every architect and the Machine Manager here"
      under the bundle; the four composition examples word for word; the upgrade case table
      (grants, words; unit; Peers panel in a browser).
- [x] An answer as an older receiving Tower gives (`not-addressable` for `to`, `malformed` for
      `from`) becomes `peer-too-old`, by `peer`, naming the Tower; nothing delivered or rerouted
      (sender; e2e 6).
- [x] A Tower of this version never answers `malformed` or `not-addressable` for its Machine
      Manager in any state (receiver; unit 17; e2e 17 for stopped, not ready and off).
- [x] A sender with no agent identity reaches it under a grant; the frame says there is no reply
      address (receiver; e2e 18).
- [x] `afx peer show b` lists `afx://b/manager` and says "Nothing on b …" only when neither is
      reachable; `--json` and `GET /api/peer/show` carry `manager` in each specified value
      (sender; e2e 15 for yes and no-grant; unit for the rest).
- [x] A discovery answer trimmed to the cap keeps `manager`; the reader accepts an unknown
      top-level field (receiver; unit 19).
- [x] The Peers panel shows the new sentence, in a browser at phone width first, then desktop,
      beside main's (review; screenshots below).
- [x] No table's shape changes; `GLOBAL_CURRENT_VERSION` 37 → 38 (after Spec 2462’s v37)
      (grants).
- [x] Existing tests pass, changed only where they assert what the spec changes (every phase). One
      e2e assertion changed: `peer-coordinator.e2e.test.ts` read `afx peer grants` as one role row;
      storing the bundle now stores `manager` too.
- [x] Scenario 21, going back a version: run against the build before this one (below).

### Going back a version (scenario 21)

The installed package was main's 7ae6d677f (`afx tower status` prints the commit), global.db
version 36, the build just before this one. This build seeded a scratch `global.db` (then v37, a Tower
`manager` grant and a role one). The older build's own Tower and CLI then ran against it, on a
scratch directory and port.

- Tower starts and runs. `afx peer grants`, `afx peer list`, `afx peer coordinator` (registered)
  and every `/api/peer/*` route the Peers panel calls answer `INTERNAL_ERROR`. The log says
  `peer store: unrecognised grant scope "manager"`. `afx tower status` prints the rest and warns
  under Remote Messaging, and `afx inbox` works.
- `afx peer off` turns the switch off and then answers `INTERNAL_ERROR`, which the spec did not
  expect.
- From that build's code: a remote request is reset unanswered, and the sender holds the message
  and retries. Held remote mail is re-checked before any byte is written, so it stays held.
- Recovery, both ways, run: this build on the same directory reads every grant back. Or revoke
  both `manager` grants with this build, and the older build reads its grants again. After that,
  coming forward does not put the coordinator's `manager` grant back, because the migration has
  run; `afx peer grant --coordinator manager` does. The spec did not expect this either.

The command reference (both trees) and the release note say exactly this.

### Peers panel

Real Towers, not route mocks: this build and the build before, each registered to a closed local
port with a seeded listing naming `mbp` the coordinator. The only difference is the sentence; at
390 px it costs one line and nothing else moves.

| | This branch | Main |
|---|---|---|
| Phone | ![](2105-remote-messaging-the-machine-m/peers-phone-branch.png) | ![](2105-remote-messaging-the-machine-m/peers-phone-main.png) |
| Desktop | ![](2105-remote-messaging-the-machine-m/peers-desktop-branch.png) | ![](2105-remote-messaging-the-machine-m/peers-desktop-main.png) |

## Deviations from Plan

- **sender:** `peer-too-old` is its own type, `PeerInferredAnswerReason`, not a member of
  `PeerLocalAnswerReason` as planned. That type feeds `CloudRouteFailureReason`, and adding to it
  broke two exhaustive switches that have nothing to do with an inferred answer.
- **words:** went beyond the plan's file list. The coordinator disclosure sentence ("lets the
  account's coordinator message every architect on it") also appears in the root CLAUDE.md and
  AGENTS.md, both templates of each, the architect and builder roles in both trees, README.md,
  docs/faq.md, docs/tips.md and three cheatsheets. Every copy now names the Machine Manager.
- **e2e:** also ran `peer-connect` and `peer-coordinator-walkthrough`, beyond the plan's four e2e
  files: both changed in phase grants and had not run since.
- **review:** merging main combined two wordings (the coordinator's reach and #2452's quota
  shares) in the allow confirmation, the afx skill and the command reference. The going-back
  paragraph was rewritten from what the older build actually did.
- **Adjacent fixes, in place:** `afx inbox release` threw on a machine-scope remote row; it now
  releases it and drains the Machine Manager. `findHeldSenders` now leaves remote rows out (their
  sender is on another Tower and was told in its answer); before, it logged "sender ?" on every
  notice pass.

## Consultation Feedback

`.codev/config.json` narrows the lanes to Codex and Claude, so Gemini was not run.

### Specify Phase (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: Verify the Peers panel sentence in a browser → **Addressed**: scenario 20 and a
  criterion (phone width first, beside main's, dashboard suite on the gate head).
- **Concern**: Cover the `from: null` sender → **Addressed**: scenario 18 and a criterion.
- **Concern**: `GET /api/peer/show`'s `manager`, truncation keeping it, an older reader dropping it
  → **Addressed**: scenarios 15 and 19.
- **Concern**: Cut the `codev doctor` and "matches nothing now" discussion → **Addressed** in part:
  "matches nothing now" removed; the doctor line kept as one sentence, because the design named
  doctor and the architect needs to see why nothing changes there.

#### Claude (REQUEST_CHANGES)
- **Concern**: The may-sentence composition (a comma join reads "every architect here, the Machine
  Manager here") → **Addressed**: one three-step rule and four examples.
- **Concern**: The last success criterion was wrong → **Addressed**: it names every class of
  assertion the spec changes.
- **Concern**: The migration mirrored `every-architect` but not `all` → **Addressed**: a role given
  more must not be given less; sources are both.
- **Concern**: `afx peer show` with only the Machine Manager reachable → **Addressed**: it counts.
- **Concern**: Step 16 omitted `no-profile` → **Addressed**.
- **Concern**: The builder refusal had no words → **Addressed**: pinned.
- **Concern**: The upgrade table missed `--all` and "yes, then everything revoked" → **Addressed**.
- **Concern**: `manager` beside other addresses in one grant → **Addressed**: stated (two grants).

### Plan Phase (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern** (blocking): `peer_grants`' key has no `registration`, so "one twin per registration"
  cannot be stored → **Addressed**: verified; the migration writes at most one, under the most
  recently updated source's registration; `INSERT OR IGNORE` makes it idempotent by itself.
- **Concern**: The phase 5 vitest command was wrong from the repository root → **Addressed**.

#### Claude (REQUEST_CHANGES)
- **Concern**: A Machine Manager sender's outbox row has no workspace, so its late notices and
  waiting mail would go nowhere → **Addressed** with no shape change: the row is the Machine
  Manager's when `from_address = 'manager'`; notices go to machine scope;
  `GET /api/peer/outbox?scope=machine`; `afx inbox` in its terminal.
- **Concern**: Exact-list and source-text tests not named → **Addressed**.
- **Concern**: Harness fakes of `resolveRecipient` break under the widened type → **Addressed**.
- **Concern**: `describeGrant`'s `matchesNothing` for `manager` → **Addressed**: `null` whatever the
  Machine Manager's state, except a stale role grant.
- **Concern**: Discovery's `admittedBy` → **Addressed**.
- **Concern**: The stand-in already has `rewrite-answer` → **Addressed**: scenario 6 became a
  required e2e case, both halves.

### Implement phases

No review per plan phase (ASPIR's default).

### PR (Round 1)

#### Codex (COMMENT)
- **Concern**: The rendered PR description dropped the `<tower>` placeholders from the quoted
  `peer-too-old` message → **Addressed**: backticked in the PR body.
- **Concern**: The dashboard run promised in the PR was not linked yet, and CI was still queued →
  **Addressed**: dispatched once on the gate head and linked in a PR comment.

#### Claude (APPROVE)
- **Concern** (nit): `readMessagePayload` attached the `site-manager` detail to every
  `not-addressable`, correct only by the guard above it → **Addressed**: the detail now goes with
  the retired kind alone, and any other `to` the reader refuses is `malformed`. No behaviour
  change; the contract and receiver tests pass unchanged.
- **Concern**: A genuine `malformed` from a current peer on a Machine Manager row reads as
  `peer-too-old` → **N/A**: accepted in the spec's risk table, bounded by the encoder/reader
  round-trip test.
- **Concern** (nit): `?scope=machine&workspace=` (empty) is refused as "both given" →
  **Rebutted**: no caller sends it, and refusing an ambiguous query is the safer reading.
- **Concern** (nit): `remoteSenderText` throws on an unreachable branch → **N/A**: the reviewer
  read it as deliberate, matching the invariant throws elsewhere.

## Lessons Learned

### What Went Well

- Reading an older receiving Tower's answer, rather than probing it or versioning the wire, gave a
  precise `peer-too-old` with no extra call. It rests on one module encoding and reading the
  payload, which a round-trip test pins.
- The design comment on the issue fixed the four real choices before the spec, so spec and plan
  review went into the trust boundary and the data, where both rounds found real faults: the
  primary key with no registration, and the Machine Manager's outbox rows going nowhere.
- Two built trial Towers and the stand-in relay ran 18 end-to-end scenarios in about 43 seconds,
  the earlier-yes migration among them on a real Tower start.

### Challenges Encountered

- **The Machine Manager has no workspace, and much of the outbox assumes one.** The sending
  workspace column is `NOT NULL`. Telling its rows apart by their stored sender address, `manager`,
  which no agent can have, avoided a shape change. One predicate in the store and its SQL twin are
  tested to agree.
- **Where the wording lives.** The coordinator's reach is said in about twenty files across both
  trees, most outside the plan's list. Grepping both trees for the sentence found them.
- **Merging main** brought #2452's quota read into the same sentences; each conflict was the two
  wordings to combine.

### What Would Be Done Differently

- Run the going-back check while writing the spec, not at the review. The expectation ("its grant
  reads throw") was right but incomplete: `afx peer off` writes then errors, and a revoke before
  going back is not undone by coming forward. Both reached the docs only because the check ran
  for real.

### Methodology Improvements

- A spec that adds a value to an enumerated column should name the downgrade check as a scenario
  run against the installed previous build on a scratch database; this one did (scenario 21), and
  it paid off.
- `codev doctor` could report the database version the running build understands beside the file's
  own, so a downgrade past a migration is visible before a peer route fails.

## Architecture Updates

- Routed: cold — `codev/resources/arch.md` "The Machine Manager and Machine Scope": "delivery
  between Towers not yet" corrected to point at section 10, and its sending rule now covers other
  Towers.
- Routed: cold — arch.md section 10, the coordinator subsection: `COORDINATOR_BUNDLE` names its
  fourth grant, `mail` to `manager`.
- Routed: cold — arch.md section 10, new subsection "The Machine Manager over the wire (Issue
  #2105)": the payload address, the `manager` scope and that no other covers it, the Machine
  Manager's outbox rows, `peer-too-old` inferred from an older answer, discovery's top-level
  field, migration v38 and what the build before does with it.
- Hot (`arch-critical.md`): no change. It is at its cap of ten facts, and none of this is
  cross-cutting enough to displace one; the machine-scope fact it carries already covers the
  Machine Manager's NULL workspace.

## Lessons Learned Updates

- Routed: cold — Architecture — [From 2105] An older reader's refusal of a value only a newer
  encoder emits is a version signal, as long as encoder and reader are one module.
  - Applies when: a sender must know whether a peer understands a new value, and only the new
    version can emit it. Does not apply when: encoder and reader are separate code, or an older
    peer might give the same refusal for another cause.
  - Came from: something that went right.
- Routed: cold — Architecture — [From 2105] Add to a wire answer in a field an older reader drops,
  never in a list it validates whole.
  - Applies when: extending an answer that older peers parse strictly. Does not apply when: every
    reader is upgraded together.
  - Came from: something that went right (spec review confirmed the older reader's behaviour).
- Routed: cold — Architecture — [From 2105] When a yes bundle grows, a stored yes gets the new
  piece as an explicit row; the default stays a rule.
  - Applies when: a consent's bundle gains a capability and some people already said yes. Does not
    apply when: nobody has a stored yes (the rule covers the default).
  - Came from: something that went right (2b, reading the old grant as wider, would have broken
    revoke-alone).
- Routed: cold — Testing — [From 2105] Check a downgrade claim by running the build before on a
  scratch database.
  - Applies when: a change adds a value an older build's reader rejects. Does not apply when: the
    change is additive in a way older readers ignore.
  - Came from: something that went right that would have gone wrong unchecked (two behaviours the
    spec's expectation missed).
- Hot (`lessons-critical.md`): no change; at its cap, and "verify the real user path" already
  carries the general form.

## Flaky Tests

- The existing “a page that stops in the middle of a large window is not ended for the window alone; what it leaves unread beyond the window is held to 1 MiB” case in
  `packages/codev/src/agent-farm/servers/conversation/__tests__/stream.test.ts`
  passed in CI but failed locally (the queue allowance was zero where the test expected
  more than 6 MiB). The test and conversation implementation are unchanged
  from main; the test was left enabled.

## Follow-up Items

- A downgrade past a new grant scope takes every peer route down on the older build, because its
  store throws on an unknown value. A store that skipped such rows and reported them, rather than
  throwing, would make the next such downgrade degrade gracefully. That change helps only builds
  from then on, so it belongs to a later spec, not this PR.
