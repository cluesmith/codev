# aspir-2431 thread: decision cards, answer by choosing

## 2026-12-17 specify

Read the shared card (DecisionCard RulingForm, rulingState, host.ts, kinds.ts, DecisionsView) and
every rule() host: Tower's web host (both Tower pages), the Machine list's per-workspace stores, the
VS Code bridge and webview host.

The one real decision, the contract: two new result kinds on rule() only, in a wider
`DecisionRuleResult` (`requested`, `not-known`), defined with the views' other host types. A host
typed with today's union still satisfies it. Nothing in codev-types changes (the wire is unchanged).
Rejected: a field on `error` (an acceptance is not an error; a forgotten check invites a second
send) and reading every `error` as not known (changes existing hosts, turns known failures into a
needless Read again). Sent to the architect before the plan.

Surprises worth knowing:
- Enter on a radio submits today's form (implicit submission): the new card must send only from its
  button or Ctrl/Cmd+Enter.
- Today's `<fieldset disabled>` in flight drops the focus; the issue wants it kept, so read-only, not
  disabled.
- The view's poll gives the same document object while the version is unchanged, so "the next read"
  after `requested` cannot be observed from polls: the card makes its own read at once.
- The Decisions tab keeps a ruled card (showing what was written) until main closes it; the Machine
  list drops the row. "The item leaves" is read as each list's own behaviour, unchanged.

Architect (2026-12-17) agreed the contract and the host change, with one change: `requested` is
finished by any read (done, or held) but made live only by a Read again the person presses; a line
"Sent. Not yet confirmed by the machine." with Read again; a failed read leaves it Requested. Done
line words: 'Sent "wait". 2 wait on you.' / 'Nothing else waits on you.' / 'Sent your note.'. Spec
amended before the review results came in.

Architect (2026-12-17, minutes later): DROP `requested` entirely; the other host answers with the
machine's own document in one request. DecisionRuleResult = DecisionRulingResult | not-known. The
30 s deadline stays as a backstop (that host gives its own words after 8 s). Spec amended again.
