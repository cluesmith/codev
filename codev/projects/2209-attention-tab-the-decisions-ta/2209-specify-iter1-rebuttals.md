# Spec 2209, specify, round 1: answers

Reviewers: Codex (REQUEST_CHANGES), Claude (REQUEST_CHANGES). Every point is answered; the spec was
changed for all but one, where only part was taken (Claude's cut, below).

## Codex

1. **Thread wire format incomplete.** Agreed. D3's contracts now give the exact entries in the
   item's existing `qa` list, which fields stay for older pages, how `answered` and `time` are
   filled, and the order.
2. **No state once the inbox has cleared its record.** Agreed. Added to the state table: an
   unanswered question whose message record is gone (30 days) reads "Waiting for web's answer ·
   asked 40 days ago", claiming nothing about delivery.
3. **"Builders cannot answer" is not enforceable.** Agreed; the guarantee was stronger than its
   mechanism. Constraints now say the name on an answer is not verified, what Tower checks, what
   only the command refuses, and that this is `afx send`'s trust today.
4. **Idempotency contract.** Agreed. `requestId` now has its scope, replay (also after the item
   closes), same-moment and different-text rules; a repeated answer is recorded once. Scenario 8
   tests them.
5. **Unbounded records.** Accepted explicitly, in Constraints and Risks: whoever can add one can
   already rule and message agents.
6. **Cut the export warning.** Agreed, cut.

## Claude

1. **`RULED <id>: (own words)` is ambiguous to an old hub.** Agreed. The notice stays
   `QUESTION <id>:` as today, so every message a hub gets keeps its form.
2. **"Fields keep their meanings" is false for `version`.** Agreed. The spec now says it changes,
   and why the routes' version number stays 1.
3. **`byKind` has no reader.** Agreed, cut.
4. **Do `done`/`cannot`/`seen` need descriptions?** Yes, as every word does today; D2 says so with
   an example of each.
5. **A question could forge the message's frame.** Agreed. The message quotes every line of the
   owner's text after `> `. New criterion S16, and scenario 11.
6. **D5 and D7 conflict.** Agreed. What another Tower sends is unchanged; the printed count follows
   D5, which that answer already allows.
7. **`Impact` on all four kinds.** Kept, and D2 now says what it means for each: for a task, what
   is stuck until it is done; for information, what the result means for the owner. Those are the
   two lines the owner most needs, not filler.
8. **`arch.md` says the file is the only state.** Agreed, added to S17.
9. **Which answer is current?** The later one is last, with its time.
10. **Faulty items and the count.** Agreed, a clause in D5: they count until the hub fixes them.
11. **Cut the kind filter.** Taken: the groups do its job. The issue asks the spec to settle
    filtering by kind, so D5 names the button row as something the gate can add, and its cost. The
    workspace menu stays.
