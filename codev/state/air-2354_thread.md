# air-2354 thread — fullscreen agent tab through AgentPane, `view=conversation`

## 2026-12-15 — start

- Brief from main received (view=conversation only with fullscreen=1; other values ignored; no notice
  when the view is not available; no new control or setting; never write the per-tab storage key from
  the address; keep PR 2352's lastContentTabId/contentTab).
- Plan:
  - `App.tsx` fullscreen branch: draw the active tab through `renderAgentOrTerminal` with pane
    `'phone'` (the page's one pane, as the mobile layout does), shown; a shell stays a bare Terminal
    (the same function's fallback). `renderTerminal` then has no caller: remove it.
  - Read `view` once from the address with `fullscreen`; pass `opensOn: 'conversation'` to AgentPane
    for the fullscreen tab only.
  - `AgentPane`: `opensOn` held apart from the remembered mode; the person's flip clears it (and is
    remembered as any flip is); the setting turning off drops it without writing.
  - Tests: unit (`App.fullscreen.test.tsx`: nothing mounts before the tab is selected; AgentPane in
    fullscreen; view=conversation opens on the view and writes nothing; off → terminal); Playwright
    at phone and wide width for the three cases.

Next step: implement App.tsx + AgentPane change.
