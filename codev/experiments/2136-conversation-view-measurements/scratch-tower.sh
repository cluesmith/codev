#!/usr/bin/env bash
# Spec 2136, issue item 2: scratch Tower for measuring a long reply on a large model.
# Adapted from the experiment-2122 harness (scratch-tower.sh). Never touches the live Tower
# (port 4100) or ~/.agent-farm: Tower, its state, shellper sockets and HOME live in one run folder,
# /tmp/c2136-<port> (short: a shellper socket path must stay under 104 bytes).
#
#   scratch-tower.sh start [--port 14336] [--model opus]
#   scratch-tower.sh stop  [--port 14336] [--clean]
#
# Tower is the installed package's tower-server.js (the same build the live Tower runs), started in
# a clean environment with its own HOME, state directory, socket directory and port.
# Claude Code runs on the person's own HOME (its sign-in), unmodified, with the model fixed by
# --model on its command line (never /model), --setting-sources project,local (the person's user
# settings stay out), the auto-updater off. Hooks: only Tower's lifecycle reporter, injected by
# Tower with --settings from the scratch state directory. Nothing here writes, links or deletes
# anything under ~/.claude; what Claude Code writes there in normal use (the session record, the
# folder trust) is listed for the owner afterwards.
set -euo pipefail

cmd="${1:-}"; shift || true
PORT=14336
MODEL=opus
CLEAN=0
HOOK=
while [ $# -gt 0 ]; do
  case "$1" in
    --port) PORT="$2"; shift 2 ;;
    --model) MODEL="$2"; shift 2 ;;
    --clean) CLEAN=1; shift ;;
    --hold-hook) HOOK="$2"; shift 2 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done
if [ "$PORT" = 4100 ]; then echo "refusing: port 4100 is the live Tower" >&2; exit 2; fi
case "$MODEL" in ''|*[!a-z0-9.-]*) echo "refusing: --model must be a plain alias such as opus" >&2; exit 2 ;; esac

PKG=/opt/homebrew/lib/node_modules/@cluesmith/codev
RUN="/tmp/c2136-$PORT"
TAG="c2136-$PORT/"

alive() { [ -f "$1" ] && kill -0 "$(cat "$1")" 2>/dev/null; }
ours() {
  for pid in $(pgrep -f "$TAG" || true); do
    [ "$pid" = "$$" ] && continue
    ps -o command= -p "$pid" 2>/dev/null | grep -qF "$TAG" && echo "$pid"
  done
}

case "$cmd" in
start)
  TOWER_JS="$PKG/dist/agent-farm/servers/tower-server.js"
  [ -f "$TOWER_JS" ] || { echo "no installed Tower at $PKG" >&2; exit 1; }
  if alive "$RUN/tower.pid"; then echo "already running: $RUN" >&2; exit 1; fi
  if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then echo "port $PORT is in use" >&2; exit 1; fi
  mkdir -p "$RUN"/{agent-farm,home/.codev,usage-home,bin,s}
  echo "spec-2136 scratch tower, port $PORT" > "$RUN/.owner"
  RUN="$(cd "$RUN" && pwd -P)"
  printf '{\n  "siteManager": { "enabled": false },\n  "machineManager": { "enabled": false }\n}\n' > "$RUN/home/.codev/config.json"

  CLAUDE_BIN="$(python3 -I -c 'import os,sys;print(os.path.realpath(sys.argv[1]))' "$(command -v claude)")"
  REAL_HOME="$(python3 -I -c 'import pwd,os;print(pwd.getpwuid(os.getuid()).pw_dir)')"
  cat > "$RUN/bin/cc" <<SH
#!/usr/bin/env bash
# Spec 2136 measurement: the person's own claude, on their own HOME, in a scratch workspace.
export HOME='$REAL_HOME'
export USER='$(id -un)' LOGNAME='$(id -un)'
export DISABLE_AUTOUPDATER=1
exec '$CLAUDE_BIN' --model $MODEL --permission-mode default --setting-sources project,local "\$@"
SH
  chmod +x "$RUN/bin/cc"

  ws="$RUN/ws"
  mkdir -p "$ws/.codev" "$ws/src" "$ws/.claude"
  cat > "$ws/.codev/config.json" <<JSON
{
  "shell": {
    "architect": "$RUN/bin/cc",
    "architectHarness": "claude",
    "shell": "bash --noprofile --norc -i"
  }
}
JSON
  printf '# Scratch project\n\nA fixture for the Spec 2136 measurement. It holds one source file, src/fixture.ts.\nNothing here is real.\n' > "$ws/README.md"
  printf 'export const fixture = 1;\nexport function double(n: number): number {\n  return n * 2;\n}\n' > "$ws/src/fixture.ts"
  if [ -n "$HOOK" ]; then
    # A blocking hold hook on the asking events (measurement of a held ask; see hold-hook.cjs).
    mkdir -p "$ws/.claude/hooks"; cp "$HOOK" "$ws/.claude/hooks/hold-hook.cjs"
    python3 -I - "$ws/.claude/settings.json" "$ws/.claude/hooks/hold-hook.cjs" <<'PY2'
import json, sys
path, hook = sys.argv[1:]
cmd = f"node '{hook}'"
h = [{"type": "command", "command": cmd, "timeout": 600}]
json.dump({"alwaysThinkingEnabled": True, "hooks": {
  "PermissionRequest": [{"matcher": "*", "hooks": h}],
  "PreToolUse": [{"matcher": "AskUserQuestion", "hooks": h}],
}}, open(path, "w"), indent=2)
PY2
  else
    printf '{\n  "alwaysThinkingEnabled": true\n}\n' > "$ws/.claude/settings.json"
  fi
  printf '.claude/\n' > "$ws/.gitignore"
  if [ ! -d "$ws/.git" ]; then
    (cd "$ws" && git init -q && git -c user.name=scratch -c user.email=scratch@example.invalid add README.md src .codev .gitignore \
       && git -c user.name=scratch -c user.email=scratch@example.invalid commit -qm scratch)
  fi

  nohup env -i \
    PATH="$PATH" HOME="$RUN/home" TERM=xterm-256color LANG=en_US.UTF-8 \
    PS1='$ ' BASH_SILENCE_DEPRECATION_WARNING=1 \
    CODEV_AGENT_FARM_DIR="$RUN/agent-farm" SHELLPER_SOCKET_DIR="$RUN/s" \
    CODEV_TOWER_PORT="$PORT" CODEV_TOWER_KEY= CODEV_TOWER_USAGE_HOME="$RUN/usage-home" \
    node "$TOWER_JS" "$PORT" > "$RUN/tower.log" 2>&1 &
  echo $! > "$RUN/tower.pid"
  for _ in $(seq 1 80); do
    curl -s -o /dev/null "http://127.0.0.1:$PORT/" && break
    sleep 0.25
  done
  KEY="$(cat "$RUN/agent-farm/local-key")"
  for _ in $(seq 1 40); do
    out="$(curl -s -X POST "http://127.0.0.1:$PORT/api/launch" -H 'content-type: application/json' \
      -H "codev-tower-key: $KEY" -d "{\"workspacePath\":\"$ws\"}")"
    case "$out" in *"still starting"*) sleep 0.25 ;; *) break ;; esac
  done
  echo "launch: $out" >> "$RUN/tower.log"
  ENC="$(python3 -I -c 'import base64,sys;print(base64.urlsafe_b64encode(sys.argv[1].encode()).decode().rstrip("="))' "$ws")"
  printf '{"port":%s,"ws":"%s","enc":"%s"}\n' "$PORT" "$ws" "$ENC" > "$RUN/run.json"
  echo "Scratch Tower up on port $PORT (run folder $RUN). launch: $out"
  ;;
stop)
  [ -d "$RUN" ] || { echo "no run folder at $RUN" >&2; exit 1; }
  grep -q '^spec-2136 scratch tower' "$RUN/.owner" 2>/dev/null || { echo "not ours: $RUN" >&2; exit 1; }
  alive "$RUN/tower.pid" && kill "$(cat "$RUN/tower.pid")" || true
  sleep 0.5
  for pid in $(ours); do kill "$pid" 2>/dev/null || true; done
  for _ in $(seq 1 40); do [ -z "$(ours)" ] && break; sleep 0.25; done
  left="$(ours)"
  if [ -n "$left" ]; then
    for pid in $left; do kill -9 "$pid" 2>/dev/null || true; done
    for _ in $(seq 1 20); do [ -z "$(ours)" ] && break; sleep 0.25; done
  fi
  if [ -n "$(ours)" ]; then echo "processes still running: $(ours | tr '\n' ' '); folder kept" >&2; exit 1; fi
  if [ "$CLEAN" = 1 ]; then rm -rf "$RUN"; echo "stopped; every process exited; removed $RUN"; else echo "stopped; every process exited ($RUN kept)"; fi
  ;;
*) sed -n '2,8p' "$0"; exit 2 ;;
esac
