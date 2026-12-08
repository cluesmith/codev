"""Capture Claude Code's raw output while typing into its input box (no Enter, ever).

Throwaway HOME, fake API key, no account. Types letters only after positively
identifying the input box, then kills the process (no exit keys).
"""
import json, os, pty, select, signal, sys, time, tempfile

CLAUDE = sys.argv[1]
OUT = sys.argv[2]
TEXT = sys.argv[3] if len(sys.argv) > 3 else "hello world"

home = os.path.realpath(tempfile.mkdtemp(prefix="cc-home-", dir=os.getcwd()))
work = os.path.realpath(tempfile.mkdtemp(prefix="cc-work-", dir=os.getcwd()))
fake_key = "sk-ant-api03-" + "x" * 80 + "AAAAAAAAAAAAAAAAAAAA"
cfg = {
    "hasCompletedOnboarding": True,
    "theme": "dark",
    "lastReleaseNotesSeen": "9.9.9",
    "customApiKeyResponses": {"approved": [fake_key[-20:]], "rejected": []},
    "projects": {work: {"hasTrustDialogAccepted": True, "hasCompletedProjectOnboarding": True}},
    "bypassPermissionsModeAccepted": False,
}
os.makedirs(os.path.join(home, ".claude"), exist_ok=True)
with open(os.path.join(home, ".claude.json"), "w") as f:
    json.dump(cfg, f)

env = {
    "PATH": "/usr/bin:/bin",
    "HOME": home,
    "TERM": "xterm-256color",
    "LANG": "en_US.UTF-8",
    "ANTHROPIC_API_KEY": fake_key,
    "DISABLE_AUTOUPDATER": "1",
    "DISABLE_TELEMETRY": "1",
    "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1",
    "COLUMNS": "100",
    "LINES": "30",
}

pid, fd = pty.fork()
if pid == 0:
    os.chdir(work)
    import fcntl, termios, struct
    os.execve(CLAUDE, [CLAUDE], env)

import fcntl, termios, struct
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 30, 100, 0, 0))

log = []  # (t, dir, bytes)
t0 = time.time()

def pump(seconds):
    end = time.time() + seconds
    buf = b""
    while time.time() < end:
        r, _, _ = select.select([fd], [], [], 0.05)
        if r:
            try:
                d = os.read(fd, 65536)
            except OSError:
                return buf
            if not d:
                return buf
            log.append((time.time() - t0, "out", d))
            buf += d
    return buf

seen = pump(8.0)
allout = b"".join(d for _, k, d in log if k == "out")
identified = b"? for shortcuts" in allout or b"for shortcuts" in allout
print("identified input box:", identified, file=sys.stderr)
if identified:
    for ch in TEXT:
        os.write(fd, ch.encode())
        log.append((time.time() - t0, "in", ch.encode()))
        pump(0.25)
    pump(1.5)
os.kill(pid, signal.SIGKILL)
os.waitpid(pid, 0)
with open(OUT, "w") as f:
    json.dump([(t, k, d.decode("utf-8", "replace")) for t, k, d in log], f)
print("home", home, "work", work, file=sys.stderr)
