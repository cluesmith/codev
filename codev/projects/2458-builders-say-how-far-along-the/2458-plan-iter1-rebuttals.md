# Plan 2458 — iteration 1 rebuttal

## codex (REQUEST_CHANGES)

1. **`findStatusPath` searches `.builders/*` first, so a run from main writes into a worktree.**
   Agreed on the facts. Rather than add a checkout-local resolution unlike every other porch
   command, the spec is corrected to say what porch actually does. `porch progress` resolves the
   project as `porch status` and `porch approve` do: inside a worktree, its own; from the main
   checkout, the builder worktree holding the project, where the readers read it. A test pins it:
   with the same project in main and in `.builders/x`, a run from the root writes the worktree's
   file and leaves main's untouched.
2. **The `visually-hidden` vs `builder-visually-hidden` mismatch.** Fixed: the snippet uses
   `builder-visually-hidden`, the class the CSS adds.
3. **One file cannot put half of itself in another suite.** Fixed: two browser files, one per
   page. The Tower-rows file moves whole to `MACHINE_MANAGER_SUITE` if it needs a Machine
   Manager.

## claude (COMMENT)

1. **Two sibling nowrap spans can wrap between them.** Fixed: the figure goes inside the phase's
   own nowrap span (`implement 2 of 3 · 40%`), never a sibling.
2. **Class name.** Fixed (as codex 2).
3. **`findProjectFolder` must keep the `status.yaml` condition.** Stated as the function's
   contract: the first matching directory that holds a `status.yaml`, unchanged behaviour.
4. **Feed `projectIdForWorktree` from `loadStoredBuilderIdentities`.** Stated, as step 2 of
   `builderEstimateFor`.
5. **The resolution the spec reasons about.** Corrected in the spec and pinned (as codex 1). The
   zero-padded and keyed tests are noted as exercising the page and header path, not porch's
   `findProjectInDir`.
6. **`excluded` count.** `local/` is dropped from `all` before `files` and `excluded`. A test and
   an acceptance criterion pin that `excluded` is unchanged.
7. **`afx cleanup` named.** Stated: its evaluation is `checkIgnored` and its copy is
   `listKeepCandidates`, both changed and both tested.
8. **`vscode-theme.css:273`.** Added: its `.progress-bar` rule is removed.
9. **`buildPhasePrompt`'s three return paths.** The body becomes `composePhasePrompt` and
   `buildPhasePrompt` wraps it, so all three get the fragment. The `!phaseConfig` path is tested.

Smaller suggestions, all taken:
- `senderName` uses one regex that strips the figure only after `MESSAGE` or `INSTRUCTION`, and
  the `header` doc comment names the figure.
- `porch status --json` is left alone, deliberately.
- The empty Estimate cell is the spec's "nothing at all when unset", stated.

I also checked the peer read's two sides in the code. The answering side's `boundRead` turns a
nullable field's `45` into `null`; the asking side's `check` refuses the page. Both are now named
in the tests.
