/**
 * Spec 2017: `fetchForOverview('overview-bundle', …)` runs the workspace's bundle command
 * through the real forge executor, passes the contract's inputs (`CODEV_SINCE_DATE`,
 * `CODEV_INCLUDE_OLDEST_ISSUES`), and accepts the output only through `parseOverviewBundle`.
 * Here a project-supplied stub stands in for the command, so no forge is involved.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fetchForOverview } from '../lib/github.js';

const HOUR = 60 * 60 * 1000;

let ws: string;
let envLog: string;

/** Point the workspace's `overview-bundle` at a stub script with this body. */
function useStub(body: string): void {
  const stub = path.join(ws, 'bundle-stub.sh');
  fs.writeFileSync(stub, `#!/bin/sh\n${body}\n`);
  fs.chmodSync(stub, 0o755);
  fs.mkdirSync(path.join(ws, '.codev'), { recursive: true });
  fs.writeFileSync(path.join(ws, '.codev', 'config.json'), JSON.stringify({ forge: { 'overview-bundle': stub } }));
}

const VALID_OUTPUT = JSON.stringify({ prs: [], issues: [], openIssueCount: 0, recentlyClosed: [], recentlyMerged: [] });

beforeEach(() => {
  ws = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2017-fetch-'));
  envLog = path.join(ws, 'env.log');
  useStub(`printf '%s\\n%s\\n' "$CODEV_SINCE_DATE" "$CODEV_INCLUDE_OLDEST_ISSUES" > '${envLog}'\necho '${VALID_OUTPUT}'`);
});

afterEach(() => {
  fs.rmSync(ws, { recursive: true, force: true });
});

function loggedEnv(): { since: string; includeOldest: string } {
  const [since, includeOldest] = fs.readFileSync(envLog, 'utf-8').split('\n');
  return { since, includeOldest };
}

describe("fetchForOverview('overview-bundle') (Spec 2017)", () => {
  it('passes a since date about 24 hours ago and asks for the oldest slice by default', async () => {
    const r = await fetchForOverview('overview-bundle', ws);
    expect(r.error).toBeNull();
    expect(r.data).toEqual(JSON.parse(VALID_OUTPUT));
    const { since, includeOldest } = loggedEnv();
    expect(since).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    expect(Math.abs(Date.now() - 24 * HOUR - new Date(since).getTime())).toBeLessThan(60_000);
    expect(includeOldest).toBe('true');
  });

  it('passes CODEV_INCLUDE_OLDEST_ISSUES=false when told the slice is not needed', async () => {
    await fetchForOverview('overview-bundle', ws, { includeOldestIssues: false });
    expect(loggedEnv().includeOldest).toBe('false');
  });

  it('passes CODEV_INCLUDE_OLDEST_ISSUES=true when told it is needed', async () => {
    await fetchForOverview('overview-bundle', ws, { includeOldestIssues: true });
    expect(loggedEnv().includeOldest).toBe('true');
  });

  it("returns the command's stderr when it exits non-zero", async () => {
    useStub(`echo 'GraphQL: something broke' >&2\nexit 1`);
    const r = await fetchForOverview('overview-bundle', ws);
    expect(r.data).toBeNull();
    expect(r.error?.stderr).toContain('GraphQL: something broke');
    expect(r.error?.kind).toBeUndefined();
  });

  it('fails the bundle with a contract error when the output is off-contract', async () => {
    useStub(`echo '{"prs": [], "issues": []}'`);
    const r = await fetchForOverview('overview-bundle', ws);
    expect(r.data).toBeNull();
    expect(r.error?.kind).toBe('contract');
    expect(r.error?.message).toContain('recentlyClosed is missing');
  });
});
