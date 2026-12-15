# Spec 2299, specify iteration 1: answers to the reviews

Both reviewers asked for changes. Every point was checked against the code; all but one are taken.

## Codex (REQUEST_CHANGES)

1. **Delivery states ("at a prompt" listed as not running).** Agreed, the wording was wrong: it meant a
   trust or sign-in screen. The section now says: an empty prompt gets the line at once; working, typed
   text, or a trust or sign-in screen holds it with the gate's reason; no Machine Manager running holds
   it as `no-live-pty`. A success criterion and test 9 cover immediate delivery and holding.
2. **"Oldest first" undefined.** Defined: by when the request was started, the order the open list has
   today, in the group, on the landing page and in `afx attention tracked`. On the wire `tracked` is in
   `open`'s order, whose tie-break (order recorded) already exists.
3. **Authorization of `--workspace`.** The SDK contract now says every call uses the client's key, and a
   test holds the new route to it.
4. **Could cut `afx attention track` and the "Tracking" part of `requests`.** Kept: see Claude's point 5.

## Claude (REQUEST_CHANGES)

1. **The owner's frame does not fall out of today's code.** Agreed. Contracts now name the change to the
   machine-scope branch; the text says what would happen today, and that the frame has no reply command.
2. **`answers` is ambiguous against the folded thread.** Agreed, and a real fault had it been built as a
   rendered count. Defined once, in the rule and in the route: the number of `answer` entries of the
   request's `qa` in the document the page held, superseded and folded included. A success criterion and
   test 14 use a folded thread with superseded answers.
3. **The mis-press mitigation was untrue.** Agreed. Rewritten, and "There is no way to stop tracking but
   Done" is named under "What tracking does not do yet". Done as the only way out is issue #2299's
   design ("Un-tracking (Done)").
4. **Contracts omitted the SDK.** Added: `trackDecisionRequest`, `getMachineDecisions`, and how
   `--workspace` becomes a path.
5. **Cut `afx attention track`.** Not taken: issue #2299, point 7, prescribes it ("`afx attention` gets
   the same: list tracked requests, track one"). Adding a `done` command for parity would be scope
   nobody asked for.
6. **Sort key.** Defined, as above.
7. **Shell quoting.** Whatever the printed command carries is quoted where it needs it, name or path.
8. **"Ask the person first".** The role section now says asking for news, or for an answer in the
   owner's own request's thread, is routine and needs no word first.
