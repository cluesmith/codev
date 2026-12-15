#!/usr/bin/env node

/**
 * Shellper main: standalone entry point spawned by Tower as a detached process.
 *
 * Usage:
 *   node shellper-main.js <json-identity>   (its launch document on standard input)
 *
 * What it acts on, { command, args, cwd, env, cols, rows }, it reads from
 * standard input alone: one JSON document, read to the end before anything else
 * (#1697, `shellper-launch.ts`). The command-line argument identifies the process
 * to readers of the process table: { socketPath } plus, on Windows only,
 * { socketDir, sessionId, deferPty } (Spec 1658), and copies of the launch's cwd,
 * identity variables and session flag. Those copies are for readers only: it
 * never takes command, args or env from its command line.
 *
 * On startup:
 * 1. Reads its launch from standard input, and refuses to start without a valid
 *    one (none, malformed, or none within SHELLPER_LAUNCH_DEADLINE_MS)
 * 2. Creates socket directory with 0700 permissions (POSIX)
 * 3. Spawns PTY with requested command (on Windows with `deferPty`, on
 *    Tower's first HELLO instead, once Tower has assigned the session job)
 * 4. Writes { pid, startTime } to stdout as JSON, then closes stdout
 * 5. Listens on the Unix socket or named pipe at socketPath
 * 6. Handles SIGTERM gracefully
 *
 * A named-pipe shellper requires the per-session secret in its environment
 * (SHELLPER_SECRET_ENV) and refuses to start without it. The secret is removed
 * from this process's environment before anything else runs.
 */

// First: per-process setup that must run before anything else (#1911).
import '../lib/process-bootstrap.js';
import fs from 'node:fs';
import path from 'node:path';
import { DEFER_PTY_DEADLINE_MS, ShellperProcess, type IShellperPty, type PtyOptions, type ShellperAuth } from './shellper-process.js';
import { SHELLPER_SECRET_ENV, isPipeEndpoint, removeStaleEndpoint } from './shellper-endpoint.js';
import { REPLAY_BUFFER_MAX_BYTES } from './shellper-replay-buffer.js';
import { readShellperLaunch, type ShellperIdentity, type ShellperLaunch } from './shellper-launch.js';
import { isWindows } from '../lib/platform.js';
import { ptyCommand } from '../lib/pty-command.js';
import { withNativeLoadExplanation } from '../lib/native-deps.js';
import { killSessionTree } from '../lib/process-tree.js';
import { loadNodePty } from './node-pty-loader.js';

/** EPIPE-safe stderr logger with ISO timestamp. Silently ignores broken pipe errors. */
function logStderr(message: string): void {
  try {
    process.stderr.write(`[${new Date().toISOString()}] ${message}\n`);
  } catch (err: unknown) {
    // EPIPE: Tower closed the read end of the pipe (e.g., after restart).
    // Node.js ignores SIGPIPE via libuv, so we just get an error on write.
    // Re-throw non-EPIPE errors so they aren't silently swallowed.
    if (err instanceof Error && (err as NodeJS.ErrnoException).code !== 'EPIPE') {
      throw err;
    }
  }
}

function createRealPty(): IShellperPty {
  let ptyModule: typeof import('node-pty') | null = null;
  let ptyInstance: import('node-pty').IPty | null = null;
  let dataCallback: ((data: string) => void) | null = null;
  let exitCallback: ((info: { exitCode: number; signal?: number }) => void) | null = null;
  // Issue #1482: a resize that arrives while there is no PTY instance used to vanish
  // (`ptyInstance?.resize(...)`). Hold it and apply it at spawn instead, so the process starts
  // at the geometry that was last asked for rather than at a stale one. Narrow by design — the
  // window is small (ShellperProcess creates this adapter and spawns into it back-to-back, and
  // caches dims across a relaunch itself) — but a silently dropped resize is exactly the class
  // of bug this issue is about, and a dropped one here would put the kernel winsize out of step
  // with every layer above it.
  let pendingResize: { cols: number; rows: number } | null = null;

  return {
    spawn(command: string, args: string[], options: PtyOptions): void {
      // Load node-pty at spawn time through the one node-pty loader (see node-pty-loader.ts).
      const nodePty = loadNodePty();
      ptyModule = nodePty;
      // A resize that landed before this spawn wins over the spawn options — it is the more
      // recent statement of the caller's intent (Issue #1482).
      const cols = pendingResize?.cols ?? options.cols;
      const rows = pendingResize?.rows ?? options.rows;
      pendingResize = null;
      // Spec 1658: on Windows a bare or `.cmd` command becomes one ConPTY can start.
      const launch = ptyCommand(command, args, options.env);
      ptyInstance = withNativeLoadExplanation(() => nodePty.spawn(launch.file, launch.args, {
        name: options.name ?? 'xterm-256color',
        cols,
        rows,
        cwd: options.cwd,
        env: options.env,
      }));

      if (dataCallback) {
        ptyInstance.onData(dataCallback);
      }
      if (exitCallback) {
        ptyInstance.onExit(exitCallback);
      }
    },

    write(data: string): void {
      ptyInstance?.write(data);
    },

    resize(cols: number, rows: number): void {
      if (!ptyInstance) {
        pendingResize = { cols, rows };
        return;
      }
      ptyInstance.resize(cols, rows);
    },

    kill(signal?: number): void {
      if (!ptyInstance) return;
      // Windows has no signals to forward: every kill is a hard kill, and
      // killing the PTY's root alone would leave its descendants running, so
      // the whole tree goes (Spec 1658).
      if (isWindows()) {
        killSessionTree(ptyInstance.pid).catch((err: Error) => {
          logStderr(`PTY tree teardown incomplete: ${err.message}`);
        });
        return;
      }
      try {
        process.kill(ptyInstance.pid, signal ?? 15);
      } catch {
        // Process already dead
      }
    },

    onData(callback: (data: string) => void): void {
      dataCallback = callback;
      if (ptyInstance) {
        ptyInstance.onData(callback);
      }
    },

    onExit(callback: (exitInfo: { exitCode: number; signal?: number }) => void): void {
      exitCallback = callback;
      if (ptyInstance) {
        ptyInstance.onExit(callback);
      }
    },

    get pid(): number {
      return ptyInstance?.pid ?? -1;
    },
  };
}

async function main(): Promise<void> {
  // Bugfix #324: Prevent crashes from broken/closed stdio FDs.
  // When Tower exits, any pipe-based stdio FDs break. Async EPIPE errors
  // surface as unhandled 'error' events on the stream, crashing the process.
  // Even though stderr is now redirected to a file (not a pipe), add handlers
  // as a defensive measure against future regressions.
  for (const stream of [process.stdout, process.stderr]) {
    if (stream && typeof stream.on === 'function') {
      stream.on('error', () => { /* swallow EPIPE/EBADF — stdio is non-essential */ });
    }
  }

  const configJson = process.argv[2];
  if (!configJson) {
    process.stderr.write('Usage: shellper-main.js <json-identity> (launch document on standard input)\n');
    process.exit(1);
  }

  let config: ShellperIdentity;
  try {
    config = JSON.parse(configJson) as ShellperIdentity;
  } catch {
    process.stderr.write('Invalid JSON config\n');
    process.exit(1);
  }

  // #1697: what this shellper acts on comes from standard input alone. The
  // command line's copies of the launch are for readers of the process table.
  let launch: ShellperLaunch;
  try {
    launch = await readShellperLaunch(process.stdin);
  } catch (err) {
    logStderr(`Shellper refusing to start: ${(err as Error).message}`);
    process.exit(1);
  }
  process.stdin.destroy();

  // Spec 1658: take the secret out of the environment before anything can
  // inherit it. A pipe shellper without one would be open to every local user.
  const secret = process.env[SHELLPER_SECRET_ENV];
  delete process.env[SHELLPER_SECRET_ENV];
  let auth: ShellperAuth | null = null;
  if (isPipeEndpoint(config.socketPath)) {
    if (!secret) {
      logStderr(`Shellper refusing to start: named pipe endpoint without ${SHELLPER_SECRET_ENV}`);
      process.exit(1);
    }
    auth = { secret, sessionId: config.sessionId ?? '', shellperPid: process.pid };
  } else {
    // Ensure socket directory exists with 0700 permissions
    const socketDir = path.dirname(config.socketPath);
    fs.mkdirSync(socketDir, { recursive: true, mode: 0o700 });

    // Remove stale socket file if it exists
    removeStaleEndpoint(config.socketPath);
  }

  const shellper = new ShellperProcess(
    createRealPty,
    config.socketPath,
    launch.replayBufferLines ?? 10_000,
    logStderr,
    launch.replayBufferBytes ?? REPLAY_BUFFER_MAX_BYTES,
    auth,
  );

  logStderr(`Shellper started: pid=${process.pid}, command=${launch.command}, socket=${config.socketPath}`);

  // A deferred spawn needs the secret gate: only an authenticated Tower may start the PTY.
  let deferSpawnMs: number | undefined;
  if (config.deferPty === true && auth) {
    deferSpawnMs = DEFER_PTY_DEADLINE_MS;
    shellper.on('spawn-deadline', () => {
      logStderr('Shellper exiting: Tower never connected to start the PTY');
      shellper.shutdown();
      process.exit(1);
    });
  }

  // Start the shellper (spawns PTY, unless deferred, and listens on socket)
  await shellper.start(
    launch.command,
    launch.args,
    launch.cwd,
    launch.env,
    launch.cols,
    launch.rows,
    deferSpawnMs,
  );

  if (shellper.spawnDeferred) {
    logStderr(`PTY spawn deferred until Tower connects, cols=${launch.cols}, rows=${launch.rows}`);
  } else {
    logStderr(`PTY spawned: pid=${shellper.getPid()}, cols=${launch.cols}, rows=${launch.rows}`);
  }
  logStderr(`Socket listening: ${config.socketPath}`);

  // Write PID and start time to stdout, then close stdout
  const info = JSON.stringify({
    pid: process.pid,
    startTime: shellper.getStartTime(),
  });
  process.stdout.write(info, () => {
    // Close stdout after write completes (Tower reads this, then we detach)
    try {
      fs.closeSync(1);
    } catch {
      // Already closed or not available
    }
  });

  // Handle SIGTERM: graceful shutdown
  process.on('SIGTERM', () => {
    logStderr('Shellper received SIGTERM, shutting down');
    shellper.shutdown();
    // Clean up socket file (a pipe vanishes with its server)
    removeStaleEndpoint(config.socketPath);
    process.exit(0);
  });

  // When the child process exits and no connection is active, exit the shellper
  shellper.on('exit', (exitInfo: { exitCode: number; signal?: number }) => {
    logStderr(`PTY exited: code=${exitInfo.exitCode}, signal=${exitInfo.signal ?? null}`);
    // Don't exit immediately — Tower might send a SPAWN frame to restart.
    // The shellper stays alive as long as the socket server is running.
    // If Tower never reconnects, the shellper will be cleaned up by stale
    // socket cleanup on next Tower startup.
  });

  shellper.on('error', (err) => {
    logStderr(`Shellper error: ${err.message}`);
  });
}

main().catch((err) => {
  logStderr(`Shellper fatal: ${err.message}`);
  process.exit(1);
});
