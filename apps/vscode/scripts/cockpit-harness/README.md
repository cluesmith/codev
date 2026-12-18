# Cockpit verification harness

Dev-only. Excluded from the vsix (`.vscodeignore`) and not run in CI.

This harness gives Spec 1963's rendered checkpoints an isolated Tower and an isolated VS Code
(`code serve-web`, or the IDE server binary) running the branch's vsix. Neither can reach the
owner's Tower (`:4100`), `~/.agent-farm`, `~/.codev/run` or IDE (`/ide/`). The plan's *Verification harness* section is the
design; this file covers how to run it.

## Running it

```sh
export COCKPIT_SCRATCH=<the session scratchpad>   # must be under a temp root
export COCKPIT_TOWER_PORT=18764 COCKPIT_WEB_PORT=18765
H=apps/vscode/scripts/cockpit-harness/harness.mjs

node $H selftest            # prove every pre-flight refusal, the tripwire and the sandbox
node $H selftest tripwire settings sandbox   # only these sections (no Tower, no VS Code)
node $H build-vsix          # vsce package → $COCKPIT_SCRATCH/cockpit-harness/codev-vscode.vsix
node $H start               # pre-flight, Tower, `empty` fixture, VS Code, tripwire
node $H seed one-builder    # seed a scenario; gate 6 asserts its overview
node $H check               # gates 3-5 again, plus the extension running against the Tower
node $H verify render       # a scripted rendered check (cockpit-verify.mjs); see below
node $H tower-down          # stop only the isolated Tower (by PID); tower-up starts it again
node $H vscode-restart      # restart only the isolated VS Code (by PID)
COCKPIT_PRE_COCKPIT=1 node $H vscode-restart  # the same, the install without the Cockpit container
node $H stop                # kill the harness's own PIDs; remove runtime dirs
```

`selftest` needs both ports set and free, even though it serves no web. Its refusal cases run real
`start` processes, and each must refuse for the gate under test, not for a missing port. Its
sections, run when named or all by default:
- `gates`: gates 1 and 2;
- `tower`: gates 3 and 4 against a real isolated Tower;
- `fixtures`: `stop`'s refusals;
- `tripwire`, `settings`, `sandbox`: throwaway listeners and stand-in processes only. `settings`
  also reads, without launching them, the bundles of any server binaries named in
  `COCKPIT_SELFTEST_SERVER_BINS` (colon-separated).

`build-vsix` records a digest of every tracked or untracked file the vsix is built from. `check`
treats the installed vsix as the branch's only while that digest still matches, so an
uncommitted edit that was built in passes, and any edit since the build fails until you run
`build-vsix` again. The loop while iterating is: edit, `build-vsix`, `stop`, `start`, `check`.

If `code serve-web` cannot run, start with the IDE server binary instead:

```sh
COCKPIT_VSCODE=ide-server COCKPIT_IDE_SERVER_BIN=<path to the VS Code Server's bin/code-server> node $H start
```

**ide-server mode needs the owner's go-ahead** (the 2026-11-24 incident). Its first run wrote the
machine settings under `--user-data-dir`, which this kind of server ignores. Its extension host
then used the default port and sent about 9,100 requests to the owner's Tower over 25 minutes;
every one was refused with a 401. The mode now:
- writes the settings where the server's own code says it reads them, and refuses a server whose
  bundle does not show where that is (gate 5);
- runs the server inside a network sandbox (`sandbox.mjs`) that denies outbound TCP to `:4100`,
  and proves the sandbox applies at each launch with a canary port.

Prerequisites:
- `packages/codev` is built, because the Tower and the fixture driver load its `dist`;
- `pnpm install` has run, because the browser driver resolves `playwright` from `packages/codev`.

Never run `playwright install`. The driver uses the Chromium already in
`~/Library/Caches/ms-playwright`, or in `PLAYWRIGHT_BROWSERS_PATH` when that is set.

## What runs, and how it is kept away from the owner's

| Piece | How it is isolated |
|---|---|
| Tower | Started as `node --require request-log.cjs packages/codev/dist/agent-farm/servers/tower-server.js -p $COCKPIT_TOWER_PORT`, never through `afx tower start`.<br>Its environment is built from an allowlist: `CODEV_AGENT_FARM_DIR`, `HOME` and `TMPDIR` are in the scratchpad, and `NODE_ENV`, `AF_TEST_DB` and `CODEV_TOWER_KEY` are unset.<br>`request-log.cjs` appends each HTTP request and WebSocket upgrade it receives to `<root>/logs/tower-requests.jsonl` (for the request-count check). |
| Shellper sockets | They live in `<root>/run`, reached through a short `/tmp/cckp-<random>` symlink.<br>macOS caps a socket path at 104 bytes, and the scratchpad path alone is longer. Gate 2 checks the link's real path, and every teardown removes the link. |
| Fixture driver (`fixtures.mjs`) | Runs in the isolated environment. Creates state only through:<ul><li>explicit-port HTTP calls (activation, builder terminals);</li><li>the dist's in-process writers (porch `writeState`, `upsertBuilder`);</li><li>git.</li></ul>It runs no Tower-contacting `afx` or `porch` command. |
| Fixture workspaces | Git repos in a fresh `cockpit-fixtures-*` dir (`mkdtemp`) under the real per-user temp dir (`/private/var/folders/…/T`), **not** the scratchpad. Tower's `/api/workspaces` drops every workspace under `/tmp`, `/private/tmp` or its own `os.tmpdir()` (`isTempDirectory`), and the scratchpad is under `/private/tmp`, so fixtures there never reach the fleet the Tower and Cockpit views list. The Tower's own `TMPDIR` points into the scratchpad, so this dir is not its temp dir. `start` writes a marker holding a per-run token in it; see *Teardown*. |
| Fixture sessions | Architects and builders are `/bin/bash --noprofile --norc`, through a no-op custom harness in each fixture's `.codev/config.json`. They are never agents. |
| VS Code | Runs on `$COCKPIT_WEB_PORT` in one of two modes, set by `COCKPIT_VSCODE`:<ul><li>`serve-web` (default): `code serve-web`, with the CLI, server, user and extensions dirs all under the root.</li><li>`ide-server`: the plan's alternative for when serve-web cannot run. It launches the VS Code Server binary Tower's IDE support uses (`COCKPIT_IDE_SERVER_BIN`) **directly**, never through any Tower's `/api/ide`. It passes the flags `ide-server.ts` passes (`--host 127.0.0.1`, `--port`, `--server-base-path /ide`, `--connection-token-file`, `--extensions-dir`), plus `--server-data-dir`, all in the scratchpad. It passes no `--user-data-dir`, because the server replaces it with `<server-data-dir>/data`. The server runs under `sandbox-exec` with a profile that denies outbound TCP to `:4100` and to a canary port, on any host. Before the server starts, a wrapper inside the sandbox connects to the canary port, and the server starts only if that connect is refused.</li></ul>The mode is chosen explicitly. A serve-web failure fails the start; it does not switch modes by itself.<ul><li>Machine settings: `codev.towerPort=$COCKPIT_TOWER_PORT`, `codev.autoStartTower=false`, `files.autoSave=off`. serve-web: in `<user-data-dir>/Machine/settings.json`. ide-server: in `<server-data-dir>/data/Machine/settings.json`. That is where the server's bundle (`out/server-main.js`) reads them, and gate 5 confirms it from the code before every start.</li><li>Environment: `CODEV_TOWER_KEY` is the isolated key, `HOME` is the scratch home, and `stubs/` comes first on `PATH`.</li></ul> |
| Stubs (`stubs/afx`, `porch`, `codev`) | Each call appends `{ tool, argv, cwd, caller }` to `<root>/logs/stub-calls.jsonl` and exits 0, so CLI-shelling actions are verified by their recorded argv.<br>`codev --version` prints the branch version.<br>The stubs are on the Tower's `PATH` too. |
| Browser (`workbench.mjs`) | Headless Chromium with a persistent profile under the root, so the folder-trust decision holds. Any request to `:4100` fails the check. |
| Tripwire (`tripwire.mjs`) | Samples `lsof` for ESTABLISHED connections on `:4100` every second. The machine-wide socket-holder scan runs on every 5th sample only. A connection counts if it belongs to the harness tree:<ul><li>the PIDs in `<root>/pids/`, each only while its command still carries the markers its pid file records;</li><li>holders of sockets in the run dir;</li><li>descendants of either.</li></ul>On one, it **stops the run at once**:<ol><li>writes `tripwire.tripped`, so every harness command refuses from then on;</li><li>freezes the whole tree with SIGSTOP, rescanning until no new process appears;</li><li>SIGKILLs the tree, which includes the CLI that ran `start` or `verify`;</li><li>adds what it killed, and any survivor, to the marker;</li><li>exits 3.</li></ol>Read the marker, or the `NOTE` that `stop` prints. It never connects to `:4100`. |

The tripwire **detects and stops**; it does not prevent. It samples every second, so a connect,
request and close to `:4100` that completes between two samples would escape it. (The extension's Tower
connection is a long-lived event stream, so a misdirected one would not.) Isolation is enforced by
the layers above:
- no Tower-contacting CLI;
- recording stubs on `PATH`;
- `codev.autoStartTower=false` and the pinned `codev.towerPort`;
- the isolated `CODEV_TOWER_KEY`, so a stray request to the owner's Tower would get a 401;
- in ide-server mode, the network sandbox, which refuses the connect itself.

## Pre-flight gates

These match the plan's numbering. Any refusal exits with code 2.

1. Each port is set, numeric and not 4100, and has no listener before the start.
2. `COCKPIT_SCRATCH` is under a temp root. The agent-farm dir and socket dir resolve under it, never
   into `~/.agent-farm` or `~/.codev`. A shellper socket path also fits the Unix-socket limit.
   - Gates 1 and 2 run before anything is created.
3. The fixture driver's `AGENT_FARM_DIR` is the isolated dir, and its `getGlobalDbPath()` is the
   one `.db` file the isolated Tower has open (`lsof`).
   - The driver re-checks this before every seed, and refuses before writing.
4. The only listener on the Tower port is the PID the harness spawned. `/api/version` answers the
   isolated key, and a wrong key gets 401.
5. The VS Code Machine settings pin the port and turn auto-start off, and `afx`, `porch` and
   `codev` resolve to the stubs in the VS Code server's environment.
6. After a seed, each fixture workspace's `/api/overview` lists exactly the expected builders (with
   `spawnedByArchitect`) and architects, and `/api/workspaces` lists each activated workspace as
   active or dormant as seeded. There is no fallback to faked data.

## Teardown

`stop` kills, by PID only:
- the recorded roots, each re-verified by its command line;
- the shellpers holding sockets in the run dir;
- previously recorded descendants whose command line is unchanged;
- all live descendants of those.

It then checks that none of them is still alive. It also removes:
- the socket symlink;
- the runtime dirs (`af`, `run`, `home`, `tmp`, `pids`, the VS Code server, user and
  extensions dirs, and the browser profile);
- the fixtures dir, which is outside the scratchpad, **only if every check holds**:
  - it is a real directory, not a symlink, and its realpath is the recorded path;
  - the realpath's parent is the per-user temp dir;
  - its basename is `cockpit-fixtures-*`;
  - it holds the `.cockpit-harness-fixtures` marker `start` wrote, with this run's token.

  Otherwise `stop` deletes nothing there, prints `REFUSED … deleted nothing: <reason>`, keeps the
  state record and exits 1. `selftest` proves each refusal;
- the state record.

It keeps `logs/`, `shots/`, the vsix and the downloaded VS Code server cache (`cache/`). A failed
`start` runs the same teardown.

If the tripwire fires, or a pre-flight gate refuses in a real run, stop and tell the architect
before retrying.

## Scenarios

`fixtures.mjs` defines them in `SCENARIOS`:
- `empty`: workspace `alpha`, not activated. `start` seeds it.
- `one-builder`: `alpha` activated, plus builder `spir-101` spawned by `main`.
- `fleet` (Phase 5): four workspaces.
  - `alpha` is activated with a sibling architect `web` and a dev config (`devCommand` and two
    `devUrls`). It has three builders: `#101` (spawned by `main`, blocked on spec approval, with a
    committed spec and a changed file), `#102` (`main`) and `#103` (`web`).
  - `alpha` also has (Phase 6):
    - a decisions file (`codev/state/pending-decisions.md`): `main-1` open with an SVG image and an
      http(s) link, `web-1` with a ruling already written, and one `## Ruled` line;
    - a forge: its `.codev/config.json` points the `pr-list`, `issue-list`, `recently-closed` and
      `recently-merged` concepts at `cat` of fixed JSON under `.codev/forge/`, committed with the
      spec, plan and review those items name. Work's Pull requests and builders gets PR `#301`, Backlog gets
      `#401` (spec and plan) and `#402` (a bug), and Recently Closed gets `#399` (review, merged PR
      `#398`). The other workspaces have no forge, so their `gh` concepts fail, as on a machine
      without `gh`.
  - `beta` has one builder, `#201`.
  - `gamma` has none.
  - `delta` is activated and then deactivated, so it is dormant.

Seed each scenario once per `start`. Re-seeding is not supported, for two reasons:
- `seedBuilder` refuses an existing worktree.
- The extension activates `alpha` on the isolated Tower by itself when the workbench first
  loads, so `empty`'s "no architects" expectation stops holding after the first `check`.

To get a different scenario, `stop` and `start` again.

## Scripted Cockpit checks (`verify`)

`node $H verify <script>` runs one script of `cockpit-verify.mjs` against the running harness,
headless, and writes `logs/verify-<script>.json` and screenshots under `shots/` (each taken with
the pointer parked on the title bar, once any hover tooltip has closed). It refuses
unless the installed vsix is the current build. Every run ends with one more check: it reads each
screenshot it wrote with `tesseract` (required; without it the check fails) and fails on a shell
prompt naming the machine and the user (`host:dir user$`, or the user before `$` or `@`). The shots
are committed. `start` writes a `.bash_profile` and `.bashrc` with `PS1='$ '` into the harness
HOME, so a shell VS Code opens by itself does not show macOS's default prompt. Seed `fleet` first. The scripts change fixture
state, so run them in this order, once per `start`:

| Script | What it checks |
|---|---|
| `render` | The Cockpit button directly below Codev, the Codev container unchanged, the hierarchy with N>1, N=1 and N=0 builders, the Dormant group, dark and light themes |
| `reveal` | Active-file reveal with the workspace and architect rows collapsed |
| `windows` | Builder-worktree window, no-workspace window, and Cockpit-only freshness (`#102` requests its gate) |
| `requests` | Spec scenario 21. Tower request counts in three layouts: the Cockpit alone; the Workspace, Agents and Tower views alone; and both at once (the Cockpit moved to the panel with *View: Move View*, undone with *Reset View Locations*). Each layout asserts what the side bar, secondary side bar and panel show before measuring. Each counts a 60 s idle window plus a 15 s burst (`#103`'s gate and a `codev-config-updated`), started 2 s after a fleet poll tick so no poll tick lands in it. Each runs in a freshly restarted VS Code server (`vscode-restart`), because VS Code keeps a closed window's extension host alive for its reconnection grace period, and those hosts would keep polling the Tower. It fails if the Cockpit alone makes anything the source views do not, if fleet or overview counts differ across layouts, if `getWorktreeConfig` runs while idle, if both at once add anything but `getWorktreeConfig`, or if a window opens more than one event stream |
| `actions` | Every builder context action, Approve Gate inline (it relays to the spawning architect through `/api/send`, #1494, so the check asserts that and no porch call), every workspace-row action (Spawn Builder's `afx spawn` checked in the stub log, with its cwd), and Remove Architect: offered on siblings only. A childless sibling, added through Tower, loses its row. A sibling that spawned a builder keeps its header as that builder's owner, as in Agents. Other workspaces' rows navigate; their workspace rows keep Open and Deactivate. It sets #102's and #103's gates back to unrequested first, because `windows` and `requests` request them |
| `dashboard` | Spec scenario 20, on **its own** `start` + `seed fleet` (it rules `main-1` and opens a shell in `alpha`). The browser dashboard the isolated Tower serves for `alpha`, in headless Chromium, not VS Code. It refreshes the overview first, because Tower caches the forge failure from the extension's activation before the seed. Five checks: Work renders every section with rows; Attention renders both cards and loads the image as a blob; a link and a full-size image open in a new tab (the link's URL, the image's blob page); a ruling round-trips to the file; and Work's actions (Open, + Shell, an artifact link, an issue link, Refresh) do what they did. It writes `shots/dashboard-snapshot.json`: every element under the two views, with its classes, its own text (ages masked) and its computed colour, type and box. With `COCKPIT_BASELINE=<a snapshot file>` it adds a sixth check that fails on any difference from that snapshot. To compare a change against its base, run once on the base's build, keep the snapshot, then run again on the change's build with `COCKPIT_BASELINE` pointing at it |
| `decisions` | Spec scenarios 15, 16, 18, 19 (Attention part), 21 (hidden-panel polling) and 22, Phase 7. On **its own** `start` + `seed fleet`: it adds `main-2` to alpha's file (an https image and one answered 404, both from the browser's route for `example.com`, and an image outside the workspace), rules `main-1`, edits `main-2` under the panel, and creates gamma's file. It checks: an **Attention** entry under every active workspace and none under the dormant one; another workspace's entry opens that window; this workspace's opens one panel with the items; the workspace image renders from an object URL (bytes through the host), the https image renders, the 404 image and the outside image each show *Image not loaded* with the reason; the full-size view opens and closes; a link opens through the host; a ruling writes the file, shows on the card and reaches `main` (Tower's `Attention tab message` log line); a stale fingerprint is refused with the draft kept; no reads while the panel is hidden; four themes switched live without reloading the webview, with the contrast of every visible text in the panel measured against its composited background (none under 3:1; the item id, the send button and an option word at least 4.5:1; every text under 4.5:1 listed in the evidence); the panel restored after a reload; the explanations in a builder-worktree and a no-workspace window; gamma's empty state, drawn as plain description text (VS Code's description colour, no fill), not the dashboard's amber notice, then the real `afx attention init` (it only writes the template), then an item appears; and a request audit: no browser request to the Tower port or carrying the key, and webview frames load only VS Code's webview host page, extension resources, blobs and the remote item images |
| `work` | Spec scenarios 17, 18, 19 (Tower-down for both panels, and Work's window variants) and 22, Phase 8. On **its own** `start` + `seed fleet` (it opens a shell, opens a terminal and stops the Tower). It refreshes alpha's overview first, as `dashboard` does. It checks: *Codev: Open Work* opens one panel (a second run reveals it) with every section and alpha's rows, and none of the dashboard-only pieces (Files panel, tip banner, Open Files & Shells); each progress bar is drawn at its width under the panel's CSP; *Open* opens #102's terminal; *+ Shell* opens a Tower shell; *Refresh* sends `POST /api/overview/refresh` and then a read; #401's spec link opens the file; an issue and a PR link open in the browser through the host; four themes switched live without reloading the webview, with every visible text's contrast measured (none under 3:1; every text under 4.5:1 listed), plus two colours the fixture never draws (a PIR dev-approval row's orange and the spike tag), drawn as probe elements in the real webview for the measurement; and a progress bar's track shown on its row (1.2:1 or more; the fill's contrast on it is reported); the Cockpit's Attention entries beside Work and Attention in two groups (the increment-2 shot, dark and light), with the half-width Work view held to fit (no sideways scroll, at least 20 characters of a typical 44-character title shown, each builder's state on one line, every *Open* whole, no row label over its links); the panel restored after a reload; the request audit; the isolated Tower stopped (Work keeps its last overview and Attention its cards, each under *Not connected to Tower*, with no error toast) and started again (Work shows the restarted Tower's overview, which no longer has the fixture's builders; Attention's notice clears); and the explanations in a builder-worktree and a no-workspace window |
| `arrange` | Spec scenarios 7, 9, 13, 14 and 19, Phase 9. On **its own** `start` + `seed fleet` (it stops alpha's `main`). A fresh profile has the Cockpit button directly below Codev. Four editor groups with two dirty files, a clean file and two untitled buffers; the first Cockpit show arranges `main` \| (Work over Attention) and every editor survives with its unsaved content; the one-time notice and its action. A re-run from the title bar and the palette changes nothing, reloads no webview and keeps a typed Attention draft. The split's Work width fits (20+ of a 44-character title), Light and Dark Modern. A later show leaves a collapsed layout alone and the command arranges it; a panel terminal comes back left; a reload re-arranges with no notice and no second panel; `main` not live gives the existing warning. A second fresh profile turns the setting off from the notice. The builder-worktree and no-workspace windows explain and show no title-bar action. A second terminal renamed to the architect's name makes arrange stop before moving an editor, and it arranges once that terminal is closed. Last, on a third fresh profile with the isolated Tower stopped (`tower-down`, then `tower-up` at the end): a reload with the Cockpit showing arranges Work over Attention with no error toast. Then a reload with the Cockpit hidden leaves only Work and Attention in one group, one of them restored and never shown; *Arrange Cockpit* keeps an empty left column, and the command says why no architect was placed. Panels must be one tab each and never preview tabs |
| `profile-seed` | With the install stripped of the Cockpit container (`COCKPIT_PRE_COCKPIT=1 vscode-restart`, checked against origin/main's `package.json`), a new browser profile opens alpha and uses Codev: a profile from before the Cockpit. `verify` runs nothing else against that install |
| `profile-existing` | After a plain `vscode-restart`, the seeded profile on the branch's install: where VS Code places the Cockpit button for a profile that used Codev before (spec risk: VS Code persists activity-bar order) |
| `webviews` | **Diagnostic**, on its own `start` + `seed fleet`, for a server where panels stay blank (Codev IDE 1.138, 2026-11-24). In turn it opens VS Code's own Markdown preview of alpha's spec 401, the Codev contextual panel, the Codev Markdown preview of the same file, and Work. For each it records a screenshot and probes each matching webview's content frame: its root, its text, each `<script>`, whether each stylesheet loaded, and its resource timings. It also records the console messages (pages, frames and service workers), page errors and webview requests since that webview was opened, with each request's outcome or *pending*. Each check passes only if its webview rendered. The full capture goes to `logs/verify-webviews-capture.json` |
| `reconnect` | **Run last.** A loaded Cockpit keeps its content with Tower down; a fresh window shows *Not connected to Tower*; Tower up + the row's Reconnect restores it. Stops and restarts only the isolated Tower, by PID (`tower-down` / `tower-up`) |

A restarted Tower does not reconnect the fixture sessions: its startup reconciliation skips, and
kills, sessions of any workspace under `/tmp`, `/private/tmp`, `/var/folders` or
`/private/var/folders` (`POSIX_TEMP_ROOTS`, `tower-terminals.ts`), by design. Real workspaces keep
their sessions across a restart; the fixtures cannot. So after `tower-up` the fleet has fewer
sessions than before (other workspaces read dormant, builders are gone), and `reconnect` checks the
Cockpit's states and recovery, not session survival. Anything after it needs a fresh `start`.
