#!/bin/sh
# Forge concept: pr-merge (Gitea via tea CLI)
# forge-executable: tea
# Input: CODEV_PR_NUMBER
#        CODEV_PR_HEAD_SHA (optional, Spec 1229): merge only this head
# Output: exit code only
#
# Unset, `tea pulls merge`, as it always was. `tea pulls merge` has no flag that
# binds the head, so with CODEV_PR_HEAD_SHA set the merge goes through the raw
# REST passthrough instead: POST repos/<owner>/<repo>/pulls/<N>/merge with
# {"Do": "merge", "head_commit_id": <sha>}. Gitea refuses the merge when the
# PR's head is not that commit, so the merge takes exactly the head porch named.
#
# ⚠️ UNVERIFIED against a live forge. The request shape is Gitea's API
# `MergePullRequestOption` (`Do`, `head_commit_id`); the `tea api -X POST -d @-`
# form is the one gitea/pr-create.sh verified against tea 0.14.2 + Forgejo
# 15.0.2. Gitea answers a successful merge with an empty body.
#
# `tea api` EXITS 0 on HTTP errors, printing the error body (JSON with
# `.message`, or bare text). So the response is the only signal: an empty one
# is the merge; anything else is a refusal, printed on stderr with exit 1.
if [ -z "$CODEV_PR_HEAD_SHA" ]; then
  exec tea pulls merge "$CODEV_PR_NUMBER"
fi
. "$(dirname "$0")/_lib.sh"
REPO="$(gitea_repo)" || exit 1
response=$(
  jq -n --arg sha "$CODEV_PR_HEAD_SHA" '{Do: "merge", head_commit_id: $sha}' \
    | tea api -X POST -d @- "repos/${REPO}/pulls/${CODEV_PR_NUMBER}/merge"
) || exit 1
if [ -n "$(printf '%s' "$response" | tr -d '[:space:]')" ]; then
  echo "gitea forge: the merge of pull ${CODEV_PR_NUMBER} at ${CODEV_PR_HEAD_SHA} was refused: ${response}" >&2
  exit 1
fi
