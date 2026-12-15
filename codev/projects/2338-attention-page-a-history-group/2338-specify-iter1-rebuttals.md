# Spec 2338, specify iteration 1: answers to the reviews

Both reviews asked for changes. Every point is taken; none is rebutted. Each was checked against the code
before it was taken. Both reviews warn the branch moved while they ran: the move was one commit to the builder's
thread file (`b1bea8383`), which does not touch the spec they read.

## Codex (REQUEST_CHANGES)

1. **A line row cannot be drawn "as written" from the contract.** Agreed. `DecisionHistoryTopic` gains `line`: the
   block as written in `## Ruled`, list marker and continuation lines included, which the row renders as
   markdown. `title` for a line is now its first line, marker removed, used for suggestions. Section 4 says each
   line is its own row, where Closed drew one list.
2. **A line chosen from the suggestions has nothing to open.** Agreed. Lines are suggested like any topic;
   choosing one shows that line alone, as its row (section 6, and a row in Edges).
3. **The tunnel reason overstates what the thread route serves.** Agreed, checked in `handleDecisionsThread`: for
   a closed item it serves only what Tower recorded. Reason 2 now says the questions and answers written in an
   item are in its text, which the page showed while open, and that the thread route serves the recorded ones and
   an ended request's thread.
4. **`firstSeenAt` has no use.** Agreed: removed from the card.

## Claude (REQUEST_CHANGES)

1. **"Nothing is written" contradicts reading the file as `GET …/api/decisions` does, which calls `log.seen`.**
   Agreed, checked in `readDocument` and `recorder.ts`. The History read locates and contains the file as that
   route does, but does not tell the log (section 2, reason 3, the success criterion, and test 12, which now
   reads twice a second apart).
2. **The cap silently hides older line matches.** Agreed. The answer carries `more`, and a search with more than
   fifty matches shows one line: "More match than these fifty: add a word to narrow them." With the box empty
   nothing is added: the placeholder already says the box reaches the rest. Slots were not reserved for lines:
   that would break the one order.
3. **A chosen title can exceed the box's 200 characters.** Agreed. The box never sends more than 200: a longer
   title is cut to its first 200 in the box, and still matches, since a word may be part of a longer one. The
   chosen topic is shown by its key.
4. **A line's `title` is under-specified.** Agreed; answered with Codex 1 (`line`, and `title` its first line).
5. **A line in the suggestions.** Agreed; answered with Codex 2.
6. **`writable: false` is not what makes a card read-only.** Agreed, checked in `DecisionCard` and the ask test:
   the question box shows on an item that cannot be ruled until a ruling stands. Section 5 now says the card is
   read-only because History draws it without the page's actions (no handlers, no draft store), and the contract's
   comment says `writable` is not the mechanism. Test 14 covers a "closed" item with no ruling and a host that
   gives `ask`.

Smaller notes, all taken:

- `docs/workspace-views.md` is added to the docs, with its token test.
- The host's result types are defined in the spec, with the open refusal code (#2155).
- `ended: 'done'` is now `outcome: 'ruled' | 'closed' | 'ended'`, the log's own words; the page says "done".
- The search's shape is named (a scan in Tower's JavaScript, since SQLite folds A to Z alone), with the remedy if
  the measurement misses.
- Closing and reopening the group keeps its box, chosen topic and open rows; a reload starts afresh. A document
  change does not replace a chosen topic.
- The architect's 390 px instruction is now a success criterion and a risk row.

On "what could be cut" (the suggestion list): kept. The owner asked for a filter and an auto-complete, and the
architect agreed to this list; the 390 px look decides, before the gate, with the architect.
