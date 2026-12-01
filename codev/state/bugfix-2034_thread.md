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
