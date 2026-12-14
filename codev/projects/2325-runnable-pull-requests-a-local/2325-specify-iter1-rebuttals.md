# Spec 2325: answers to the first review round

All three reviewers requested changes. Nearly every point was accepted and the spec changed. Claims
about the code were checked against it first.

## Claude

| Point | Answer |
|---|---|
| Fork prompt needs the source repository's name | Accepted. `pr-view` gains `headRepository`; the prompt says so when it is missing (D3, D13) |
| D8 contradicts itself on dev identity | Accepted. The terminal list gains an optional `cwd`, used only for `pr#<id>` targets (D8, D13) |
| The existing `info/exclude` block would never gain `.reviews/` | Accepted. Checkout ensures its own line (D1), with a criterion |
| Merged rows need a view change, and lose their base ref | Accepted. The view adds rows from the served record (D6), and Codev keeps its own base ref (D4) |
| Posting is editor-only and the spec does not say so | Accepted, now stated as a choice (D7) |
| GitLab's marker is weaker | Accepted. The review text with the marker is its own note there (D13) |
| `tea api` is only used for reads | Accepted as an assumption |
| A stray queue file | Accepted. Checkout refuses, as for a stray folder (D1) |
| Cut "Post without line anchors" | Accepted, cut |
| Cut `remove --finished` | Accepted, cut |
| Cut the cross-Tower lookup | Not accepted. The issue asks for that route. Listed as open question 4 for the gate |

## Codex

| Point | Answer |
|---|---|
| Fork identity and an unknown origin | Accepted. `origin` is `same`, `fork` or `unknown`, and `head_repository` is stored (D2) |
| "Post without line anchors" breaks the preview guarantee | Accepted, cut |
| Concurrency before a row exists, and several queue writers | Accepted. Claims have their own table and need no row (D2). The queue uses a lock, a fresh read and one rename (D10) |
| D9 contradicts itself without a `worktree` block | Accepted. Only the dev and setup actions are absent |
| Define the diff base; retargeting | Accepted. Merge base to head, worked out per preview. A changed base branch stops the post (D11) |
| Renames | Accepted. Comments follow a rename git reports (D10) |
| Defer cross-Tower discovery | Not accepted, as above |

## Gemini

| Point | Answer |
|---|---|
| A link committed at the target itself | Accepted. Both the parent and the target are checked (D3) |
| Widen "configuration comes from the workspace" | Accepted (D3) |
| The prompt should list everything linked or copied | Accepted (D3) |
| No contract for the posting account or for `pr-review` availability | Partly right: `user-identity` exists. But on Jira and Linear it names the tracker's account, so the spec now says which script is used and adds `GET /api/pr/review-context` (D13) |
| Refresh with Tower stopped | Accepted. Refresh needs Tower (D7) |
| No action to send the message again | Accepted. Send Review Link to Builder (D9) |
| Editing the queue while the outcome is unknown | Accepted. The stored key is settled first, and its comments are locked until then (D11) |
| Diff base, ranges over hunks, field meanings, GitLab's marker | Accepted (D11, D13) |
| Body-only posts after a force-push | No longer applies: that option is cut |
| Refresh of a merged PR, Codev's own links, a switched branch | Accepted (D5) |
| Lenses in a worktree window, editing queued comments, local commits | Accepted (D10) |
| Working-directory rule, and `remove` on a missing folder | Accepted (D6, D7) |
| Extra test scenarios | Accepted |
| Ship `pr-review` for GitHub only | Not accepted. The issue requires every supported forge. Listed as open question 4 for the gate |
| Cut `remove --finished` | Accepted, cut |
