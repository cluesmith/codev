/**
 * Automatic hourly team update — collects notable events and posts a summary.
 *
 * Called by cron (via .af-cron/team-update.yaml) or manually via `afx team update`.
 * Only posts a message when there are notable events in the last hour.
 *
 * Spec 587: Team Tab in Tower Right Panel.
 */

import { execFileSync, execSync } from 'node:child_process';
import * as path from 'node:path';
import * as fs from 'node:fs';
import * as yaml from 'js-yaml';
import { findWorkspaceRoot } from '../utils/index.js';
import { teamMessage } from './team.js';
import { executeForgeCommandSync } from '../../lib/forge.js';

// =============================================================================
// Event Collection
// =============================================================================

export interface TeamEvent {
  type: 'spawn' | 'gate' | 'merge' | 'review';
  description: string;
}

/** `42-name`, `0042-name`, `bugfix-42-name` → `42`. */
const PROJECT_DIR_ID = /^(?:[a-z]+-)?0*(\d+)-/;

/** A top-level review file named for a numeric id: `codev/reviews/0042-name.md` → `42`. */
const REVIEW_FILE_ID = /^codev\/reviews\/0*(\d+)-[^/]*\.md$/;

/** Names of the gates in a porch status.yaml whose `approved_at` is after `since`. */
function recentlyApprovedGates(statusPath: string, since: Date): string[] {
  let state: unknown;
  try {
    state = yaml.load(fs.readFileSync(statusPath, 'utf-8'));
  } catch {
    return [];
  }
  const gates = (state as { gates?: unknown } | null)?.gates;
  if (!gates || typeof gates !== 'object') return [];
  return Object.entries(gates as Record<string, { status?: unknown; approved_at?: unknown } | null>)
    .filter(([, gate]) => {
      if (gate?.status !== 'approved' || gate.approved_at == null) return false;
      const approvedAt = new Date(gate.approved_at as string | Date);
      return approvedAt > since;
    })
    .map(([name]) => name);
}

/**
 * Ids of the reviews added to the checked-out branch since `since`, each once, without
 * leading zeros. `--first-parent` dates a review that arrived through a merge by the merge,
 * not by the builder's original commit. Files not named for a numeric id are skipped.
 */
function recentlyAddedReviewIds(workspacePath: string, since: Date): string[] {
  let log: string;
  try {
    log = execFileSync(
      'git',
      [
        '-c', 'core.quotePath=false',
        'log', '--first-parent', '-m', `--since=${since.toISOString()}`,
        '--diff-filter=A', '--name-only', '--relative', '--format=',
        'HEAD', '--', 'codev/reviews/',
      ],
      { cwd: workspacePath, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'] },
    );
  } catch {
    // Not a git repo, or no commits yet — nothing to report
    return [];
  }
  const ids = new Set<string>();
  for (const file of log.split('\n')) {
    const id = file.trim().match(REVIEW_FILE_ID)?.[1];
    if (id) ids.add(id);
  }
  return [...ids];
}

/**
 * Collect notable events from the last hour.
 * Exported for testing.
 */
export async function collectEvents(workspacePath: string): Promise<TeamEvent[]> {
  const events: TeamEvent[] = [];
  const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);

  // 1. Builder spawns: check git log for spawn-related commits
  try {
    const since = oneHourAgo.toISOString();
    const log = execSync(
      `git log --oneline --since="${since}" --all --grep="spawn" -i`,
      { cwd: workspacePath, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'] },
    ).trim();
    for (const line of log.split('\n').filter(Boolean)) {
      // Two-step: confirm spawn-related, then extract issue number
      if (!/spawn/i.test(line)) continue;
      const issueMatch = line.match(/#(\d+)/);
      if (issueMatch) {
        events.push({ type: 'spawn', description: `Spawned builder for #${issueMatch[1]}` });
      }
    }
  } catch {
    // git log may fail if no repo — skip silently
  }

  // 2. Gate approvals: read the approval timestamps porch records in status.yaml.
  // The file's mtime says nothing — a checkout rewrites every status.yaml (#2032).
  try {
    const projectsDir = path.join(workspacePath, 'codev', 'projects');
    if (fs.existsSync(projectsDir)) {
      for (const entry of fs.readdirSync(projectsDir)) {
        const id = entry.match(PROJECT_DIR_ID)?.[1];
        const statusPath = path.join(projectsDir, entry, 'status.yaml');
        if (!id || !fs.existsSync(statusPath)) continue;
        for (const gate of recentlyApprovedGates(statusPath, oneHourAgo)) {
          events.push({ type: 'gate', description: `Gate ${gate} approved for #${id}` });
        }
      }
    }
  } catch {
    // Skip silently
  }

  // 3. PR merges via forge concept
  // Note: GitHub search only supports date-level granularity for merged:>=,
  // so we fetch by date and filter by mergedAt timestamp in code.
  try {
    const sinceDate = oneHourAgo.toISOString().split('T')[0];
    const result = executeForgeCommandSync('recently-merged', {
      CODEV_SINCE_DATE: sinceDate,
    }, { cwd: workspacePath });
    const prs = (Array.isArray(result) ? result : []) as Array<{ number: number; title: string; mergedAt: string }>;
    for (const pr of prs) {
      // Filter to actual last-hour window
      if (new Date(pr.mergedAt) >= oneHourAgo) {
        events.push({ type: 'merge', description: `Merged PR #${pr.number}: ${pr.title}` });
      }
    }
  } catch {
    // Forge concept may not be available — skip silently
  }

  // 4. Completed reviews: review files ADDED to the checked-out branch in the last hour,
  // read from git history. Never from mtime — a checkout, pull or rebase rewrites every
  // file in codev/reviews/ and would report all of them (#2032).
  for (const id of recentlyAddedReviewIds(workspacePath, oneHourAgo)) {
    events.push({ type: 'review', description: `Review completed for #${id}` });
  }

  return events;
}

/**
 * Format collected events into a summary message.
 * Exported for testing.
 */
export function formatSummary(events: TeamEvent[]): string {
  if (events.length === 0) return '';
  const lines = events.map(e => e.description);
  return `Hourly update: ${lines.join('. ')}.`;
}

// =============================================================================
// Main Command
// =============================================================================

export async function teamUpdate(options: { cwd?: string }): Promise<void> {
  const root = findWorkspaceRoot(options.cwd);
  const events = await collectEvents(root);

  if (events.length === 0) {
    // No notable events — exit silently
    return;
  }

  const summary = formatSummary(events);
  await teamMessage({ text: summary, author: 'tower-cron', cwd: options.cwd });
}
