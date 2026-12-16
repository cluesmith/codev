# air-2362 thread: `afx workspace remove --records-only`

Issue #2362: a protected place Tower recorded as a workspace before #2343 (PR #2359) can be neither
started nor removed. This adds a way to make Tower forget it, touching nothing on disk.

## Design (architect's brief, 2026-12-15)

- A flag of the existing command: `afx workspace remove <workspace> --records-only`. Without `--yes`
  a dry run; with `--yes` it also needs `--a-human-explicitly-approved-this`, else it refuses and says
  so. A person's act; the afx skill says an agent never runs it on its own initiative.
- Same purge as the ordinary removal (`purgeWorkspaceRecords` + the outbox cancellation), nothing on
  disk: not the directory, not a conversation folder.
- Only for an entry at a protected place, by #2343's one definition (`lib/workspace-places.ts`
  `protectedRefusals`). Any other workspace is refused and pointed at `afx workspace remove`.
- The ordinary removal's refusal for a protected place names `--records-only`.
- Machine Manager / machine shell records (NULL workspace) never match.

## Decisions while building

- "The same running check" counts anything in the target's tree. For the home or a filesystem root
  that tree holds every other workspace and the Machine Manager's home, so any running workspace
  would block forgetting it. Told the architect; agreed (with points): the same `workspaceRemains`,
  given a `NotItsOwn` for records-only that sets aside (a) what lies in another RECORDED workspace
  inside the target, (b) shellpers whose pid is a machine-scope session row's `shellper_pid`. A live
  terminal or session row recorded under the target itself always counts; an unattributable
  shellper in the tree counts; an unreadable process table counts. The ordinary check is unchanged.
- The exception to DIRECTORY_EXISTS lives in Tower: `answerRemoveRecords` with `recordsOnly` checks
  `protectedRefusals` itself (new refusal `NOT_PROTECTED`); an ordinary workspace sent with the field
  is refused there. It never takes the command's word for it.
- Nesting is not a refusal for this form (nothing is deleted); the purge's deletes are all exact
  `workspace_path = ?` (checked: registry, architect, builders, sessions, tabs, cron, imports, Track,
  grants, held mail `IS ?`, outbox and delayed sends by canonical equality), so a workspace inside
  keeps every record.
- `--force` with `--records-only` is refused (nothing to force); the human flag without
  `--records-only` is refused (it would do nothing).
- An older Tower ignores `recordsOnly`: its purge answers DIRECTORY_EXISTS, so it fails safe.

## Tests

- `air-2362-records-only.test.ts`: the real route over an in-memory global.db (10 cases), and the
  command against that real route with a real scratch home on disk (10 cases, one through the CLI
  parser). 20/20. Mutations: Tower's protected check disabled → the ordinary-workspace case fails;
  the set-aside disabled → the nested and machine-scope cases fail.
- Neighbours (removal command, purge route, 2303 removal, 2104 copy removal, machine-scope readers,
  #2343 launch places): 114/114. Doc/skill tests: 186/186. `tsc --noEmit` clean.
- Docs in both trees: afx skill (4 copies), `resources/commands/agent-farm.md`, `overview.md`; the
  skeleton's Machine Manager role; our `arch.md`. Skill hashes regenerated with
  `pnpm --filter @cluesmith/codev generate-skill-hashes`.

## Trial Tower (2026-12-15)

- dist compiled (`tsc` + skeleton copy). A trial Tower on its own port, with HOME, the agent-farm
  directory and the shellper socket directory all in a scratch folder, a stub Machine Manager, no
  IDE, under `env -i` so no session variable leaked. Every CLI call from the scratch folder.
- A first attempt with the scratch folder inside the worktree failed: any path under `.builders/` is
  a builder worktree to Tower. Torn down cleanly and redone under the temp scratchpad (there Tower's
  list hides the workspaces, so records were read from the trial DB instead).
- Set-up: an ordinary workspace nested in the trial home, started with an inert architect; a
  machine shell (cwd: the home); the stub Machine Manager (cwd: inside the agent-farm directory).
  The home and the agent-farm directory recorded as workspaces directly in the trial DB, as a
  Tower before #2343 would have, with one file tab for the home.
- Results: the ordinary removal of the home is refused (3 reasons) and names `--records-only`; the
  dry run passes with nothing running of the home's own; `--yes` without the human flag is refused
  before Tower is asked; the nested workspace with `--records-only` is refused and pointed at
  `afx workspace remove`, and sent straight to the route Tower answers 409 NOT_PROTECTED; the
  ordinary check of the home lists 5 running things (the nested architect's terminal, row and
  shellper, the Machine Manager's and the machine shell's shellpers), the records-only check 0; a
  session row under the home itself refuses it; then forgotten (registry 1, file tabs 1). The home
  on disk was byte-identical before and after; the nested workspace kept its records and its running
  architect; the machine-scope rows stayed; the agent-farm entry was forgotten while the stub
  Machine Manager ran inside it, and it kept running. Asked again, the home is "not a workspace
  Tower knows". Torn down; nothing left running.

## PR #2370 and CMAP round 1 (2026-12-15)

- porch done on the architect's go: build ok, whole unit suite ok, first run. PR #2370 opened.
- CMAP: codex APPROVE (HIGH, no issues); claude APPROVE (HIGH), with minor comments.
- Taken: (1) a records-only dry run for an ORDINARY workspace answered with the relaxed running
  check. Now Tower judges the place once (`atProtectedPlace`) and uses it for both the check and the
  purge's NOT_PROTECTED; new test (fails with the old code). (2) The pid-reuse window of the
  machine-scope set-aside is named in its doc comment. (3) A test covers the dry run's unsent-mail
  and kept-Attention-history lines, which no test reached.
- Not taken: a wording change about builder worktrees ("nothing under it" already covers them);
  naming `--records-only` in Tower's start refusal (outside the brief; raised at the gate).
- 22/22 in the file; removal neighbours 126/126; tsc clean.

## Windows run 49625668581 (on e044a993)

- Three failures. One is not mine: tower-routes.test.ts "History, through the tunnel (Spec 2338)",
  on main since PR 2360; the architect said name it, do not touch it, do not re-run.
- Two were mine, a TEST fault, not product: the refusals print the command through `shellWord()`,
  the repo's convention for a command a person pastes, which on Windows single-quotes a path with
  backslashes (right for PowerShell and Git Bash). The tests expected the bare path. They now build
  the expectation with `shellWord()`, as the product does. 22/22 locally. One fresh Windows run on
  the new head, as the architect asked.
- Windows run 49631990234 on 5f0643d84: unit tests fail only the known History (Spec 2338, fixed
  in PR 2372); CLI tests timed out twice in doctor-drift.e2e (slow runner: that run's suite took
  ~1175 s against ~420 s; passed in the four runs before; passes locally). The architect accepted
  both, no re-run; both named in PR 2370 under Flaky Tests.

## At the gate (2026-12-15)

- PR 2370 checks on 5f0643d84: 11 of 11 green, first run. CMAP: codex APPROVE, claude APPROVE.
- `porch done 2362 --pr 2370 --branch builder/air-2362` requests the `pr` gate; this entry rides
  with porch's record. Stopped there; waiting for the human's decision, relayed by the architect.

## Approved and merging (2026-12-15)

- The owner approved PR 2370 on head 1bf9d2568 (relayed by the architect, main-331). The builder ran
  `porch approve 2362 pr --a-human-explicitly-approved-this`. No code changed after that head: only
  porch's records and this entry.
- Next: porch's final record, pushed once; `codev check pr 2370` CLEAR on the new head (first run,
  nothing pending); `gh pr merge 2370 --merge --admin --match-head-commit <that head>` (no branch
  delete, main not merged in); one line to the architect with the merge commit.
