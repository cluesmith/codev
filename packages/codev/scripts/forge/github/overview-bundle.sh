#!/bin/sh
# Forge concept: overview-bundle (GitHub via gh CLI), #2017
# Input:  CODEV_SINCE_DATE (required, ISO-8601): the start of the closed/merged windows.
#         CODEV_INCLUDE_OLDEST_ISSUES (optional, `true` | `false`, default `true`): `false`
#         skips the oldest-100 issue slice, which Tower asks for only above 100 open issues.
# Output: JSON {prs, issues, openIssueCount, recentlyClosed, recentlyMerged}; see
#         OverviewBundleResult in forge-contracts.ts.
#
# One GraphQL request replaces pr-list, issue-list, recently-closed and recently-merged:
#   - prs: the 30 newest open PRs (gh pr list's default page);
#   - issues: the newest 100 and the oldest 100 open issues, deduplicated, newest first.
#     A GraphQL connection returns at most 100 nodes, so above 200 open issues the middle
#     is not shown;
#   - openIssueCount: the newest slice's totalCount;
#   - recentlyClosed / recentlyMerged: up to 100 each from search, sorted by update time,
#     so an overflowing window keeps the latest. Tower filters both to 24 hours.
# It costs 5 points with the oldest slice and 3 without (@include(if: false) is free).
#
# `-F` (not `-f`) so gh fills {owner} and {repo} from the workspace's remote, which it does
# only in typed fields; `tail` becomes a JSON boolean the same way.
#
# Not `gh … | jq`: POSIX sh has no pipefail, so the caller would see jq's exit status and a
# failed gh would look like an empty overview (#1645). gh exits non-zero on any GraphQL
# `errors`, partial data included, and its stderr passes through to Tower.
# forge-executable: gh

if [ -z "$CODEV_SINCE_DATE" ]; then
  echo "overview-bundle: CODEV_SINCE_DATE is required" >&2
  exit 2
fi

tail=true
if [ "$CODEV_INCLUDE_OLDEST_ISSUES" = "false" ]; then
  tail=false
fi

query='
query OverviewBundle($owner: String!, $name: String!, $tail: Boolean!, $closedQuery: String!, $mergedQuery: String!) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: OPEN, first: 30, orderBy: {field: CREATED_AT, direction: DESC}) {
      nodes {
        number title url reviewDecision body createdAt isDraft
        author { login }
        reviewRequests(first: 100) { nodes { requestedReviewer { __typename ... on User { login } ... on Bot { login } ... on Mannequin { login } } } }
      }
    }
    newest: issues(states: OPEN, first: 100, orderBy: {field: CREATED_AT, direction: DESC}) {
      totalCount
      nodes { ...OverviewIssue }
    }
    oldest: issues(states: OPEN, last: 100, orderBy: {field: CREATED_AT, direction: DESC}) @include(if: $tail) {
      nodes { ...OverviewIssue }
    }
  }
  closed: search(type: ISSUE, query: $closedQuery, first: 100) {
    nodes { ... on Issue { number title url createdAt closedAt labels(first: 100) { nodes { name } } } }
  }
  merged: search(type: ISSUE, query: $mergedQuery, first: 100) {
    nodes { ... on PullRequest { number title url body createdAt mergedAt headRefName } }
  }
}
fragment OverviewIssue on Issue {
  number title url createdAt
  author { login }
  labels(first: 100) { nodes { name } }
  assignees(first: 100) { nodes { login } }
}'

out="$(gh api graphql \
  -F owner='{owner}' \
  -F name='{repo}' \
  -F tail="$tail" \
  -F closedQuery="repo:{owner}/{repo} is:issue is:closed closed:>$CODEV_SINCE_DATE sort:updated-desc" \
  -F mergedQuery="repo:{owner}/{repo} is:pr is:merged merged:>$CODEV_SINCE_DATE sort:updated-desc" \
  -f query="$query")" || exit 1

# Reshape into the contract. Reviewers keep users, bots and mannequins (teams carry no login,
# as pr-list.sh drops them); a null reviewDecision becomes "", as gh pr list renders it; a
# null author is omitted. With tail=false the `oldest` key is absent, not empty. Search
# results that are not the fragment's type map to {} and are dropped.
printf '%s' "$out" | jq '
  def author_of: if .author then {author: {login: .author.login}} else {} end;
  def issue_item: {number, title, url, createdAt,
                   labels: [.labels.nodes[] | {name}],
                   assignees: [.assignees.nodes[] | {login}]} + author_of;
  .data as $d
  | ($d.repository.newest.nodes | map(issue_item)) as $newest
  | (reduce $newest[] as $i ({}; .[$i.number | tostring] = true)) as $seen
  | (($d.repository.oldest.nodes // [])
      | map(select($seen[.number | tostring] | not) | issue_item)) as $oldest
  | {
      prs: [$d.repository.pullRequests.nodes[]
            | {number, title, url, reviewDecision: (.reviewDecision // ""), body, createdAt, isDraft,
               reviewRequests: [.reviewRequests.nodes[].requestedReviewer.login // empty]}
              + author_of],
      issues: ($newest + $oldest),
      openIssueCount: $d.repository.newest.totalCount,
      recentlyClosed: [$d.closed.nodes[] | select(.number != null)
                       | {number, title, url, createdAt, closedAt, labels: [.labels.nodes[] | {name}]}],
      recentlyMerged: [$d.merged.nodes[] | select(.number != null)
                       | {number, title, url, body, createdAt, mergedAt, headRefName}]
    }'
