# bugfix-2304: consult --type pr and the workspace's forge settings

## Investigate

Reproduced with a scratch workspace whose config names its own `pr-search`, `pr-view` and `pr-diff`, and a stand-in `gh`
first on PATH that logs its command line and fails. No reviewer was run: only the prompt was built.

- The workspace's `pr-search` found the PR. Then all four reads (`pr-view`, `pr-diff` names, `pr-view` comments, `pr-diff`)
  went to `gh`. All four failed, and the prompt was still built: PR info `null`, 0 changed files, a 0-byte diff file.
- **Cause 1, wrong command.** `fetchPRData` and `fetchPRDiff` pass neither `workspaceRoot` nor `cwd`, so
  `resolveForgeConfig` returns null and the github defaults are used. The two `pr-search` calls pass `cwd`, which loads the
  config, so those resolve correctly.
- **Cause 2, silent failure.** `executeForgeCommandSync` returns null for a failed, timed-out or disabled command and never
  throws, so the `try/catch` around each read in consult is dead code. Null then becomes `''`, or the text `null`.
- The `pr-search` calls have cause 2 as well: a failed search is reported as "No PR found".

What fixing cause 1 exposes, all in the same read:

- The bundled GitLab `pr-diff` (and the Gitea `pr-diff` example in forge.md) ignores `CODEV_DIFF_NAME_ONLY`, so its "changed
  files" would be every line of the diff, in the prompt.
- `--type integration --base` takes its diff from git, because the host's diff may be too large to read (#1113), but still
  asks the host for the file names and throws them away. Once failures are loud, that unused read would stop the review.
