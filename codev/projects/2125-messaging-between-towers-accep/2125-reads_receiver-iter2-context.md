### Iteration 1 Reviews
- codex: REQUEST_CHANGES — Read projections and capability enforcement are strong, but audit records omit response sizes for refused reads.
- claude: APPROVE — Phase 5 delivers the allowlisted projections, bounds, capability checks, deadline and local read route faithfully to spec §6 and the plan, with non-vacuous sentinel and key-set tests on both unit and real-Tower levels; only minor diagnosability and tidiness notes.

### Builder Response to Iteration 1
# Phase 5 (reads_receiver), iteration 1: responses

Codex: REQUEST_CHANGES. Claude: APPROVE with non-blocking notes. Both of codex's points are
taken and fixed; so are four of claude's seven notes. None is rebutted.

## Codex

### 1. The answer size is recorded only for answered reads — fixed

Section 8: every read "is a row like any query's, with the read's name, … the outcome and reason,
and the answer's size in bytes." The receiver now records the encoded size of every query's
answer, refusals included (`no-grant`, `busy`, `no-such-agent`, `too-large`, `malformed`, …), in
`receiver.ts`. Two rows still have no size, by design: the counted rate-limited row (one row for
many answers in a minute) and a read that was not answered at all (the receiver failed; the cloud
says `no-answer`).

Tests: `peer-discovery.test.ts` now expects each refusal's size equal to the bytes the asker
received (no-grant, too-large, busy), and the counted rows' size null; the e2e's records test
expects the refused `decisions` row to carry its size.

### 2. `fitsReadString` accepts times that do not exist — fixed, on both sides

`Date.parse` reads 30 February as 2 March and 24:00 as the next day. The asker now checks the
calendar fields themselves (`namesARealTime` in `reads.ts`): a month of the year, a day of that
month (leap years included), an hour up to 23, minutes and seconds up to 59. The same check runs
at the receiving Tower before it rewrites a zoned time as its UTC instant, which had the same flaw
the other way: it would have moved such a time to a real date. Now a time that does not exist is
null where the field is nullable, and fails the read where it is machine-wide; it is never moved.

Tests (`peer-reads.test.ts`): 30 February, 29 February 2026, 31 April, 24:00, minute 60, month 13
and month 00 are refused; 29 February 2024 and 2000 and 23:59:59.999 are accepted; a zoned 30
February at the receiver becomes null; a page carrying one is refused at that field's path.

## Claude (APPROVE)

1. **`boundRead`'s error names no field — fixed.** The bounding now carries the path of the field
   that did not fit, and a machine-wide misfit throws `ReadOutOfBound` with that path (never the
   value). The receiver logs it: "the machine read for mbp could not be built (a value outside its
   bound at machine.codevVersion)"; a failure after the deadline names it the same way. Tested in
   `peer-reads.test.ts` and `peer-discovery.test.ts` (the log line, and that the value is absent).
2. **Two names for one union — fixed.** codev-types holds the list (`PEER_READ_CAPABILITIES`);
   the store's `PEER_GRANT_CAPABILITIES` is built from it and `PeerReadCapability` is its alias.
3. **`countAggregate`'s comment overstated — fixed.** It now says that a count with neither field
   keeps its old key, and that a rate-limited message's rows now split by admitting subject.
4. **The page was serialised twice — fixed.** The JSON measured against the cap travels with the
   answer and is the body sent (`encodeReadAnswer(page, json)`).
5. **The plan named `peer-records.test.ts`** for the counted-row key; it is in
   `peer-storage-migration.test.ts` (the store) and `peer-discovery.test.ts` (through the
   receiver). Recorded in the thread for the PR body's test map.
6. **The role's detail can mask the capability's** when the sender is the last-seen coordinator
   without the role in its statement. As the review says, section 9 asks for that wording; no
   change.
7. **Inner entries dropped by their bound are not counted.** Section 6 scopes `unlisted` to
   workspaces and volumes; no change.

## Checks

Build, the peer unit files (26 files, 1 359 tests) and the reads e2e on two scratch Towers pass
after the changes; porch's full unit run follows `porch done`.


### IMPORTANT: Stateful Review Context
This is NOT the first review iteration. Previous reviewers raised concerns and the builder has responded.
Before re-raising a previous concern:
1. Check if the builder has already addressed it in code
2. If the builder disputes a concern with evidence, verify the claim against actual project files before insisting
3. Do not re-raise concerns that have been explained as false positives with valid justification
4. Check package.json and config files for version numbers before flagging missing configuration
