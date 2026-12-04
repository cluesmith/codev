# air-2061 — the Tower page's Teams tab: Add a team, Stop a team

Builder log for issue #2061 (AIR). Base: PR #2062 (#2060's tabs) merged as 229895823.

## Rulings followed

- **Teams wording** (owner, 3 Dec; architect's relay): the page says team/Teams through `SITE_NOUN`
  (and its twin in tower.html); the routes, their answers and the host's method names keep
  "workspace".
- **Browser tests only on the Site suite's isolated Tower** (`playwright.site-manager.config.ts`,
  which refuses port 4100): a Stop test against the live Tower would end real agents' sessions. The
  screenshot test stops nothing: it runs on fixed reports and never confirms.

## Decisions taken

- **The launch route's answer names the workspace by its key.** `launchInstance` now returns
  `workspacePath` (its `workspaceKey(realpath)`), so the page finds the added row by key, not by
  what was typed (`~/x`, a symlink, a trailing slash). A field added to an existing route's answer;
  no new route.
- **One launch call for Start and Add** (`host.startWorkspace`, now resolving with Tower's answer)
  and one POST helper in tower.html (`postWorkspace`) for launch and stop: a non-JSON answer (a proxy's
  502) says "Tower answered 502" instead of a JSON parse error.
- **A stop is reported only when seen.** `SiteReads.readAgentsAgain()` resolves with the first agents
  read *begun after* the call (a read already on its way may predate the stop). Its snapshot decides:
  not running → the row lands in the stopped group (open for the visit, in view, focused); still
  running → "Tower answered the stop, but the next read still shows it running."; failed → says the
  read failed. The words live in `siteActions.ts`.
- **Add lands like an Overview visit**: once any read shows the added key running, SiteView sets the
  same `landing` the Overview uses; the adopted note is for the visit and clears with the tab.
- **The question's counts are the row's own**: `architectCount`/`builderCount` on the node, the
  numbers the summary already printed ("1 architect · no builders").
- **Focus**: Stop → Cancel in the question (the safe default for an act that ends sessions); Cancel
  or Escape → the row's Stop; confirm → the row; seen stopped → the stopped row. Add → the field;
  Escape/Cancel/success → Add; refusal → the field. React Aria draws a row's new content a render
  after the section, so the refocus waits on a MutationObserver (as #2060's landing does).
- **Add sits before the filter** in the header ("beside the filter"): Tab from the filter still
  enters the tree, which #2060's keyboard test relies on. The Add button is hidden while its form is
  open, so the page never shows two "Add" buttons.

## Surprises

- Unit tests asserting focus after Cancel/Escape must wait (`waitFor`): the observer answers in a
  microtask, after `act` returns.

## Review round (PR #2065)

- **codex** REQUEST_CHANGES only for the Windows run's link (dispatched, linked in the PR body).
- **claude** APPROVE with polish, taken:
  - an answer without `workspacePath` no longer reads "Could not add it": the launch happened, so the
    form says Tower added it but did not name it. The "Could not add it: …" wording moved to the view
    (as the stop's refusal already was); the form shows the view's words as given.
  - a landing after Add or Stop (settled by a read, up to ~11 s later) takes the focus only if it is
    still free: nowhere, or on the Teams section's own buttons and rows; never from a text field (the
    filter, the Add form) or from elsewhere (the Site Manager's terminal). It still opens and scrolls.
  - `focusAfter` drops a target the tree no longer shows, as the landing does.
  - a test for the prune effect (a question/refusal does not outlive its team's run).
  - the empty state names Add; the #430 guard counts call sites, not mentions, and catches
    hyphenated restart routes; `AddForm`'s unused `onClose` argument is gone.
- CI's tmp-residue check caught a `/tmp/fresh` stand-in path in the page test: now `/work/fresh`.

## Surprises (2)

- React Aria refocuses the row it remembers as focused when the focus enters the tree from outside
  with keyboard modality: a question opened by a click from outside (jsdom's modality) lost its focus
  to that row and closed on the blur. Not reachable by a person (a mouse sets pointer modality; a
  keyboard user is already in the tree), so the test starts on the row, as a keyboard user does.
