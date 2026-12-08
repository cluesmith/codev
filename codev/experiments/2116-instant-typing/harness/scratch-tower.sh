#!/usr/bin/env bash
# Scratch Tower + delay proxy for Experiment 2116. Never touches the live Tower (port 4100),
# its state directory, or the real home: everything lives in one run folder, /tmp/c2116-<port>
# (short, because a shellper socket path must stay under 104 bytes).
#
#   harness/scratch-tower.sh start [--port 14310] [--delay 150]   # prints the URLs
#   harness/scratch-tower.sh delay 300                             # change the one-way delay
#   harness/scratch-tower.sh drop reset|stall 4000                 # drop the link for 4 s
#   harness/scratch-tower.sh stop [--port 14310] [--clean]         # stop it (and delete the folder)
#
# Run from the worktree root after building (pnpm --filter @cluesmith/codev build).
set -euo pipefail

cmd="${1:-}"; shift || true
PORT=14310
DELAY=0
CLEAN=0
ARGS=()
while [ $# -gt 0 ]; do
  case "$1" in
    --port) PORT="$2"; shift 2 ;;
    --delay) DELAY="$2"; shift 2 ;;
    --clean) CLEAN=1; shift ;;
    *) ARGS+=("$1"); shift ;;
  esac
done
PROXY=$((PORT + 1))
CONTROL=$((PORT + 2))
if [ "$PORT" = 4100 ] || [ "$PROXY" = 4100 ] || [ "$CONTROL" = 4100 ]; then
  echo "refusing: port 4100 is the live Tower" >&2; exit 2
fi

ROOT="$(git rev-parse --show-toplevel)"
# One run folder under /tmp: short (macOS caps a Unix socket path at 104 bytes) and neutral (its
# paths show in the terminals, and so in screenshots).
RUN="/tmp/c2116-$PORT"
SOCK="$RUN/s"

alive() { [ -f "$1" ] && kill -0 "$(cat "$1")" 2>/dev/null; }

case "$cmd" in
start)
  TOWER_JS="$ROOT/packages/codev/dist/agent-farm/servers/tower-server.js"
  [ -f "$TOWER_JS" ] || { echo "not built: run pnpm --filter @cluesmith/codev build" >&2; exit 1; }
  [ -f "$ROOT/packages/codev/dashboard-dist/index.html" ] || { echo "dashboard not built" >&2; exit 1; }
  if alive "$RUN/tower.pid"; then echo "already running: $RUN" >&2; exit 1; fi
  if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1 || lsof -nP -iTCP:"$PROXY" -sTCP:LISTEN >/dev/null 2>&1; then
    echo "port $PORT or $PROXY is in use" >&2; exit 1
  fi
  mkdir -p "$RUN"/{agent-farm,home,usage-home,bin,s}
  echo "experiment-2116 scratch tower, port $PORT, pid $$" > "$RUN/.owner"
  RUN="$(cd "$RUN" && pwd -P)"

  # Claude Code for typing tests: the scratch HOME, a FAKE key, onboarding done, folders trusted.
  # No account is used. Anything submitted there only gets an authentication error.
  FAKE_KEY="sk-ant-api03-$(printf 'x%.0s' $(seq 1 80))AAAAAAAAAAAAAAAAAAAA"
  CLAUDE_BIN="$(command -v claude || true)"
  [ -n "$CLAUDE_BIN" ] && CLAUDE_BIN="$(python3 -I -c 'import os,sys;print(os.path.realpath(sys.argv[1]))' "$CLAUDE_BIN")"
  cat > "$RUN/bin/cc" <<SH
#!/usr/bin/env bash
# Claude Code with the scratch HOME and a fake API key (no account). Typing tests only.
export ANTHROPIC_API_KEY='$FAKE_KEY'
export DISABLE_AUTOUPDATER=1 DISABLE_TELEMETRY=1 CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1
exec '${CLAUDE_BIN:-claude}' "\$@"
SH
  chmod +x "$RUN/bin/cc"

  # Two scratch workspaces, each with one terminal and no role injection:
  # ws-bash's is a plain bash, ws-claude's is Claude Code (fake key).
  make_ws() {
    local ws="$1" architect="$2"
    mkdir -p "$ws/.codev" "$ws/src"
    cat > "$ws/.codev/config.json" <<JSON
{
  "shell": {
    "architect": "$architect",
    "architectHarness": "plain",
    "shell": "bash --noprofile --norc -i"
  },
  "harness": { "plain": { "roleArgs": [], "roleScriptFragment": "" } }
}
JSON
    printf 'Scratch workspace for Experiment 2116. Nothing real here.\n' > "$ws/README.md"
    printf 'export const fixture = 1;\n' > "$ws/src/fixture.ts"
    (cd "$ws" && git init -q && git -c user.name=scratch -c user.email=scratch@example.invalid add -A \
       && git -c user.name=scratch -c user.email=scratch@example.invalid commit -qm scratch)
  }
  make_ws "$RUN/ws-bash" "bash --noprofile --norc -i"
  make_ws "$RUN/ws-claude" "$RUN/bin/cc"
  python3 -I - "$RUN/home/.claude.json" "${FAKE_KEY: -20}" "$RUN/ws-bash" "$RUN/ws-claude" <<'PY2'
import json, sys
path, tail, *wss = sys.argv[1:]
json.dump({
  "hasCompletedOnboarding": True, "theme": "dark", "lastReleaseNotesSeen": "9.9.9",
  "customApiKeyResponses": {"approved": [tail], "rejected": []},
  "projects": {ws: {"hasTrustDialogAccepted": True, "hasCompletedProjectOnboarding": True} for ws in wss},
}, open(path, "w"))
PY2
  mkdir -p "$RUN/home/.claude"

  # The Tower: a clean environment, its own directories.
  nohup env -i \
    PATH="$PATH" HOME="$RUN/home" TERM=xterm-256color LANG=en_US.UTF-8 \
    PS1='$ ' BASH_SILENCE_DEPRECATION_WARNING=1 \
    CODEV_AGENT_FARM_DIR="$RUN/agent-farm" SHELLPER_SOCKET_DIR="$SOCK" \
    CODEV_TOWER_KEY= CODEV_TOWER_SITE_MANAGER=off CODEV_TOWER_USAGE_HOME="$RUN/usage-home" \
    node "$TOWER_JS" "$PORT" > "$RUN/tower.log" 2>&1 &
  echo $! > "$RUN/tower.pid"
  for _ in $(seq 1 60); do
    curl -s -o /dev/null "http://127.0.0.1:$PORT/" && break
    sleep 0.25
  done
  KEY="$(cat "$RUN/agent-farm/local-key")"
  for ws in "$RUN/ws-bash" "$RUN/ws-claude"; do
    for _ in $(seq 1 40); do
      out="$(curl -s -X POST "http://127.0.0.1:$PORT/api/launch" -H 'content-type: application/json' \
        -H "codev-tower-key: $KEY" -d "{\"workspacePath\":\"$ws\"}")"
      case "$out" in *"still starting"*) sleep 0.25 ;; *) break ;; esac
    done
    echo "launch $ws: $out" >> "$RUN/tower.log"
  done

  nohup node "$ROOT/codev/experiments/2116-instant-typing/harness/delay-proxy.mjs" \
    --listen "$PROXY" --target "$PORT" --control "$CONTROL" --delay "$DELAY" > "$RUN/proxy.log" 2>&1 &
  echo $! > "$RUN/proxy.pid"
  sleep 0.5

  enc() { python3 -I -c 'import base64,sys;print(base64.urlsafe_b64encode(sys.argv[1].encode()).decode().rstrip("="))' "$1"; }
  ENC_BASH="$(enc "$RUN/ws-bash")"; ENC_CLAUDE="$(enc "$RUN/ws-claude")"
  printf '{"port":%s,"proxy":%s,"control":%s,"bash":"%s","claude":"%s"}\n' \
    "$PORT" "$PROXY" "$CONTROL" "$ENC_BASH" "$ENC_CLAUDE" > "$RUN/run.json"
  cat <<EOF
Scratch Tower up on port $PORT (run folder $RUN). Through the delay proxy (one-way ${DELAY} ms):
  bash:         http://localhost:$PROXY/workspace/$ENC_BASH/?typing=a
  Claude Code:  http://localhost:$PROXY/workspace/$ENC_CLAUDE/?typing=a
?typing=a is candidate A (input line), ?typing=b local echo, ?typing=a,b both; drop the
parameter for today's terminal. Port $PORT itself serves the same pages with no added delay.
Change the delay:  $0 delay 300 --port $PORT     Drop the link:  $0 drop reset 4000 --port $PORT
The Claude Code there has a fake key: typing works, anything submitted gets an auth error.
EOF
  ;;
delay)
  curl -s "http://127.0.0.1:$CONTROL/delay?ms=${ARGS[0]:-0}"; echo ;;
drop)
  curl -s "http://127.0.0.1:$CONTROL/drop?mode=${ARGS[0]:-reset}&ms=${ARGS[1]:-4000}"; echo ;;
stop)
  [ -d "$RUN" ] || { echo "no run folder at $RUN" >&2; exit 1; }
  grep -q '^experiment-2116 scratch tower' "$RUN/.owner" 2>/dev/null || { echo "not ours: $RUN" >&2; exit 1; }
  RUN="$(cd "$RUN" && pwd -P)"
  alive "$RUN/proxy.pid" && kill "$(cat "$RUN/proxy.pid")" || true
  alive "$RUN/tower.pid" && kill "$(cat "$RUN/tower.pid")" || true
  sleep 1
  # Shellpers outlive Tower by design. Kill only processes whose command line names this run
  # folder: that positively identifies them as this scratch Tower's.
  for pid in $(pgrep -f "c2116-$PORT/" || true); do
    [ "$pid" = "$$" ] && continue
    ps -o command= -p "$pid" | grep -qF "c2116-$PORT/" && kill "$pid" 2>/dev/null || true
  done
  if [ "$CLEAN" = 1 ]; then
    rm -rf "$RUN"
    echo "stopped and removed $RUN"
  else
    echo "stopped ($RUN kept)"
  fi
  ;;
*)
  sed -n '2,10p' "$0"; exit 2 ;;
esac
