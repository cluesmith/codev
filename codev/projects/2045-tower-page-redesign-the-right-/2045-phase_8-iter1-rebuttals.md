# Phase 8, iteration 1: response to the reviews

Fixes in commit 21ecc567e.

## Codex (REQUEST_CHANGES)

**The escape hatch did not handle React's asynchronous render failures.** Agreed, and fixed.

- A render failure that no section's error boundary catches goes to React's uncaught-error path. That
  happens after `site.mount` or `site.update` has returned, so the page's try/catch never saw it, and
  the Site panel went blank instead of showing the R19b list.
- The view's root is now created with `onUncaughtError`. It reports the failure, once, through a new
  required host method, `showFallback(reason)`.
- The page passes `showSiteHatch` as `showFallback`.
- The host check refuses a host without `showFallback`, as it does any host lacking what the view needs.
- Tests: `apps/web/__tests__/site/paneApiFallback.test.tsx` drives the real pane API with a view that
  fails while rendering, on its first render and after a later update. It runs outside `act()`, as a
  browser does: `mount` and `update` return, then the page is told, once, and the view is gone.
  A template unit test checks that the page's host carries `showFallback` and that calling it shows
  the hatch.

## Claude (APPROVE): its notes

1. **A view replaced by the hatch kept polling.** Fixed. The pane API gains `site.unmount()`: the
   view's reads stop with it. `showSiteHatch` calls it, best effort, whenever a view was mounted.
   After a failure React has already taken the view down, and the page may be calling from within
   that report, so `unmount` then leaves the root alone. Tests cover each case: unmounting a working
   view, unmounting from within the failure report (no React warning), a mount that failed (nothing
   to take down), and an `unmount` that throws (the hatch stays).
2. **No boundary around the whole view.** This is the same gap Codex raised; `showFallback` closes it.
3. **Stale comment in `siteManagerStore.ts`.** Fixed: it names Start only (R16).
4. **The plan says the IDE's availability comes from `/api/status`.** Left as written. It is the
   phase 6 deviation already recorded in the thread, and the PR names it for the architect.
5. **`tower-integration` and `dashboard-bugs` could not run here.** `dashboard-bugs` now looks the
   workspace up among workspace rows only, as the shared helper does. Running both suites stays a
   carry-forward: once the branch is pushed, dispatch `dashboard-e2e.yml` on it and link the run in
   the PR.

## Verified after the fixes

- apps/web: the site and pane tests pass, 339 in all. The page's template test passes, 26.
- Typecheck is clean for apps/web and for the e2e and template tests.
- The build passes.
- The `spec-2041-two-pane` browser suite passes 8 of 8 on the rebuilt bundle, both escape-hatch
  tests included.
