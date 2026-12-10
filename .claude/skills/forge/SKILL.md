# Forge Concept Commands

Forge concept commands decouple codev from direct `gh` CLI calls. Each GitHub operation is routed through a configurable external command.

## Concepts

| Concept | Env Vars | Description |
|---------|----------|-------------|
| `issue-view` | `CODEV_ISSUE_ID` | Fetch issue details (JSON) |
| `pr-list` | — | List open PRs (JSON array) |
| `issue-list` | — | List issues (JSON array) |
| `issue-comment` | `CODEV_ISSUE_ID`, `CODEV_COMMENT_BODY` | Post a comment on an issue |
| `pr-exists` | `CODEV_BRANCH_NAME` | Check if a PR exists for a branch |
| `recently-closed` | `CODEV_SINCE_DATE` (optional) | List recently closed issues |
| `recently-merged` | `CODEV_SINCE_DATE` (optional) | List recently merged PRs |
| `user-identity` | — | Get current user's handle (plain text) |
| `team-activity` | `CODEV_GRAPHQL_QUERY` | Run a batched GraphQL query |
| `on-it-timestamps` | `CODEV_ISSUE_NUMBERS`, `CODEV_GRAPHQL_QUERY`, `CODEV_REPO_OWNER`, `CODEV_REPO_NAME` | Get "on it" comment timestamps |
| `pr-create` | `CODEV_PR_TITLE`, `CODEV_PR_BODY`, `CODEV_PR_BASE` (optional), `CODEV_PR_HEAD` (optional), `CODEV_PR_REPO` (optional), `CODEV_PR_DRAFT` (optional) | Open a PR; prints `{"number", "url"}` |
| `pr-merge` | `CODEV_PR_NUMBER` | Merge a PR |
| `pr-search` | `CODEV_SEARCH_QUERY` | Search PRs (JSON array) |
| `pr-view` | `CODEV_PR_NUMBER`, `CODEV_INCLUDE_COMMENTS` (optional) | View PR details (JSON or text) |
| `pr-diff` | `CODEV_PR_NUMBER`, `CODEV_DIFF_NAME_ONLY` (optional) | Get PR diff |
| `auth-status` | — | Check forge authentication status |
| `commit-checks` | `CODEV_COMMIT_SHA` | Check results on one commit (JSON array `[{name, state, url?, workflow?}]`; `state` is `pass`, `fail`, `pending`, `skipped` or `neutral`). Read-only, used by `codev check` |
| `workflow-runs` | `CODEV_WORKFLOW`, `CODEV_BRANCH` | Runs of one workflow on one branch, newest first (JSON array `[{headSha, status, conclusion, url, createdAt}]`). Read-only, used by `codev check deploy` |
| `overview-bundle` | `CODEV_OVERVIEW_SECTIONS` (always set: `open` or `recent`); `CODEV_SINCE_DATE` for `recent` (start of the 24 h windows, `YYYY-MM-DDTHH:MM:SSZ`) | Tower's four overview sections in two halves: `open` returns exactly `{prs, issues}`, `recent` exactly `{recentlyClosed, recentlyMerged}`, each key holding what `pr-list`, `issue-list`, `recently-closed`, `recently-merged` emit, or `null` when that section alone failed; a key of the other half is malformed; non-zero exit fails that half. Tower refreshes `open` every 180 s and on invalidation, `recent` every 600 s |

### When the overview uses `overview-bundle`

Decided from configuration, never as a runtime fallback. The bundle is used when it resolves to a command (not disabled) **and** either the project overrides `overview-bundle` itself, or none of `pr-list`, `issue-list`, `recently-closed`, `recently-merged` is overridden or disabled. Otherwise the overview makes those four calls, so a project's own `issue-list` override stays in force. An `overview-bundle` override bypasses every constituent override or disable, and `codev doctor` says so on its `overview` line, along with the mode and the projected forge calls per hour (bundled 26 idle / 66 under churn; four calls 52 / 132). A failed half is never retried as separate calls. On a GitHub repo with issues disabled the bundle shows an empty backlog and `forgeStatus: ok`, where the four calls show "could not fetch issues".

## Configuration

In `.codev/config.json`:

```json
{
  "forge": {
    "provider": "gitlab",
    "issue-comment": "my-custom-script $CODEV_ISSUE_ID"
  }
}
```

### Resolution order
1. Manual concept override in `forge` section
2. Provider preset (if `provider` is set)
3. Default (GitHub via `gh` CLI)

### Providers

Built-in presets: `github` (default), `gitlab` (via `glab`), `gitea` (via `tea`), `linear` (Linear API), `jira` (Jira Cloud via `acli`). `linear` and `jira` are hybrid: they serve the issue concepts only, and every PR concept falls through to the `gh` default. Jira takes `jira-site` and `jira-project` keys; issue ids are work item keys (`ENG-123`).

`commit-checks` and `workflow-runs` are served by `github` (and by `linear` and `jira`, which use the github default for PR concepts). `gitlab` and `gitea` disable both, so `codev check` there reports `not run: commit-checks unavailable on gitlab` instead of calling `gh`; set an override to enable them.

`overview-bundle` is served by `github` only. `gitlab`, `gitea`, `linear` and `jira` disable it, so their overview makes the four calls; for the hybrids this is a correctness rule, because their issues come from the tracker and a GitHub bundle would show GitHub's. Any forge may supply an `overview-bundle` override, which is then used.

**Note:** Non-GitHub presets are best-effort. Output schemas may differ from GitHub's JSON contracts. Non-conforming JSON returns `null` — consumers handle this gracefully. Override individual concepts if a preset doesn't match your CLI version.

**`CODEV_REPO` is overloaded.** For `repo-archive` it is an input: the `owner/repo` to download. For the Gitea preset's read concepts (`pr-view`, `pr-list`, `pr-exists`, `issue-view`, `recently-merged`) it is an override — `tea api` needs an explicit `owner/repo` in the endpoint path, which those scripts otherwise derive from the `origin` remote. Set it per invocation, not in your environment: exported globally it retargets every Gitea read at that repo.

### Disabling concepts

Set a concept to `null` to disable it:
```json
{
  "forge": {
    "team-activity": null
  }
}
```

## Running a concept by hand

`codev forge <concept> [CODEV_NAME=value ...]` runs one concept as porch runs it: the `forge`
configuration is read inside, never put on the line, and only the caller's own `CODEV_*` inputs
are given. Porch's merge task prints `codev forge pr-merge CODEV_PR_NUMBER=<N>
CODEV_PR_HEAD_SHA=<sha>`. Output and exit code pass through. An unknown concept, a disabled one,
or a non-`CODEV_*` input is refused with exit 2.

## Validation

Run `codev doctor` to see forge concept status, provider, and validation results.

## Code

- **Dispatcher**: `packages/codev/src/lib/forge.ts`
- **`codev forge`**: `packages/codev/src/commands/forge.ts`
- **Contracts**: `packages/codev/src/lib/forge-contracts.ts`
- **Overview plan and spend projection**: `resolveOverviewPlan()` in `forge.ts`; `packages/codev/src/lib/overview-budget.ts`
- **Spec**: `codev/specs/589-non-github-repository-support.md`
