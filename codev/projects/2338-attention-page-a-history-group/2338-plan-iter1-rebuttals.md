# Plan 2338, plan iteration 1: how the reviews were taken

Both reviews were COMMENT. Every point was taken into the plan, after checking it against the code; one is
taken in part.

## Codex (COMMENT)

- **Seeding wording**: Phase 4 now says the file is written by the test, as `main` writes it (the stand-in writes
  none); everything Tower does goes through its routes.
- **A card as fetched, fetched again on reopening**: a Phase 3 deliverable and test.
- **Touch**: taken in part. Choosing on `pointerdown` would choose when a finger starts a scroll on the list, so
  D10 keeps the box's focus by preventing the option's `mousedown` and chooses on `click`, which a tap fires. The
  phone run now has touch (`hasTouch`, `isMobile`) and chooses with `tap()`.
- **First run, not a retry**: the criterion's row says the run's report is read for retries and flaky tests.
- **The workflow rename**: cut.

## Claude (COMMENT)

- **The empty title**: Phase 1 makes it the id on Tower, so the row, `inTitle` and the suggestion agree; tested.
- **Places, not texts**: D1's `assignClosingLines` returns each taken line's place in its id's list; tested with two
  byte-identical blocks of one id.
- **Reuse the card**: D8 now draws `DecisionCard` and `RequestCard` themselves, with the empty draft store, no
  actions and `anchored={false}`; each gains `ended` and `children`. The card is then the open card, notices and
  heading included. `writable: false` stays in D6, and the plan says why it matters.
- **`listed: false`**: stated in Phase 4, with why no scenario needs the Tower page.
- **Smaller**: `recordedRequests`' mapper is exported as `requestOnPage` and reused; a `q` of spaces is no search;
  the fetch test covers a Tower without the route, with `refusalOrError`'s return type widened; the sentence on
  recorded questions belonging to the id is in D6.
