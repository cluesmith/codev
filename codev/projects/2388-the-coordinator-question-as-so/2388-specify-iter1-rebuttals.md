# Spec 2388, iteration 1: answers to the reviews

Both reviewers asked for changes. I agreed with every point and changed the spec; nothing is
disputed. The architect's read of the threat model arrived during the round, and its two additions
are folded in too.

## Codex (REQUEST_CHANGES)

1. **The Critical open question blocked building with no gate behind it.** Changed. The architect read
   the finding and decided: build as specified, the press as protected as today's command, the stronger
   proofs out. That is now in the preamble, in Constraints ("Decided (the architect's read…)") and in
   the threat model's finding. Open Questions now lists only settled items.
2. **The Overview line and the `415`/`CROSS_SITE` guards were optional in Open Questions but required
   elsewhere.** Changed. Both are in: the Overview line (otherwise "Nothing needs your attention" beside
   a count of 1), and both guards with a test each, on the architect's word.
3. **The cross-site claim was stronger than the protection.** Changed. The threat model now says
   exactly what each check holds. A form on another site cannot send JSON at all. A script can, but
   only after a preflight that Tower refuses, and a cloud that granted preflights itself would undo
   that. `CROSS_SITE` holds only where `Sec-Fetch-Site` reaches Tower; a request without it is
   admitted. Neither stops a local process. I added no `Origin` check: through the tunnel Tower sees
   its own rewritten `Host`, not the cloud's origin, so it has nothing to compare an `Origin` with. The
   architect asked for the checks exactly as specified.
4. **The log wording presented a forgeable marker as provenance.** Changed, in a way the architect
   shaped. The architect asked for the source to be *recorded* (with the answer, in
   `afx peer coordinator` and in `afx peer log`), with the docs saying what the record does and does
   not prove. The spec now has a section that says it in words:
   - every real tunnel request carries the mark, so a yes through Codev Cloud is always recorded as one;
   - a process on this machine can add the mark or say `via: 'page'`, so `cloud` and `page` may have
     come from this machine;
   - no record proves a person.
5. **Does `application/json; charset=utf-8` count?** Yes. The media type is compared without case,
   with parameters allowed; there is a test for it.
6. **Cut the source wording?** Not cut. The architect asked for the record, so the spec keeps it and
   scopes the claim (point 4).

## Claude (REQUEST_CHANGES)

1. **Blocking open question with no default.** Changed, as Codex 1.
2. **The Peers panel's note through Codev Cloud becomes false.** Changed. Desired State item 9 adds one
   sentence to that note: the coordinator question is the exception, answered on the Attention tab.
   Success criterion and test scenario 15a cover it. It is the only change to the Tower page's markup.
3. **Deny is one press, and a mistaken one cannot be undone from the page.** Stated rather than
   changed. The issue gives a confirming press to Allow alone, and the architect's least-UI rule is
   "one confirming press". Desired State item 3 now says a no is final on the page under this
   registration, that the remedy is `afx peer coordinator allow` (at the machine or in a shell through
   Codev Cloud's address), and why Deny has no second press: it only narrows access. A Risks row covers
   it, and I will name it to the architect at the gate.
4. **`same-site` refusal against the localhost CORS allowance.** Stated as intended. Every host that can
   use the route is same-origin with it: Tower's own page, and the page under Codev Cloud's prefix. A
   page on another origin cannot read Tower's answers anyway. A pane on a dev server's port cannot
   answer.
5. **Minor: "This turns remote messaging on" is false when it is already on.** Changed. The report
   carries `remoteMessaging`, and the sentence is said only while it is off. The question's words stay
   fixed on purpose: they describe the fixed yes bundle, not what the role may do now.
6. **Minor: focus and announcement.** Added. Allow… moves the focus to Cancel, and Cancel returns it.
   The line under the question is a polite live region, and a refusal is an alert.
7. **Minor: `coordinatorView` makes no cloud call, so the 2 s cadence is safe.** Said in the report
   section.
8. **Minor: existing tests pin the log line.** A Risks row says the pinned words (reminder, log line,
   Peers note) are updated with them.
