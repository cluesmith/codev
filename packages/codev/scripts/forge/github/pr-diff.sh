#!/bin/sh
# Forge concept: pr-diff (GitHub via gh CLI)
# Input: CODEV_PR_NUMBER, CODEV_DIFF_NAME_ONLY (optional, "1" for name-only)
# Output: raw diff text
#
# A current gh refuses to print a diff that contains terminal escape sequences (a changed terminal
# fixture, say) unless it is told to, to protect a terminal. Here the output goes to a program, which
# needs the diff as it is (#2304). An older gh has no such flag and prints every diff.

if [ "$CODEV_DIFF_NAME_ONLY" = "1" ]; then
  exec gh pr diff "$CODEV_PR_NUMBER" --name-only
elif gh pr diff --help 2>/dev/null | grep -q -e --allow-escape-sequences; then
  exec gh pr diff "$CODEV_PR_NUMBER" --allow-escape-sequences
else
  exec gh pr diff "$CODEV_PR_NUMBER"
fi
