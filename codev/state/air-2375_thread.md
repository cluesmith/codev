# air-2375 thread: open pages reload themselves after a Tower update

## 2026-12-15, implement

- Took main after PR 2353 (pictures in the conversation input) merged, before writing anything.
- Tower side: `buildId()` in `build-info.ts` (sha256 of version, commit, uncommitted, builtAt, 16 hex;
  null with no stamp time, so a run from source never reloads pages). `injectWebKey` writes
  `window.__CODEV_BUILD__` as its own script after the key's (the key's script byte-identical), and the
  `connected` frame carries `build`.
- Page side: one module, `apps/web/src/lib/buildReload.ts`, in both bundles. The dashboard's entry makes
  the watch and `App` feeds it frames (`useBuildReload`, at the root, so every layout). Tower's page:
  the pane script's entry makes it, and tower.html hands the `connected` frame's build to the pane
  (a one-line change there, to stay clear of PR 2372).
- The rule reads the DOM, not a registry: every textarea, text-like input and editable element counts,
  filters included. Exempt: read-only boxes, boxes in a dialog not shown (Tower's Cloud-connect dialog
  refills its boxes as it opens; I gave it `role="dialog" aria-modal="true"` so the rule can see it),
  and xterm's helper textarea (its text is the terminal's already; a live composition does count).
  Pictures attached live in page memory, so the strip carries `data-unsent`.
- Requests in flight: `fetch` wrapped once per page; only non-GET/HEAD counted (the event streams are
  GETs that never end; a cut read is read again after the reload).
- Added beyond the issue, as a safeguard: before reloading, the page GETs its own address (10 s timeout);
  if Tower does not answer, it waits and tries later, rather than reloading into the browser's error page.
- Dashboard tab: not remembered today, so the reload puts `?tab=<id>` in the address; `useTabs` opens it
  and removes it, leaving the address as it was. Tower's page remembers its tab already. Fullscreen
  pages name their tab in the address already.
- Bug caught on re-read and tested: a second value named while Tower was being asked was never retried.
- Attention card: a word chosen and not submitted lives only in page memory, so the form carries
  `data-unsent` once the person has edited (not for an only word shown pre-chosen). Dropped the
  read-only exemption: every read-only box here is read-only only while its own send is in flight.

## 2026-12-15, browser check (trial Tower, phone width)

One-off driver, not committed. Trial Tower on its own port, CODEV_AGENT_FARM_DIR, SHELLPER_SOCKET_DIR
and HOME in a scratch folder under /tmp (shellper socket paths must stay under 104 bytes), stub Machine
Manager and architect, no IDE. Build value changed by rewriting the trial stamp's time between restarts.
Three pages: Tower's page (Workspaces tab), the dashboard, a fullscreen shell. 21/21 passed:
- same build restarted: none of the three reloads (45 s watched);
- another build, half a path in Tower's Add box and a file search in the dashboard: neither reloads;
  the fullscreen shell, idle with `printf kept > …` typed and not entered, reloads, keeps its address,
  and Enter after the reload runs the line (the file appears; it had not before);
- text removed: both reload by themselves, once, Tower's page back on Workspaces at `/`, the dashboard
  back on its Shell tab at its own address (no `?tab=` left), both now on build B, sessionStorage noting B;
- no loop: 40 s more, nothing reloads again.
Surprises: Tower does not reconnect a temp-directory workspace's sessions after a restart, so the trial
workspace must live outside /tmp; headless Chromium draws the terminals blank in screenshots (canvas),
so the terminal is proven by its effect.

## 2026-12-15, PR #2379 and CMAP

- Whole suites on the architect's go: codev (via porch done), apps/web, workspace-views, all passed.
- CMAP: codex APPROVE, claude APPROVE (both HIGH). Taken from claude's notes: `scroll` is no longer
  activity (a terminal scrolls itself as output arrives, so a visible dashboard with a working agent
  would never have been quiet; a person's scroll comes as wheel, touch, key or pointer), the marker is
  now `data-codev-unsent`, and a wiring test (stream frame → page watch → Tower asked → reload on the
  tab shown). Left: counting a return to the page as activity (it would only move the reload 30 s
  later, into the reading), and hoisting `buildId(runningBuild)` (one hash per connection).
- Browser check re-run on the final code: 21/21 again. Its leftovers ended, scratch removed.

## 2026-12-16, main merged after Notify (PR 2372)

- Merged main once. Two conflicts, both resolved keeping both sides: `paneApi.tsx` keeps Notify's
  notifications part and the factory takes the page's build watch; `tower.html`'s `connected`
  handler hands the build to the pane and the frame to the notifications, and `notification-waiting`
  goes to the notifications as on main.
- Checked Notify's parts against the rule: no box, no dialog (its line is `role="status"`, its
  message a labelled section), and its requests are short POST/PUT capped at 10 s, so they can delay
  a reload by a moment but never hold it off.
- On the merged code: touched tests pass (apps/web 7 files incl. the pane and notifications tests,
  codev page-build + tower-page + Notify's notifications test, workspace-views ruling); the browser
  check on the merged build, 21/21. Its leftovers ended, scratch removed.
