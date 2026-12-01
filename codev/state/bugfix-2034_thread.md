# bugfix-2034: held mail refused and lost when the receiving Tower restarts

Issue #2034: a message held at the sender for a Tower that was away is refused `no-such-agent` and
dropped when that Tower comes back, and the sending agent is never told.

## Investigate

**Receiver.** `resolveRemoteRecipient` (`servers/tower-messages.ts`) already falls back to the
persisted registry when no live terminal matches. The fallback never runs in this case:
`resolveAgentInRegistry` starts at `locateWorkspace`, which finds only a RUNNING workspace (one with
an open terminal, #1978). After a reboot no shellper survives, so the workspace is not running, the
lookup fails `NOT_FOUND` and the answer is `no-such-agent`. `known_workspaces` and the `architect`
rows both survive the reboot (that is how `main` is resumed), so what is needed to accept the mail
is on record; only the workspace lookup is too narrow. The local rule (#1978: a send to a stopped
workspace on this Tower is refused as not running) is right for a local sender, who is told at once,
and stays.

**Sender.** `Outbox.attempt` ends the row `refused` and calls `settle`, which tells a waiting sender.
Once the first answer was `held` there is no waiter, so nothing is told: one log line and
`peer_records`.

**Found on the way.** Refusing mail for a stopped workspace was recorded as an architect ruling
(1967 review, "Discovery lists running workspaces only", 2026-11-27): a stopped workspace is not
listed by `afx peer show` *because* step 13 refuses mail to it. The issue reverses the second half.
Discovery keeps listing running workspaces only (nothing in the issue changes it); the sentence
giving the old reason is corrected where it appears, and `peer-discovery.e2e`'s case that pinned the
refusal now pins the hold.

**Reproduced.** Receiver: `peer-discovery.e2e`'s stopped-workspace case passes on unchanged code, and
what it asserts is the bug (`refusedBy: peer`, `no-such-agent`). Sender: `peer-send.e2e`'s "refused on
retry" run alone under `-t` failed on its own setup (the grant it revokes is made by an earlier
case), so it showed nothing; the sender half is reproduced by the regression test, written first.

## Fix

**Architect's answers (2026-12-01).** Widen the workspace lookup for remote mail only; the local rule
of #1978 stays. The ruling of 27 November is reversed as to its reason; `afx peer show` is unchanged
(running workspaces only). Builders on record are held the same way. Added: the sender must be able
to tell why mail is held there. The contract's existing `detail` carries it and `afx send` already
prints it. `afx inbox show` would have needed a new outbox column (migration v22) to show the peer's
own words later, so it shows the stored reason in plain words instead (agreed: no migration).

**Receiver.** `resolveRemoteRecipient` looks for a running workspace first, then among all on record,
as a grant is read (`locateRegisteredWorkspace`). `workspaceRunning` goes with the recipient, and a
`no-live-pty` hold for a stopped workspace carries a `detail`. It is given after the grant check, so a
peer with no grant learns nothing.

**Sender.** `Outbox` calls `onRefusedLater` in the transaction that ends the row, so "refused" and the
notice are stored together and there is exactly one; if the notice cannot be stored the row stays held
and the queue tries again. Text: `lateRefusalNotice` (`sender.ts`), from the same function that words a
first-answer refusal. Delivery: `noticeToSender` (`mailbox-wiring.ts`), an ordinary mailbox row from
`af-mailbox`, to the sending agent or its workspace's front door.

**Found on the way, fixed here.** `outboxReason` answered `accepted` for an accepted message, where its
documented contract (and what `inbox show` needs) is the last answer's reason.

**Left alone.** A message that expires after 30 days is not told either (the issue asks for refusals).

**Checked.** Taking each half of the fix out again fails the new tests: the two-Tower restart case ends
`refused`, `no-such-agent`, which is the issue. All peer unit files (1,441 tests with their
neighbours), all 7 two-Tower files (77 tests) and the full suite (porch's fix check) pass.

## PR

PR #2035. codex: APPROVE, no issues. claude: APPROVE, low-severity points; taken: one lookup shared by
grants and step 13 (`findRegisteredWorkspace`), a pinned duplicate answer, a pointer in a comment. Not
taken: coalescing notices (the issue asks for one per message), and swallowing a stored address that
names no Tower (an invariant of the row). First CI run: one timeout in `peer-storage-migration.test.ts`,
a synchronous test that imports nothing this PR changes; named under Flaky Tests in the PR.

**After the gate, at the architect's request.** A message that expires at the sender is told the same
way. The outbox ends an expired row in one place (`expire`), so it is the same hook, now told which way
the row ended (`onEndedLater`, `LateEnd`), in a transaction with the row; the words are the ones a send
that expired already gets. No sweep, no schema change. Taken out, 7 unit tests and the two-Tower case
fail. A glob that matched nothing made one local run the full unit suite a second time (11,418 pass).
Both reviews again on `39174b5b1`: APPROVE. Taken from claude's: `afx inbox show` now names the reason
`no-profile` too. Not taken: coalescing (again), the invariant throw (again), one long line in the skill.
