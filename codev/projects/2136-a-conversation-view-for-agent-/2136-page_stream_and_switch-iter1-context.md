### Scope of this review (written by the builder)

This review covers **two commits**. Please give a view on each, separately.

**1. Commit e81cb81a9 (`git show e81cb81a9`): phase 6's round-3 fixes, which no reviewer has seen.** Phase 6
(`page_drawing`) was force-advanced at porch's iteration ceiling right after round 3, so these fixes were never
reviewed. The architect asked that this phase's reviewers cover them. In brief:
- a test sets every string field of 13 tools to 21 lines, one field at a time, and requires line 21 hidden
  until "Show all". It found three fields that broke the 20-line size rule: the question header, an option's
  label and an unknown todo state. These now use `ClippedInline`;
- the sub-agent card draws its description whole. URLs that cannot be a link keep the size rule;
- cut paths are declared per call, and Edit shares its choice of shape with its renderer. Odd shapes join
  the cut matrix;
- an empty answer reads "No output".

Round 3's findings and the builder's answers are in `2136-page_drawing-iter3-rebuttals.md` in that commit.
Is each finding fixed, and fixed for every instance?

**2. Commits 6f1cda381, ed8bbe155 and 1e695c9ca (`git show 6f1cda381 ed8bbe155 1e695c9ca`): plan phase 7,
`page_stream_and_switch`.**
The second commit adds `__tests__/conversation/api.test.ts` (each error path of the view's calls to Tower)
and keys the view's inner part by terminal, so its menu, place and "New below" do not carry over to another
terminal. Both came from porch's pre-review checklist.

Page (`apps/web/src/`):
- `hooks/useSSE.ts`: listeners get each frame's parsed payload and `{ reconnected }`.
- `lib/api.ts`: `apiUrl` is exported.
- `conversation/api.ts`: the setting's GET and PUT, the stream URL and "Show earlier"'s page, all relative to
  the page and sent with the key header.
- `conversation/useConversationSetting.ts`: the setting is read once per page and updated by the broadcast.
  It is read again when the event stream reconnects, and is never taken as off when it cannot be read.
- `conversation/streams.ts`, the stream manager:
  - one stream per pane (Amendment B); the previous one closes at once;
  - a 30 s linger out of view or while the page is hidden;
  - backoff from 1 s doubling to 15 s, reset by a `hello`; reconnects carry `after=` the last cursor;
  - a 45 s silence watchdog (Tower pings every 15 s);
  - `reset` replaces the entries held; a new session gets a divider;
  - `hello {supported:false}` and a misfit hand the tab back to its terminal;
  - "Show earlier" has a generation guard;
  - a feed nobody holds any more closes at once.
- `conversation/anchoring.ts` and `ScrollKeeper.tsx`: a reader at the bottom follows new items. Otherwise
  the first row in view keeps its place, and "New below ↓" appears.
- `conversation/ConversationView.tsx`, loaded with `React.lazy`: a header with the Conversation | Terminal
  switch, the stream's state, and "View options". The options hold the fold control, Hide messages, the
  version note and "Turn off".
- `components/ConversationControl.tsx`: the control in the terminal's floating controls.
- `components/AgentPane.tsx`: the view as an overlay over the whole terminal area. In Conversation mode the
  terminal is blurred and `inert`. The per-tab key is `codev.conversationView.v1.tab:<tower path>|<workspace>|<tab id>`.
- `Terminal.tsx`, `App.tsx`, `useTabs.ts`: wiring.
- `conversation/model/positions.ts`: split out of `model/fold.ts`, so the storage module (in the main bundle)
  no longer brings the item model into the main bundle.

Tower: `/api/state` serves `harness` whether the setting is on or off.
- This is a change against plan point 3, by **the architect's ruling of 12:21 UTC today, in words: build
  option (b)**.
- Its conditions:
  1. no added work per request: `servedHarness` uses the conversation directory's 5 s memo of the delivery
     gate's identification, with no process lookup;
  2. SC1.1 holds; its counters test is unchanged;
  3. step 3's scratch-Tower test is updated;
  4. `/api/state` was timed on a scratch Tower: medians 2.04/1.83 ms before, 2.21/2.06 and 2.10/1.92 ms after.
     The setting-on path, unchanged, moved by the same ~0.1 ms.
- Also, the record reader's poll-failure warning now fires once per failure episode. Before, a second episode
  logged nothing.

Fixtures and scenarios (`apps/web/playwright/`):
- `fixture/fake-pty-socket.ts`, moved out of `terminal.tsx`: per socket path, with resize and connection
  counts, and xterm's screen read from its buffer.
- `fixture/conversation-pane.html/.tsx`: two panes of real `AgentPane`s.
- The stub Tower is per browser context (a cookie). It serves `t/<name>/workspace/<w>/` prefixes, an event
  stream with the setting's broadcasts, pings, and stream counts.
- `conversation.html` now mounts the real view through the stream manager.
- `checks.control()` opens "View options" first.
- `conversation/view.scenarios.ts`, run by `conversation-view.spec.ts`: SC1.1; SC1.2, SC1.8 and SC1.22 (page
  halves); SC1.3.

**Porch's checks run only packages/codev's build and unit suite, not apps/web.** The builder ran apps/web on
6f1cda381:
- `tsc --noEmit` clean, and the two new root-level test files are clean under a scratch tsconfig;
- vitest: 85 files, 1411 passed, 1 skipped (Node 26 here needs `NODE_OPTIONS=--localstorage-file=…`);
- Playwright: 50 passed. That is 31 in the default project (7 new view scenarios) and 19 in
  `terminal-in-agent-pane`;
- two mutations each turned one scenario red: importing the view eagerly, and letting the previous pane's
  stream linger.

Bundles:
- main before: 1,289.64 kB, gzip 382.13 kB;
- main after: 1,301.47 kB, gzip 386.28 kB;
- the view chunk: 60.17 kB, gzip 18.32 kB, plus 7.35 kB of CSS.

markdown-it and DOMPurify stay in the main bundle because the Decisions view already uses them.

Choices the plan left open, made here (to be named in the PR):
- **Every architect and builder tab renders through `AgentPane`**, whatever its harness or the setting. The
  plan said Claude Code tabs, while the setting is on. Swapping the component when the setting or harness
  arrives would remount the Terminal, which reconnects and replays it (against R2.6). And under the ruling, a
  Claude Code tab carries the control while the setting is off too. A non-Claude tab gets the same Terminal
  inside one more div, with no control.
  - **The architect accepted this reason in words (12:56 UTC), with two conditions for "off means today".**
    Built in commit 1e695c9ca, after porch's checks passed:
  - **Condition (1).** With the setting off, and on a non-Claude tab with it on, the terminal mounts once and
    gets the same props and the same size (Tower's resize count unchanged from load), and no element of the
    view is in the page. Two tests show this:
    - `__tests__/App.agent-pane-off.test.tsx`: the real App with the Terminal mocked. Each terminal mounts
      once, including when the harness arrives in a later state and when the setting goes on and off.
      Its props are the bare shell tab's, with the same handler identities. The one addition is the control
      on a Claude Code tab (R2.4). No view element or `[inert]` is in the page, and the view module never
      loads while the setting is off.
    - The scenario "Off means today for the terminals" in `view.scenarios.ts`. An agent terminal is sized
      as the bare shell beside it. Each terminal keeps one connection and its resize count from load through
      tab switches and the setting turning on, the covered Claude Code terminals included.
    - Breakages that turned them red: a Terminal remounted when the setting changes (both tests); the
      covered terminal narrowed (the scenario, resizes 2→3).
  - **Condition (2).** The existing terminal and dashboard Playwright suites pass unchanged with the setting
    off.
    - apps/web's `ime-replace.spec.ts` and `replay-and-dropped-keys.spec.ts` now also run, unchanged, in a
      second Playwright project, `terminal-in-agent-pane`. There the fixture draws its Terminal inside
      AgentPane with the setting read from the stub, off. A guard spec, `terminal-in-agent-pane.spec.ts`,
      shows that mode is in force. All pass: 12 + 6, and 12 + 6 bare as before.
    - The dashboard suites in `packages/codev/src/agent-farm/__tests__/e2e/` cannot run from a builder
      worktree: their setup activates the checkout itself as a workspace, and Tower refuses a builder
      worktree. They run through `dashboard-e2e.yml` dispatched on the branch.
- The view's options are a disclosure panel under its header, not a popup menu.
- The control's panel takes focus when it opens, so Escape closes it instead of reaching Claude Code. Focus
  goes back where it was when the panel closes.
- A tab handed back (unsupported, or a misfit) says why in its control, with "Try the conversation view
  again". The per-tab choice is not rewritten.
- The screenshot rulings B(1)–(4) touch the list's rows. This phase does not change the list, so they go to
  phase 8, as the ruling allows.

Deliberately left for later phases: the live card and `state` drawing (phase 8). SC1.8's 50 MB timing and
SC1.22's live card through the delay proxy are phase 9's real-Tower halves.
