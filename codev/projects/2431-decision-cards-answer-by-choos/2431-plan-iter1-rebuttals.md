# Plan 2431, review round 1: answers

Every point was taken into the plan (`codev/plans/2431-decision-cards-answer-by-choos.md`) except one,
which is kept on purpose (the last item).

## Codex (REQUEST_CHANGES)

1. **Done entries batched in one effect can collapse.** Agreed, changed. The store reports every
   entry not yet reported in one call per commit (`onRulingDone(done: readonly RulingDone[])`).
   Each page appends them to a pending ref and flushes once, in its own effect, which is declared
   after the store, and in the Machine list is the parent effect that runs after every scope's. The
   flush writes one line, with a `Sent …` sentence for each ruling and the count once, and makes
   one focus decision. Only after that does it update the "previous order" ref. New tests: two
   not-known cards finished by one poll in the Decisions view, and two workspaces' rulings done in
   one commit in the Machine list. Also a new row in the risk table.
2. **Arrow keys while read-only.** Agreed, added. An arrow key on the focused radio changes nothing
   while sending and while not known, and neither does a click on another word or on its label.
3. **Static 44 px / wrap test.** Agreed, cut. Phase 5's browser measurement is the check.

## Claude (COMMENT)

1. **Clear choice while read-only.** Decided: `aria-disabled="true"` and inert, the same treatment
   as the send button, and left in place so nothing moves under the focus. Tested.
2. **Migration churn understated.** Agreed. Phase 2 now names each kind: the selector renames, the
   pre-selection's flipped "disabled until chosen" assertions (with their files), `toBeDisabled`
   becoming `aria-disabled` assertions on the send button, and the radios' `disabled` becoming the
   group's `aria-readonly`. The risk-table row is corrected.
3. **The radio's accessible name, and `OptionText` being shared.** Decided: only the writable card's
   choices get the new markup and the name `accept Recommended`, and the `exact: true` lookups are
   migrated. The read-only `OptionList` (a card that takes no word, and `HistoryCard`) keeps today's
   "word: what it does", so those suites keep their names. The spec's layout is the writable card's.
4. **`querySelector('form')`.** Agreed. Migrated to `.decisions-form`, named in phase 2.
5. **Held branch must clear `notKnown`.** Agreed, stated. A held reason clears the entry as done
   does.
6. **Focus target computed against the previous order.** Covered by the flush order in Codex 1: the
   target is computed before the order ref is replaced, in the same effect.
7. **The Esc closer.** Named: a new `WorkspaceRulingScope` prop, `onEscape(rowKey)`. It removes the
   key from `expanded` and moves the focus to the toggle once the row has closed.
8. **`notKnownOutcome` re-deriving reasons.** Agreed. It is now built on `draftTarget`, plus the
   `done` equality check and the `open` case.
9. **Static CSS assertion.** Cut, as for Codex 3.
10. **Kept: naming `1 waits on you.` at the gate.** The architect's own words for the done line had
    the plural and `Nothing else waits on you.`. The singular is mine, added to the spec in that
    session, so I tell the architect at the gate, as I was asked to. That costs one line and
    reopens nothing.
