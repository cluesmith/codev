# air-2335 thread: a Bash call headed by its description, and Explain removed

## 2026-12-15: the brief grew twice before the first commit

- Started as the issue: the heading `Bash: <description>`, closed and opened, the command second, no
  Description field; no description keeps `Bash` and the command's first line.
- The owner added (relayed by the architect): drop "Explain a command" (Spec 2289, PR #2316) and show the
  description first; then "show the bash command only when expanded". The architect decided the one case
  left: a call with no description keeps its command's first line on the closed row.
- The heading work was already on disk. It was parked as a commit on a temporary local branch, the
  revert made on the builder branch as its own commit, and the heading work applied on top (one conflict,
  in `Bash.tsx`: the Explain line the revert removes).

## The removal

- `git revert -m 1 d6c09d295`: one conflict, `codev/resources/lessons-learned.md`, where Spec 2299's
  lesson was added beside one of 2289's. Resolved as a revert means it: 2299's kept, 2289's removed.
- Second commit: 2289's spec, plan, review (with its screenshots), thread and project files put back as
  they were; the review gains one line at its head (removed, on the owner's word). Its three lessons are
  general and still true, so they came back too; the security one now says the setting it names was
  removed. Its arch.md entries all described the feature: they stay out.
- Swept `codev/`, `codev-skeleton/`, skills, docs, types, config reader and tests for explainCommands,
  `conversation-view/explain`, Explain, Inkling, the provider stub, credential shapes: nothing left
  outside 2289's own records.
- A config file that still holds `tower.explainCommands` is not refused: nothing checks `tower` for
  unknown keys, so the block is ignored.
- Open PRs, test-merged with `git merge-tree` against the base and against the removal: two gain a
  conflict, both adjacency. PR #2319 (`conversation/tower.ts`: its new `askReported` sits directly
  above the deleted explain block) and PR #2329 (`lib/config.ts`: its `claudeAccountDialog` type sits
  directly above the deleted `explainCommands` type). Each resolves by keeping the PR's lines.

## The heading

- One rule, `bashDescription()` in `model/defaults.ts`, read by the closed line, the opened heading and
  the accessible name. `primaryArgument` is unchanged.
- The description is drawn in the replies' type (it is words, not code; the architect's ruling B2 says
  monospace is for arguments and code). Opened, it is whole and wraps; a description over 20 lines is
  not put under the size rule, since the issue says it is shown whole and a "Show all" button cannot sit
  inside the heading's own button.
- A cut description: the heading shows it as sent, and its cut mark is the first thing in the opened
  body, under the heading.
- Accessible name: `Bash: <first line of the description>`, as the line reads; `Tool call: Bash` when
  there is none.
- The worktree had no dependencies: an offline install from the local store, nothing downloaded.
