#!/usr/bin/env bash
# Experiment 2122, the owner's trial: disconnect the TRIAL Tower (port 14321) from Codev Cloud,
# deregister it there, delete its registration file, and stop it and every process it started.
# Run it from a shell at the codev checkout:
#
#   bash .builders/experiment-2122/codev/experiments/2122-chat-wrapper/trial/disconnect-and-stop-trial-tower.sh
#
# It runs `afx tower disconnect` from this branch's build in an EMPTY environment that names only
# the trial Tower's state directory, home and port: the DELETE goes to the service URL and tower
# id in the trial's own cloud-config.json, which is then deleted, and the Tower on port 14321 is
# told to close its tunnel. Then the trial Tower is stopped. The live Tower (port 4100) and the
# live ~/.agent-farm are never named, read or written. The trial folder /tmp/c2122-14321 is kept.
set -euo pipefail

PORT=14321
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
WORKTREE="$(cd "$HERE/../../../.." && pwd -P)"
AFX="$WORKTREE/packages/codev/bin/afx.js"
REAL_HOME="$(python3 -I -c 'import pwd,os;print(pwd.getpwuid(os.getuid()).pw_dir)')"
LIVE_STATE="$REAL_HOME/.agent-farm"
fail() { echo "refusing: $*" >&2; exit 1; }

[ "$PORT" != 4100 ] || fail "port 4100 is the live Tower"
[ -d "/tmp/c2122-$PORT" ] || fail "/tmp/c2122-$PORT does not exist"
RUN="$(cd "/tmp/c2122-$PORT" && pwd -P)"
case "$(head -1 "$RUN/.owner" 2>/dev/null)" in
  "experiment-2122 scratch tower, port $PORT"*) ;;
  *) fail "$RUN is not the trial Tower's folder" ;;
esac
STATE="$RUN/agent-farm"
TRIAL_HOME="$RUN/home"
[ "$STATE" != "$LIVE_STATE" ] || fail "state directory is the live one"
[ "$(cd "$STATE" && pwd -P)" != "$(cd "$LIVE_STATE" 2>/dev/null && pwd -P || echo none)" ] || fail "state directory resolves to the live one"
case "$STATE/" in "$LIVE_STATE/"*) fail "state directory is inside the live one" ;; esac

PRELOAD=()
if [ -n "${C2122_PROOF_PRELOAD:-}" ]; then PRELOAD=(--import "$C2122_PROOF_PRELOAD"); echo "PROOF MODE: tracing preload $C2122_PROOF_PRELOAD"; fi

if [ -e "$STATE/cloud-config.json" ]; then
  TOWER_PID="$(cat "$RUN/tower.pid" 2>/dev/null || true)"
  if [ -n "$TOWER_PID" ] && kill -0 "$TOWER_PID" 2>/dev/null; then
    lsof -nP -a -p "$TOWER_PID" -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1 || fail "pid $TOWER_PID is not the process listening on port $PORT"
  fi
  echo "Disconnecting the trial Tower (registration in $STATE/cloud-config.json)"
  env -i PATH="$PATH" HOME="$TRIAL_HOME" TERM="${TERM:-xterm-256color}" LANG="${LANG:-en_US.UTF-8}" \
    ${C2122_PROOF_TRACE:+C2122_TRACE="$C2122_PROOF_TRACE"} ${C2122_PROOF_ALLOW+C2122_ALLOW="$C2122_PROOF_ALLOW"} \
    CODEV_AGENT_FARM_DIR="$STATE" CODEV_TOWER_PORT="$PORT" \
    node ${PRELOAD[@]+"${PRELOAD[@]}"} "$AFX" tower disconnect --port "$PORT"
else
  echo "Not registered (no $STATE/cloud-config.json): nothing to disconnect."
fi

echo "Stopping the trial Tower on port $PORT"
cd "$WORKTREE"
bash codev/experiments/2122-chat-wrapper/harness/scratch-tower.sh stop --port "$PORT"
