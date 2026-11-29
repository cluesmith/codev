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
import { fetchForOverview, overviewPath } from '../lib/github.js';
import type { OverviewBundleResult } from '../lib/forge-contracts.js';

const HOUR = 60 * 60 * 1000;

let ws: string;

/** Point the workspace's `overview-bundle` at a stub script with this body. */
function useStub(body: string): void {
  const stub = path.join(ws, 'bundle-stub.sh');
  fs.writeFileSync(stub, `#!/bin/sh\n${body}\n`);
  fs.chmodSync(stub, 0o755);
  fs.mkdirSync(path.join(ws, '.codev'), { recursive: true });
  fs.writeFileSync(path.join(ws, '.codev', 'config.json'), JSON.stringify({ forge: { 'overview-bundle': stub } }));
}

/**
 * A valid bundle whose one issue's title echoes the two inputs the stub received, so the test
 * reads them from the fetch result itself, with no side file.
 */
const ECHO_STUB = `printf '{"prs":[],"issues":[{"number":1,"title":"%s|%s","url":"u","labels":[]}],"openIssueCount":1,"recentlyClosed":[],"recentlyMerged":[]}' "$CODEV_SINCE_DATE" "$CODEV_INCLUDE_OLDEST_ISSUES"`;

beforeEach(() => {
  ws = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-2017-fetch-'));
  useStub(ECHO_STUB);
});

afterEach(() => {
  fs.rmSync(ws, { recursive: true, force: true });
});

async function fetchEcho(options?: { includeOldestIssues?: boolean }): Promise<{ since: string; includeOldest: string }> {
  const r = await fetchForOverview('overview-bundle', ws, options);
  expect(r.error).toBeNull();
  const [since, includeOldest] = (r.data as OverviewBundleResult).issues[0].title.split('|');
  return { since, includeOldest };
}

describe("fetchForOverview('overview-bundle') (Spec 2017)", () => {
  it('passes a since date about 24 hours ago and asks for the oldest slice by default', async () => {
    const { since, includeOldest } = await fetchEcho();
    expect(since).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    expect(Math.abs(Date.now() - 24 * HOUR - new Date(since).getTime())).toBeLessThan(60_000);
    expect(includeOldest).toBe('true');
  });

  it('passes CODEV_INCLUDE_OLDEST_ISSUES=false when told the slice is not needed', async () => {
    expect((await fetchEcho({ includeOldestIssues: false })).includeOldest).toBe('false');
  });

  it('passes CODEV_INCLUDE_OLDEST_ISSUES=true when told it is needed', async () => {
    expect((await fetchEcho({ includeOldestIssues: true })).includeOldest).toBe('true');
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

describe('overviewPath (Spec 2017)', () => {
  const writeConfig = (text: string) => {
    fs.mkdirSync(path.join(ws, '.codev'), { recursive: true });
    fs.writeFileSync(path.join(ws, '.codev', 'config.json'), text);
  };

  it('takes the bundle for a workspace with no forge config', () => {
    writeConfig('{}');
    expect(overviewPath(ws)).toEqual({ mode: 'bundle' });
  });

  it("reads the workspace's forge config", () => {
    writeConfig(JSON.stringify({ forge: { provider: 'gitlab' } }));
    expect(overviewPath(ws)).toEqual({ mode: 'four-calls', reason: 'overview-bundle not implemented by provider gitlab', calls: 4 });
  });

  it('treats a config that fails to load as absent, as resolveForgeBackend does', () => {
    writeConfig('{ not json');
    expect(overviewPath(ws)).toEqual({ mode: 'bundle' });
  });
});
