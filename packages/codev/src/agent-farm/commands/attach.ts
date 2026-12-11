/**
 * Attach command - attach to a running builder terminal
 *
 * Default mode: connect directly to the shellper's Unix socket (POSIX) or named
 * pipe (Windows) as a terminal client.
 * --browser mode: open Tower dashboard in browser.
 */

import fs from 'node:fs';
import crypto from 'node:crypto';
import type { Builder } from '../types.js';
import { logger, fatal } from '../utils/logger.js';
import { getTypeColor } from '../utils/display.js';
import { openBrowser } from '../utils/shell.js';
import { loadState } from '../state.js';
import { getConfig } from '../utils/config.js';
import { TowerClient } from '../lib/tower-client.js';
import { ShellperClient, DEFAULT_REPLAY_TIMEOUT_MS, type ShellperClientAuth } from '../../terminal/shellper-client.js';
import { isPipeEndpoint } from '../../terminal/shellper-endpoint.js';
import { isPersonInput } from '../../terminal/terminal-replies.js';
import { shellperTransport } from '../../lib/platform/shellper-transport.js';
import type { DbTerminalSession } from '../servers/tower-types.js';
import { normalizeWorkspacePath } from '../servers/tower-utils.js';
import { getGlobalDb } from '../db/index.js';
import { findBuilderById, findBuilderByIssue } from '../lib/builder-lookup.js';
import chalk from 'chalk';

export interface AttachOptions {
  project?: string;     // Builder ID / project ID
  issue?: number | string;  // Issue number or tracker key (for bugfix builders)
  browser?: boolean;    // Open in browser instead of attaching
}

/**
 * Display a list of running builders for interactive selection
 */
async function displayBuilderList(): Promise<void> {
  // Bugfix #826: loadState is workspace-scoped (for the architect read).
  // Builders are global per state.db file, so the scope here is the workspace
  // this CLI was invoked from (its workspaceRoot).
  const state = loadState(getConfig().workspaceRoot);
  const builders = state.builders;

  if (builders.length === 0) {
    logger.info('No builders running.');
    logger.blank();
    logger.info('Spawn a builder with:');
    logger.info('  afx spawn -p <project-id>');
    logger.info('  afx spawn --issue <number>');
    logger.info('  afx spawn --task "description"');
    return;
  }

  logger.header('Running Builders');
  logger.blank();

  const widths = [15, 30, 8, 10];
  logger.row(['ID', 'Name', 'Type', 'Status'], widths);
  logger.row(['──', '────', '────', '──────'], widths);

  for (const builder of builders) {
    const running = !!builder.terminalId;
    const statusText = running ? chalk.green(builder.status) : chalk.red('stopped');
    const typeColor = getTypeColor(builder.type);

    logger.row([
      builder.id,
      builder.name.substring(0, 28),
      typeColor(builder.type),
      statusText,
    ], widths);
  }

  logger.blank();
  logger.info('Attach with:');
  logger.info('  afx attach -p <id>         # terminal mode (direct)');
  logger.info('  afx attach --issue <num>   # by issue number');
  logger.info('  afx attach -p <id> --browser  # open in browser');
}


/** Where and how to attach to a builder's shellper. */
export interface ShellperAttachTarget {
  /** Socket path (POSIX) or pipe name (Windows). */
  endpoint: string;
  /** Connection credentials for a Windows shellper; null on POSIX. */
  auth: ShellperClientAuth | null;
}

/**
 * Find the shellper socket path for a builder.
 * See {@link findShellperAttachTarget}; this returns only the endpoint.
 */
export function findShellperSocket(builder: Builder): string | null {
  return findShellperAttachTarget(builder)?.endpoint ?? null;
}

/**
 * Find the shellper endpoint (and, on Windows, its credentials) for a builder.
 *
 * Discovery order:
 * 1. SQLite terminal_sessions table (workspace-scoped)
 * 2. Fallback (POSIX only): scan ~/.codev/run/shellper-*.sock. A Windows pipe
 *    cannot be used without the secret the DB row holds, so the registry is the
 *    only source there (Spec 1658).
 */
export function findShellperAttachTarget(builder: Builder): ShellperAttachTarget | null {
  // 1. Try SQLite lookup. terminal_sessions.workspace_path is the workspace
  // ROOT (set to config.workspaceRoot at spawn time), not the builder's
  // worktree path — querying by builder.worktree would never match. Without
  // this scoping, the fallback scan below could attach to the wrong builder
  // when multiple shellper sockets exist.
  try {
    const db = getGlobalDb();
    const workspacePath = normalizeWorkspacePath(getConfig().workspaceRoot);

    const session = db.prepare(`
      SELECT shellper_socket, shellper_pid, shellper_session_id, shellper_secret FROM terminal_sessions
      WHERE workspace_path = ? AND role_id = ? AND shellper_socket IS NOT NULL
      ORDER BY created_at DESC LIMIT 1
    `).get(workspacePath, builder.id) as
      | Pick<DbTerminalSession, 'shellper_socket' | 'shellper_pid' | 'shellper_session_id' | 'shellper_secret'>
      | undefined;

    if (session?.shellper_socket && isPipeEndpoint(session.shellper_socket) && !session.shellper_secret) {
      return null;
    }
    const target = attachTargetForSession(session);
    if (target) {
      return target;
    }
  } catch {
    // SQLite unavailable — fall through to scan
  }

  // 2. Fallback: scan ~/.codev/run/ for matching sockets (POSIX only: a pipe has no file).
  const scanned = shellperTransport().scanForAttachEndpoint();
  if (scanned === null) {
    return null;
  }
  return { endpoint: scanned, auth: null };
}

/** The shellper columns of a terminal-session row that say how to attach to it. */
export type AttachableSessionRow = Pick<DbTerminalSession, 'shellper_socket' | 'shellper_pid' | 'shellper_session_id' | 'shellper_secret'>;

/**
 * The attach target a terminal-session row records: its socket while the file exists (POSIX),
 * or its pipe with the credentials the row holds (Windows). Null when the row records none that
 * can be used.
 */
export function attachTargetForSession(session: AttachableSessionRow | undefined): ShellperAttachTarget | null {
  if (session?.shellper_socket && isPipeEndpoint(session.shellper_socket)) {
    // A pipe has no file to check; the connect (and its WELCOME check) is the probe.
    if (!session.shellper_secret) {
      return null;
    }
    const auth: ShellperClientAuth = { secret: session.shellper_secret };
    if (session.shellper_session_id) {
      auth.expectedSessionId = session.shellper_session_id;
    }
    if (session.shellper_pid !== null) {
      auth.expectedShellperPid = session.shellper_pid;
    }
    return { endpoint: session.shellper_socket, auth };
  }
  if (session?.shellper_socket && fs.existsSync(session.shellper_socket)) {
    return { endpoint: session.shellper_socket, auth: null };
  }
  return null;
}

const DETACH_KEY = 0x1c; // Ctrl-\

/**
 * Tower's answer to a resize: done; `direct` (why), when Tower holds no mirror of the session to
 * keep in step, so the shellper is resized directly; `refused` (why), when it might.
 */
export type TowerResizeOutcome = 'resized' | { direct: string } | { refused: string };
/** Resizes an attached session's terminal through Tower. */
export type TowerResize = (cols: number, rows: number) => Promise<TowerResizeOutcome>;
/** Tells Tower an attach run has left; rejects with why when Tower did not confirm it. */
export type TowerRelease = () => Promise<void>;

/** How often typing takes the size again at most: Tower does not see attach's keys (Spec 2202). */
export const ATTACH_TYPING_TAKE_INTERVAL_MS = 1000;
/** How long detaching waits for Tower to confirm the attach run left. */
export const ATTACH_RELEASE_WAIT_MS = 1000;

/**
 * An id for one attach run (`<pid>-<random>`), by which it holds a terminal's size at Tower
 * (Spec 2202): 1–64 of `A–Z a–z 0–9 _ -`, as Tower requires.
 */
export function attachViewerId(): string {
  return `${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
}

/**
 * Resize a terminal through Tower (Spec 2041), so Tower's screen mirror, which the render gate
 * and the Machine Manager's readiness read, follows the size (`PtySession.resize`, #1482). A resize
 * sent to the shellper alone leaves that mirror at the old size, and mail holds from the next turn.
 * Each one takes the terminal's size for this attach run, `viewer` (Spec 2202): other windows on
 * the terminal then draw at its size until the person uses one of them.
 * `unreachable` only when the connection was refused: nothing is listening, so there is no
 * mirror to go stale. Anything else Tower says, a timeout included, is a refusal.
 */
export function resizeThroughTower(client: TowerClient, terminalId: string, viewer: string): TowerResize {
  return async (cols, rows) => {
    const result = await client.request(`/api/terminals/${encodeURIComponent(terminalId)}/resize`, {
      method: 'POST',
      body: JSON.stringify({ cols, rows, viewer, kind: 'attach' }),
    });
    if (result.ok) return 'resized';
    if (result.connectionRefused) return { direct: 'Tower is not running' };
    if (result.status === 404) return { direct: 'Tower does not hold this session' };
    return { refused: result.error || `Tower answered ${result.status}` };
  };
}

/**
 * Tell Tower this attach run, `viewer`, has left (Spec 2202), so a size it holds is let go now
 * rather than when the hold lapses. Nothing listening, or Tower not knowing the terminal (it
 * ended), leaves nothing held: that is not a failure.
 */
export function releaseThroughTower(client: TowerClient, terminalId: string, viewer: string): TowerRelease {
  return async () => {
    const result = await client.request(
      `/api/terminals/${encodeURIComponent(terminalId)}/viewers/${encodeURIComponent(viewer)}`,
      { method: 'DELETE' },
      ATTACH_RELEASE_WAIT_MS,
    );
    if (result.ok || result.connectionRefused || result.status === 404) return;
    throw new Error(result.error || `Tower answered ${result.status}`);
  };
}

/** The attach client's terminal size, as kept with Tower (Spec 2041, Spec 2202). */
export interface AttachSizer {
  /** The terminal window has this size (on start and on every change): take the session's size at it. */
  resize(cols: number, rows: number): Promise<void>;
  /** The person typed: take the size again, at most once a second, through Tower only. */
  typed(cols: number, rows: number): void;
  /**
   * Detaching: after every take before it, tell Tower this run has left, waiting at most
   * {@link ATTACH_RELEASE_WAIT_MS}. Nothing is sent when no take ever reached Tower. No take is
   * sent after this.
   */
  leave(): Promise<void>;
}

export interface AttachSizerOptions {
  release?: TowerRelease;
  clock?: () => number;
}

/**
 * The attach client's resize: through Tower when the caller gives a way to, else straight to
 * the shellper. When Tower holds no mirror of the session (Tower not running, or the session
 * unknown to it) it resizes the shellper directly, and says so once; when Tower refuses, it
 * prints the error once and leaves the size as Tower has it, never resizing the shellper behind
 * Tower's back. Takes and the release run in order.
 */
export function attachResizer(
  direct: (cols: number, rows: number) => void,
  throughTower?: TowerResize,
  options: AttachSizerOptions = {},
): AttachSizer {
  const clock = options.clock ?? Date.now;
  let toldDirect = false;
  let toldRefused = false;
  let left = false;
  /** Whether Tower may hold this run as the size's holder: any take it did not answer as `direct`. */
  let reachedTower = false;
  /** Whether Tower answered the latest take as not holding the session. */
  let towerLacksSession = false;
  let lastTypedTake = Number.NEGATIVE_INFINITY;
  let queue: Promise<void> = Promise.resolve();

  /** One take through Tower; `typed` takes never resize the shellper directly. */
  const take = (cols: number, rows: number, typed: boolean): Promise<void> => {
    queue = queue.then(async () => {
      if (!throughTower) return;
      // A call that throws is a refusal too: it may have reached Tower.
      const outcome = await throughTower(cols, rows).catch((err: unknown): TowerResizeOutcome => ({ refused: err instanceof Error ? err.message : String(err) }));
      towerLacksSession = outcome !== 'resized' && 'direct' in outcome;
      if (!towerLacksSession) reachedTower = true;
      if (outcome === 'resized') return;
      if ('direct' in outcome) {
        // A typed take is at the size the window already has: nothing to resize.
        if (typed) return;
        direct(cols, rows);
        if (!toldDirect) logger.warn(`${outcome.direct}, so this terminal resized the session directly`);
        toldDirect = true;
        return;
      }
      if (!toldRefused) logger.error(`Tower refused to resize the session to ${cols}x${rows}: ${outcome.refused}; it stays at the size Tower has`);
      toldRefused = true;
    });
    return queue;
  };

  return {
    resize(cols, rows) {
      if (left) return queue;
      if (!throughTower) {
        direct(cols, rows);
        return queue;
      }
      return take(cols, rows, false);
    },
    typed(cols, rows) {
      // Without Tower, or with a Tower that does not hold the session, there is no size to take.
      if (left || !throughTower || towerLacksSession) return;
      const now = clock();
      if (now - lastTypedTake < ATTACH_TYPING_TAKE_INTERVAL_MS) return;
      lastTypedTake = now;
      void take(cols, rows, true);
    },
    async leave() {
      if (left) return;
      left = true;
      const release = options.release;
      if (!release) return;
      const released = queue.then(async () => {
        if (!reachedTower) return 'not-needed';
        await release();
        return 'released';
      }).catch((err: unknown) => (err instanceof Error ? err.message : String(err)));
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timedOut = new Promise<string>((resolve) => {
        timer = setTimeout(() => resolve(`no answer within ${ATTACH_RELEASE_WAIT_MS} ms`), ATTACH_RELEASE_WAIT_MS);
        timer.unref?.();
      });
      const outcome = await Promise.race([released, timedOut]);
      clearTimeout(timer);
      if (outcome !== 'released' && outcome !== 'not-needed') {
        logger.warn(`Tower was not told this terminal left (${outcome}); the size it held is let go within 10 minutes`);
      }
    },
  };
}

/**
 * Attach to a shellper process in terminal mode.
 *
 * Connects as a 'terminal' client, enters raw mode, pipes stdin/stdout,
 * handles SIGWINCH for resize, and detaches on Ctrl-\. Given `resize`, it resizes through Tower
 * ({@link attachResizer}), taking the terminal's size on start, on every window resize and when
 * the person types; given `release` too, it tells Tower it left before it exits (Spec 2202).
 */
export async function attachTerminal(
  socketPath: string,
  auth: ShellperClientAuth | null = null,
  options: { resize?: TowerResize; release?: TowerRelease } = {},
): Promise<void> {
  const client = new ShellperClient(socketPath, 'terminal', auth);
  const sizer = attachResizer((cols, rows) => client.resize(cols, rows), options.resize, { release: options.release });

  // Track terminal state for cleanup
  let rawModeEnabled = false;

  function restoreTerminal(): void {
    if (rawModeEnabled && process.stdin.isTTY) {
      process.stdin.setRawMode(false);
      rawModeEnabled = false;
    }
    process.stdin.pause();
  }

  function cleanup(): void {
    restoreTerminal();
    client.disconnect();
    process.stdout.write('\n');
  }

  // Ensure terminal is restored on process exit
  process.on('exit', restoreTerminal);

  try {
    const welcome = await client.connect();
    logger.info(`Attached to shellper (PID ${welcome.pid}, ${welcome.cols}x${welcome.rows})`);
    logger.info('Detach with Ctrl-\\');
    logger.blank();

    // Write replay buffer to stdout
    const replay = await client.waitForReplay(DEFAULT_REPLAY_TIMEOUT_MS);
    if (replay.length > 0) {
      process.stdout.write(replay);
    }

    // Enter raw mode
    if (process.stdin.isTTY) {
      process.stdin.setRawMode(true);
      rawModeEnabled = true;
    }
    process.stdin.resume();

    // Pipe PTY output to stdout
    client.on('data', (buf: Buffer) => {
      process.stdout.write(buf);
    });

    // Resize on terminal size change: through Tower when given a way to (attachResizer).
    const onResize = () => {
      if (process.stdout.columns && process.stdout.rows) {
        void sizer.resize(process.stdout.columns, process.stdout.rows);
      }
    };

    /**
     * Leave once, whichever way: restore the terminal, say why, tell Tower this run left (at most
     * a second, so a dead Tower cannot hold up the detach), then exit.
     */
    let leaving = false;
    const leave = async (code: number, say: () => void): Promise<void> => {
      if (leaving) return;
      leaving = true;
      process.stdout.removeListener('resize', onResize);
      cleanup();
      process.removeListener('exit', restoreTerminal);
      say();
      await sizer.leave();
      process.exit(code);
    };

    // Handle PTY exit
    client.on('exit', () => {
      void leave(0, () => logger.info('Session ended.'));
    });

    // Handle connection close
    client.on('close', () => {
      void leave(0, () => logger.info('Connection closed.'));
    });

    // Handle connection error
    client.on('error', (err: Error) => {
      void leave(1, () => logger.error(`Connection error: ${err.message}`));
    });

    // Pipe stdin to shellper as DATA frames
    process.stdin.on('data', (chunk: Buffer) => {
      if (leaving) return;
      // Check for detach key (Ctrl-\)
      if (chunk.length === 1 && chunk[0] === DETACH_KEY) {
        void leave(0, () => logger.info('Detached.'));
        return;
      }
      client.write(chunk);
      // Tower does not see these keys, so typing takes the size from here (Spec 2202); a reply
      // the terminal sent by itself, or a mouse report, is not the person typing.
      if (process.stdout.columns && process.stdout.rows && isPersonInput(chunk.toString('utf8'))) {
        sizer.typed(process.stdout.columns, process.stdout.rows);
      }
    });

    process.stdout.on('resize', onResize);

    // Send initial resize to match local terminal
    onResize();

    // Keep the process alive — stdin in raw mode keeps the event loop running
    await new Promise<void>(() => {
      // Never resolves — process exits via cleanup paths above
    });
  } catch (err) {
    cleanup();
    process.removeListener('exit', restoreTerminal);
    throw err;
  }
}

/**
 * Attach to builder terminal
 */
export async function attach(options: AttachOptions): Promise<void> {
  // If no arguments provided, show list of builders
  if (!options.project && !options.issue) {
    await displayBuilderList();
    return;
  }

  // Find the builder
  let builder: Builder | null = null;

  if (options.issue) {
    builder = findBuilderByIssue(options.issue);
    if (!builder) {
      fatal(`No builder found for issue #${options.issue}. Use 'afx status' to see running builders.`);
    }
  } else if (options.project) {
    builder = findBuilderById(options.project);
    if (!builder) {
      fatal(`Builder "${options.project}" not found. Use 'afx status' to see running builders.`);
    }
  }

  if (!builder) {
    fatal('No builder specified. Use --project (-p) or --issue (-i).');
    return; // TypeScript doesn't know fatal() never returns
  }

  // --browser: open Tower dashboard
  if (options.browser) {
    const config = getConfig();
    const towerClient = new TowerClient();
    const url = towerClient.getWorkspaceUrl(config.workspaceRoot);
    logger.info(`Opening Tower dashboard at ${url}...`);
    await openBrowser(url);
    logger.success('Opened Tower dashboard in browser');
    return;
  }

  // Default: terminal attach mode
  const target = findShellperAttachTarget(builder);
  if (!target) {
    fatal(`No shellper socket found for builder ${builder.id}. Is the builder running?`);
    return;
  }

  try {
    // Resized through Tower, so the render gate's mirror of the builder's screen follows (Spec 2041),
    // as a holder of the size Tower can name and let go of when this run leaves (Spec 2202).
    let tower: { resize: TowerResize; release: TowerRelease } | undefined;
    if (builder.terminalId) {
      const client = new TowerClient();
      const viewer = attachViewerId();
      tower = {
        resize: resizeThroughTower(client, builder.terminalId, viewer),
        release: releaseThroughTower(client, builder.terminalId, viewer),
      };
    }
    await attachTerminal(target.endpoint, target.auth, tower ?? {});
  } catch (err) {
    fatal(`Failed to attach to builder ${builder.id}: ${(err as Error).message}`);
  }
}
