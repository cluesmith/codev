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
