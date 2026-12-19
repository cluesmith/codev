# Spec 2496 — rebuttal, iteration 1

Both reviewers: REQUEST_CHANGES. All points accepted; the spec is revised (commit "[Spec 2496] Specification with multi-agent review").

## Codex
1. **Stay reopening revives ice.** Accepted. Closing now ends the open ice record explicitly (`ended_by = 'closed'`) inside `recordList`'s transaction when the stay leaves; a stay the log reopens is not on ice. Test added.
2. **Expired record blocks re-parking until the sweep.** Accepted. The ice route first claims an open record whose date has come (ends it `date`, queues its OFF ICE) and then inserts the new one, in one transaction.
3. **Sweep must skip closed stays.** Accepted, by construction: a closed stay's record is ended `closed`, and the sweep claims only open records. Tests for close-before-date, same-id refiling, and re-parking after the date.
4. **History `closed` not representable.** Accepted. `closed` is a fourth `ended_by` value; history reads the stored record and the JSON shape is given exactly.

## Claude
1. **Reopen path.** Same as Codex 1. Accepted.
2. **A forced log record bypasses SETTLE_MS.** Accepted. The route no longer records anything in the log. An item with no open stay yet is refused with the new code `item-unsettled` ("press again in a moment").
3. **`thawed` detail not derivable.** Accepted. Dropped the detail. `thawed` is defined as `iced` present before and absent now, on an item still open.
4. **On ice order.** Accepted. The list now uses the open list's own order on each page: file order on the tab, stamp instant then workspace name on the landing page.
5. **Ruled while on ice.** Accepted. A ruling the log records on a stay with open ice ends it `answered` in the same transaction, and "on ice now" requires no word. The rule route queues OFF ICE when it is the one that ends it. A word written by hand sends no line.
