# air-2322: the installed build and the running Tower show their commit

**Issue #2322.** The stamp (`dist/build-stamp.json`, #2118) already records it; this work shows it.

## Decisions

- **`--version` stays bare.** Readers found: the VS Code extension's preflight (`codev --version`, parsed
  as semver, including copies already installed), `scripts/windows-install-guard-check.mjs`,
  `scripts/local-install.sh`, doctor's fallback, the cockpit harness and the CLI tests. The detail goes to
  `codev doctor` (the installed build) and `afx status` / `afx tower status` (the running one).
- **Tower decides "installed but not live"**, by reading the stamp in the folder it was started from at each
  `GET /api/version`. One answer, shown by both status commands. A Tower from before this change names no
  build, so the CLI says the line itself: it cannot be running the build the command is from.
- **A failed read is not a difference.** Mid-install the files are gone or half written; the line then says it
  could not tell.
- **`uncommitted` is a new stamp field.** The tree id alone cannot say it without git. It counts tracked
  changes anywhere but `codev/`, and new files only where a build reads (`packages`, `apps`, `scripts`,
  `codev-skeleton`): a checkout with a stray file at its root would otherwise always read as changed.
- **Pages:** the commit goes beside the version in the three places that show it (dashboard header, Overview's
  Codev figure, the Machine tab's Codev fact). The phone layout has no header version, so nothing is added there.

## Run for real (trial Tower from the packed package, scratch folders, its own port)

Packed the package, unpacked it into a scratch folder, and ran its own `codev` and `afx`:

- `codev --version` → `4.0.0`; `codev doctor` → `✓ @cluesmith/codev 4.0.0 · 7df4fbf8c · built 2026-12-14 21:43Z`.
- Tower started from it: `afx tower status` and `afx status` show the same build, no second line.
- Files removed (mid-install): `Could not tell whether the installed build is live: package.json: ENOENT`.
- Another build installed over it: both commands say `Installed but not live: … is newer than the running Tower.
  A restart makes it live.`
- A restart that did not happen (the first try: `afx tower stop` found no `lsof` on my stripped PATH): the line
  stayed. After a real restart it was gone and the new build showed.
- The older build put back over the newer one: the line says "is not the one the running Tower started with",
  not "newer".
- Pages at 390, 800 and 1440 px: `codev/reviews/air-2322/`.

The error text in `notLive` carries no path: `GET /api/version` answers without a key.

## Checks

- First `porch done`: 4 failures. Mine: the e2e test named `tower-server.js` without setting
  `CODEV_TOWER_MACHINE_MANAGER: 'off'` itself (`startTower` does, but the scan reads the file); now set.
  Known busy-machine fault `bugfix-1871-cloud-identity`: took its test-only fix (c7b6a8d12 from builder/aspir-2294)
  by cherry-pick, as the architect's brief says. Flaky: `bugfix-1814-check-timeout` ("timeout kills
  grandchildren"), 3168 ms against a 3000 ms bound with the 1-minute load near 25; passed when run again alone.

## PR

- PR #2328 opened; review in its body. Dashboard browser suite dispatched on the branch: run 49407597760.
- CMAP (codex, claude) running.
- Main merged in (#2297): its guard against unit tests that write new executables passes on the merged tree. Main
  does not carry c7b6a8d12, so the cherry-pick stays.
- CMAP: codex REQUEST_CHANGES (only: dispatch the Windows run for a change that spawns git). Dispatched on the
  merged head, run 49408669223 (the first, on the head before the merge, cancelled while queued). claude APPROVE,
  with notes taken: the keyless-route comment names what `/api/version` now carries; `TowerLiveness` no longer
  inherits `notLive`; a test for a `package.json` with no version. Kept: the page header shows
  `(commit not recorded)` for a build with no stamp, as the issue asks ("never guessed"); the two small file reads
  per `/api/version` (the route is probed, not polled).

## The two dispatched runs on 0304dc29b were red

- Dashboard (run 49409228855): the test's fault, not the code. `spec-2041-machine-tab.test.ts` › "the Overview's one
  line about the machine" expected the Codev figure to be `Codev <version>` and nothing more (`/^Codev \S+$/`). This
  change puts the commit beside it on purpose; I had updated the Machine tab's assertion and missed this one. It now
  reads the machine status and expects `Codev <version> (<commit>)` exactly. The whole file, 8 tests, passed locally
  against its own throwaway Tower.
- Windows (run 49409222756): one test, `tower-lifecycle.windows.test.ts` › scenario 3, its first `afx tower start`:
  "Tower server did not respond within 30s and is still running". The file's five other Tower starts, same build,
  took what they take on green runs (scenario 4 14.9 s against 14.6–17.1 s; bridge mode 31.8 s against 31.8–32.4 s);
  scenario 3 is about 10 s on six green runs. What this change adds to a Tower start: two small synchronous file reads
  at module load, no process, no git. The failure is not in the last 60 failed Windows runs of any branch. The
  next Windows run also takes the `tower` probe, which starts Tower from the branch build and keeps its timed log.
- The older scan (about 150 failed Windows runs back to 2026-10-21) found the same timeout once, on 2026-12-02, in
  the Tower probe that starts the published package, so before this change. That run kept the Tower log: three
  PowerShell process-census queries at boot each ran into their 10 s timeout one after another, plus the job helper's
  12 s; `/api/status` answered 503 meanwhile, and Tower was ready at 32.2 s, 2 s after `afx tower start` stopped
  waiting. A fault that predates this work: filed as #2331 (area/tower).
- On 209c69fe3, first attempt: Windows 49429157003 green (unit 722 files passed; scenario 3 10.2 s), dashboard
  49429162071 green, every PR check green. The Tower probe started Tower from this build: ready 1.6 s after process
  start, 1.1 s on the second start; `afx tower start` returned in 4.8 s and 4.3 s; no census delay in its log.

## Approved and merged

- The human approved the `pr` gate on 209c69fe3 (relayed by the architect, 01:43 UTC); `porch approve` run. After it,
  only this thread and porch's records changed. Merged at the head porch names, once `codev check pr` said CLEAR.
- Not merged at d2af3fca8: its PR checks failed one test, skill-refresh › "lists the current version of every shipped
  skill". CI tests the merge into main, and main had taken Spec 2299, which also edits the afx skill: the merged skill
  was a third version with no hash. On the architect's word, main (d6836b86f) merged once, the merge committed first,
  then the skill-hash generator run: the merged afx skill's hash, in its .claude and .codex lists. skill-refresh and
  the executable-write guard pass. Windows and dashboard dispatched on the new head.
- On ededd869f the macOS CLI job died building on the heap limit (#2332); not re-run. Its fix (PR #2333) merged;
  on the architect's word main (f3e30264e) merged once more. It merged without conflicts and touches no skill:
  skill-refresh passes without new hashes.
- ca960725a: all green but one Windows unit test, `bugfix-2252-machine-manager-conversation` › "a Restart while what it
  stopped still holds the conversation". The test's race: its stand-in exited on a 1.5 s timer, and the restart had to
  read the process table before that. With each read slowed to 5 s the old test fails here on the same assertion in
  10.4 s (11.0 s on Windows). Fixed here on the architect's word, test only: the stand-in exits when the start logs
  that it is held; the case gets 60 s for its three reads. The file's other stand-ins live until the test ends them.
  An earlier failure of this test (2026-12-13) was not this race: the table came from a cache then, fixed the same day.
