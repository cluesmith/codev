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

## 2026-12-18: Implement, phase receiver

A message from another Tower to the Machine Manager here is read, admitted under a `manager`
grant only, stored in machine scope and delivered through the gate as a local send to it is.
Discovery answers gain `manager` (yes with live, or no with `no-grant` / `no-such-agent`).

Decisions a later reader would want:
- `RecipientLookup` is a union: a workspace agent (`workspaceRunning`), the Machine Manager found
  (`live`, `holdNote()` read when asked), or not found with an optional `detail`. Step 13 for the
  Machine Manager is `resolveRemoteMachineManager` in tower-messages.ts: none or off is
  `no-such-agent` in the local send's words, so nothing is held where nothing will deliver it.
  Every other state is found, and held mail carries its hold note as the answer's `detail`
  (any held answer except `held-for-release`; nothing beside the gate's reason while running).
- Discovery checks the grant first, then step 13, so the asker learns nothing about the Machine
  Manager's existence without a grant. A `manager` grant that answers counts in `admittedBy`.
- The discovery encoder puts `manager` in the envelope with `reads`: never trimmed.
- Codev 4.0.0's `site-manager` kind as `to` stays `not-addressable`, now with detail saying the
  sending Tower is older; as `from` it stays `malformed`.
- Adjacent fixes in this phase: `afx inbox release` threw on a machine-scope row (written when
  no remote mail could be machine scope); it now releases it and drains `(null, 'manager')`.
  `findHeldSenders` now leaves remote rows out: the sender is on the other Tower, which was told
  in its answer. Before, a remote row (no local sender) was skipped with a "sender ?" log line on
  every notice pass; no agent was told either way.
- `peer-contract-vectors.json` (shared with Codev Cloud) is left unchanged: its vectors are
  statement checks, and none covers a payload's recipient.
- Phase 3 still to do: sender.ts outbox `address` and the outbound Machine Manager sender; the
  outbound tests in spec-2041-peer-seam.test.ts change then.

Tests: spec-2105-receiver.test.ts (49), inbox listing and release of a remote machine-scope row in
peer-inbox.test.ts, contract tests for both new shapes. The 67 peer/inbox/frame unit files pass.

## 2026-12-18: Implement, phase sender

From this Tower an architect or the Machine Manager writes to `afx://<tower>/manager`; the
Machine Manager writes to architects there too, never to a builder (`address`, check 0); a
builder is refused `builder-rule` (check 8) with the spec's sentence. An older receiver's answer
becomes `peer-too-old`; `afx peer show` lists the Machine Manager and `--json` carries `manager`.

Decisions a later reader would want:
- `peer-too-old` is applied in one place, `tooOldAnswer(row, answer)` in outbox.ts, before the
  answer is recorded or decided: a receiver's `not-addressable` with a Machine Manager `to`, or
  `malformed` with one as `to` or `from`. So the first answer, the late notice, the record and
  `afx inbox` say the same. The receiver's own words stay as `detail`.
- The plan put `peer-too-old` in `PeerLocalAnswerReason`; that type feeds `CloudRouteFailureReason`
  and broke two exhaustive switches (peer-list.ts, coordinator-consent.ts). It is its own type,
  `PeerInferredAnswerReason`, on `ClassifiedAnswer.reason` only.
- The Machine Manager's outbox rows: no shape change. `isMachineManagerOutboxRow` (store.ts) is
  `from_address = 'manager'`; `countHeldOutboxBySender` asks the same in SQL, and a test proves
  the two agree. Late notices go to its own mailbox in machine scope (`noticeToSender` with a null
  workspace); off or none: logged as no one to tell. `GET /api/peer/outbox?scope=machine` lists
  them; `afx inbox` in its terminal prints them, and treats an older Tower's 400 for the scope as
  an older Tower (warns, or `{ error }` under `--json`), as it does for a missing route.
- `afx peer show`: the Machine Manager's address is appended to `addresses` by `Sender.show`
  (never in the wire answer's `addresses`), so "Nothing on …" needs no special case. An answer
  without `manager` prints one info line saying the Tower is too old to carry its address.
- No CLI code maps reason codes to words (send.ts prints the route's message), so send.ts is
  unchanged.
- Phase 5 note: `spec-2041-send-manager.e2e.test.ts` test 14 is updated to the new behaviour
  (devvm, which runs no Machine Manager, refuses `no-such-agent`; the Machine Manager writes to an
  architect there and never to a builder) but not run in this phase: it runs with the two-Tower
  suite.
- Phase 4 note: the command reference should name `GET /api/peer/outbox?scope=machine`.

Tests: spec-2105-sender.test.ts (real Sender over the real Outbox: who may send, the payload,
refusal words, scenario 17's sender half, peer-too-old first and late, the tooOldAnswer table,
the Machine Manager's waiting mail, Sender.show); additions in peer-inbox, bugfix-2034 notice,
peer-cloud-wiring (late notice in machine scope), peer-discovery (route and text), tower-routes
(the send route states the Machine Manager), afx-json-2263 (reason list, `manager`, the Machine
Manager's inbox). 8 changed files, 777 tests pass.

## 2026-12-18: Implement, phase words

What agents and people read now says what phases 1 to 3 built.

- **Machine Manager role** (`codev-skeleton/roles/machine-manager.md`, the only copy): "not
  available to you in this version" is gone. It may write to `afx://<tower>/<workspace>:architect[:<name>]`
  and `afx://<tower>/manager` under that Tower's grants, not to a builder there; others reach it as
  `afx://<this Tower>/manager` under a `manager` grant or as the coordinator; `afx inbox` lists its
  mail waiting for a peer. New section "Messages from another Tower": direction to weigh, never a
  gate's approval or the person's word (even when it says it relays one), and what the page says
  to ask the person or never to do holds whoever asks.
- **afx skill**, four identical copies: the `afx://<tower>/manager` address row, `peer-too-old` and
  the Machine Manager's `no-such-agent` among refusals, its REMOTE frame, `manager` among what a
  grant names (bare word, no other scope covers it), grant and revoke lines, the coordinator's
  access, the upgrade carry-over, `peer show --json`'s `manager`, the Machine Manager's `afx inbox`.
- **Command reference**, both trees, the same edits, plus `GET /api/peer/outbox?scope=machine`
  under `afx inbox`, and a paragraph under the coordinator with the may-sentence rule, the
  migration (36 → 37) and going back. It also said the coordinator's access is "never applied to
  ... the Machine Manager", now false: removed.
- **Beyond the plan's list** (the lesson to grep both trees): the coordinator disclosure sentence
  ("Connecting a Tower to Codev Cloud lets the account's coordinator message every architect on
  it and read it") appears in CLAUDE.md, AGENTS.md, both templates of each, the architect and
  builder roles in both trees; and the same claim in README.md, docs/faq.md, docs/tips.md and
  the three cheatsheets. Every one now says "every architect and the Machine Manager"; the risk
  lines say "every architect and Machine Manager on every connected Tower". Root CLAUDE.md and
  AGENTS.md stay byte-identical; their `afx://` row names `manager`.
- `shipped-skill-hashes.ts` regenerated (two keys gain the new hash), and with it
  `shipped-root-doc-hashes.ts`, since the CLAUDE.md and AGENTS.md templates changed. Regenerate
  again after merging `main` at the gate.
- **To check at the gate:** the going-back paragraph in the command reference states the spec's
  expectation (the older build's store throws on `manager`; recovery by revoking first). The
  Review phase checks it against the build before this one; change the paragraph if the check
  says otherwise. `docs/releases/UNRELEASED.md` gets its entry in the Review phase, after that
  check.

## 2026-12-18: Implement, phase e2e

The spec's scenarios ran for real on two built trial Towers and the stand-in relay
(`spec-2105-remote-manager.e2e.test.ts`, 18 tests, all pass, about 43 s): each Tower runs the
stub Machine Manager under a command named `claude`, its own agent-farm dir, socket dir, home and
port; never 4100, never a real harness. Scenarios 1, 2, 3, 4, 5, 6 (both halves and discovery), 8,
9, 10, 11, 12 (Tower and coordinator), 15 (yes, no-grant), 16, 17 (stopped, not ready, off) and 18,
then a teardown that leaves no process, socket or directory.

- **One pair, ordered.** The stand-in states the coordinator (`designation`) but names none until
  the coordinator cases at the end, then names mbp: admission follows each statement, so nothing
  needs b to have seen the move first.
- **Scenario 10** seeds the earlier yes as a build before this one left it: `afx peer coordinator
  allow`, then with b stopped the role's `manager` row and the v37 marker are deleted; b's next
  start runs the real migration (its log line says 1 grant), the twin carries the every-architect
  grant's registration, mode and times, the coordinator's message is delivered, and `afx peer
  coordinator` prints the yes's date.
- **Scenario 6** puts the `rewrite-answer` fault over a real refusal (`no-grant`), so devvm
  delivers nothing. The stand-in records the answer *after* a rewrite, so the test keeps devvm's
  own answer from inside the fault. The `from` half is held while devvm is offline and refused
  late: its notice lands in mbp's Machine Manager's own mailbox, machine scope.
- **Found while writing it** (test expectations, not product faults): a discovery query from a
  Tower with no grant at all is refused whole (`no-grant`), so the too-old discovery case grants
  `codev:architect` first; a refusal line carries the receiver's own words after it (`(devvm says:
  …)`).
- **No regression**, each run alone: `spec-2041-send-manager` 11/11 (test 14, changed in phase
  sender, now run), `peer-send` 22/22, `peer-discovery` 10/10, `peer-coordinator` 5/5,
  `peer-connect` 6/6 and `peer-coordinator-walkthrough` 8/8 (the last two changed in phase grants
  and not run until now).
- **One existing e2e assertion changed**: `peer-coordinator.e2e.test.ts` read `afx peer grants`
  as one role row. Storing the bundle now stores `manager` too, so the table has two role rows and
  the recipient column is as wide as `manager (the Machine Manager)`. The new behaviour, as the
  spec gives it; the assertion now names both rows.

## 2026-12-18: Review

- **Main merged in** (#2454, #2456, #2461). Ten files conflicted, all wording: the coordinator's
  allow confirmation, the afx skill (four copies) and the command reference (both trees) now say
  both things, "every architect and the Machine Manager" and "quota shares". Main took no
  migration, so v37 stands. Skill hashes regenerated after the merge commit (the script refuses
  during a merge). Build green; the 15 unit files the merge touched pass (724 tests).
- **Scenario 21, going back a version**, checked against the real build before this one: the
  installed package at main's 7ae6d677f (`afx tower status` prints it), database version 36. A
  scratch `global.db` seeded by this build (v37, two `manager` grants), that build's own Tower on
  a scratch port and directory, never 4100. What it does: Tower starts and runs; `afx peer grants`,
  `afx peer list`, `afx peer coordinator` (registered) and every `/api/peer/*` route the panel
  uses answer `INTERNAL_ERROR`, log `peer store: unrecognised grant scope "manager"`; `afx tower
  status` prints the rest and warns under Remote Messaging; `afx inbox` works. **Not expected:**
  `afx peer off` turns the switch off and then answers `INTERNAL_ERROR`. From its code: a remote
  request is reset unanswered and the sender holds and retries; held remote mail is re-checked
  before any byte is written, so it stays held. Recovery, both ways, run: this build on the same
  directory reads every grant back; `afx peer revoke --coordinator manager` and `afx peer revoke
  <tower> manager`, then the older build reads its grants again. **Also not expected:** after that,
  coming forward does not restore the coordinator's `manager` grant (the migration has run);
  `afx peer grant --coordinator manager` does. The command reference (both trees) and the release
  note now say exactly this.
- **Peers panel** in a browser, real Towers (not route mocks): this build and the build before,
  each registered to a closed local port with a seeded listing naming `mbp` the coordinator.
  Phone width (390 px) first, then desktop. The only difference is the sentence ("every architect
  and the Machine Manager here"); at phone width it costs one line and nothing else moves.
  Screenshots in `codev/reviews/2105-remote-messaging-the-machine-m/`.
- arch.md: the Machine Manager section's "delivery between Towers not yet" corrected, the bundle
  names `manager`, and a new subsection "The Machine Manager over the wire". lessons-learned.md:
  three architecture lessons and one testing lesson. Hot tiers unchanged (both at cap, nothing
  here cross-cutting enough to displace an entry).
- **PR #2470, consultation round 1:** Codex COMMENT (the PR body's `<tower>` placeholders did not
  render: backticked; the dashboard run to be linked), Claude APPROVE with nits. One nit taken in
  code: `readMessagePayload` now gives the `site-manager` detail to that kind alone, any other
  refused `to` is `malformed` (no behaviour change; contract and receiver tests pass). The rest
  answered in the review.
- **CI on the gate head:** one failure, the shipped-skill history (`skill-refresh.test.ts`). Main
  had moved: #2464 (`afx machine --all-towers`) changed the afx skill, so the PR merged with main
  made a skill whose hash neither branch had. Merged main again (clean), regenerated the hashes;
  build green; `skill-refresh`, `issue-2451-all-towers`, `afx-json-2263` and `spec-2105-sender`
  pass. The dashboard run dispatched on the earlier head was cancelled and dispatched again on the
  new head.

## 2026-12-19: PR 2470 integration on the new machine

Fast-forwarded the copied worktree to GitHub's 57e121840 and merged origin/main
without rebasing. Resolved the five conflicts by keeping #2105's validated
machine-scope query and older-Tower diagnostics, retaining main's quota-watch
mail alongside Manager mail in the machine outbox, and keeping both out of
workspace views. Added coverage with both kinds queued together. Verified all
four afx skill copies match and regenerated the shipped-skill hashes.

The old Dashboard run failed in two Spec 2296 notification tests. Its artifacts
show a stale stuck-notice expectation and a batched notice matching the wrong
request code. The architect identified these as main's #2473, fixed separately
by PR #2474. No notification test edits are included here. No gate was approved
and no PR was merged.

Integration review caught one stale sender-test reference to the removed
Manager-only helper. Updated it to call the shared machine-scope filter
(`heldOutboxForWorkspace(db, null)`). Sender suite: 39 passed; five other
affected suites: 784 passed.

Claude integration findings: unfamiliar or malformed discovery `manager` now
degrades to absent without dropping known addresses and reads; the encoder
still requires a valid manager. The connect test asserts the current default
coordinator disclosure, and release notes distinguish revoking architects
from revoking the Manager. Four targeted suites passed all 189 tests.

Integrated main at 8af7d0dd5 (PR #2474, the dashboard notification fix)
without conflicts. Dispatching the Dashboard workflow on the resulting PR
head; no approval or PR merge action.

## 2026-12-19: Follow-up merge and migration renumber

Both Unit and Tunnel CI failures on db560e6e6 were the same stale peer
contract assertion; 9d8b37864 corrects it, and the tunnel/peer selection
passed 1,769 tests locally. Merged main after #2467 landed: its follow-up
tables stay at v37, and the Manager grant runs afterward at v38. The relay
logs one warning naming the peer Tower ID and query ID if a present manager
field is unreadable, without including the untrusted field contents. An
absent field from an older Tower does not warn.

## 2026-12-19: ASPIR pre-merge verification

After Porch recorded the Owner's approval, ran the built PR code from this
worktree (source 0f1a1cb77, unchanged by the Porch-only head 68d7fe951) with
`pnpm --filter @cluesmith/codev exec vitest run --config vitest.e2e.config.ts src/agent-farm/__tests__/spec-2105-remote-manager.e2e.test.ts`.
Two real built Towers ran against a stand-in relay with separate temporary
homes, databases, sockets and ports, never the live Tower. All 18 scenarios
passed in 46.73 s, including sending/replying, held delivery and coordinator
access; restarting the receiving Tower ran v38 and preserved the prior
coordinator consent date. No separate human verify was requested. This is
the final thread entry before Porch's merge record.

Final integration: merged main at c3c1ad6b6 without conflicts and regenerated
the combined afx skill hashes; all 23 skill-refresh tests passed. Replaying
local unit failures with the fresh skeleton and CI's Node resolved all
except the unchanged conversation-stream allowance test, which passed in CI.
Named it in the review and left it running.
