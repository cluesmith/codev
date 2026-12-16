# air-2404 thread: a conversation setting that can be read and not changed

## 2026-12-16: implement

Brief from the architect: build issue #2404 as written; the setting says whether it can be changed, and
the control and the pane read that one fact; no new prop through the panes; touch AgentPane.tsx as
little as possible (builder-air-2401 is changing it).

How it is built:

- `SettingDeps.write` is optional. The store has `changeable` (it was given a write), and its `set`
  rejects on a read-only store before touching its state, so it is never mistaken for a Tower that
  refused.
- The one fact the pane and the control read: the `ConversationSetting` a read-only store gives has no
  `set` (`useConversationSettingFrom` leaves it out). I chose an absent `set` over a `readOnly` flag
  beside a `set` that throws: one representation, not two that must agree, and TypeScript makes every
  caller check before it writes. Existing tests build settings with a `set`, so they read as changeable
  and pass unchanged.
- AgentPane.tsx: one line (plus a comment): no control when the setting is off and has no `set`.
- ConversationControl.tsx: `offers` is what the panel has for a setting with no `set`: a read tried
  again (unreadable) or the view tried again after it handed the tab back. Without it the panel does not
  open, the keys that open it are not taken, and `aria-expanded`/`aria-controls`/`aria-keyshortcuts`
  are left off. Turning off is drawn only with a `set`. A click on a setting with no `set` that is not on
  reads again (only reachable as "could not be read, no value known").
- Fixture: `conversation-pane.tsx` takes `codev.fixture.settingReadOnly` from storage and builds a store
  with no write, fed by the same event stream; `conversation-read-only.spec.ts` runs the browser check at
  390 and 1440.

## 2026-12-16: PR and consultation

- Checks: apps/web unit suite passed (130 files, 2592 tests); porch's build and packages/codev suite
  passed. Browser scenario passed at 390 and 1440; pictures in `codev/reviews/air-2404/`.
- PR #2406. First consult attempt found no PR (GitHub had not listed it yet); rerun.
- CMAP: codex APPROVE, claude APPROVE. Claude's notes and what I did:
  - Focus dropped when a read-only control is taken away with its panel open (unreadable, Try again
    answers off): fixed. The control gives the keys back on unmount; the restore check is one helper
    shared with `close()`. New test, which fails without the fix.
  - A named read-only factory: not done. The issue defines a read-only store as one made without
    `write`; the host that builds one is #2401's.
  - A long press on a read-only icon also eats its click: intended (a hold is not a click); the PR body
    says so.
  - Unguarded `localStorage` read in the fixture: left, as the terminal fixture reads its key the same
    way.

## 2026-12-16: architect's review of the focus fix

- Fault (architect): the unmount effect gave the focus back whenever `returnTo` was set, and a press
  outside closed the panel without clearing it. Open the panel, press elsewhere, type there; when the
  control later went away (read-only and off, or the pane closed, with a write too), the focus jumped
  back to where it was before the panel.
- Fixed: the outside press clears `returnTo`, so it is held only while the panel is open. Two tests,
  read-only and with a write, both seen failing first (focus went to the terminal, and to the field
  outside the pane), now pass.
- The earlier dashboard run had already finished (passed), so nothing to cancel; a new one runs on the
  new head.

## 2026-12-16: approved, merge next

- Dashboard run on the gate head passed. The owner approved PR #2406 on that head (relayed by the
  architect); I recorded the gate with porch. Next: porch's final record, then the merge once
  `codev check pr` reports CLEAR on the head porch names.
