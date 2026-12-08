#!/usr/bin/env bash
# Scratch Tower for Experiment 2122. Never touches the live Tower (port 4100) or its state
# directory: Tower, its state, its shellper sockets and its HOME live in one run folder,
# /tmp/c2122-<port> (short: a shellper socket path must stay under 104 bytes).
#
#   harness/scratch-tower.sh start [--port 14320] [--model haiku]   # prints the URLs
#   harness/scratch-tower.sh stop  [--port 14320] [--clean]
#
# Run from the worktree root after building (pnpm --filter @cluesmith/codev build).
#
# Sign-in (architect's ruling, 2026-12-08): Claude Code under a scratch HOME is signed out, and no
# token may be copied. So the `claude` this Tower launches runs on the person's own HOME, with
# their own unmodified binary and sign-in, in scratch workspaces under /tmp only. Nothing here
# writes, links or deletes anything under ~/.claude or ~/.claude.json; whatever Claude Code itself
# writes there in normal use (the fixture transcripts, the folder trust) stays where it lands.
# Hooks and settings for the scratch sessions live in the scratch workspaces' own .claude/
# folders and report to this Tower's port. The Site Manager is off (scratch ~/.codev/config.json)
# and remote messaging is off (a fresh state directory has it off).
set -euo pipefail

cmd="${1:-}"; shift || true
PORT=14320
MODEL=haiku
CLEAN=0
while [ $# -gt 0 ]; do
  case "$1" in
    --port) PORT="$2"; shift 2 ;;
    --model) MODEL="$2"; shift 2 ;;
    --clean) CLEAN=1; shift ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done
if [ "$PORT" = 4100 ]; then echo "refusing: port 4100 is the live Tower" >&2; exit 2; fi
# The model is fixed by flag in the architect's launch command (never by /model in a session).
case "$MODEL" in ''|*[!a-z0-9.-]*) echo "refusing: --model must be a plain model alias such as haiku or opus" >&2; exit 2 ;; esac

ROOT="$(git rev-parse --show-toplevel)"
EXP="$ROOT/codev/experiments/2122-chat-wrapper"
RUN="/tmp/c2122-$PORT"
SOCK="$RUN/s"
TAG="c2122-$PORT/"

alive() { [ -f "$1" ] && kill -0 "$(cat "$1")" 2>/dev/null; }

# Every process whose command line names this run folder: positively this scratch Tower's
# (Tower, its shellpers, the agents they host).
ours() {
  for pid in $(pgrep -f "$TAG" || true); do
    [ "$pid" = "$$" ] && continue
    ps -o command= -p "$pid" 2>/dev/null | grep -qF "$TAG" && echo "$pid"
  done
}

case "$cmd" in
start)
  TOWER_JS="$ROOT/packages/codev/dist/agent-farm/servers/tower-server.js"
  [ -f "$TOWER_JS" ] || { echo "not built: run pnpm --filter @cluesmith/codev build" >&2; exit 1; }
  [ -f "$ROOT/packages/codev/dashboard-dist/index.html" ] || { echo "dashboard not built" >&2; exit 1; }
  if alive "$RUN/tower.pid"; then echo "already running: $RUN" >&2; exit 1; fi
  if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then echo "port $PORT is in use" >&2; exit 1; fi
  mkdir -p "$RUN"/{agent-farm,home/.codev,usage-home,bin,s}
  echo "experiment-2122 scratch tower, port $PORT" > "$RUN/.owner"
  RUN="$(cd "$RUN" && pwd -P)"

  # The scratch HOME's machine config: no Site Manager (it would start an extra agent).
  printf '{\n  "siteManager": { "enabled": false }\n}\n' > "$RUN/home/.codev/config.json"

  # Claude Code on the person's own HOME and sign-in; everything else stays scratch. The model is
  # --model's (haiku for the experiment's fixture sessions, opus for the owner's trial),
  # prompts on (default permission mode), and only the workspace's own settings: the person's user
  # settings (status line, plugins, their default mode) stay out of fixture sessions.
  CLAUDE_BIN="$(command -v claude)"
  CLAUDE_BIN="$(python3 -I -c 'import os,sys;print(os.path.realpath(sys.argv[1]))' "$CLAUDE_BIN")"
  REAL_HOME="$(python3 -I -c 'import pwd,os;print(pwd.getpwuid(os.getuid()).pw_dir)')"
  cat > "$RUN/bin/cc" <<SH
#!/usr/bin/env bash
# Experiment 2122: the person's own claude, on their own HOME, in a scratch workspace.
export HOME='$REAL_HOME'
# The sign-in lives in the macOS keychain, looked up by account name: Tower's clean environment
# has no USER, and without it Claude Code reports itself signed out (measured).
export USER='$(id -un)' LOGNAME='$(id -un)'
export DISABLE_AUTOUPDATER=1
exec '$CLAUDE_BIN' --model $MODEL --permission-mode default --setting-sources project,local "\$@"
SH
  chmod +x "$RUN/bin/cc"

  # One scratch workspace whose architect is Claude Code (the claude harness, so Tower pins the
  # session id and injects its lifecycle reporter, as in production). Its .claude/ carries the
  # experiment's own hooks (the wrapper's answer channel) and turns thinking on.
  make_ws() {
    local ws="$1"
    mkdir -p "$ws/.codev" "$ws/src" "$ws/.claude/hooks"
    cat > "$ws/.codev/config.json" <<JSON
{
  "shell": {
    "architect": "$RUN/bin/cc",
    "architectHarness": "claude",
    "shell": "bash --noprofile --norc -i"
  }
}
JSON
    printf '# Scratch project\n\nA fixture for Experiment 2122. It holds one source file, src/fixture.ts.\nNothing here is real.\n' > "$ws/README.md"
    printf 'export const fixture = 1;\nexport function double(n: number): number {\n  return n * 2;\n}\n' > "$ws/src/fixture.ts"
    cp "$EXP/harness/answer-hook.cjs" "$ws/.claude/hooks/answer-hook.cjs"
    python3 -I - "$ws/.claude/settings.json" "$ws/.claude/hooks/answer-hook.cjs" <<'PY'
import json, sys
path, hook = sys.argv[1:]
cmd = f"node '{hook}'"
json.dump({
  "alwaysThinkingEnabled": True,
  "hooks": {
    "PermissionRequest": [{"matcher": "*", "hooks": [{"type": "command", "command": cmd, "timeout": 600}]}],
    "PreToolUse": [{"matcher": "AskUserQuestion", "hooks": [{"type": "command", "command": cmd, "timeout": 600}]}],
    "SessionStart": [{"hooks": [{"type": "command", "command": cmd, "async": True, "timeout": 3}]}],
    "UserPromptSubmit": [{"hooks": [{"type": "command", "command": cmd, "async": True, "timeout": 3}]}],
  },
}, open(path, "w"), indent=2)
PY
    printf '.claude/\n' > "$ws/.gitignore"
    # Idempotent: a restart on an existing run folder finds the commit already made.
    if [ ! -d "$ws/.git" ]; then
      (cd "$ws" && git init -q && git -c user.name=scratch -c user.email=scratch@example.invalid add README.md src .codev .gitignore \
         && git -c user.name=scratch -c user.email=scratch@example.invalid commit -qm scratch)
    fi
  }
  make_ws "$RUN/ws-claude"

  # The Tower: a clean environment, its own directories. CODEV_TOWER_PORT and CODEV_AGENT_FARM_DIR
  # reach every terminal it starts, so hooks report here and read this Tower's key.
  nohup env -i \
    PATH="$PATH" HOME="$RUN/home" TERM=xterm-256color LANG=en_US.UTF-8 \
    PS1='$ ' BASH_SILENCE_DEPRECATION_WARNING=1 \
    CODEV_AGENT_FARM_DIR="$RUN/agent-farm" SHELLPER_SOCKET_DIR="$SOCK" \
    CODEV_TOWER_PORT="$PORT" CODEV_TOWER_KEY= CODEV_TOWER_USAGE_HOME="$RUN/usage-home" \
    C2122_CLAUDE_HOME="$REAL_HOME" \
    node "$TOWER_JS" "$PORT" > "$RUN/tower.log" 2>&1 &
  echo $! > "$RUN/tower.pid"
  for _ in $(seq 1 80); do
    curl -s -o /dev/null "http://127.0.0.1:$PORT/" && break
    sleep 0.25
  done
  KEY="$(cat "$RUN/agent-farm/local-key")"
  ws="$RUN/ws-claude"
  for _ in $(seq 1 40); do
    out="$(curl -s -X POST "http://127.0.0.1:$PORT/api/launch" -H 'content-type: application/json' \
      -H "codev-tower-key: $KEY" -d "{\"workspacePath\":\"$ws\"}")"
    case "$out" in *"still starting"*) sleep 0.25 ;; *) break ;; esac
  done
  echo "launch $ws: $out" >> "$RUN/tower.log"

  ENC="$(python3 -I -c 'import base64,sys;print(base64.urlsafe_b64encode(sys.argv[1].encode()).decode().rstrip("="))' "$ws")"
  printf '{"port":%s,"ws":"%s","enc":"%s"}\n' "$PORT" "$ws" "$ENC" > "$RUN/run.json"
  cat <<EOF
Scratch Tower up on port $PORT (run folder $RUN).
  wrapper:   http://localhost:$PORT/workspace/$ENC/?view=chat
  terminal:  http://localhost:$PORT/workspace/$ENC/
The first start of a new run folder shows Claude Code's folder-trust screen in the terminal.
EOF
  ;;
stop)
  [ -d "$RUN" ] || { echo "no run folder at $RUN" >&2; exit 1; }
  grep -q '^experiment-2122 scratch tower' "$RUN/.owner" 2>/dev/null || { echo "not ours: $RUN" >&2; exit 1; }
  alive "$RUN/tower.pid" && kill "$(cat "$RUN/tower.pid")" || true
  sleep 0.5
  # Shellpers outlive Tower by design: stop each one named by this run folder, then wait until
  # every one has exited before anything is deleted.
  for pid in $(ours); do kill "$pid" 2>/dev/null || true; done
  for _ in $(seq 1 40); do
    [ -z "$(ours)" ] && break
    sleep 0.25
  done
  left="$(ours)"
  if [ -n "$left" ]; then
    for pid in $left; do kill -9 "$pid" 2>/dev/null || true; done
    for _ in $(seq 1 20); do [ -z "$(ours)" ] && break; sleep 0.25; done
  fi
  if [ -n "$(ours)" ]; then echo "processes still running: $(ours | tr '\n' ' '); folder kept" >&2; exit 1; fi
  if [ "$CLEAN" = 1 ]; then
    rm -rf "$RUN"
    echo "stopped; every process exited; removed $RUN"
  else
    echo "stopped; every process exited ($RUN kept)"
  fi
  ;;
*)
  sed -n '2,8p' "$0"; exit 2 ;;
esac
