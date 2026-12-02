# Spec 2041 — iteration 4 rebuttal (review of the machine-level tabs change)

Porch's two consult commands for this phase were again run by hand, at the architect's direction,
on commit `ecff48a68`. The owner approved the spec on that commit, provided this round changed
nothing he had approved. No point here touches the two panes, what the tabs are, automatic start,
the directory, or keeping workspaces out of the page. Every point was checked against the code and
accepted. The architect's two additions from the same hour are folded in too (listed at the end).

## Codex (REQUEST_CHANGES)

1. **Landing-page Start/Stop/Restart vs PR1 leaving `tower.html` unchanged.** Accepted. R1 now
   says the commands come in pull request 1 and the left-pane controls in pull request 2.
2. **Controls per state, and the `stopped` state's UI.** Accepted. R1 says which controls each
   state offers and where each leads. R5's left pane now covers *stopped* (says so, with Start)
   and has Stop and Restart while the Site Manager is live.
3. **No lifecycle tests.** Accepted. Test 4b covers stop, start and restart, idempotence, the
   concurrent-start race and errors. Test 24 covers the left pane's controls in every state. A
   pull request 1 criterion was added.
4. **"None beyond the five open points"** was stale. It now says points 1, 2, 4 and 5 were
   decided at spec-approval and point 3 no longer arises.

## Claude (COMMENT)

1. **No route serves the left pane's bundle.** Confirmed: dashboard assets are served only under
   `/workspace/<b64>/`, and the root route table has only `/` and `/index.html`. R5 now requires
   a new root-level static route, not under `/__tower/` and not colliding with an existing route,
   with the plan naming it. The pane's entry gets a stable file name, so the static template can
   refer to it. Test 26 covers it.
2. **Configured off while a persisted session is live.** Accepted. Tower does not reconnect it: it
   stops it, removes its row and reports *off*. The identity record stays, so turning it back on
   resumes the conversation. Test 4 covers it.
3. **`onFileOpen` is already optional.** Confirmed (`Terminal.tsx:133`). The opt-out now covers
   image paste only; the pane passes no `onFileOpen`.
4. **Mail held while *not ready* reads as "busy".** Accepted. The hold reason is unchanged, but
   the sender's held response and the held-mail notice say the Site Manager is not ready. Test 4c
   covers it.
5. **Machine tab refresh unbounded.** Accepted. It refreshes every 10 s while shown, and not while
   the browser tab is hidden.
6. **Windows volume reporting untested.** Accepted. Test 8 now includes `/api/site`'s volumes.
7. **Start idempotence.** Accepted. Same change as codex 3: Tower serialises starts and stops,
   and test 4b covers it.

## Architect's additions (owner's word, via the Codev Cloud architect)

1. **Taken.** `/api/site` and `afx site` also report, for each workspace, its repository: the
   `origin` URL with any userinfo removed (URL and scp forms), or null. They also report the
   installed Codev version, and for each known harness whether it is installed and signed in.
   These checks reuse `codev doctor`'s: they move into one module that both doctor and Tower call,
   and doctor's output is unchanged. They are checked against the code: today they are internal
   `spawnSync` calls with 10 s timeouts. Tower therefore runs them off the request path, at
   startup and then at most every 10 minutes, and reports when each was last checked. opencode's
   sign-in is reported as not checked, as doctor does today. The Machine tab shows the version
   and the harness lines. Tests 16a and 19a cover this, including credential stripping.
2. **Taken; it is a flag.** `?pane=manager` shows the Site Manager's terminal alone, and
   `?pane=tabs` shows the right pane's tabs alone. Each hides the other column, the divider and
   the narrow-screen switch. `pane` is unused as a query parameter today. Test 24a covers it.
