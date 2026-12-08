#!/usr/bin/env bash
# Experiment 2122, the owner's trial: stop the TRIAL Tower (port 14321) and every process it
# started (its shellpers and the Claude Code session), waiting until each has exited. Never the
# live Tower (port 4100). The trial folder /tmp/c2122-14321 is kept.
#
#   bash <worktree>/codev/experiments/2122-chat-wrapper/trial/stop-trial-tower.sh
set -euo pipefail
WORKTREE="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd -P)"
cd "$WORKTREE"
exec bash codev/experiments/2122-chat-wrapper/harness/scratch-tower.sh stop --port 14321
