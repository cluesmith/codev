/**
 * Unit tests for team-update module — automatic hourly activity summaries.
 *
 * Spec 587: Team Tab in Tower Right Panel.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as fss from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { execFileSync } from 'node:child_process';
import * as yaml from 'js-yaml';
import { collectEvents, formatSummary } from '../agent-farm/commands/team-update.js';

// =============================================================================
// Helpers
// =============================================================================

let tmpDir: string;

function git(args: string[], date?: Date): void {
  const stamp = date ? { GIT_AUTHOR_DATE: date.toISOString(), GIT_COMMITTER_DATE: date.toISOString() } : {};
  execFileSync(
    'git',
    ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args],
    { cwd: tmpDir, stdio: 'pipe', env: { ...process.env, ...stamp } },
  );
}

function commitAll(message: string, date?: Date): void {
  git(['add', '--all']);
  git(['commit', '-q', '-m', message], date);
}

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 60 * 60 * 1000);
const reviewsDir = () => path.join(tmpDir, 'codev', 'reviews');

async function writeReview(file: string): Promise<void> {
  await fs.mkdir(reviewsDir(), { recursive: true });
  await fs.writeFile(path.join(reviewsDir(), file), '# Review');
}

async function writeStatus(projectDir: string, gates: Record<string, Record<string, string>>): Promise<void> {
  const dir = path.join(tmpDir, 'codev', 'projects', projectDir);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'status.yaml'), yaml.dump({ id: projectDir, phase: 'implement', gates }));
}

const eventsOfType = async (type: string) =>
  (await collectEvents(tmpDir)).filter(e => e.type === type).map(e => e.description);
const reviewEvents = () => eventsOfType('review');
const gateEvents = () => eventsOfType('gate');

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'team-update-test-'));
  git(['init', '-q', '-b', 'main']);
  await fs.mkdir(path.join(tmpDir, 'codev', 'team', 'people'), { recursive: true });
});

afterEach(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

// =============================================================================
// formatSummary
// =============================================================================

describe('formatSummary', () => {
  it('returns empty string for no events', () => {
    expect(formatSummary([])).toBe('');
  });

  it('formats single event', () => {
    const events = [{ type: 'merge' as const, description: 'Merged PR #42: Fix bug' }];
    expect(formatSummary(events)).toBe('Hourly update: Merged PR #42: Fix bug.');
  });

  it('formats multiple events', () => {
    const events = [
      { type: 'spawn' as const, description: 'Spawned builder for #10' },
      { type: 'merge' as const, description: 'Merged PR #20: Feature' },
    ];
    const result = formatSummary(events);
    expect(result).toBe('Hourly update: Spawned builder for #10. Merged PR #20: Feature.');
  });
});

// =============================================================================
// collectEvents
// =============================================================================

describe('collectEvents', () => {
  it('returns empty array when no events found', async () => {
    const events = await collectEvents(tmpDir);
    expect(events).toEqual([]);
  });

  it('reports a review file added by a commit in the last hour', async () => {
    await writeReview('42-feature.md');
    commitAll('add review');

    expect(await reviewEvents()).toEqual(['Review completed for #42']);
  });

  it('reports nothing when every review file has a fresh mtime but an old commit (#2032)', async () => {
    const files = ['1-first.md', '0002-second.md', '39-third.md', 'bugfix-7-fourth.md'];
    for (const file of files) await writeReview(file);
    commitAll('old reviews', hoursAgo(5));
    // What a checkout, pull or rebase does: every file rewritten just now.
    const now = new Date();
    for (const file of files) fss.utimesSync(path.join(reviewsDir(), file), now, now);

    expect(await reviewEvents()).toEqual([]);
  });

  it('does not report a review file that is not committed', async () => {
    await writeReview('42-feature.md');

    expect(await reviewEvents()).toEqual([]);
  });

  it('collapses padded and duplicate ids to one unpadded id', async () => {
    await writeReview('0039-original.md');
    await writeReview('39-renumbered.md');
    await writeReview('0039-original-tick-001.md');
    await writeReview('0001-first.md');
    commitAll('add reviews');

    expect((await reviewEvents()).sort()).toEqual([
      'Review completed for #1',
      'Review completed for #39',
    ]);
  });

  it('ignores review files not named for a numeric id', async () => {
    await writeReview('bugfix-274-architect-terminal.md');
    await writeReview('secfix-1-tower-auth-hardening.md');
    await writeReview('README.md');
    await fs.mkdir(path.join(reviewsDir(), '1967-screenshots'), { recursive: true });
    await fs.writeFile(path.join(reviewsDir(), '1967-screenshots', '12-panel.md'), '# Not a review');
    commitAll('add non-review files');

    expect(await reviewEvents()).toEqual([]);
  });

  it('dates a review that arrives through a merge by the merge', async () => {
    await fs.writeFile(path.join(tmpDir, 'README.md'), '# Repo');
    commitAll('initial', hoursAgo(9));
    git(['checkout', '-q', '-b', 'builder/spir-42']);
    await writeReview('42-feature.md');
    commitAll('review written long before the merge', hoursAgo(5));
    git(['checkout', '-q', 'main']);
    git(['merge', '-q', '--no-ff', '-m', 'Merge builder/spir-42', 'builder/spir-42']);

    expect(await reviewEvents()).toEqual(['Review completed for #42']);
  });

  it('reports a gate whose approved_at is in the last hour', async () => {
    await writeStatus('bugfix-42-feature', {
      'spec-approval': { status: 'approved', approved_at: hoursAgo(5).toISOString() },
      'plan-approval': { status: 'approved', approved_at: new Date().toISOString() },
      pr: { status: 'pending' },
    });

    expect(await gateEvents()).toEqual(['Gate plan-approval approved for #42']);
  });

  it('reports no gate when status.yaml has a fresh mtime but old approvals (#2032)', async () => {
    // Just written, so its mtime is now — as after a checkout.
    await writeStatus('0042-feature', {
      'spec-approval': { status: 'approved', approved_at: hoursAgo(5).toISOString() },
    });

    expect(await gateEvents()).toEqual([]);
  });

  it('reports no gate for a pending gate or an unreadable status.yaml', async () => {
    await writeStatus('42-feature', { pr: { status: 'pending', requested_at: new Date().toISOString() } });
    const brokenDir = path.join(tmpDir, 'codev', 'projects', '43-broken');
    await fs.mkdir(brokenDir, { recursive: true });
    await fs.writeFile(path.join(brokenDir, 'status.yaml'), 'gates: [unterminated');

    expect(await gateEvents()).toEqual([]);
  });

  it('handles missing codev directories gracefully', async () => {
    // Remove codev dir
    await fs.rm(path.join(tmpDir, 'codev'), { recursive: true, force: true });

    const events = await collectEvents(tmpDir);
    expect(events).toEqual([]);
  });
});
