# bugfix-1858 thread

Issue #1858: the render gate holds every message to a Codex agent (`busy:no-region-end`)
because codex's status line no longer matches the codex region-end pattern.

## 2026-12-15 — investigate

**Brief from the architect (main):** broaden only from a real capture; case-blind on the model
token, anchored as today, each alternative's provenance in the comment. Do not launch codex
(not on this Mac, not as a test subject). The issue's point 3 (say once, do not hold silently) is in
scope only if small: one log line and one line where held messages are listed. Windows ConPTY
codex captures are NOT in scope (they need a real codex on a runner).

**Real screens used (no codex launched here):**
- The repo's own capture, codex-cli 0.167.0 at 110x32 (Spec 2041,
  `fixtures/machine-manager-readiness/codex-prompt.unreadable.txt`): status line
  `  GPT-6-Astra medium · <cwd>`, composer `› Ask Codex to do anything` with a dim placeholder.
- Rows relayed by the architect, captured by another workspace on codex-cli 0.167.2 at 80x24:
  idle `  GPT-6.1-Sol default · ~/x · ← for age…  ⚠ 1 warning · f2 to view`, draft
  `  GPT-6.1-Sol default · ~/x               ⚠ 1 warning · f2 to view`, and with
  `tui.status_line = ["current-dir", …]` a line that starts `~/` (still delivered).

**Reproduced:** the pattern `/^\s{2,}(gpt|high:|~\/)/` does not match the 0.167.0 line nor either
0.167.2 line; it does match codex 0.146's `  gpt-5.6-sol max · …` and the `~/`-first line. The
Spec 2041 readiness test pins the bug today: it expects codex 0.167's ready prompt to read
`unreadable` with `no-region-end`.

**Root cause:** `REGION_END_PATTERNS` in `servers/gate-profiles.ts` is case-sensitive on the model
token. codex now prints the model name in capitals (`GPT-6…`) and the effort word changed
(`default`/`medium` where `high:` was); the line still starts with the model. `findRegionEnd`
finds no row under the composer marker, `locateComposerRegion` returns `no-region-end`, the
classifier never reads clean, and the mailbox holds.

Checked that a case-blind `gpt` changes no other recorded codex screen: the model picker's rows
start `  2. gpt…` (stays `no-region-end`, as #2214's test expects), the update dialog has no
such row, the slash menu and the draft stay `user-text`.

**Point 3 (say once):** already in place since #2214: a no-region-end hold counts as an
unverified screen, so after 10 consecutive checks the liveness alarm logs once and broadcasts,
idle sessions included, with words #2214 settled deliberately for both unverified details. What is
wrong for this bug is `afx inbox show`'s explanation of `no-region-end`, which names only a
partial frame or wrong dimensions. Plan: one line there naming an app update that changed the
line under the input box. The liveness log line is left as #2214 worded it.

**Scope:** BUGFIX. One pattern, one fixture pair, the readiness fixture's expected reading, one
inbox line, tests.

## 2026-12-15 — fix

- `REGION_END_PATTERNS`: `/^\s{2,}(gpt|high:|~\/)/` became `/^\s{2,}gpt/i` plus
  `/^\s{2,}(high:|~\/)/`. Only the model name is case-blind (capitals were seen there and nowhere
  else); the comment names the real screens each alternative was seen on, and the residual a
  match carries (a draft whose first line is empty and whose next line starts with one of them).
- Fixtures `fixtures/gate/codex1672-{idle,draft}-80x24` from the relayed 0.167.2 rows. Real: the
  three rows' text. Not from that capture: the composer row's attributes (bold marker, dim
  placeholder) are codex 0.167.0's own bytes; the status row is plain text; rows above are blank.
- The repo's 0.167.0 capture now reads ready; renamed `codex-prompt.unreadable.txt` →
  `codex-prompt.ready.txt`.
- Point 3: one line, `afx inbox show`'s explanation of `no-region-end` now names an app update that
  changed the line under the input box. No new log line: the liveness alarm already logs once at
  10 checks for an unverified screen, idle sessions included (#2214), in words #2214 settled; a
  second alarm for the same hold would be noise.
- Regression: 6 tests fail on the old pattern (0.167.2 idle and draft, 0.167.0 ready prompt in both
  the gate and readiness suites, the fingerprint loop) and pass with the fix.

## 2026-12-15 — PR #2391

- Porch checks on the fix head: build passed, the full `packages/codev` suite passed.
- One review pass. codex: COMMENT (a stale "while #1858 is open" line in the Spec 2041 evidence
  README). claude: APPROVE, with the same line plus two optional points. Took all three: the
  sentence is in the past tense; the model alternative now wants `gpt-` (every recorded name has
  the hyphen, so an indented `GPT is` in a draft no longer ends the region; pinned by a test that
  fails on bare `gpt`); the "a draft moves the fingerprint" loop admits a size suffix, so the
  0.167.2 pair is in it. The 24 test files that use the gate profiles pass after the change.
- Not re-reviewed: the follow-ups are the reviewers' own suggestions and narrow the pattern.
- No page touched and no platform code: no dashboard suite, no Windows workflow dispatched.
- Slip, recorded: one test run started at the repo root with an empty file list (zsh does not
  word-split `$files`), so vitest ran every package without its config and its UI failures mean
  nothing. The correct run is the one above.

## 2026-12-15 — strays from the misconfigured run, and the gate

- The root-level run above (18:29) left processes from this worktree's build: 2 trial Towers
  (ports 14711, 14701) and 5 shellpers, each with a `workspace-move-stub.mjs` test stub, all on
  scratch `CODEV_AGENT_FARM_DIR` / `SHELLPER_SOCKET_DIR`; none on port 4100 or real state. Found
  by the before-done process check about 21 minutes later and stopped with one SIGTERM each (no
  -9); nothing from the worktree or scratch ran afterwards. That run's test workspace
  (`spec-2104-move-*`) stays in `~/.agent-farm/test-workspaces` with the older ones; deleting
  there is the architect's call. Reported to the architect when found.
- Lesson for me: in zsh an unquoted `$files` is one argument, and a vitest run from the repo
  root has none of `packages/codev`'s exclusions, so it starts e2e suites that spawn Towers.
  Run from the package with `${=files}`, and check the cwd first.
- `pr` gate: the owner approved PR #2391 on head ad73cc318 (porch's gate record on 65a069af6),
  relayed by the architect; recorded with `porch approve`.
