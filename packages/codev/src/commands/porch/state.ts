/**
 * Porch State Management
 *
 * Handles project state persistence with atomic writes.
 * Fails loudly on any error - no guessing.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as yaml from 'js-yaml';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { ProjectState, Protocol, PlanPhase } from './types.js';
import type { ArtifactResolver } from './artifacts.js';
import { CANONICAL_KEY_SOURCE } from '../../lib/issue-id.js';
import { detectProjectIdFromCwd } from '../../lib/worktree-project-id.js';
import { resolveWriteTarget, StateWriteRefusedError } from './git-target.js';
import { porchRealIoEnabled } from '../../lib/real-io.js';
import { noticeIfMerged } from './post-merge-notice.js';

export { detectProjectIdFromCwd };

const execFileAsync = promisify(execFile);

/** Directory for project state (relative to project root) */
export const PROJECTS_DIR = 'codev/projects';

// ============================================================================
// ID / Name Utilities
// ============================================================================

/**
 * Strip the project ID prefix from a title string.
 * Handles zero-padded IDs: stripIdPrefix('0364-terminal-refresh', '364') → 'terminal-refresh'
 */
export function stripIdPrefix(title: string, projectId: string): string {
  const normalizedId = projectId.replace(/^0+/, '') || '0';
  return title.replace(new RegExp(`^0*${normalizedId}-`), '');
}

/**
 * Resolve the canonical artifact base name (e.g. "0364-terminal-refresh-button")
 * by looking up the actual spec file on disk. Falls back to `${projectId}-${cleanTitle}`.
 *
 * This prevents doubled IDs like "364-0364-name" when state.id is unpadded
 * but spec files use zero-padded IDs.
 */
export function resolveArtifactBaseName(
  workspaceRoot: string, projectId: string, title: string,
  resolver?: ArtifactResolver
): string {
  // When a resolver is provided, delegate to it first
  if (resolver) {
    const resolved = resolver.findSpecBaseName(projectId, title);
    if (resolved) return resolved;
    // Fall through to ID-based fallback
    const cleanTitle = stripIdPrefix(title, projectId);
    return `${projectId}-${cleanTitle}`;
  }

  // Legacy: scan codev/specs/ directory directly
  const isNumericId = /^\d+$/.test(projectId);
  if (isNumericId) {
    const specsDir = path.join(workspaceRoot, 'codev', 'specs');
    if (fs.existsSync(specsDir)) {
      const normalizedId = projectId.replace(/^0+/, '') || '0';
      try {
        const files = fs.readdirSync(specsDir);
        const specFile = files.find(f => {
          if (!f.endsWith('.md')) return false;
          const numMatch = f.match(/^(\d+)/);
          if (!numMatch) return false;
          return (numMatch[1].replace(/^0+/, '') || '0') === normalizedId;
        });
        if (specFile) {
          return specFile.replace(/\.md$/, '');
        }
      } catch { /* ignore */ }
    }
  }
  // Fallback: strip any existing ID prefix from title, then prepend projectId
  const cleanTitle = stripIdPrefix(title, projectId);
  return `${projectId}-${cleanTitle}`;
}

// ============================================================================
// Path Utilities
// ============================================================================

/**
 * Get the project directory path
 */
export function getProjectDir(workspaceRoot: string, projectId: string, name: string): string {
  return path.join(workspaceRoot, PROJECTS_DIR, `${projectId}-${stripIdPrefix(name, projectId)}`);
}

/**
 * Get the status.yaml path for a project
 */
export function getStatusPath(workspaceRoot: string, projectId: string, name: string): string {
  return path.join(getProjectDir(workspaceRoot, projectId, name), 'status.yaml');
}

/**
 * Derive the artifact root (worktree root) from a status.yaml path.
 * Status paths are always <artifactRoot>/codev/projects/<id>-<name>/status.yaml,
 * so the artifact root is three levels up from the containing directory.
 *
 * Used by commands that must resolve specs/plans/reviews relative to the
 * worktree that owns the status file (bugfix #676). `findStatusPath` already
 * searches `.builders/*` first, so this matches its resolution.
 */
export function getArtifactRoot(statusPath: string): string {
  return path.resolve(path.dirname(statusPath), '..', '..', '..');
}

// ============================================================================
// State Operations
// ============================================================================

/**
 * Read project state from status.yaml
 * Fails loudly if file is missing or corrupted.
 */
export function readState(statusPath: string): ProjectState {
  if (!fs.existsSync(statusPath)) {
    throw new Error(`Project not found: ${statusPath}\nRun 'porch init' to create a new project.`);
  }

  try {
    const content = fs.readFileSync(statusPath, 'utf-8');
    const state = yaml.load(content) as ProjectState;

    // Basic validation
    if (!state || typeof state !== 'object') {
      throw new Error('Invalid state file: not an object');
    }
    if (!state.id || !state.protocol || !state.phase) {
      throw new Error('Invalid state file: missing required fields (id, protocol, phase)');
    }

    // Spec 653: backward compat migration — rename 'complete' → 'verified'
    // Universal: applies to ALL protocols, not just those with a verify phase.
    // readState is pure — it migrates in-memory but does NOT write to disk.
    // Callers that mutate state will commit the migrated value via writeStateAndCommit.
    if (state.phase === 'complete') {
      state.phase = 'verified';
    }

    return state;
  } catch (err) {
    if (err instanceof yaml.YAMLException) {
      throw new Error(`Invalid state file: YAML parse error\n${err.message}`);
    }
    throw err;
  }
}

/** How porch dumps status.yaml; `porch repair` dumps a synthesised record the same way. */
export const STATE_YAML_OPTIONS: yaml.DumpOptions = {
  indent: 2,
  lineWidth: 120,
  noRefs: true,
};

/**
 * The (`phase`, `current_plan_phase`) pair of the state file at `statusPath`, or `null` when there
 * is no file or it cannot be read as a state (Spec 2492): either way the next write counts as a
 * change of phase. A stored `complete` reads as `verified`, as {@link readState} migrates it.
 */
function storedPhasePair(statusPath: string): { phase: string; planPhase: string | null } | null {
  try {
    const stored = yaml.load(fs.readFileSync(statusPath, 'utf-8'));
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return null;
    const { phase, current_plan_phase: planPhase } = stored as Record<string, unknown>;
    if (typeof phase !== 'string') return null;
    if (planPhase !== null && planPhase !== undefined && typeof planPhase !== 'string') return null;
    return { phase: phase === 'complete' ? 'verified' : phase, planPhase: planPhase ?? null };
  } catch {
    return null;
  }
}

/**
 * Write project state atomically (tmp file + rename)
 *
 * Every state write passes here, so this is where `phase_since` is kept (Spec 2492): when the
 * (`phase`, `current_plan_phase`) pair differs from the file being replaced, or there is none, it
 * is set to this write's time; otherwise the state's own value (or its absence) is kept.
 */
export function writeState(statusPath: string, state: ProjectState): void {
  const dir = path.dirname(statusPath);
  const tmpPath = `${statusPath}.tmp`;

  // Ensure directory exists
  fs.mkdirSync(dir, { recursive: true });

  // Update timestamps
  const now = new Date().toISOString();
  state.updated_at = now;
  const stored = storedPhasePair(statusPath);
  if (!stored || stored.phase !== state.phase || stored.planPhase !== (state.current_plan_phase ?? null)) {
    state.phase_since = now;
  }

  // Write to temp file then rename (atomic)
  const content = yaml.dump(state, STATE_YAML_OPTIONS);

  fs.writeFileSync(tmpPath, content, 'utf-8');
  fs.renameSync(tmpPath, statusPath);
}

/**
 * Write state and commit+push to git.
 * Uses execFile with args array (no shell injection risk).
 *
 * Spec 653 §B.3: every phase transition, gate request, gate approval,
 * and verify skip must commit and push status.yaml. Zero gaps.
 *
 * Spec 1229 (contract 8): before anything is written, `resolveWriteTarget` decides whether the
 * record may land here. It refuses the base branch, a detached HEAD, a repository with no remote
 * or no recorded default branch, and a push remote of `.`, by throwing `StateWriteRefusedError`
 * with the file untouched. The push goes to the branch's push remote by git's own precedence,
 * with `-u` only when the branch has no upstream yet.
 *
 * Once the record is pushed, a write for a project whose PR already merged prints a notice that
 * the record stays on the branch (`noticeIfMerged`, S11); that read never fails the write.
 *
 * Under vitest, without the `CODEV_PORCH_TEST_REAL_IO=1` opt-in, only the file is written: no
 * target resolution and no git.
 */
export async function writeStateAndCommit(
  statusPath: string,
  state: ProjectState,
  message: string,
): Promise<void> {
  if (!porchRealIoEnabled()) {
    writeState(statusPath, state);
    return;
  }

  // The checkout that owns the file (status path is <root>/codev/projects/<id>/status.yaml).
  const worktreeRoot = getArtifactRoot(statusPath);
  const resolved = await resolveWriteTarget(worktreeRoot);
  if (!resolved.ok) {
    throw new StateWriteRefusedError(resolved.reason, resolved.message);
  }
  const { pushRemote, hasUpstream } = resolved.target;

  writeState(statusPath, state);

  try {
    await execFileAsync('git', ['add', statusPath], { cwd: worktreeRoot, windowsHide: true });
    await execFileAsync('git', ['commit', '-m', message], { cwd: worktreeRoot, windowsHide: true });
    // Hidden (#1919): a terminal credential prompt could never be answered, so
    // refuse it and fail the push instead of hanging.
    await execFileAsync('git', ['push', ...(hasUpstream ? [] : ['-u']), pushRemote, 'HEAD'], {
      cwd: worktreeRoot,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      windowsHide: true,
    });
  } catch (err: unknown) {
    // If git commit fails because nothing changed, that's a logic bug — don't mask it.
    // If git push fails (network, auth), surface the error clearly.
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`writeStateAndCommit failed: ${msg}`);
  }

  // The write is complete. A record written after the PR merged will not reach the base: say so.
  await noticeIfMerged(worktreeRoot, state, resolved.target.branch);
}

/**
 * Create initial state for a new project.
 *
 * Always starts at the first protocol phase. If artifacts (spec, plan)
 * already exist with approval metadata (YAML frontmatter), the run loop
 * will detect this and skip those phases automatically.
 */
export function createInitialState(
  protocol: Protocol,
  projectId: string,
  title: string,
  _workspaceRoot?: string
): ProjectState {
  const now = new Date().toISOString();

  // Initialize gates from protocol
  const gates: ProjectState['gates'] = {};
  for (const phase of protocol.phases) {
    if (phase.gate) {
      gates[phase.gate] = { status: 'pending' };
    }
  }

  const initialPhase = protocol.phases[0]?.id || 'specify';

  return {
    id: projectId,
    title,
    protocol: protocol.name,
    phase: initialPhase,
    plan_phases: [],
    current_plan_phase: null,
    gates,
    iteration: 1,
    build_complete: false,
    history: [],
    // The review shape is fixed here, once, for the project's whole life (#2152).
    ...(protocol.phases.some(p => p.verify?.opt_in) ? { opt_in_reviews: true } : {}),
    started_at: now,
    updated_at: now,
  };
}

// ============================================================================
// Discovery
// ============================================================================

/**
 * Search a single codev/projects/ directory for a matching project.
 */
function findProjectInDir(projectsDir: string, projectId: string): string | null {
  if (!fs.existsSync(projectsDir)) return null;

  const entries = fs.readdirSync(projectsDir, { withFileTypes: true });

  for (const entry of entries) {
    if (entry.isDirectory() && (entry.name === projectId || entry.name.startsWith(`${projectId}-`))) {
      const statusPath = path.join(projectsDir, entry.name, 'status.yaml');
      if (fs.existsSync(statusPath)) {
        return statusPath;
      }
    }
  }

  return null;
}

/**
 * Find status.yaml by project ID.
 * Searches .builders/ worktrees FIRST (active, up-to-date state),
 * then falls back to local codev/projects/ (main — may be stale after merge).
 *
 * Spec 653: in multi-PR workflows, early phases merge status.yaml to main,
 * which becomes stale. Worktree copies are always the most recent.
 */
export function findStatusPath(workspaceRoot: string, projectId: string): string | null {
  // 1. Search builder worktrees first (.builders/*/codev/projects/)
  // These have the most up-to-date state in multi-PR workflows.
  const buildersDir = path.join(workspaceRoot, '.builders');
  if (fs.existsSync(buildersDir)) {
    const worktrees = fs.readdirSync(buildersDir, { withFileTypes: true });
    for (const wt of worktrees) {
      if (!wt.isDirectory()) continue;
      const result = findProjectInDir(path.join(buildersDir, wt.name, PROJECTS_DIR), projectId);
      if (result) return result;
    }
  }

  // 2. Fall back to local codev/projects/ (main copy)
  const localResult = findProjectInDir(path.join(workspaceRoot, PROJECTS_DIR), projectId);
  if (localResult) return localResult;

  return null;
}

/**
 * Enumerate every project on disk, parsing each status.yaml.
 *
 * Precedence matches findStatusPath(): `.builders/<x>/codev/projects/<id>` wins
 * over `codev/projects/<id>` when the same project id appears in both. In
 * multi-PR flows (Spec 653) early phases merge status.yaml to main, so the
 * worktree copy is the fresher one.
 *
 * status.yaml files that fail to parse are skipped. Callers can observe these
 * skips by passing `onParseError`; otherwise failures are silent.
 */
export function listAllProjects(
  workspaceRoot: string,
  opts?: { onParseError?: (statusPath: string, err: unknown) => void },
): Array<{ statusPath: string; state: ProjectState }> {
  const collected = new Map<string, { statusPath: string; state: ProjectState }>();

  const addFromDir = (projectsDir: string): void => {
    if (!fs.existsSync(projectsDir)) return;
    const entries = fs.readdirSync(projectsDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const statusPath = path.join(projectsDir, entry.name, 'status.yaml');
      if (!fs.existsSync(statusPath)) continue;
      try {
        const state = readState(statusPath);
        if (!collected.has(state.id)) {
          collected.set(state.id, { statusPath, state });
        }
      } catch (err) {
        opts?.onParseError?.(statusPath, err);
      }
    }
  };

  // 1. Builder worktrees first (freshest in multi-PR layouts)
  const buildersDir = path.join(workspaceRoot, '.builders');
  if (fs.existsSync(buildersDir)) {
    for (const wt of fs.readdirSync(buildersDir, { withFileTypes: true })) {
      if (!wt.isDirectory()) continue;
      addFromDir(path.join(buildersDir, wt.name, PROJECTS_DIR));
    }
  }

  // 2. Local main copy
  addFromDir(path.join(workspaceRoot, PROJECTS_DIR));

  return [...collected.values()];
}

export type ResolvedProjectId = { id: string; source: 'explicit' | 'cwd' | 'filesystem' };

/**
 * Resolve project ID using the priority chain:
 * 1. Explicit CLI argument (highest priority)
 * 2. CWD worktree detection
 * 3. Filesystem scan fallback
 * 4. Error if none succeed
 */
export function resolveProjectId(
  provided: string | undefined,
  cwd: string,
  workspaceRoot: string,
): ResolvedProjectId {
  // 1. Explicit CLI argument (highest priority)
  if (provided) return { id: provided, source: 'explicit' };

  // 2. CWD worktree detection
  const fromCwd = detectProjectIdFromCwd(cwd);
  if (fromCwd) return { id: fromCwd, source: 'cwd' };

  // 3. Filesystem scan fallback
  const detected = detectProjectId(workspaceRoot);
  if (detected) return { id: detected, source: 'filesystem' };

  // 4. Error — none of the detection methods succeeded
  throw new Error('Cannot determine project ID. Provide it explicitly or run from a builder worktree.');
}

/**
 * Auto-detect project ID when only one project exists.
 * Returns null if zero or multiple projects found.
 */
/** Project dir id prefix: `bugfix-237`, `0076`, or a tracker key `ENG-123` / `bugfix-ENG-123` (#1740). */
const PROJECT_DIR_ID = new RegExp(`^(bugfix-\\d+|\\d{4}|(?:bugfix-)?${CANONICAL_KEY_SOURCE})-`);

export function detectProjectId(workspaceRoot: string): string | null {
  const projectsDir = path.join(workspaceRoot, PROJECTS_DIR);

  if (!fs.existsSync(projectsDir)) {
    return null;
  }

  const entries = fs.readdirSync(projectsDir, { withFileTypes: true });
  const projects: string[] = [];

  for (const entry of entries) {
    if (entry.isDirectory()) {
      // Extract project ID from directory name
      // Matches: "0076-skip-close" -> "0076", "bugfix-237-fix-name" -> "bugfix-237"
      const match = entry.name.match(PROJECT_DIR_ID);
      if (match) {
        const statusPath = path.join(projectsDir, entry.name, 'status.yaml');
        if (fs.existsSync(statusPath)) {
          projects.push(match[1]);
        }
      }
    }
  }

  // Only return if exactly one project
  return projects.length === 1 ? projects[0] : null;
}
