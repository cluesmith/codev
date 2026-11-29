# bugfix-2021 thread: consult reviewers reach beyond their read-only posture

## Investigate (2026-11-29)

**Claude lane, reproduced.** Through the unfixed `consult -m claude --prompt …` (worktree build), a
reviewer asked to read a file in a folder outside the workspace and outside consult's sandbox dir
returned the file's token. No `[CLAUDE] warning:` line was printed (`permission_denials` was empty).
Root cause: `buildClaudeReviewArgs` grants `--allowedTools Read,Glob,Grep` by name with no path
limit, and nothing confines reads to the working directories.

**What a reviewer reads outside workspace + sandbox dir today.** I checked each case. The role, the
protocol prompt template, `--prompt-file`, `--context` and `--branch`/PR-head spec and plan are all
read by consult itself and inlined into the prompt or the system-prompt file. The PR diff is written
into the sandbox dir. A builder-worktree review has workspaceRoot = the worktree (it holds `codev/`).
I found nothing a reviewer must read outside the two directories.

**`blockFileToolReadsOutsideWorkingDirectories` and the version floor.** The claude CLI's settings
schema describes the key as launcher-only ("read only from --settings at the launch"), which is
consult's case. It first appears in claude **2.1.323** (2026-11-12). I grepped the published darwin-arm64
binaries: 2.1.141, 2.1.200, 2.1.250, 2.1.290, 2.1.310, 2.1.318 and 2.1.322 lack it; 2.1.323 and
later have it. The lane's floor is 2.1.141, and the floor rule in `buildClaudeReviewArgs` /
`CLAUDE_MIN_VERSION` says a flag added later must be verified at the floor or the floor raised in
the same commit. So the floor has to rise to 2.1.323.

**Codex lane.** The bundled CLI is 0.167.0. I read its source at tag `rust-v0.167.0`:
- `features.apps=false`: the apps MCP server is registered only when `apps_enabled_for_auth`.
- `features.plugins=false` is the general plugin switch: `PluginsManager::plugins_for_config`
  returns an empty outcome when it is off, and plugin connector snapshots are skipped.
- **No general switch for user-configured MCP servers.** Config layers merge table-by-table
  (`config/src/merge.rs`, `ConfigLayerStack::effective_config`), so `-c mcp_servers={}` merges an
  empty table and removes nothing. `orchestrator.mcp.enabled` covers only the apps server.
  `--ignore-user-config` is unreachable through the SDK, and it would also drop the user's
  `web_search` setting. The only per-process lever is `mcp_servers.<name>.enabled=false`, which
  needs the names. Raised with the architect before building.

## Decisions from the architect (2026-11-29)

- Claude floor: raise `CLAUDE_MIN_VERSION` to 2.1.323 in the same commit, no fallback for older
  CLIs; the reason goes beside the constant and in the refusal; the PR body leads with it.
- Codex MCP servers: list them with the same codex binary (`codex mcp list --json`, cwd = the
  thread's working directory) and disable each by name through the SDK's structured `config`.
  Names only leave the listing; a name a `--config` key cannot address fails the lane; the listing
  has a 30s timeout and any failure stops the lane with the command to run by hand; one
  `[CODEX] isolation:` line per run.
- Settled from the 0.167.0 source before building: the listing starts no stdio server and runs no
  headers helper (it may ask a configured HTTP server for its auth status).

## Fix (2026-11-29)

- Claude lane: `--settings` carries `blockFileToolReadsOutsideWorkingDirectories` plus `Read`
  deny rules for the Claude config directory (`CLAUDE_CONFIG_DIR`, else `~/.claude`; a Read deny
  rule binds Glob and Grep too). The reviewer gets a private temp directory inside the sandbox
  dir (`CLAUDE_CODE_TMPDIR`) and starts with auto-memory off (`CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`,
  which outranks the setting). Decided with the architect after the live checks. Floor 2.1.323
  (every switch above checked present in that build); the comment above
  `describeClaudePermissionDenials` says refusals show on the `[CLAUDE] warning:` line.
- Codex lane: new `consult/codex-isolation.ts`. `features.apps=false`, `features.plugins=false`,
  `mcp_servers.<name>.enabled=false` for every listed server, all through `new Codex({ config })`.
  `CodexBinary` gained `launch` (the bundled CLI is node + the package's own `bin/codex.js`, the
  same platform binary the SDK runs). A listing failure is not dressed up as a model rejection: the
  model-id note is added only once the thread has started. `web_search` untouched; no `apiKey`.
- Docs: floor in README, INSTALL, DEPENDENCIES (both trees), codev.md and consult.md (both trees),
  the four consult SKILL.md copies and arch.md; consult.md gains "Codex lane: read-only and
  isolated"; arch.md's stale codex spawn line and lane row are corrected.

## Testing (2026-11-29)

- Unit: `bugfix-2021-codex-isolation.test.ts` runs the lane against the real SDK and a stand-in
  codex that logs its argv and cwd, and pins the listing argv/cwd, the `--config` overrides, the
  isolation line, no web_search override, and the failure modes. The four SDK-mocked codex suites
  stub the listing. Claude: exact argv pins `--settings`; floor table pins 2.1.322 refused.
  Full suite: 490 files, 11255 tests passed.
- Opt-in e2e `consult-codex-isolation.e2e.test.ts` (`CODEV_ALLOW_REAL_CODEX=1`): a trusted fixture
  repo whose project config defines a stdio server that writes a marker; the project-layer server
  is not started by a review. Passed.
- Listing cost: 87-92 ms per review here (8 runs, median 89 ms, no servers configured).
- Live Claude checks: a token file outside the workspace (system temp) is refused and named on
  the `[CLAUDE] warning:` line. A fixture workspace with a token in its Claude memory folder:
  Read, Grep and Glob there are refused and named, and no memory reaches the reviewer. The
  fixture folder was created for that run only and removed after.

## PR (2026-11-29)

- PR #2022 opened. Full suite before the CMAP fixes: 1 failure from my own change (the consult
  SKILL.md edits needed `generate-skill-hashes`), fixed in the fix commit.
- CMAP round 1: claude APPROVE with minor notes; codex REQUEST_CHANGES. The listing's "To see
  why, run:" line double-quoted its paths, so a shell would expand `$(...)` in one when pasted.
  Fixed: single quotes on POSIX, a PowerShell line on Windows, and a test that runs the line under
  `/bin/sh` and checks nothing was expanded. From claude's notes: the listing failure no longer
  quotes codex's stderr (a config error can echo a config line), and the Windows config-dir
  refusal asks for a path on a drive letter.
- CMAP round 2, codex: REQUEST_CHANGES with no defect found. It named porch's own
  `chore(porch)` commits (left as they are) and asked for a Windows run at the current head.
- Full suite after the fixes: 490 files, 11272 tests passed. Windows workflow passed at
  `8f56c2e19` and at `a17cbc2b4`.
- Normal reviews with all confinement on: claude returned a verdict (COMMENT, a content point it
  read and cited) with no denial line; codex APPROVE.
- CI miss (my error): the PR's Tests workflow failed on every head from `297a694c0` to
  `03e1f8008`, in 13s at "Check /tmp residue" (Spec 1658), so the unit suite never ran in CI.
  The cause was a new test passing `'/tmp/role.md'` as an opaque path. I had reported the PR
  ready on the local suite and the Windows workflow without waiting for the PR's own checks.
  Fixed in `c52033759` by using a plain relative name, no allowlist entry. `node
  scripts/tmp-residue-check.mjs` passes, and all 8 PR checks are green on that head.
