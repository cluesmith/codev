/**
 * Regression test for bugfix #2160: Dashboard E2E failed on every pnpm cache hit because
 * node-pty's native module would not load.
 *
 * setup-node's `cache: 'pnpm'` keys the pnpm store by OS and arch only, and the first job to
 * finish saves it. pnpm's side-effects cache inside the store keeps node-pty's source build keyed
 * by platform, arch and Node major, not by libc. A store saved by an ubuntu-26.04 job therefore
 * gave an ubuntu-24.04 job a pty.node that needs GLIBC_2.42 (24.04 has 2.39); pnpm skipped the
 * build, and Tower could not open a terminal. node-pty's loader reported only its last probe
 * ("Cannot find module ./prebuilds/linux-x64//pty.node"), which hid the real error.
 *
 * The fix, pinned here:
 *   1. No job caches the pnpm store through setup-node; every one installs through
 *      .github/actions/install-deps, whose cache key names the runner image (ImageOS).
 *   2. Every job that loads node-pty from the installed store runs
 *      scripts/ci/check-node-pty.mjs right after install, which fails in seconds and prints the
 *      build's own dlopen error.
 *
 * windows.yml is exempt from both: its cached jobs all run on windows-latest, node-pty and
 * better-sqlite3 install from prebuilds there, and its install guard is outside this fix.
 */

import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as yaml from 'js-yaml';

const repoRoot = path.resolve(__dirname, '..', '..', '..', '..');
const workflowsDir = path.join(repoRoot, '.github/workflows');
const installAction = './.github/actions/install-deps';
const installActionFile = path.join(repoRoot, '.github/actions/install-deps/action.yml');
const nodePtyCheck = 'node scripts/ci/check-node-pty.mjs';
const EXEMPT_WORKFLOWS = ['windows.yml'];

interface Step {
  id?: string;
  name?: string;
  uses?: string;
  run?: string;
  with?: Record<string, unknown>;
  'working-directory'?: string;
}

interface Job {
  steps?: Step[];
}

interface Workflow {
  jobs?: Record<string, Job>;
}

interface LabelledJob {
  label: string;
  file: string;
  job: Job;
}

const jobs: LabelledJob[] = fs
  .readdirSync(workflowsDir)
  .filter((file) => file.endsWith('.yml') || file.endsWith('.yaml'))
  .flatMap((file) => {
    const workflow = yaml.load(fs.readFileSync(path.join(workflowsDir, file), 'utf-8')) as Workflow;
    return Object.entries(workflow.jobs ?? {}).map(([jobId, job]) => ({
      label: `${file}:${jobId}`,
      file,
      job,
    }));
  });

const coveredJobs = jobs.filter((entry) => !EXEMPT_WORKFLOWS.includes(entry.file));

/** A job that runs Codev's tests, which open terminals through node-pty. */
const loadsNodePty = (job: Job): boolean =>
  (job.steps ?? []).some(
    (step) =>
      step['working-directory'] === 'packages/codev' &&
      /\b(vitest|playwright test|pnpm test)\b/.test(step.run ?? ''),
  );

const nodePtyJobs = coveredJobs.filter((entry) => loadsNodePty(entry.job));

describe('bugfix-2160: a pnpm store is restored only on the runner image that built it', () => {
  it('no job caches the pnpm store through setup-node, whose key does not name the image', () => {
    const offenders = coveredJobs.flatMap(({ label, job }) =>
      (job.steps ?? [])
        .filter((step) => step.uses?.startsWith('actions/setup-node') && step.with?.cache !== undefined)
        .map(() => label),
    );
    expect(
      offenders,
      `install through ${installAction}, which keys the store by runner image (#2160)`,
    ).toEqual([]);
  });

  it('the install action keys the store by runner image and fails without one', () => {
    const action = yaml.load(fs.readFileSync(installActionFile, 'utf-8')) as {
      runs: { using: string; steps: Step[] };
    };
    const steps = action.runs.steps;
    const store = steps.find((step) => step.id === 'store');
    const cacheIndex = steps.findIndex((step) => step.uses?.startsWith('actions/cache'));
    const installIndex = steps.findIndex((step) => step.run?.trim() === 'pnpm install');

    expect(store?.run).toContain('${ImageOS:?');
    expect(cacheIndex).toBeGreaterThanOrEqual(0);
    expect(steps[cacheIndex].with?.path).toBe('${{ steps.store.outputs.path }}');
    const key = String(steps[cacheIndex].with?.key);
    for (const part of [
      '${{ runner.os }}',
      '${{ runner.arch }}',
      '${{ steps.store.outputs.image }}',
      "${{ hashFiles('pnpm-lock.yaml') }}",
    ]) {
      expect(key).toContain(part);
    }
    expect(installIndex).toBeGreaterThan(cacheIndex);
  });

  it('finds the known jobs that load node-pty', () => {
    expect(nodePtyJobs.map((entry) => entry.label)).toEqual(
      expect.arrayContaining([
        'dashboard-e2e.yml:playwright',
        'e2e.yml:cli-ubuntu',
        'e2e.yml:cli-macos',
        'test.yml:unit',
        'test.yml:integration',
        'test.yml:cli',
      ]),
    );
  });

  it.each(nodePtyJobs.map((entry) => [entry.label, entry] as const))(
    '%s checks that node-pty loads right after install',
    (label, { job }) => {
      const steps = job.steps ?? [];
      const installIndex = steps.findIndex((step) => step.uses === installAction);
      expect(installIndex, `${label} installs through ${installAction}`).toBeGreaterThanOrEqual(0);
      expect(
        steps[installIndex + 1]?.run,
        `${label} loads node-pty, so a build that does not load must fail at install (#2160)`,
      ).toBe(nodePtyCheck);
    },
  );
});
