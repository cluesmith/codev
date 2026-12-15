# Answers to the PR reviews (iteration 2)

Both reviews read the PR at `eb82823c1`. The changes named here are in the commits after that head.

## Codex (REQUEST_CHANGES)

1. **The Dashboard E2E and Windows runs are not yet named on the gate head.** As in iteration 1: the architect's
   order puts one of each on the gate head, after these findings, named in the PR. That head is the one after
   this round; the runs cannot precede it.
2. **The review is stale: its timing criterion says several kinds of change were not timed on their own, and
   the suite count is old.** Agreed. The criterion now lists every kind timed on its own on a trial Tower, with
   the file and its result; the PR's Testing section gives the suite on the merged head (786 files, 18,768 tests).

## Claude (COMMENT)

1. **The gate-head runs.** As Codex 1.
2. **A change whose `detail` cannot be read makes every message fail, logged once, for good.** Partly agreed.
   The `detail` is written only by Tower's own `JSON.stringify`, in the same transaction as the change, so a bad
   one means a damaged or downgraded database; the message is not changed to work around it, since a fault in
   Tower's own records should fail where it is found. But the failure did more than it should: the look for a
   Machine Manager that is not being told ran after the message in the same `try`, so the one alarm for "changes
   are not reaching it" was silenced by exactly that. It now runs whatever the message did, and the failure is
   logged as the message's own. So the person is told within 15 minutes, by Tower's own notification, that
   nothing is reaching them, and the log names why. Test: `spec-2296-comparer.test.ts`.
3. **A workspace name is not cut in a message, so a long path can take a line past 600 bytes.**

## Disputed: a line's workspace should be cut, as a notification's is

The approved spec says so in as many words: "A whole line is cut at 600 bytes, its code and workspace never"
(Part 1). The workspace is how the Machine Manager names a workspace-wide change, and a line with no code has
nothing else; a notification's title is for a person glancing up, and is cut. A line longer than 600 bytes
still fits the message, whose 40 KB bound is measured on the lines as written, and one line always fits
(`spec-2296-message.test.ts`, "one line always fits", "a line is cut at 600 bytes ... its code and workspace
never").

4. **The skill says the quoted rules carry the date they gave each, but nothing asks for dates.** Agreed: when
   the mechanics moved from the role to the skill, the instruction to write each rule with its date became a
   description of what Tower quotes. The skill now says that the Machine Manager writes the file, one rule to a
   line, each with the date the owner gave it, with an example, as the spec's Part 3 says. Test:
   `spec-2296-role-text.test.ts`.

## Found by the Dashboard E2E run on the earlier head

The notification suite ran on CI for the first time: 25 of 26 passed. The Stuck test failed twice over. Its
first attempt, 68 s, was the spacing gap already fixed (a delivery after the dialog spaces the next message).
Its retries each failed because a retry runs on the same Tower, whose inbox still held the first attempt's
message about the same terminal, and the test took the earliest message naming it. It now counts only a message
written after its own attempt's dialog.
