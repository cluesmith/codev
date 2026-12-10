#!/bin/sh
# Forge concept: pr-merge (GitHub via gh CLI)
# Input: CODEV_PR_NUMBER
#        CODEV_PR_HEAD_SHA (optional, Spec 1229): merge only this head
# Output: exit code only
#
# With CODEV_PR_HEAD_SHA set, gh refuses the merge unless the PR's head is that
# commit (`--match-head-commit`), so the merge takes exactly the head porch named
# in its merge task. Unset, the merge is as it always was.
#
# `--match-head-commit SHA` verified in `gh pr merge --help` of gh 2.102.0
# (2026-09-30) on 2026-12-10. A gh without it fails the merge loudly, naming
# the unknown flag; it never merges another head.
if [ -n "$CODEV_PR_HEAD_SHA" ]; then
  exec gh pr merge "$CODEV_PR_NUMBER" --merge --match-head-commit "$CODEV_PR_HEAD_SHA"
fi
exec gh pr merge "$CODEV_PR_NUMBER" --merge
