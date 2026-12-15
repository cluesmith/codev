# bugfix-2357 thread — Dashboard: reloading a fullscreen page shows an empty page

## 2026-12-15 — Investigate

**Brief from the architect (main):** keep it small; with `fullscreen=1`, `tab=` stays in the address and
the ordinary layout keeps removing it; change the "keeps other params" test on purpose and say so in the
PR; a fullscreen page whose tab does not exist says so in one line. Depends on PR #2355 (issue #2354,
not merged, head 7e3c39596): it rewrites the fullscreen branch of `App.tsx` and adds
`App.fullscreen.test.tsx` and the browser test `issue-2354-fullscreen.test.ts` (with
`TowerPaneDriver.openFullscreen`). Read it from my folder, do not check it out; merge main once when the
architect says it merged. Touch as little of `App.tsx` as possible until then. `view=conversation`
must survive the reload too. Whole-suite runs need the architect's "go"; single files do not.

**Reproduced** (throwaway vitest with the real `App` + `useTabs`, deleted afterwards):
- `?tab=U1&fullscreen=1` draws U1's terminal; the address is then `?fullscreen=1`.
- Opening that address again (a reload) draws `.fullscreen-terminal` with no children, no text, no
  terminal mounted, and stays so.
- `?tab=gone&fullscreen=1` is the same empty page.

**Root cause:**
- `apps/web/src/hooks/useTabs.ts`, the `?tab=` effect: once the tab is matched it deletes `tab` from
  the address with `history.replaceState`, in both branches (`architect:<name>` and the general one),
  with no regard to `fullscreen=1`. A reload then names no tab.
- `apps/web/src/components/App.tsx`, the fullscreen branch: anything but a terminal tab as the active
  tab is treated as "still waiting for the tab" and drawn as an empty container. It cannot tell waiting
  (no state yet) from done-and-nothing-to-show, so a missing tab, or no tab, is empty for good.
- Adjacent, same root (the fullscreen page has no fixed tab of its own): `useTabs`' auto-switch effect
  still runs in fullscreen. A new tab (a spawned builder, or a file link clicked in the terminal) is
  selected, so the page jumps to another terminal, or goes blank on a file tab, unmounting its
  terminal; and when the page's tab disappears it falls back to the architect instead of saying so.

**Fix plan (BUGFIX scope, ~40 LOC of source):**
- `useTabs` reads `fullscreen=1` once. In fullscreen: `tab=` stays in the address (`item` is still
  removed, as it is a one-time focus); the page's tab is the one the address names and nothing else:
  no auto-switch to new tabs, no fallback when it goes; an unmatched or absent `tab=` leaves the page
  on no tab. It returns `tabMissing`: fullscreen, the address read against a real state, and the
  page's tab not among the tabs. A tab that appears later under that id is drawn.
- `App.tsx`: one line in the fullscreen branch, "This tab no longer exists.", when `tabMissing`; the
  waiting state stays an empty container (no flash of the line before the state arrives).
- Tests: `useTabs` unit (fullscreen keeps `tab=`, ordinary removes it, other params kept in both,
  missing/absent/gone tab, no auto-switch in fullscreen); an App-level reload test; the browser test
  (open fullscreen, reload, drawn again with one terminal connection; `view=conversation` still in the
  address) goes on top of PR #2355's driver once it merges.

**Next step:** `porch done bugfix-2357` → fix phase.

## 2026-12-15 — Fix (in progress)

**Done and pushed:** `5b6a11500` Fix, `8df799a7d` Test.
- `useTabs.ts`: reads `fullscreen=1` once. Fullscreen keeps `tab=` (still removes `item=`), starts on
  no tab (`''`), keeps an unmatched `tab=` as its id (a tab that comes later under it is drawn), skips
  the auto-switch effect (no jump to a new builder or file tab, no fallback to the architect), and
  returns `tabMissing` (address read against a real state, and the page's tab not among the tabs).
- `App.tsx`: 2 lines (destructure `tabMissing`; the one line "This tab no longer exists." in the
  fullscreen branch). Lines PR #2355 does not touch. `index.css`: `.fullscreen-missing` (padding, muted).
- Tests: `useTabs.fullscreen.test.ts` (new), `App.fullscreen-reload.test.tsx` (new),
  `useTabs.decisions-item.test.ts` "keeps other params" changed on purpose (+ a fullscreen case).
  Without the fix 19 of 30 fail; with it 30/30. Neighbouring `useTabs*`/`App.*`/MobileLayout files:
  111/111. `tsc --noEmit` clean.
- Local Node is 26: its own `localStorage` global shadows jsdom's, so every App test logs unhandled
  `getItem` rejections (pre-existing; CI pins Node 22). Run web tests here with
  `NODE_OPTIONS=--no-experimental-webstorage` for a clean run.

**Waiting on:** PR #2355 to merge (architect tells me). Then:
1. `git fetch origin main && git merge origin/main` (once), re-run the three test files and
   `App.fullscreen.test.tsx`.
2. Browser cases: draft at `tmp/bugfix-2357/draft-2357-browser.ts` in this worktree (ignored, survives a restart) — add `reloadFullscreen(id)` to
   `TowerPaneDriver` (the existing `reload()` re-walks the ordinary layout's tabs), and two cases to
   `issue-2354-fullscreen.test.ts` (reload draws the same tab, one connection, `tab=` and
   `view=conversation` still in the address; a missing tab says so in one line). Fix that file's
   stale comment "(the page took `tab` out of its own once it was handled)".
3. Ask the architect's "go" for whole suites (porch's build+tests check, the conversation config run);
   pictures at 390 first, then 1280, into `codev/reviews/bugfix-2357/`.
4. `porch done bugfix-2357` (fix), then PR, dashboard-e2e dispatch, CMAP, gate.

## 2026-12-15 — Architect's review of the fix (13:07)

**Accepted, as the architect's decision:** a fullscreen page stays on its own tab (no jump to a new
builder or file tab, no fallback to the architect).

**Asked, and done** (`4f8fd71b6` Fix, `0c2266c2a` Test):
1. Wording true in all three cases (no tab named, none of that name, gone since):
   **"This address names no open tab."**
2. File link in a fullscreen terminal, stated for the PR under *Noticed, not changed*: Tower opens the
   file tab (POST `api/tabs/file`) and the page stays on its terminal: nothing visible on that page; the
   file tab is there in the ordinary dashboard. Before this fix the page auto-selected the file tab,
   went blank and unmounted its terminal (the new App test fails on the old source). Opening it in a new
   window would happen after an `await`, where popup blockers may refuse it: not a reliable line or two,
   so not changed.
3. Checked and pinned in `App.fullscreen-reload.test.tsx`:
   - slow first load: nothing drawn while there is no state (300 ms held), and a DOM watcher across the
     whole load never sees the line on the way to the tab. Proven able to fail: with the `addressRead`
     guard removed the watcher records the line for one commit and the test fails.
   - a tab listed after the page opened is shown without a reload (the line, then its terminal, mounted
     once); a builder listed before its terminal started shows "No terminal session", then its terminal
     when the terminal id arrives, without a reload.
   Count: against the pre-fix source 21 of 33 fail; with the fix 33/33. (The slow-load and
   terminal-starts-later cases pass on the old source too: they pin behaviour the fix keeps.)

**Gotcha (zsh):** `git show $BASE:apps/...` — zsh reads `$BASE:a` as the `:a` modifier. Brace it:
`"${BASE}:apps/..."`. Cost one wasted run, nothing lost (files restored from a scratch copy).

**Still waiting on:** PR #2355 (needs the owner's word; the architect tells me). No PR until then.
Next steps unchanged from the list above (merge main once → browser cases → go for whole suites →
porch done → PR).

## 2026-12-15 13:47 — Architect, to all builders: runners backed up

Push only when a step is complete, not commit by commit; never re-run or re-dispatch a run to hurry
it. (This entry is committed locally and goes up with the next complete step.)

## 2026-12-15 15:33 — Restart notice: state saved

**State:** fix phase. Fix and tests committed and pushed. No PR (none until PR #2355 merges, which
waits on the owner's word). Nothing runs from this folder. The browser draft is at
`tmp/bugfix-2357/draft-2357-browser.ts` (ignored; survives the restart).

**Exact next step after resume:** read this thread, then wait. Run no whole suite before the
architect's one line. When the architect says PR #2355 merged:
`git fetch origin main && git merge origin/main` (once), then re-run the single files
`useTabs.fullscreen.test.ts`, `useTabs.decisions-item.test.ts`, `App.fullscreen-reload.test.tsx` and
`App.fullscreen.test.tsx` (with `NODE_OPTIONS=--no-experimental-webstorage`). After that, the browser
cases from the draft, then the remaining steps listed under "Waiting on" above.

## 2026-12-15 — PR #2355 merged; main merged once; browser cases

- `git merge origin/main` (main 9441bb895, PR #2355 in) merged cleanly; my `App.tsx` lines sit after
  #2355's fullscreen branch unchanged. No library or lockfile changes came with it.
- Unit, the four single files (`useTabs.fullscreen`, `useTabs.decisions-item`, `App.fullscreen-reload`,
  #2355's `App.fullscreen`): 48/48. Web `tsc --noEmit` clean.
- Browser, in `issue-2354-fullscreen.test.ts` (the fullscreen page's suite; conversation config: two
  fresh Towers, scratch HOME/agent-farm/socket dirs, trial port, no Machine Manager, echo-stub agents):
  - `TowerPaneDriver.reloadFullscreen(id)`: `page.reload()`, then wait for that tab's socket.
  - "reloaded on a slow first load…": `/api/state` held 1.5 s on the reload; an init-script
    MutationObserver records whether the line is ever added; for `''` and `&view=conversation`: the
    same tab drawn again, its terminal connected once (the shell's not at all), `tab=` and
    `view=conversation` still in the address, the conversation reopened and nothing remembered.
  - "a page whose address names no open tab, or whose tab closes while it is open…": a fullscreen
    shell closed through Tower (`DELETE …/api/tabs/<id>`) shows the line; an address naming no tab
    shows the line, keeps its `tab=`, and connects no terminal.
  - Stale comment in that file fixed ("the page took `tab` out of its own" is no longer so).
  - Result: whole file 10/10 across the runs (8 of #2355's/mine on run 1; my reload case failed on my
    own `.xterm-rows` check: WebGL renderer, no DOM rows; replaced by `.xterm-screen` visible + the
    picture); my 4 cases passed on run 2.
  - **Fails without the fix:** dashboard rebuilt from origin/main's `useTabs.ts`/`App.tsx`, the reload
    case failed on both viewports: address `?fullscreen=1` where `?tab=architect&fullscreen=1` was
    expected. Dashboard then rebuilt from the fixed sources.
  - e2e files type-checked with a throwaway tsconfig (tests are excluded from the package's tsc).
- Pictures, phone first: `codev/reviews/bugfix-2357/d-reloaded-phone-390.png`,
  `e-no-open-tab-phone-390.png`, then the `-desktop-1280` pair.

**Next step:** one line to the architect, then wait for "go" before a whole suite (porch's build +
tests check runs on `porch done`). Then `porch done` → PR → dashboard-e2e dispatch → CMAP → gate.

## 2026-12-15 — Suite, PR #2367, CMAP

- Suite slot from the architect; started when the 5-minute load was under 30. `porch done` (fix):
  build passed (67 s), full `packages/codev` tests passed (806 s). Architect told at once.
- Main checked before the PR: it moved, but the branch merges cleanly, so main was not merged again.
- PR #2367 opened. CMAP:
  - codex: REQUEST_CHANGES. `?tab=architect:<name>&fullscreen=1` kept Spec 761's fallback to the
    first architect, so a reload after that architect closed framed another agent. Fixed
    (`4d8847050`): no fallback in fullscreen; the name is kept and the line shows. Regression cases:
    the two fullscreen ones fail with the fallback; a third pins the ordinary layout's fallback.
    (The first codex run said "No PR found for branch": run seconds after the PR opened; re-run fine.)
  - claude: APPROVE. Same fallback (fixed); `?tab=work|decisions&fullscreen=1` still blank (pre-existing,
    no Tower link makes it; a true line would need wording of its own) → PR "Noticed, not changed";
    nits applied: `tabMissing` compares by id (`!tabs.some(...)`), the browser watcher installed once.
- After the changes: unit 65/65 (fullscreen files, Spec 761's architects file, #2355's App file), web
  tsc clean, dashboard rebuilt, the 4 browser cases passed again.

**Next step:** `porch done bugfix-2357` (requests the `pr` gate, pushes porch's record), then dispatch
`dashboard-e2e.yml` once on that head, then the gate message to the architect. Then wait for the
human's word; no merge before porch's merge task.

## 2026-12-15 — Gate, then the architect's case: architect:main before main is up

- Gate requested at `b59e682b2`; gate message sent. dashboard-e2e `49600992574` dispatched, then
  cancelled at the architect's word (the head changes).
- The architect's case: `?tab=architect:main&fullscreen=1` opened while main is not up stored
  `architect:main` as the active id and marked the address handled; main's tab, when it came, had the id
  `architect`, so the line stayed until a reload. Their suggestion (re-read the address on each state)
  fixed that, but not main gone while another architect becomes first and takes the id `architect`:
  the page then showed that architect, at least for a render.
- Rewrite, with the architect's go: in fullscreen the page's tab is found during render from the
  address read once at load (`findLinkedTab`, shared with the ordinary deep link). Fullscreen state
  gone (`activeTabId`, `addressRead`, "handled"); the deep-link effect and auto-switch skip fullscreen;
  the address is never rewritten there (`item=` stays). The architect's rulings: bare
  `?tab=architect` in fullscreen means main; the ordinary layout exactly as before. Mine, under their
  rule (a page that sends what a person types never moves to another agent): in fullscreen a value
  matches a tab's id only, not its type (`?tab=builder` named the first builder).
- Writers of a fullscreen address in this repo: only the e2e driver's `openFullscreen`. It now writes
  a `link`: bare `architect` for main, `architect:<name>` for any other architect, first or not.
- Tests: new cases (architect:main and bare, before main is up then up; main gone while another is
  first, then back; `?tab=builder`; the App-level one mounts main's terminal and never the other's)
  all fail on `b59e682b2`'s useTabs (6 + 2) and pass now. 18 web files on useTabs/App: 174/174. web
  tsc clean. Then the machine was overloaded: no browser run or build locally; GitHub's dashboard-e2e
  runs the conversation config, which holds the fullscreen browser cases.

**Next step:** codex review of the new diff (local diff against origin/main, read-only), fix what it
finds, push, dispatch `dashboard-e2e.yml` once on the new head, then send the architect the new head
and the gate report's changed lines only. Then wait for the human's word.
- Pushed 2e0faa758 before the architect's "push after codex" arrived (consult's PR review reads only
  the pushed branch); told them. codex on 2e0faa758: APPROVE, no issues. PR body updated (the Fix
  section, the tab-type line the architect asked for, codex's second verdict, the test plan).
  dashboard-e2e 49603823432 dispatched once on 2e0faa758; new head and changed gate lines sent.

**Next step:** when the checks and dashboard-e2e on 2e0faa758 end, send the architect the results (no
re-runs). Then wait for the human's word on the `pr` gate; no merge before porch's merge task.
- Results on 2e0faa758, first runs, nothing re-run: CI 11/11 pass (Tests 49603497798, CLI Integration
  49603497737, both attempt 1); dashboard-e2e 49603823432 success, attempt 1. Sent to the architect
  (held for their prompt, delivers automatically).

**Next step:** wait for the human's word on the `pr` gate, relayed by the architect. Then `porch approve
bugfix-2357 pr --a-human-explicitly-approved-this`, `porch next`, the thread's last entry, `codev check
pr 2367`, and the merge with porch's command on the exact head; no `--delete-branch`.
