# Phase 3 — iteration 1 rebuttal

Codex asked for two changes and Claude approved with five notes. I checked every point against
the code and accepted it; none is disputed. The fixes are in commit `a65e80f01`.

## Codex (REQUEST_CHANGES)

1. **The startup husk sweep can reap a just-spawned Site Manager.** Confirmed. `startSiteManager()`
   was fired before `await runHuskSweep()` in `tower-server.ts`. A shellper still being spawned
   is unregistered and childless, so only the age test kept it safe, and the e2e run with
   `SHELLPER_HUSK_GRACE_MS=0` reproduced the reap.
   - **Fix.** The Site Manager now starts after the startup husk sweep, as well as after the
     #341 orphan sweep. It is still not awaited.
   - **Test.** The e2e test Tower runs with `SHELLPER_HUSK_GRACE_MS=0` again. Its Site Manager
     starting at all (test 1) now proves the order. Before the fix, the same setting failed
     every time with "Invalid shellper info JSON". The husk preview at grace 0 lists nothing
     after a restart (test 2).
2. **No rollback when a spawn fails after `createSession()`.** Confirmed. A failure in the
   replay, the terminal or the row save left the shellper running and untracked, so the next
   start could make a second Site Manager.
   - **Fix.** `spawnSiteManager` now wraps everything after `createSession()`. On any failure,
     `rollbackSpawn` removes the terminal from the terminal manager, ends the shellper session
     (`shellperManager.killSession`) and deletes any row it saved. Each step is attempted
     whatever the others do. The error then goes on to `startOnce`, which reports *failed*.
   - **Test.** `spec-2041-site-manager-spawn.test.ts` injects a failing replay and a failing
     row save. It checks that the shellper session and terminal are ended, nothing is live,
     there is no row, the state is *failed* with the reason, and the next start makes the one
     Site Manager.

## Claude (APPROVE, non-blocking)

1. **Start after the husk sweep.** The same point as Codex 1, fixed as above.
2. **`siteManagerHome()` rather than `ensureSiteManagerHome()` on reconnect.** Accepted.
   `adoptSiteManagerSessions` now recreates a missing home, so the restart options (which
   write the role there) can be built. A reconnected Site Manager therefore keeps its
   auto-restart.
3. **The conformance regex matches only the object-literal form.** Accepted. It now also
   matches `env.CODEV_TOWER_SITE_MANAGER = 'off'` and `env['CODEV_TOWER_SITE_MANAGER'] = 'off'`,
   with a test of each form.
4. **The on-the-fly reconnect path has no Site Manager branch.** Agreed, and recorded in the
   thread. That path is workspace-keyed, so a machine-scope row never enters it, and
   `startOnce` adopting any leftover row covers what the reconcile could not reach.
5. **`isSiteManagerTerminal` follows `_live`.** Carried to phase 4 and recorded in the thread:
   `stop` must clear `_live` only after the terminal has left the terminal manager.

## Checks after the fixes

- The e2e file `spec-2041-site-manager-session.e2e.test.ts` passes 8 of 8 against a fresh
  build, at husk grace 0.
- The phase's unit tests pass: 11 files, 189 tests.
- The `/tmp` residue check is clean, and the source and the new tests typecheck.
