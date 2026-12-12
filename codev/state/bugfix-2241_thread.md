# bugfix-2241 thread — research-complete says "0 of 3 reviewers ran"

## Investigate (2026-12-12)

Reproduced with the installed porch (4.0.0) in a scratch repo: `porch init research`, scope
approved (my own throwaway project), done through investigate → synthesize → critique, three
files written to `codev/research/<topic>-critique-<model>.md`, then `porch done`:

```
GATE REQUIRED: research-complete
  Reviews: 0 of 3 reviewers ran; gemini skipped: no review on file; codex skipped: ...; claude skipped: ...
  Tell the architect: afx send architect "Project 9001: research-complete ready for approval — 0 of 3 reviewers ran; ..."
```

The same string goes onto the gate record in status.yaml, and `porch next` repeats it in its
gate-pending task.

Root cause: `phaseReviewerCount` (`packages/codev/src/commands/porch/index.ts`), which `porch done`
calls when it requests a gate. For a `once` phase it reads the phase's `consultation` block and
counts `codev/projects/<id>-*/<id>-<phase>-iter*-<model>.txt`. Those files land there only when
the builder runs the commands porch renders into the phase prompt as `{{consult_commands}}`
(`consult -m X --protocol P --type T`, no `--output`, so consult auto-persists to the project
dir). That is the block's documented contract (protocol-schema.json, protocol-format.md).
RESEARCH has no phase prompts: its critique lanes come from the spawn prompt (`builder-prompt.md`)
with `--output codev/research/...`, so porch's files never exist and the count is always 0.

Other protocols:
- RESEARCH `investigate`: same declaration, but no gate, so no count is ever printed.
- EXPERIMENT: no `consultation` block on any phase. Not affected.
- MAINTAIN: its gate phase is `build_verify`; porch dispatches those lanes itself. Not affected.
- SPIR/ASPIR/PIR (verify phases), AIR/BUGFIX (`pr.md` renders `{{consult_commands}}`): unchanged.

Approach (option 1 of the issue, the smaller one): porch counts a `once` phase's reviews only
when the phase's prompt renders `{{consult_commands}}`, i.e. when porch handed out the commands
that write the files it counts. Otherwise no count, no "Reviews:" line, plain gate notice. No
protocol text changes, so nothing to mirror between trees. Also: a gate record that already
carries a count porch cannot know is cleared the next time `porch done` runs, so an in-flight
research gate stops repeating it.

Residual edge, accepted: a local `pr.md` written before `{{consult_commands}}` existed (#1902),
with hand-written consult lines, would lose its count. The shipped prompts all use the token.

Scope: ~20 lines of code plus a test. BUGFIX fits.

## Fix (2026-12-12)

- `prompts.ts`: `promptRendersConsultCommands()` — does the phase's prompt (resolved through the
  four tiers) contain `{{consult_commands}}`? The prompt-filename rule moved into
  `phasePromptFile()`, shared with `buildPhasePrompt`, so both answer "which prompt" the same way.
- `index.ts` `phaseReviewerCount`: a `once` phase (no `verify`) whose prompt does not render the
  token returns null — no count. The refresh branch in `done` now also drops a count already on
  the gate record when porch can no longer state one.
- Docs: one sentence in `resources/commands/consult.md` (both trees), one clause on the
  `consultation` row of `codev/resources/protocol-format.md`. No protocol text changed.
- Test `bugfix-2241-unknowable-reviewer-count.test.ts` runs the SHIPPED research, bugfix and air
  protocols (copied from codev-skeleton/). The three RESEARCH cases failed before the fix ("0 of 3
  reviewers ran" on the record and in the `porch next` notice); BUGFIX and AIR passed before and
  after (gate line unchanged). The #2049 test's `once-proto` fixture gained the `pr.md` BUGFIX
  ships (`{{consult_commands}}`), or it would have stopped standing for BUGFIX.
- Real path, patched porch from source (`tsx src/cli.ts porch`) on the scratch repo: the stale
  9001 gate lost its count on `porch done`, and `porch next` handed
  `afx send architect "Project 9001: research-complete ready for approval"`; a fresh 9002 reached
  the gate with no count at all; a scratch BUGFIX at `pr` still printed
  `2 of 3 reviewers ran; claude skipped: no review on file`.
- Full suite before building: 11 failures, all shellper/terminal tests that need
  `dist/terminal/shellper-main.js` (a fresh worktree has no build). Porch's build check builds it first.

## PR (2026-12-12)

PR #2243. CMAP (this workspace runs codex + claude): codex=APPROVE (no issues), claude=APPROVE.
Claude's non-blocking points:
- `HOME` restore in the test's `afterEach` set the string "undefined" when unset: fixed.
- `done` prints "Tell the architect" only when there is a count, so a research gate request now
  prints none (`porch next` still hands it). Not taken: hoisting it changes `done`'s output at
  every countless gate, PIR's `plan-approval`/`dev-approval` among them, and the issue asks those
  gate lines to stay unchanged.
- AIR's optional CMAP still records "0 of 3 reviewers ran" when the builder skips it. Not this
  bug: porch rendered the commands and none ran, so that count is true.

## Architect addition and approval (2026-12-12)

- At the architect's request (main's Windows suite red, and this PR likely to merge first):
  `packages/codev/src/__tests__/hot-tier.test.ts:160` (from PR #2239) now splits
  `lessons-critical.md` on `/\r?\n/` instead of `'\n'`; on a CRLF checkout every line kept a
  trailing `\r` and the source-rule line was never found. That line only; aspir-2141 and
  aspir-2225 carry the same line.
- Head `12845d1e1`: all 11 PR checks green, and the on-demand Windows workflow (suites=true)
  green on it: https://github.com/cluesmith/codev/actions/runs/49016464509 (hot-tier 11/11 and
  this PR's regression test 5/5 ran on Windows).
- The human approved the `pr` gate at head 12845d1 (relayed by the architect, main-249, 22:56 UTC).
  `codev check pr 2243`: CLEAR on 12845d1. Commits after it are porch's records and this entry only.
