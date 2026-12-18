# Specification: Decision cards: answer by choosing

Issue #2431. The issue is the design; this spec fixes the one open decision (the host contract)
and the edges the issue leaves to it. Words in `code` or quotes are the card's exact words.

## Problem Statement

On a decision card the owner answers by filling a form: nothing is chosen for them, the button says
"Submit" whatever it sends, and when a request gets no answer the card shows a transport error with
the button live again, so the owner cannot tell whether the word went and may send it twice. The
owner wants to answer by choosing: the recommended word already chosen, one button that says what
it sends, and a known state when no answer comes.

The card is shared (`packages/workspace-views`: `DecisionCard`, `rulingState`), so every host gets
the change together: Tower's Attention tab (the Machine list, `apps/web/src/machine/DecisionsPanel`),
the workspace dashboard's Attention tab (`apps/web/src/components/DecisionsView`), the VS Code view,
and any host outside this repository that embeds the views.

## Current State

- A writable card shows its words as radios with a "Recommended" tag on a decision's first word,
  a "Comment" box, and a `Submit` button (`Submitting…` in flight). The radios sit in a
  `<fieldset disabled>` while in flight, so the focus is lost from them.
- Only an item with one word (a task's or information's) starts with it chosen. A decision starts
  with nothing chosen.
- The form is a `<form>` whose submit event sends: Enter on a radio (implicit submission) sends.
- `rule()` answers `document`, `refused` or `error`. A transport failure is an `error`, shown under
  the form with the button live, exactly like a known failure. A host that throws is shown as an
  error too. A host that never answers leaves the card `Submitting…` for ever.
- A refusal is shown under the form and the draft is kept. A chosen word the item stops offering is
  cleared and named.
- The question box (Spec 2209) sits above the ruling form, always shown, with its own `Ask` button.
- In the Machine list a row opens and closes with its toggle only; a closed row says nothing of a
  draft inside it.

## Desired State

### Selection

- A decision's (and an operational item's) recommended word is selected when the card is first
  shown: the first option marked `recommended`. An only word on a task or information item stays
  selected, as today. Several words and none recommended, or a task with several words: none
  selected. (Operational is included because it is the other kind whose words are a choice with a
  recommendation, `recommends(kind)`; tasks and information keep today's rule.)
- **The page's own selection is not a draft.** Until the owner touches the card, the selection is
  computed from the item on each render and stored nowhere: it is never held when the item leaves,
  never sets `data-codev-unsent`, and follows the item when its recommendation changes. The first
  press of a word (the already-selected one included, though a native radio fires no change for
  it), Clear choice, or keystroke in the note makes a draft, which from then on is the owner's and
  is kept, held and marked exactly as drafts are today. Pressing send makes it the owner's too (a
  refused send keeps it as a draft).
- Pressing a word selects it and sends nothing. **Nothing but the send button, or Ctrl/Cmd+Enter in
  the note, sends**: Enter on a word does not, and a touch that lands on a word, scrolling or not,
  can at most select it. The ruling form stops being a `<form>` element (it stays the element with
  class `decisions-form`, carrying `data-codev-unsent`), so there is no implicit submission to guard
  and the question box's own `<form>` never nests inside it.
- `Clear choice` stays as a small text button after the words while a word is selected (radios
  cannot be unselected; a note alone must stay possible). Its class stays `decisions-link-btn`, so a
  host may hide it in its own CSS.

### The send button

| Selection and note | Button |
|---|---|
| A word, with or without a note | `Send "wait"` (the word as written) |
| No word, a note | `Send note` |
| Neither | `Choose one`: `aria-disabled="true"`, still focusable, does nothing |
| An item that offers no words (a `**Your word:**` line with no backticked word is still writable) | `Send note`, `aria-disabled` until the note holds text: there is nothing to choose |

No confirmation step and no delayed send. The recommended answer is one press; any other is two.

### The note and the question

- The comment box stays under the words, labelled `Optional note`, placeholder
  `Add a note, if you like`. Enter makes a new line; Ctrl or Cmd with Enter does what the send button
  does (nothing when it reads `Choose one`, nothing while it is not live).
- The question control (Spec 2209) becomes the second button, `Ask its architect`, beside the send
  button, on a card that takes a word and can be asked about. It shows the question box (unchanged:
  its label, box, `Ask` button, states and refusals) under the buttons and moves the focus into it; it
  is `aria-expanded` and pressing it again hides an empty box. The box is shown by itself whenever it
  holds text, is in flight, or carries a refusal, so nothing typed is ever hidden. A card that takes no
  word but can be asked (an unknown kind) shows the box as today; an item nobody can be asked about
  shows today's line instead of the button.

### Sending, and after

One request for one press; the page never sends a ruling again by itself.

| What comes back | What the card shows |
|---|---|
| In flight | The button reads `Sending…` and does nothing; the words and the note are read-only (not `disabled`), so they keep the focus and a click or an arrow changes nothing. The words' `fieldset` is a `radiogroup` with `aria-readonly="true"` while read-only, so assistive technology says so; the note is a native `readOnly` box. |
| `document` (done) | The draft is gone; the card takes no word (the Machine list drops its row; the Decisions tab keeps the card showing what was written under it, as today). One polite announcement, two sentences: what went (`Sent "wait".`, or for a note alone `Sent your note.`), then what still waits (`2 wait on you.`, `1 waits on you.`, or `Nothing else waits on you.`). The count is the list's own waiting count after the ruling, the number its header shows: items with nothing under their word line, and requests waiting on the owner (`waitingCount`; the Machine list's, across its workspaces). If the focus was in the card or nowhere, the next card that still takes a word, after it in the list's order (else the nearest before it), takes the focus: the card itself, never a control inside it. With none, the card keeps it where it stays (Decisions tab), else the list. |
| `refused` | The reason under the words (`role="alert"`); selection and note kept; the button live again. As today. |
| `error` (a host's known failure) | As today: the message under the words, selection and note kept, the button live. |
| `not-known`, a host that throws, or no answer within 30 seconds | `It is not known whether this was sent.` (`role="alert"`), with the host's message, if any, under it, and `Read again` in the send button's place. Words and note read-only. |
| The chosen word is no longer offered | The selection is cleared and a line says so; the note is kept. As today, its last sentence reading `Your note is kept.` |

**Read again** calls `host.read()` and sends nothing.
While that read is in flight, `Read again` is `aria-disabled` and the words stay read-only. A read
that returns a document hands it to the view as any read's (`onDocument`), and the item is judged:

- **ruled with exactly what was sent** (the text under its word line equals the word, a blank line,
  and the note, line endings aside): done, as above;
- **anything else that ends it** (ruled otherwise, gone, duplicated, not writable): the draft is held
  at the top as today's reconcile holds it;
- **still open**, nothing under its word line: only a Read again the person pressed makes the card
  live again, with the selection and note as they were (a word no longer offered is cleared and
  named, as above). Any other read (the view's polls) changes nothing: the card stays not known.

A read that fails (`not-found` or `error`, the read's own kinds) leaves the card not known, with the
read's message under its line and `Read again` live again.

These are the only ways out of the state: a read may finish a card by itself, never make it live.
An answer that arrives after the 30-second deadline is taken only while the card is still not known
and no read of its own is in flight, and then as if it had come in time: a document finishes it
(done), a refusal or a known error makes it live again with the reason shown (either is proof that
nothing was written), a `not-known` changes nothing. Otherwise it is dropped. The deadline covers `host.rule`
alone, not the questions sent before it (#2244).

### Where the new state lives, and what each page does

- The card's sending and not-known states, the host's message, the deadline, the read in flight
  and the late-answer guard join `submitting` in the store (`RulingState`, `useRulingState`), not
  the card: the Machine list unmounts a closed row's card, and the state must outlive it.
- The store tells its page when a ruling is done (the item and what was sent). The page owns what
  spans the list: the polite status region, the count in the done line, and where the focus goes
  next. The shared Decisions view does both for its own list (so the workspace dashboard and VS
  Code get them unchanged); the Machine list, whose order and count span workspaces, does its own.
- The Machine list also changes for its rows (below): Esc, `Not sent` (the store reports which items
  hold an owner's unsent draft, as it reports held drafts today through `onHolds`), its status
  region, and the focus after done. Those are the issue's, for that list; nothing else in Tower's
  pages or the VS Code view changes but the hosts' rule mapping.

### The host contract

`rule()` answers one more union, `DecisionRuleResult`, defined in `packages/workspace-views/src/host.ts`
and exported with the other host types:

```ts
export type DecisionRuleResult =
  | DecisionRulingResult                      // document | refused | error, unchanged
  | { kind: 'not-known'; message: string };   // sent, or perhaps sent; no answer that can be read

interface DecisionsViewHost {
  rule(request: DecisionsRuleRequest): Promise<DecisionRuleResult>;
  // ask() keeps DecisionRulingResult
}
```

A host typed `rule(): Promise<DecisionRulingResult>` still satisfies the interface (a narrower
return type), compiles unchanged and behaves as today plus the new selection and button; its
`error` keeps today's meaning. A host answers `error` only for a failure known to have sent nothing,
and `not-known` for anything else that is not the document or a refusal; the `message` is the
host's own words, shown under the card's sentence when not empty. Still "never thrown": a throw is read as
`not-known`. Nothing in `codev-types` changes: Tower's routes and their answers stay as they are; the new kinds are a host's
reading of its own transport.

The hosts in this repository adopt it where they have the case, and nowhere else:

- **Tower's web host** (both Tower pages, `apps/web/src/lib/api.ts` `postDecisionRuling`): a rule
  request that got no readable answer (the fetch threw, the body is not JSON, or it is neither the
  document nor a refusal) answers `not-known` with today's message. Read and ask keep `error`.
- **The VS Code bridge** (`apps/vscode/src/workspace-views/decisions-bridge.ts` `rule`): `unreachable`
  (a timeout, a reset) and `unreadable` answer `not-known`; `Tower not running` (a refused
  connection: nothing was sent, #1950) and "not connected" stay `error`. Its webview message type
  carries the wider result.

### Layout

- Words always stacked, in the item's order; never side by side, never a menu. Each word is a
  full-width target (its `label`) at least 44 px tall: the word in bold on the first line with the
  `Recommended` tag beside it, its meaning on the line under it. Word, meaning and tag are separate
  elements (`decisions-option-word`, `decisions-option-desc`, `decisions-badge`).
- `Recommended` stays text in a tag, and is part of the radio's accessible name (name: the word and
  `Recommended`; description: the meaning).
- One column in the views' own CSS: question, body, words, note, buttons. The card's body
  (`decisions-card-body`) and its form (`decisions-form`) are separate elements, so a host may set
  them in two columns in its own CSS. Tower's CSS stays one column.
- Buttons at least 44 px tall; the row of buttons wraps and no button shrinks.
- Only the views' existing `--codev-wv-*` variables; no new colour for recommended or selected.

### Keyboard and screen reader

- Tab order: the words (one tab stop; arrows move and select and send nothing), `Clear choice` when
  shown, the note, the send button, `Ask its architect`.
- Native radios in a `fieldset` whose `legend` is the kind's word label (`Your word`). The send
  button's accessible name is its visible words. Done is a polite status (`role="status"`, in a
  region present before the text arrives, outside the card, so it outlives the card); refused and
  not known are alerts.
- **The Machine list's rows** (a row that opens and closes): Esc inside an open row's card closes the
  row, keeps the draft and returns the focus to the row's toggle (not while an IME composition is in
  progress). A closed row says `Not sent` in its line when it holds the owner's draft with text and
  its card is neither sending nor not known (a page's own selection is no draft and says nothing). After done, the next decision row takes the focus: its card if the row
  is open, else its toggle.

## Success Criteria

- [ ] A decision (and operational item) is first shown with its recommended word selected and the
      button `Send "<word>"`; one press sends that word.
- [ ] The page's own selection sets no `data-codev-unsent`, is never held when the item leaves, and
      follows a changed recommendation; once the owner chooses or types it is kept as today.
- [ ] Tasks and information keep today's selection rule.
- [ ] The three button labels as above; `Choose one` is `aria-disabled`, focusable, inert.
- [ ] Enter or a click or a touch on a word never sends; Ctrl/Cmd+Enter in the note sends.
- [ ] Each row of the "Sending, and after" table, the not-known row reached through a stand-in host
      answering `not-known`, a throwing `rule()`, and one that never returns.
- [ ] Read again calls `read()` only, never `rule()`; an item still open after a Read again the
      person pressed is live again with the selection and note as they were.
- [ ] No read the person did not press (the view's polls) ever makes a not-known card live: it may
      only finish it (done, or held as today).
- [ ] A host that returns only `document | refused | error` compiles unchanged and behaves as today
      plus the new selection and button.
- [ ] Tower's web host answers `not-known` for a rule with no readable answer; the VS Code bridge for
      unreachable (but not refused) and unreadable.
- [ ] Done: one polite announcement in a region present before it, `Sent "wait".` or `Sent your note.`
      then `2 wait on you.` / `1 waits on you.` / `Nothing else waits on you.`; the focus moves to the
      next card that takes a word only if it was in the card or nowhere, and never to a control (a
      stuck card's Open included). In the Decisions view and in the Machine list.
- [ ] Machine list: Esc closes a row keeping the draft and the focus on the row; a closed row with an
      unsent draft says `Not sent`; closing a row mid-send or while not known loses no state.
- [ ] Words stacked, 44 px targets and buttons, only existing CSS variables (the tokens test holds).
- [ ] The question box, requests, replies, History and held drafts behave as today (their suites pass
      with only selector changes for the renamed and moved controls). The assertions that change in
      meaning are the hosts' rule mapping: the VS Code bridge's timeout and the web host's
      transport failures now answer `not-known`.
- [ ] Browser tests at 390 px then 1440 px: one press sends the recommended word; another word then
      send sends that one; a scroll gesture starting on a word sends nothing; no answer shows Read
      again and Read again sends nothing.
- [ ] Pictures at 390 px first, then 1440 px, in `codev/reviews/2431-decision-cards-answer-by-choos/`:
      a decision as first shown, another word chosen, sending, no answer with Read again, refused.

## Constraints

- No `## Baked Decisions` section in the issue. The issue's words are the card's words exactly; the
  words the issue does not give (the done line, `Your note is kept.`) are the architect's
  (2026-12-17).
- `codev-core` and `codev-sdk` never import each other; the views import `codev-types` as types only.
  The new result kinds live with the views' other host types.
- No change to the decisions file's format, to Tower's routes, or to what Tower writes.
- Tower's own pages and the VS Code view change only where the contract needs them to, and the
  Machine list where the issue names it (its rows' Esc and `Not sent`, its status region and focus
  after done).
- Tests run against a trial Tower with a scratch decisions file, never the live Tower or the real
  `codev/state/pending-decisions.md`.

## Assumptions

- The VS Code bridge answers by itself before the card's deadline (the SDK's timeout is 10
  seconds). Tower's web host does not: its `fetch` has no timeout, so on a hung connection the
  card's 30 seconds is the only deadline, and a late answer is an ordinary case on Tower's pages.
- Tower refuses a second ruling on a ruled item (`already-ruled`) or a changed one (`item-changed`),
  so a second press after a card is live again cannot write twice.
- No host, in this repository or outside it, needs an "accepted, not yet confirmed" state: the one
  outside it answers with the machine's own document in one request (the architect, 2026-12-17), and
  its own no-answer words come after 8 seconds, inside the card's 30-second backstop.

## Solution Approaches

### Approach 1: two new result kinds on `rule()` (recommended)

`not-known` as a member of a wider `DecisionRuleResult` for `rule()` only (the issue's second
state, "accepted, not yet confirmed", was dropped by the architect: no host needs it). Existing
hosts compile and behave unchanged (a narrower return type satisfies a wider one); each state is
its own kind, so the card's handling is an exhaustive switch; `ask()` is untouched.
Risk: low. Cost: one type, two host mappings.

### Approach 2: a field on `error` (rejected)

`{ kind: 'error'; message; outcome?: 'not-known' }`. Every reader of `error` must check the field,
and a reader that forgets shows a ruling that may have been written as a failure with the button
live, inviting the second send this issue removes; and it leaves no room for another state but by
more fields on `error`.

### Approach 3: read every `error` as "not known" (rejected)

No contract change. It changes every existing host's behaviour against the issue's rule, turns known
failures ("not connected: the ruling was not sent", a refused connection) into a needless Read again,
and still gives a host no way to say it has answered for a failure it knows.

## Open Questions

- **Decided by the architect (2026-12-17)**: the contract as in Approach 1; Tower's web host and the
  VS Code bridge answer `not-known` for a rule request with no readable answer, a known failure
  (not running, refused, not connected) stays `error`; no `requested` kind at all (dropped: no host
  needs it); a not-known card is finished by any read but made live only by a Read again the person
  presses; the 30-second deadline kept as a backstop; the done line's words and `Your note is
  kept.`; the reading of `Ask its architect`.
- **Nice-to-know**: whether a host wants the 30-second deadline configurable. Not offered.

## Test Scenarios

Unit (vitest, the views' fake host): selection per kind and recommendation; the page's selection
not a draft (no marker, not held, follows a change, becomes a draft on the first edit); the three
labels and `Choose one` inert by click and Ctrl+Enter; Enter on a radio sends nothing; each table
row, `not-known` from a stand-in host, a throwing `rule()`, a never-settling one with
fake timers, a late answer taken or dropped; a press of the already-selected page word makes a
draft; the word's accessible name and description; `aria-readonly` and inert clicks and arrows while
read-only; `Ask its architect`'s `aria-expanded` and focus, and the box showing itself with text;
the done line in a live region present before it, with each count form; Read again reads and never rules, and its three
outcomes; done's announcement and focus (never a stuck card's Open); a host of today's kinds only.
Hosts: the web host's rule mapping (fetch throws, bad JSON, neither shape) and that read and ask
keep `error`; the VS Code bridge's mapping. Machine list: Esc closes and keeps; `Not sent`.

Browser (Playwright against a trial Tower and scratch file, 390 px then 1440 px): the four flows in
the Success Criteria, the no-answer flow by aborting the rule request in the page.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| The page's selection leaks into a draft and blocks a reload or is held | Medium | Medium | Stored nowhere until an edit; tests on the marker and on holding |
| A late or duplicated answer flips a card that has moved on | Low | Medium | Late answers taken only while not known with no read in flight |
| Moving the question box behind a button hides a typed question | Low | High | The box shows itself whenever it holds text, is in flight or refused |
| Existing suites break on the renamed controls (`Submit`, `Comment`) | High | Low | Update the selectors in the same PR; the only behaviour assertions that change are the hosts' rule mapping, named in the Success Criteria |
| A new state kept in the card is lost when a Machine row closes | Medium | High | Kept in the store beside `submitting`; a test closes a row mid-send and while not known |
| Focus moves under a person who has gone elsewhere | Low | Medium | Moves only when it was in the card or nowhere |

## References

- Issue #2431; Spec 1819 (the Decisions view), 1963 (host adapters), 2045 (the Machine list),
  2209 (kinds and questions), 2269 (requests), 2338 (History), #2244 (questions before a ruling),
  #2375 (`data-codev-unsent`), #1950 (a refused connection sent nothing).
