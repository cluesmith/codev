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
