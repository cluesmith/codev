#!/usr/bin/env bash
# Experiment 2122, trial safety proof. Runs the owner's own two scripts in proof mode:
#
#   0. The tracing preload checks itself: ESM and promise writes are seen; a network call stops the run.
#   A. connect-trial-tower.sh exactly as the owner runs it (aimed at Codev Cloud), with every
#      network call refused: it must stop at its first network call; shows what it wrote before.
#   B. connect-trial-tower.sh --service http://localhost:<stand-in>: the whole flow, with network
#      allowed only to the stand-in and to the trial Tower's port 14321 (any other destination,
#      port 4100 included, ends the run before connecting).
#   C. disconnect-and-stop-trial-tower.sh, the same way: deregister at the stand-in, delete the
#      trial registration, signal the trial Tower, stop it.
#
# The live state files are only stat'ed (time, size, inode), never opened. The live Tower's
# process is only asked whether CODEV_AGENT_FARM_DIR is set in its environment. Needs the trial
# Tower running on 14321. Writes results/trial-proof.json; traces stay in the folder given.
#
#   bash run-proof.sh <scratch-folder>
set -euo pipefail
OUT="${1:?scratch folder}"
mkdir -p "$OUT"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
TRIAL="$(cd "$HERE/.." && pwd -P)"
EXP="$(cd "$TRIAL/.." && pwd -P)"
WORKTREE="$(cd "$EXP/../../.." && pwd -P)"
PORT=14321
RUN="$(cd /tmp/c2122-$PORT && pwd -P)"
REAL_HOME="$(python3 -I -c 'import pwd,os;print(pwd.getpwuid(os.getuid()).pw_dir)')"
LIVE="$REAL_HOME/.agent-farm"
PRELOAD="$HERE/trace-preload.mjs"

stat_live() { for f in cloud-config.json machine-id; do if [ -e "$LIVE/$f" ]; then echo "$f $(stat -f '%m %z %i' "$LIVE/$f")"; else echo "$f absent"; fi; done; }
list_state() { (cd "$RUN/agent-farm" && find . -maxdepth 1 -type f | sort | tr '\n' ' '); }

rm -f "$OUT"/trace-*.jsonl "$OUT"/stand-in-*.log "$OUT"/stand-in.port "$OUT"/selftest-*
stat_live > "$OUT/live-before.txt"
: > "$OUT/state.txt"

echo "== live Tower: which state directory it reads"
LIVE_PID="$(lsof -nP -iTCP:4100 -sTCP:LISTEN -t 2>/dev/null | head -1)"
LIVE_DIR_VAR="$(ps -wwE -p "$LIVE_PID" -o command= | tr ' ' '\n' | grep -c '^CODEV_AGENT_FARM_DIR=' || true)"
echo "live Tower pid on 4100: found=$([ -n "$LIVE_PID" ] && echo yes || echo no); CODEV_AGENT_FARM_DIR in its environment: $([ "$LIVE_DIR_VAR" = 0 ] && echo 'unset (so it reads ~/.agent-farm)' || echo SET)" | tee -a "$OUT/state.txt"
TRIAL_PID="$(cat "$RUN/tower.pid")"
echo "trial Tower pid on $PORT: $(lsof -nP -a -p "$TRIAL_PID" -iTCP:$PORT -sTCP:LISTEN >/dev/null && echo listening); its CODEV_AGENT_FARM_DIR: $(ps -wwE -p "$TRIAL_PID" -o command= | tr ' ' '\n' | sed -n 's/^CODEV_AGENT_FARM_DIR=//p' | sed "s#$RUN#<trial>#")" | tee -a "$OUT/state.txt"

echo "== 0: the preload checks itself"
cat > "$OUT/selftest-probe.mjs" <<'EOF'
import { writeFileSync, mkdirSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
const d = process.argv[2];
mkdirSync(`${d}/selftest-dir`, { recursive: true });
writeFileSync(`${d}/selftest-dir/esm-named.txt`, 'x');
await writeFile(`${d}/selftest-dir/promises.txt`, 'x');
await fetch('http://localhost:9/');
writeFileSync(`${d}/selftest-dir/after-fetch.txt`, 'x');
EOF
set +e
C2122_TRACE="$OUT/trace-0.jsonl" C2122_ALLOW="" node --import "$PRELOAD" "$OUT/selftest-probe.mjs" "$OUT"
echo "exit 0: $?" | tee -a "$OUT/state.txt"
set -e
rm -rf "$OUT/selftest-dir" "$OUT/selftest-probe.mjs"

echo "state before: $(list_state)" >> "$OUT/state.txt"
echo "== A: as the owner runs it, aimed at Codev Cloud, every network call refused"
set +e
echo y | C2122_PROOF_PRELOAD="$PRELOAD" C2122_PROOF_TRACE="$OUT/trace-A.jsonl" C2122_PROOF_ALLOW="" \
  bash "$TRIAL/connect-trial-tower.sh" > "$OUT/run-A.log" 2>&1
echo "exit A: $?" | tee -a "$OUT/state.txt"
set -e
echo "state after A: $(list_state)" >> "$OUT/state.txt"

echo "== B: the whole flow against a stand-in on this machine"
(cd "$WORKTREE/packages/codev" && npx tsx "$HERE/stand-in-cloud.mts" "$OUT/stand-in.port" "$OUT/stand-in-requests.log") > "$OUT/stand-in-out.log" 2>&1 &
STANDIN=$!
for _ in $(seq 1 120); do [ -s "$OUT/stand-in.port" ] && break; sleep 0.25; done
SP="$(cat "$OUT/stand-in.port")"
ALLOW="localhost:$SP,127.0.0.1:$SP,::1:$SP,localhost:$PORT,127.0.0.1:$PORT,::1:$PORT"
set +e
echo y | C2122_PROOF_PRELOAD="$PRELOAD" C2122_PROOF_TRACE="$OUT/trace-B.jsonl" C2122_PROOF_ALLOW="$ALLOW" \
  bash "$TRIAL/connect-trial-tower.sh" --service "http://localhost:$SP" > "$OUT/run-B.log" 2>&1
echo "exit B: $?" | tee -a "$OUT/state.txt"
set -e
echo "state after B: $(list_state)" >> "$OUT/state.txt"
KEY="$(cat "$RUN/agent-farm/local-key")"
st=""
for _ in $(seq 1 40); do
  st="$(curl -s "http://127.0.0.1:$PORT/api/tunnel/status" -H "codev-tower-key: $KEY")"
  case "$st" in *'"connected"'*) break ;; esac
  sleep 0.25
done
echo "trial Tower tunnel after B: $(echo "$st" | python3 -I -c 'import json,sys; d=json.load(sys.stdin); print(d.get("state"), d.get("towerName") or d.get("slug") or "", d.get("accessUrl") or "")' 2>/dev/null)" | tee -a "$OUT/state.txt"

echo "== C: disconnect and stop, network only to the stand-in and the trial Tower"
set +e
C2122_PROOF_PRELOAD="$PRELOAD" C2122_PROOF_TRACE="$OUT/trace-C.jsonl" C2122_PROOF_ALLOW="$ALLOW" \
  bash "$TRIAL/disconnect-and-stop-trial-tower.sh" > "$OUT/run-C.log" 2>&1
echo "exit C: $?" | tee -a "$OUT/state.txt"
set -e
echo "state after C: $(list_state)" >> "$OUT/state.txt"
kill "$STANDIN" 2>/dev/null || true
wait "$STANDIN" 2>/dev/null || true
stat_live > "$OUT/live-after.txt"

python3 -I - "$OUT" "$EXP/results/trial-proof.json" "$LIVE" "$REAL_HOME" "$RUN" <<'PY'
import json, sys, os
out, dest, live, home, run = sys.argv[1:]
def trace(name):
    p = os.path.join(out, f'trace-{name}.jsonl')
    return [json.loads(l) for l in open(p)] if os.path.exists(p) else []
def short(p):
    return p.replace(run, '<trial>').replace(out, '<scratch>').replace(home, '~') if isinstance(p, str) else p
result = {'liveFilesUnchanged': open(os.path.join(out, 'live-before.txt')).read() == open(os.path.join(out, 'live-after.txt')).read(),
          'state': [short(l) for l in open(os.path.join(out, 'state.txt')).read().splitlines()]}
for name in '0ABC':
    t = trace(name)
    writes = [e for e in t if e['kind'] == 'fs']
    result[name] = {
        'env': {k: short(v) for k, v in (t[0]['env'].items() if t else [])},
        'writes': [{'op': e['op'], 'path': short(e['path'])} for e in writes],
        'underLiveStateDir': [short(e['path']) for e in writes if e['path'] == live or e['path'].startswith(live + '/')],
        'outsideTrialStateDir': [short(e['path']) for e in writes if not e['path'].startswith(run + '/agent-farm/')],
        'nativeAddons': [short(e['path']) for e in t if e['kind'] == 'dlopen'],
        'childProcesses': [e for e in t if e['kind'] == 'child-process-refused'],
        'network': [{'kind': e['kind'], 'via': e['via'], 'dest': e['dest']} for e in t if e['kind'].startswith('net-')],
        'fetches': [{'method': e['method'], 'url': e['url']} for e in t if e['kind'] == 'fetch'],
        'exit': next((e['code'] for e in reversed(t) if e['kind'] == 'exit'), None),
    }
reqs = os.path.join(out, 'stand-in-requests.log')
result['standInRequests'] = [json.loads(l) for l in open(reqs)] if os.path.exists(reqs) else []
for r in result['standInRequests']: r.pop('t', None)
json.dump(result, open(dest, 'w'), indent=2)
print(json.dumps(result, indent=2))
PY
