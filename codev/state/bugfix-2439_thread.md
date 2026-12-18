# bugfix-2439 thread

Issue #2439: on an open decision card, `Ask its architect` opens a second text box instead of
asking. Wanted: one box ("Note or question"), two buttons (`Send "<word>"`, `Ask its architect`).

## Investigate

Reproduced from the code and #2431's tests (the card is shared, `packages/workspace-views`):

- `DecisionCard.tsx`: a writable card renders `RulingForm`, whose "Optional note" textarea is bound to
  the ruling draft (`ruling.drafts[id].comment`). Where the item's architect can be asked, #2431 adds
  `Ask its architect` as a disclosure toggle (`askOpen`/`askShown`, `aria-expanded`) that renders
  `AskForm` under the buttons (`decisions-ask-under`): a second textarea bound to a second store
  (`ruling.questions[id].text`) with its own `Ask` button.
- So the button can never send what is typed in the box the owner sees: it only shows the other box.
  Two stores, two boxes, by construction (`rulingState.ts`: `drafts` and `questions`).

Fix scope: the card (one box on a writable + askable card; the button sends the box's text through
the store), the store (an ask that takes the ruling draft's note as its question; a question draft
carried into the box; edits and the ruling held while the ask is out), `AskForm` loses its focus
hook, docs (`decision-protocol.md`, `agent-farm.md`, both trees). Many tests name the old box and
toggle (unit, app and e2e) and move with it. Fits BUGFIX: the design is fixed by the issue.

Architect's brief (2026-12-18): codex + gemini lanes only, one round; screenshots 390 px then 1440;
the gate names a scratch-port command that serves the card; nothing left running.

## Fix

Scope widened twice by the architect before any code: (1) the page never chooses a word, not the
recommended one and not an only word (`seen`); text with no word sends as `Send my own answer`;
(2) behaviour only, no layout or look change. Label `Your own words` on every card; placeholder
`Your own answer, a note, or a question` (askable) / `Your own answer, or a note` (nobody to ask);
`Type your answer` where the item lists no word; `Clear choice` kept, shown only while a word is
chosen.

What was built (`packages/workspace-views`):
- `freshDraft` holds no word. Everything that leaned on the page's choice (held texts, not-sent marks,
  the button's inert state) now follows the owner's presses only.
- The one box is the ruling draft's comment. `Ask its architect` calls the store's new `onAskNote`,
  which sends that text through the existing `host.ask` with a request id kept on the draft
  (`asked`), so a retry after a lost answer records the question once. A refusal lands in
  `Draft.refusal` under the box and the text stays. While the ask is out the box is read-only, both
  buttons inert, and `onSubmit` refuses, so the text never goes twice. After a send the draft is
  dropped if nothing the owner did is left, so nothing waits as unsent.
- `reconcile` folds a question draft typed in the no-word box into the one box once its item takes
  a word: note first, then the question on its own line. One draft per item on the card; the card's
  held notice says "draft". A question already held at the top (#2244) stays held with its own Send
  and still goes before a word sent on its item: folding it in would change #2244 (codex raised it;
  my call, named at the gate).
- Cards that take no word keep `AskForm` (its own box and Ask); a card nobody can be asked has no Ask
  and keeps its reason sentence.
- The done line for text alone reads "Sent your own answer." to follow the button.

Tests: unit and app tests moved off the toggle and the pre-chosen word; new tests for one box (no
second box at any moment, word kept, focus, inert empty Ask, refusal, in-flight state, carried
drafts). E2E (CI): the four decisions specs moved likewise, plus one walk at 390 then 1440 px with
pictures (empty, typed, asking, in the thread, refused). Local: workspace-views 710/710, the touched
web files 119/119, the VS Code webview file 12/12; type checks clean.

Docs: `decision-protocol.md` and `commands/agent-farm.md` in both trees; `arch.md`'s card line.

## PR (#2440)

Review round, codex and gemini lanes only (the brief). codex REQUEST_CHANGES: my PR body and docs
said a held question folds into the box; only a live question draft does, and a held one keeps its
#2244 Send. Kept the code and fixed the claims (folding it would change #2244). gemini APPROVE, with
the same wording note and one about the keyboard follow (below). Rebuttals in the project folder.

Local browser runs (throwaway Towers, scratch state and socket dirs, never 4100):
- `decisions-tab.test.ts` in full: all passed, the new #2439 walk at 390 then 1440 included.
- `bugfix-2253-keyboard.test.ts` failed 4 at first. The empty card's longer label wraps the button row
  on a phone, so `Ask its architect` sits under the send button, and the page's keyboard follow kept
  only the send button in sight (`submitOf`). Fixed in `apps/web/src/lib/visibleArea.ts`: it follows
  the ruling form's whole row. One case still did not fit: the Tower page at 390x600 (300 px seen), where
  a three-row box and two rows of buttons are taller than what shows under the header, so the box wins
  and the wrapped Ask is a scroll away while the box is empty. There Ask does nothing but focus the box,
  and once text is typed the row is one line and both show. The #2365 question case now measures the box's
  send button, and checks Ask in sight once typed: 8/8 passed.

Pictures (5 states, 390 then 1440) are in `codev/projects/bugfix-2439-decision-card-one-text-box-ask/`,
from the e2e walk on this branch's build. The architect's serve command was run once end to end on a
scratch port and stopped; nothing was left running.
