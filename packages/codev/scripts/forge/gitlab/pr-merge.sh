#!/bin/sh
# Forge concept: pr-merge (GitLab via glab CLI)
# Input: CODEV_PR_NUMBER
#        CODEV_PR_HEAD_SHA (optional, Spec 1229): merge only this head
# Output: exit code only
#
# With CODEV_PR_HEAD_SHA set, GitLab refuses the merge unless the MR's source
# branch head is that commit (`glab mr merge --sha`), so the merge takes exactly
# the head porch named in its merge task. Unset, the merge is as it always was.
#
# ⚠️ UNVERIFIED — `glab` is not available in the authoring environment (#920);
# `--sha` is taken from glab's `mr merge` documentation ("Merge only if the HEAD
# of the source branch matches this SHA") and has not been run against GitLab.
if [ -n "$CODEV_PR_HEAD_SHA" ]; then
  exec glab mr merge "$CODEV_PR_NUMBER" --yes --sha "$CODEV_PR_HEAD_SHA"
fi
exec glab mr merge "$CODEV_PR_NUMBER" --yes
