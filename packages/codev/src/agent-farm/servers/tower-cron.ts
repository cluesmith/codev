// Core cron scheduler module for afx cron (Spec 399).
//
// Loads .af-cron/*.yaml task definitions per workspace, executes due tasks
// asynchronously via child_process.exec, evaluates conditions, and delivers
// messages via the Tower send pipeline (format + write + broadcast).

import { exec } from 'node:child_process';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import * as yaml from 'js-yaml';
import { parseCronExpression, isDue } from './tower-cron-parser.js';
import { sanitizeAgentEnv, withTowerPort } from '../../lib/agent-env.js';
import type { CronSchedule } from './tower-cron-parser.js';
import { CRON_SENDER, type CronDeliveryResult } from './cron-delivery.js';
import { namesATower, localAddressOnlyMessage } from '../utils/agent-names.js';
import { formatVerdict } from '@cluesmith/codev-sdk/hold-verdict';
import { getGlobalDb } from '../db/index.js';
import { COPY_CRON_HOLD } from '@cluesmith/codev-types';

// ============================================================================
// Types
// ============================================================================

export interface CronTask {
  name: string;
  schedule: string;
  enabled: boolean;
  command: string;
  condition?: string;
  message: string;
  target: string;
  timeout: number;
  cwd?: string;
  workspacePath: string;
}

export interface CronDeps {
  log: (level: 'INFO' | 'ERROR' | 'WARN', message: string) => void;
  getKnownWorkspacePaths: () => string[];
  /**
   * Route a cron notification through the Spec 1313 mailbox + gate (Phase 6): persist
   * it with the task's supersede key, then attempt the single gated delivery shared
   * with `handleSend`. Returns the run's real outcome so the log is honest instead of
   * unconditional "delivered". Injected so the scheduler stays unit-testable without a
   * live Tower; the production implementation is `deliverCronMessage` (tower-routes).
   */
  deliver: (task: CronTask, message: string) => Promise<CronDeliveryResult>;
  /**
   * Is this workspace a copy not yet cut over (Spec 2104 C2)? Its tasks do not fire, `@startup`
   * ones included, until `afx workspace cutover`. Production reads `workspaceCopyOf`.
   */
  isCopy: (workspacePath: string) => boolean;
  /**
   * Tower's listening port, set as `CODEV_TOWER_PORT` on every task command (Spec 2041), so
   * an `afx` a task runs reaches this Tower and not the default one.
   */
  port?: number;
}

// ============================================================================
// Module state
// ============================================================================

let tickInterval: ReturnType<typeof setInterval> | null = null;
let deps: CronDeps | null = null;

const MAX_OUTPUT_BYTES = 4096;

// ============================================================================
// Public API
// ============================================================================

export function initCron(cronDeps: CronDeps): void {
  deps = cronDeps;
  deps.log('INFO', 'Cron scheduler initialized');

  // Run @startup tasks immediately
  runStartupTasks().catch(err => {
    deps?.log('ERROR', `Startup tasks failed: ${err}`);
  });

  // Start the 60-second tick interval
  tickInterval = setInterval(() => {
    tick().catch(err => {
      deps?.log('ERROR', `Cron tick failed: ${err}`);
    });
  }, 60_000);
}

export function shutdownCron(): void {
  if (tickInterval) {
    clearInterval(tickInterval);
    tickInterval = null;
  }
  deps?.log('INFO', 'Cron scheduler stopped');
  deps = null;
}

/**
 * Why a workspace's tasks are held, or null when they fire (Spec 2104 C2): the one answer the
 * scheduler and the task listings read. A workspace whose copy state cannot be read is held
 * and the reason says so: a failed read is never taken as "not a copy".
 */
export function cronHold(workspacePath: string): string | null {
  if (!deps) return null;
  try {
    return deps.isCopy(workspacePath) ? COPY_CRON_HOLD : null;
  } catch (err) {
    return `copy state could not be read (${err instanceof Error ? err.message : String(err)})`;
  }
}

/**
 * {@link cronHold} for one pass. A hold other than the copy's (a copy state that could not be
 * read) is logged each pass, so it does not silence a workspace's tasks unseen.
 */
function heldForPass(workspacePath: string, pass: string): boolean {
  const hold = cronHold(workspacePath);
  if (hold !== null && hold !== COPY_CRON_HOLD) deps?.log('WARN', `Cron ${pass}: tasks of ${workspacePath} held: ${hold}`);
  return hold !== null;
}

export function getAllTasks(): CronTask[] {
  if (!deps) return [];
  const tasks: CronTask[] = [];
  for (const wsPath of deps.getKnownWorkspacePaths()) {
    tasks.push(...loadWorkspaceTasks(wsPath));
  }
  return tasks;
}

// ============================================================================
// YAML loading
// ============================================================================

export function loadWorkspaceTasks(workspacePath: string): CronTask[] {
  const cronDir = join(workspacePath, '.af-cron');
  if (!existsSync(cronDir)) return [];

  const tasks: CronTask[] = [];
  let entries: string[];
  try {
    entries = readdirSync(cronDir);
  } catch {
    return [];
  }

  for (const file of entries) {
    if (!file.endsWith('.yaml') && !file.endsWith('.yml')) continue;

    try {
      const content = readFileSync(join(cronDir, file), 'utf-8');
      const doc = yaml.load(content) as Record<string, unknown> | null;
      if (!doc || typeof doc !== 'object') continue;

      const name = typeof doc.name === 'string' ? doc.name : '';
      const schedule = typeof doc.schedule === 'string' ? doc.schedule : '';
      const command = typeof doc.command === 'string' ? doc.command : '';
      const message = typeof doc.message === 'string' ? doc.message : '';

      if (!name || !schedule || !command || !message) {
        deps?.log('WARN', `Skipping ${file} in ${workspacePath}: missing required fields`);
        continue;
      }

      // Validate cron expression
      try {
        parseCronExpression(schedule);
      } catch (err) {
        deps?.log('WARN', `Skipping ${file} in ${workspacePath}: invalid schedule: ${err}`);
        continue;
      }

      // Spec 1940: cron runs unattended and is no agent a peer could have granted, so a
      // task aimed at another Tower is refused here, when the file is loaded, and not
      // each time it fires. A target that is not an address at all is left to fail when
      // the task fires, as an unknown one does.
      const target = typeof doc.target === 'string' ? doc.target : 'architect';
      if (namesATower(target)) {
        deps?.log('WARN', `Skipping task '${name}' (${file}) in ${workspacePath}: its target is an afx:// address. ${localAddressOnlyMessage("A cron task's target")}`);
        continue;
      }

      tasks.push({
        name,
        schedule,
        enabled: doc.enabled !== false,
        command,
        condition: typeof doc.condition === 'string' ? doc.condition : undefined,
        message,
        target,
        timeout: typeof doc.timeout === 'number' ? doc.timeout : 30,
        cwd: typeof doc.cwd === 'string' ? doc.cwd : undefined,
        workspacePath,
      });
    } catch (err) {
      deps?.log('WARN', `Failed to parse ${file} in ${workspacePath}: ${err}`);
    }
  }

  return tasks;
}

// ============================================================================
// Task ID
// ============================================================================

export function getTaskId(workspacePath: string, taskName: string): string {
  return createHash('sha256').update(`${workspacePath}:${taskName}`).digest('hex').slice(0, 16);
}

// ============================================================================
// Tick logic
// ============================================================================

export async function tick(): Promise<void> {
  if (!deps) return;

  const now = new Date();
  const workspaces = deps.getKnownWorkspacePaths();

  for (const wsPath of workspaces) {
    if (heldForPass(wsPath, 'tick')) continue;
    const tasks = loadWorkspaceTasks(wsPath);

    for (const task of tasks) {
      if (!isTaskEnabled(task)) continue;

      const schedule = parseCronExpression(task.schedule);
      if (schedule.startup) continue; // startup tasks handled separately

      const taskId = getTaskId(task.workspacePath, task.name);
      const lastRun = getLastRun(taskId);

      if (isDue(schedule, now, lastRun)) {
        // Fire-and-forget: don't block the tick loop
        executeTask(task).catch(err => {
          deps?.log('ERROR', `Task '${task.name}' failed: ${err}`);
        });
      }
    }
  }
}

async function runStartupTasks(): Promise<void> {
  if (!deps) return;

  const workspaces = deps.getKnownWorkspacePaths();
  for (const wsPath of workspaces) {
    // A copy's @startup tasks run once at its cutover instead (C6).
    if (heldForPass(wsPath, 'startup')) continue;
    await runStartupTaskList(startupTasksOf(wsPath));
  }
}

/** The workspace's enabled `@startup` tasks. */
function startupTasksOf(workspacePath: string): CronTask[] {
  return loadWorkspaceTasks(workspacePath).filter((task) => isTaskEnabled(task) && parseCronExpression(task.schedule).startup);
}

/** Run `@startup` tasks one after another, each failure logged and the next still run. */
async function runStartupTaskList(tasks: readonly CronTask[]): Promise<void> {
  for (const task of tasks) {
    deps?.log('INFO', `Running startup task: ${task.name}`);
    await executeTask(task).catch(err => {
      deps?.log('ERROR', `Startup task '${task.name}' failed: ${err}`);
    });
  }
}

/**
 * Spec 2104 C6 (architect's ruling, 2026-12-08): cutover is when a copy goes live on this Tower,
 * so each of its enabled `@startup` tasks, which the hold kept from running, runs once now, as at
 * a Tower start: once, however many Tower starts the hold skipped. Starts them in the background,
 * in order, and returns their names. Throws, starting none, when the scheduler is not running or
 * the workspace's tasks are still held.
 */
export function runStartupTasksAtCutover(workspacePath: string): string[] {
  if (!deps) throw new Error('the cron scheduler is not running');
  const hold = cronHold(workspacePath);
  if (hold !== null) throw new Error(`its cron tasks are still held: ${hold}`);
  const tasks = startupTasksOf(workspacePath);
  runStartupTaskList(tasks).catch((err) => {
    deps?.log('ERROR', `Startup tasks at the cutover of ${workspacePath} failed: ${err}`);
  });
  return tasks.map((task) => task.name);
}

// ============================================================================
// Task execution
// ============================================================================

export async function executeTask(task: CronTask): Promise<{ result: string; output: string }> {
  if (!deps) throw new Error('Cron not initialized');

  const taskId = getTaskId(task.workspacePath, task.name);
  deps.log('INFO', `Executing cron task: ${task.name}`);

  let output: string;
  let exitCode: number;
  let result: string;

  try {
    ({ output, exitCode } = await runCommand(task.command, {
      cwd: task.cwd ?? task.workspacePath,
      timeout: task.timeout * 1000,
    }));
    result = exitCode === 0 ? 'success' : 'failure';
  } catch (err: unknown) {
    // Infrastructure error: spawn failure or timeout/kill. 124 mirrors the
    // coreutils `timeout` convention; -1 means the process never ran cleanly.
    const execErr = err as { stdout?: string; stderr?: string; message?: string; killed?: boolean };
    output = execErr.stdout || execErr.stderr || execErr.message || String(err);
    exitCode = execErr.killed ? 124 : -1;
    result = 'failure';
  }

  // Truncate output for storage
  const truncatedOutput = output.slice(0, MAX_OUTPUT_BYTES);
  const nowSeconds = Math.floor(Date.now() / 1000);

  // Update SQLite state
  updateTaskState(taskId, task.workspacePath, task.name, nowSeconds, result, truncatedOutput);

  // Decide delivery. With a condition, the condition alone decides (a non-zero
  // exit is data the condition can inspect via exitCode, not noise). Without
  // one, deliver only on clean exit so flaky commands don't alert-spam.
  let shouldNotify: boolean;
  if (task.condition) {
    try {
      shouldNotify = evaluateCondition(task.condition, output.trim(), exitCode);
    } catch (err) {
      deps.log('WARN', `Condition evaluation failed for '${task.name}': ${err}`);
      shouldNotify = false;
    }
  } else {
    shouldNotify = result === 'success';
  }

  if (shouldNotify) {
    const renderedMessage = task.message.replace(/\$\{output\}/g, output.trim());
    await deliverMessage(task, renderedMessage);
  } else if (result === 'failure') {
    deps.log('WARN', `Cron command failed for '${task.name}': ${output.trim().slice(0, 200)}`);
  }

  deps.log('INFO', `Cron task '${task.name}' completed: ${result}`);
  return { result, output: truncatedOutput };
}

function runCommand(
  command: string,
  options: { cwd: string; timeout: number },
): Promise<{ output: string; exitCode: number }> {
  return new Promise((resolve, reject) => {
    exec(command, {
      cwd: options.cwd,
      timeout: options.timeout,
      maxBuffer: 1024 * 1024, // 1MB
      // Issue #1219: a cron task runs an arbitrary command, which may itself be
      // (or launch) an agent. Same rule as every other Tower-descendant spawn. Spec 2041:
      // and like them it carries this Tower's port, for any `afx` it runs.
      env: withTowerPort(sanitizeAgentEnv(process.env), deps?.port),
      // Issue #1919: Tower has no console when launched detached, so an unhidden
      // cmd.exe would open a visible window for the length of every run.
      windowsHide: true,
    }, (error, stdout, stderr) => {
      if (!error) {
        resolve({ output: stdout, exitCode: 0 });
        return;
      }
      // A numeric code with no kill signal means the process ran and exited
      // non-zero — that's data for conditions, not an infrastructure error.
      if (typeof error.code === 'number' && !error.killed && !error.signal) {
        resolve({ output: stdout || stderr, exitCode: error.code });
        return;
      }
      // Spawn failure or timeout/kill — attach stdout/stderr for the caller
      (error as unknown as Record<string, string>).stdout = stdout;
      (error as unknown as Record<string, string>).stderr = stderr;
      reject(error);
    });
  });
}

// ============================================================================
// Condition evaluation
// ============================================================================

export function evaluateCondition(condition: string, output: string, exitCode = 0): boolean {
  // eslint-disable-next-line no-new-func
  const fn = new Function('output', 'exitCode', 'return ' + condition);
  return !!fn(output, exitCode);
}

// ============================================================================
// Message delivery (shared send pipeline)
// ============================================================================

/**
 * Hand a cron notification to the mailbox + gate (Spec 1313, Phase 6) and log its real
 * outcome. The blind `writeMessageToSession` is gone: `deps.deliver` persists the
 * message with the task's supersede key and attempts the single gated delivery, so a
 * busy/menu screen holds it for the backstop rather than fusing it with a draft. The
 * delivered-message broadcast now fires inside that shared path (as `source:'mailbox'`),
 * not here — cron no longer double-broadcasts.
 */
async function deliverMessage(task: CronTask, message: string): Promise<void> {
  if (!deps) return;

  const result = await deps.deliver(task, message);

  switch (result.outcome) {
    case 'delivered':
      deps.log('INFO', `Cron message delivered: ${CRON_SENDER} → ${task.target} (task '${task.name}')`);
      break;
    case 'superseded':
      deps.log(
        'INFO',
        `Cron message held (${formatVerdict(result.reason, result.detail, 'busy')}), superseding the prior held run: ${CRON_SENDER} → ${task.target} (task '${task.name}')`,
      );
      break;
    case 'held':
      deps.log(
        'INFO',
        `Cron message held (${formatVerdict(result.reason, result.detail, 'busy')}): ${CRON_SENDER} → ${task.target} (task '${task.name}')`,
      );
      break;
    case 'unresolved':
      // deliverCronMessage already logged a WARN naming the unresolved target.
      break;
  }
}

// ============================================================================
// SQLite state management
// ============================================================================

function getLastRun(taskId: string): number | null {
  try {
    const db = getGlobalDb();
    const row = db.prepare('SELECT last_run FROM cron_tasks WHERE id = ?').get(taskId) as
      | { last_run: number | null }
      | undefined;
    return row?.last_run ?? null;
  } catch {
    return null;
  }
}

function updateTaskState(
  taskId: string,
  workspacePath: string,
  taskName: string,
  lastRun: number,
  lastResult: string,
  lastOutput: string,
): void {
  try {
    const db = getGlobalDb();
    db.prepare(`
      INSERT INTO cron_tasks (id, workspace_path, task_name, last_run, last_result, last_output, enabled)
      VALUES (?, ?, ?, ?, ?, ?, 1)
      ON CONFLICT(id) DO UPDATE SET
        last_run = excluded.last_run,
        last_result = excluded.last_result,
        last_output = excluded.last_output
    `).run(taskId, workspacePath, taskName, lastRun, lastResult, lastOutput);
  } catch (err) {
    deps?.log('ERROR', `Failed to update task state for '${taskName}': ${err}`);
  }
}

function isTaskEnabled(task: CronTask): boolean {
  // DB-level override takes precedence when a row exists
  try {
    const db = getGlobalDb();
    const taskId = getTaskId(task.workspacePath, task.name);
    const row = db.prepare('SELECT enabled FROM cron_tasks WHERE id = ?').get(taskId) as
      | { enabled: number }
      | undefined;
    if (row) return row.enabled === 1;
  } catch {
    // DB not available — fall through to YAML
  }

  // No DB row — use YAML-level enabled flag
  return task.enabled;
}
