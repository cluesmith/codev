#!/usr/bin/env bash
# Experiment 2122, the owner's trial: connect the TRIAL Tower (port 14321) to Codev Cloud under
# the name codev-trial, so its chat view can be opened through Codev Cloud. Run it from a shell
# at the codev checkout (any directory works; paths are found from this file's own location):
#
#   bash .builders/experiment-2122/codev/experiments/2122-chat-wrapper/trial/connect-trial-tower.sh
#
# It runs `afx tower connect --headless` from this branch's build, in an EMPTY environment that
# names only the trial Tower's state directory, home and port. Connect writes exactly two files,
# both in the trial state directory: cloud-config.json (the registration) and machine-id. It then
# signals the Tower on port 14321 to open its tunnel. The live Tower (port 4100) and the live
# ~/.agent-farm are never named, read or written.
#
# Before anything it checks that the trial Tower is the process on port 14321 and that it reads
# its state from the trial state directory, prints what it will do, and asks. Codev Cloud then
# shows a sign-in code to approve on your device.
#
# Proof mode, for the builder's loopback test only (never Codev Cloud): --service http://localhost:<port>,
# with C2122_PROOF_PRELOAD / C2122_PROOF_TRACE / C2122_PROOF_ALLOW set in the calling environment.
set -euo pipefail

PORT=14321
NAME=codev-trial
CLOUD=https://cloud.codevos.ai
SERVICE="$CLOUD"
while [ $# -gt 0 ]; do
  case "$1" in
    --service) SERVICE="$2"; shift 2 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
WORKTREE="$(cd "$HERE/../../../.." && pwd -P)"
AFX="$WORKTREE/packages/codev/bin/afx.js"
REAL_HOME="$(python3 -I -c 'import pwd,os;print(pwd.getpwuid(os.getuid()).pw_dir)')"
LIVE_STATE="$REAL_HOME/.agent-farm"
fail() { echo "refusing: $*" >&2; exit 1; }

[ "$PORT" != 4100 ] || fail "port 4100 is the live Tower"
[ -d "/tmp/c2122-$PORT" ] || fail "/tmp/c2122-$PORT does not exist: the trial Tower is not set up"
RUN="$(cd "/tmp/c2122-$PORT" && pwd -P)"
case "$(head -1 "$RUN/.owner" 2>/dev/null)" in
  "experiment-2122 scratch tower, port $PORT"*) ;;
  *) fail "$RUN is not the trial Tower's folder" ;;
esac
STATE="$RUN/agent-farm"
TRIAL_HOME="$RUN/home"
[ -d "$STATE" ] || fail "$STATE does not exist"
[ "$STATE" != "$LIVE_STATE" ] || fail "state directory is the live one"
[ "$(cd "$STATE" && pwd -P)" != "$(cd "$LIVE_STATE" 2>/dev/null && pwd -P || echo none)" ] || fail "state directory resolves to the live one"
case "$STATE/" in "$LIVE_STATE/"*) fail "state directory is inside the live one" ;; esac

TOWER_PID="$(cat "$RUN/tower.pid" 2>/dev/null || true)"
[ -n "$TOWER_PID" ] && kill -0 "$TOWER_PID" 2>/dev/null || fail "the trial Tower is not running (no live pid in $RUN/tower.pid)"
lsof -nP -a -p "$TOWER_PID" -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1 || fail "pid $TOWER_PID is not the process listening on port $PORT"
TOWER_STATE="$(ps -wwE -p "$TOWER_PID" -o command= | tr ' ' '\n' | sed -n 's/^CODEV_AGENT_FARM_DIR=//p' | head -1)"
[ "$TOWER_STATE" = "$STATE" ] || fail "the Tower on port $PORT does not read its state from $STATE"
[ -f "$AFX" ] && [ -f "$WORKTREE/packages/codev/dist/agent-farm/cli.js" ] || fail "this branch's afx is not built ($AFX)"
# An existing registration would be offered for re-registration and its service URL reused: refuse.
[ ! -e "$STATE/cloud-config.json" ] || fail "$STATE/cloud-config.json exists: the trial Tower is already registered (run disconnect-and-stop-trial-tower.sh first)"

PRELOAD=()
if [ "$SERVICE" != "$CLOUD" ]; then
  case "$SERVICE" in http://localhost:[0-9]*) ;; *) fail "--service is for the loopback proof only (http://localhost:<port>)" ;; esac
  [ -n "${C2122_PROOF_PRELOAD:-}" ] || fail "--service needs the proof preload"
fi
if [ -n "${C2122_PROOF_PRELOAD:-}" ]; then PRELOAD=(--import "$C2122_PROOF_PRELOAD"); fi

cat <<EOF
Connect the Experiment 2122 TRIAL Tower to Codev Cloud

  Tower name it will register under:  $NAME
                                       (if it is taken, Codev Cloud gives codev-trial-2; the
                                       name it gives and the address are printed at the end)
  State directory it writes to:        $STATE
                                       (cloud-config.json and machine-id; nothing else)
  Tower it signals afterwards:         port $PORT, the trial Tower (pid $TOWER_PID)
  Service:                             $SERVICE
EOF
[ ${#PRELOAD[@]} -eq 0 ] || echo "  PROOF MODE: tracing preload $C2122_PROOF_PRELOAD"
cat <<EOF
  Not touched:                         the live Tower (port 4100) and $LIVE_STATE

Next it shows a sign-in code to approve on your device.
EOF
read -r -p "Continue? [y/N] " ok
case "$ok" in y|Y|yes) ;; *) echo "Nothing done."; exit 0 ;; esac

exec env -i PATH="$PATH" HOME="$TRIAL_HOME" TERM="${TERM:-xterm-256color}" LANG="${LANG:-en_US.UTF-8}" \
  ${C2122_PROOF_TRACE:+C2122_TRACE="$C2122_PROOF_TRACE"} ${C2122_PROOF_ALLOW+C2122_ALLOW="$C2122_PROOF_ALLOW"} \
  CODEV_AGENT_FARM_DIR="$STATE" CODEV_TOWER_PORT="$PORT" \
  node ${PRELOAD[@]+"${PRELOAD[@]}"} "$AFX" tower connect --headless --name "$NAME" --port "$PORT" --service "$SERVICE"
