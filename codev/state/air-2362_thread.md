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
