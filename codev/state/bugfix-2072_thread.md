# bugfix-2072 thread

Issue #2072: three small framework faults, each in both trees (`codev/`, `codev-skeleton/`).

## Investigate (2026-12-04)

**1. `e2e_tests` check cannot fail.** Reproduced in temp packages, command run through `sh -c`
as porch does: the shipped `npm run test:e2e 2>&1 || echo '…'` exits 0 with no script, with a
script that exits 1, and with one that exits 0. `npm run test:e2e --if-present` gives 0 / 1 / 0
under npm 11.16 (local) and npm 10.9.11 (what Node 22, CI's version, ships; run via
`npx npm@10.9`). Local Homebrew `node@22` is an alias for Node 26, so no true Node 22 here; the
regression test runs under CI's npm too.

- Porch ignores the check's `"optional": true` (no reader in `packages/codev/src/commands/porch`),
  so after the fix a failing e2e suite blocks `porch done` at review/PR. That is the issue's
  intent. Not touching `optional` (how porch runs checks is out of scope).
- Edge case the issue did not name: no `package.json` at all → `--if-present` exits 254 (ENOENT).
  Same as the existing `build`/`tests` checks, and the documented non-Node guidance in
  `codev/resources/commands/agent-farm.md` already sets `e2e_tests: { skip: true }`. Decided to
  follow the issue's fix and say so in the check description and PR body.
- This repo's `.codev/config.json` skips `e2e_tests`, so our own builders are unaffected.

**2. Consultant role lacks the search rule.** `roles/architect.md` and `roles/builder.md`
carry it; `roles/consultant.md` does not. History: #1910 (e8ff6d3db) added it to the consultant
role and its trim commit (26419eedc) reverted it as too broad. #2072 asks for it back. The
skeleton-only `roles/site-manager.md` also describes an agent with shell access and lacks the
rule; the issue's test ("every shipped role file with shell or file-search access") covers it,
so it gets the rule too, worded for an agent with no project directory.
Existing guard: `packages/codev/src/__tests__/bugfix-1910-framework-paths.test.ts` pins builder
and architect only.

**3. BUGFIX PR review asks for commit renames / rebases.** `bugfix/consult-types/pr-review.md`
"PR hygiene" demands every commit start `[Bugfix #<N>]` and the branch be current with its base.
Porch writes `chore(porch): <id> …` commits (`porch/next.ts`), and a base moves whenever anything
merges. Same wording at the source in `bugfix/protocol.md:36` ("Every commit on the branch").
Same "up to date with its base" demand in AIR, SPIR, ASPIR and PIR `pr-review.md`; fixing those
in place (one sentence each) and naming them in the PR body.

Scope: text edits in ~16 files plus one test file. Well inside BUGFIX.

## Fix (2026-12-04)

Commits: e2e check (6 protocol.json), roles (consultant both trees + skeleton site-manager),
review prompts (bugfix protocol.md, bugfix pr/impl-review, air/spir/aspir/pir pr-review, both
trees), regression test `packages/codev/src/__tests__/bugfix-2072-framework-faults.test.ts`.

- Test runs each distinct shipped e2e command through porch's `runCheck` against temp packages
  (no script / exit 1 / exit 0); 32 of 55 tests fail on the pre-fix files (checked by writing
  the base-commit versions over the fixed files, running, and restoring from HEAD).
- ASPIR's PR prompt runs before the PR exists, so it says "the branch merges cleanly"; the others
  say "the PR merges cleanly".
- **Spec 1280 deletion guard** caught the AIR and PIR pr-review line changes. Re-baselined both
  and recorded **R10** in `codev/resources/1280-retirements.md`, status "awaits the owner's
  sign-off at the pr gate" (the R9/#1910 precedent). The owner should see this at the gate.
- Porch `tests` check: run 1 failed on the guard (real) plus three 5s timeouts; run 2 failed only
  on `spec-2041-harness-checks.test.ts` (timeouts, and a `codev doctor` output-parse assertion),
  different cases than run 1. Passes alone. Load average ~20 throughout. Reported to the
  architect as flaky; left running.

## PR (2026-12-04)

- Porch `tests` check passed on its third run (load still ~20). Architect: if a rerun fails on
  load again, wait in a background task for 1-min load < 10 (check each minute, 40-min cap),
  then run once. Flakes are on #2076.
- PR #2080 opened. CMAP: codex APPROVE (no issues), claude APPROVE (non-blocking: R10 needs owner
  sign-off; `optional: true` on e2e_tests is unread by porch, so the check now blocks despite
  the label, suggested as a follow-up, out of scope here; 60s timeout around three npm spawns).
- Targeted Windows run of the new test: 55/55 pass (actions run 47301555673).
- PR CI all green on db8a803c5.
- Architect review of #2080: with no package.json the bare `--if-present` command exits 254, so
  every non-Node adopter would hit a new failing check at the PR phase on upgrade. Check is now
  `if [ -f package.json ]; then npm run test:e2e --if-present; else echo 'e2e tests skipped (no
  package.json)'; fi` in all six files; test gains the no-package.json case (passes, notice
  printed; fails on the bare command). PR body updated. Not re-run through CMAP (small, asked
  for by the architect).
