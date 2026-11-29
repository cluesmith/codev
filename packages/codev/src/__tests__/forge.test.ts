/**
 * Unit tests for lib/forge.ts — forge concept command dispatcher.
 *
 * Tests: command resolution, config loading, concept execution with mock
 * scripts, validation, and edge cases.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { writeFileSync, mkdirSync, rmSync, chmodSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  getForgeCommand,
  isConceptDisabled,
  executeForgeCommand,
  executeForgeCommandSync,
  getKnownConcepts,
  getKnownProviders,
  getDefaultCommand,
  validateForgeConfig,
  loadForgeConfig,
  resolveAllConcepts,
  executeForgeCommandDetailed,
  resolveForgeBackend,
  isHybridProvider,
  resolveIssueIdKind,
  resolveOverviewPath,
  OVERVIEW_BUNDLE_CONSTITUENTS,
} from '../lib/forge.js';

// =============================================================================
// Test fixtures: mock scripts for deterministic execution tests
// =============================================================================

const TEST_DIR = join(tmpdir(), `forge-test-${process.pid}`);
const MOCK_SCRIPTS_DIR = join(TEST_DIR, 'scripts');

beforeAll(() => {
  mkdirSync(MOCK_SCRIPTS_DIR, { recursive: true });

  // Script that outputs valid JSON
  writeFileSync(join(MOCK_SCRIPTS_DIR, 'json-output.sh'),
    '#!/bin/sh\necho \'{"title":"Test Issue","state":"open"}\'\n');
  chmodSync(join(MOCK_SCRIPTS_DIR, 'json-output.sh'), 0o755);

  // Script that outputs a JSON array
  writeFileSync(join(MOCK_SCRIPTS_DIR, 'json-array.sh'),
    '#!/bin/sh\necho \'[{"number":1,"title":"PR One"},{"number":2,"title":"PR Two"}]\'\n');
  chmodSync(join(MOCK_SCRIPTS_DIR, 'json-array.sh'), 0o755);

  // Script that outputs plain text (not JSON)
  writeFileSync(join(MOCK_SCRIPTS_DIR, 'text-output.sh'),
    '#!/bin/sh\necho "nharward"\n');
  chmodSync(join(MOCK_SCRIPTS_DIR, 'text-output.sh'), 0o755);

  // Script that outputs nothing (empty stdout)
  writeFileSync(join(MOCK_SCRIPTS_DIR, 'empty-output.sh'),
    '#!/bin/sh\n');
  chmodSync(join(MOCK_SCRIPTS_DIR, 'empty-output.sh'), 0o755);

  // Script that exits with non-zero
  writeFileSync(join(MOCK_SCRIPTS_DIR, 'fail.sh'),
    '#!/bin/sh\nexit 1\n');
  chmodSync(join(MOCK_SCRIPTS_DIR, 'fail.sh'), 0o755);

  // Script that echoes a CODEV_* env var as JSON
  writeFileSync(join(MOCK_SCRIPTS_DIR, 'echo-env.sh'),
    '#!/bin/sh\necho "{\\"issue_id\\": \\"$CODEV_ISSUE_ID\\", \\"branch\\": \\"$CODEV_BRANCH_NAME\\"}"\n');
  chmodSync(join(MOCK_SCRIPTS_DIR, 'echo-env.sh'), 0o755);

  // Script that outputs invalid JSON
  writeFileSync(join(MOCK_SCRIPTS_DIR, 'invalid-json.sh'),
    '#!/bin/sh\necho "not valid json {"\n');
  chmodSync(join(MOCK_SCRIPTS_DIR, 'invalid-json.sh'), 0o755);

  // Script that outputs raw diff text
  writeFileSync(join(MOCK_SCRIPTS_DIR, 'diff-output.sh'),
    '#!/bin/sh\necho "diff --git a/file.ts b/file.ts"\necho "--- a/file.ts"\necho "+++ b/file.ts"\n');
  chmodSync(join(MOCK_SCRIPTS_DIR, 'diff-output.sh'), 0o755);

  // Script opening with `. "$(dirname "$0")/_lib.sh"` — the shape #1146's read
  // scripts use. Without treating `.`/`source` as builtins, extractExecutable
  // would report the executable as literally "." and `codev doctor` would warn
  // that "." is missing from PATH instead of naming the real CLI (gh).
  writeFileSync(join(MOCK_SCRIPTS_DIR, 'lib.sh'), '#!/bin/sh\n');
  chmodSync(join(MOCK_SCRIPTS_DIR, 'lib.sh'), 0o755);
  writeFileSync(join(MOCK_SCRIPTS_DIR, 'dot-source.sh'),
    `#!/bin/sh\n. "\${0%/*}/lib.sh"\ngh issue view "$1"\n`);
  chmodSync(join(MOCK_SCRIPTS_DIR, 'dot-source.sh'), 0o755);
  writeFileSync(join(MOCK_SCRIPTS_DIR, 'source-keyword.sh'),
    `#!/bin/sh\nsource "\${0%/*}/lib.sh"\ngh issue view "$1"\n`);
  chmodSync(join(MOCK_SCRIPTS_DIR, 'source-keyword.sh'), 0o755);

  // .codev/config.json with forge overrides
  mkdirSync(join(TEST_DIR, '.codev'), { recursive: true });
  writeFileSync(join(TEST_DIR, '.codev', 'config.json'), JSON.stringify({
    forge: {
      'issue-view': join(MOCK_SCRIPTS_DIR, 'json-output.sh'),
      'pr-list': join(MOCK_SCRIPTS_DIR, 'json-array.sh'),
      'user-identity': join(MOCK_SCRIPTS_DIR, 'text-output.sh'),
      'team-activity': null,
      'pr-diff': join(MOCK_SCRIPTS_DIR, 'diff-output.sh'),
    },
  }));
});

afterAll(() => {
  rmSync(TEST_DIR, { recursive: true, force: true });
});

// =============================================================================
// Command resolution
// =============================================================================

describe('getForgeCommand', () => {
  it('returns default script path when no config provided', () => {
    const cmd = getForgeCommand('issue-view');
    expect(cmd).toContain(join('scripts', 'forge', 'github', 'issue-view.sh'));
  });

  it('returns default script path when config has no override for concept', () => {
    const config = { 'pr-list': 'custom-pr-list' };
    const cmd = getForgeCommand('issue-view', config);
    expect(cmd).toContain(join('scripts', 'forge', 'github', 'issue-view.sh'));
  });

  it('returns user override when configured', () => {
    const config = { 'issue-view': 'glab issue show $CODEV_ISSUE_ID --json' };
    const cmd = getForgeCommand('issue-view', config);
    expect(cmd).toBe('glab issue show $CODEV_ISSUE_ID --json');
  });

  it('returns null when concept is explicitly disabled', () => {
    const config = { 'issue-comment': null };
    const cmd = getForgeCommand('issue-comment', config);
    expect(cmd).toBeNull();
  });

  it('returns null for unknown concept with no default', () => {
    const cmd = getForgeCommand('nonexistent-concept');
    expect(cmd).toBeNull();
  });

  it('returns null for unknown concept even with unrelated config', () => {
    const config = { 'pr-list': 'custom' };
    const cmd = getForgeCommand('nonexistent-concept', config);
    expect(cmd).toBeNull();
  });
});

describe('isConceptDisabled', () => {
  it('returns false when no config provided', () => {
    expect(isConceptDisabled('issue-view')).toBe(false);
  });

  it('returns false when concept is not in config', () => {
    expect(isConceptDisabled('issue-view', { 'pr-list': 'custom' })).toBe(false);
  });

  it('returns true when concept is set to null', () => {
    expect(isConceptDisabled('team-activity', { 'team-activity': null })).toBe(true);
  });

  it('returns false when concept has a command string', () => {
    expect(isConceptDisabled('pr-list', { 'pr-list': 'custom' })).toBe(false);
  });
});

// =============================================================================
// Async execution with mock scripts
// =============================================================================

describe('executeForgeCommand', () => {
  it('parses valid JSON output from concept command', async () => {
    const result = await executeForgeCommand('issue-view', {}, {
      forgeConfig: { 'issue-view': join(MOCK_SCRIPTS_DIR, 'json-output.sh') },
    });
    expect(result).toEqual({ title: 'Test Issue', state: 'open' });
  });

  it('parses JSON array output', async () => {
    const result = await executeForgeCommand('pr-list', {}, {
      forgeConfig: { 'pr-list': join(MOCK_SCRIPTS_DIR, 'json-array.sh') },
    });
    expect(result).toEqual([
      { number: 1, title: 'PR One' },
      { number: 2, title: 'PR Two' },
    ]);
  });

  it('returns null for non-JSON output when raw=false', async () => {
    const result = await executeForgeCommand('user-identity', {}, {
      forgeConfig: { 'user-identity': join(MOCK_SCRIPTS_DIR, 'text-output.sh') },
    });
    expect(result).toBeNull();
  });

  it('returns raw string for non-JSON output when raw=true', async () => {
    const result = await executeForgeCommand('user-identity', {}, {
      forgeConfig: { 'user-identity': join(MOCK_SCRIPTS_DIR, 'text-output.sh') },
      raw: true,
    });
    expect(result).toBe('nharward');
  });

  it('returns null for empty stdout', async () => {
    const result = await executeForgeCommand('issue-view', {}, {
      forgeConfig: { 'issue-view': join(MOCK_SCRIPTS_DIR, 'empty-output.sh') },
    });
    expect(result).toBeNull();
  });

  it('returns null on non-zero exit code', async () => {
    const result = await executeForgeCommand('issue-view', {}, {
      forgeConfig: { 'issue-view': join(MOCK_SCRIPTS_DIR, 'fail.sh') },
    });
    expect(result).toBeNull();
  });

  it('returns null for disabled concepts without executing', async () => {
    const result = await executeForgeCommand('team-activity', {}, {
      forgeConfig: { 'team-activity': null },
    });
    expect(result).toBeNull();
  });

  it('returns null for unknown concepts', async () => {
    const result = await executeForgeCommand('nonexistent-concept', {});
    expect(result).toBeNull();
  });

  it('passes CODEV_* environment variables to the command', async () => {
    const result = await executeForgeCommand('issue-view', {
      CODEV_ISSUE_ID: 'PROJ-42',
      CODEV_BRANCH_NAME: 'feature/foo',
    }, {
      forgeConfig: { 'issue-view': join(MOCK_SCRIPTS_DIR, 'echo-env.sh') },
    }) as { issue_id: string; branch: string };

    expect(result).toBeTruthy();
    expect(result.issue_id).toBe('PROJ-42');
    expect(result.branch).toBe('feature/foo');
  });

  it('returns null for invalid JSON when not in raw mode', async () => {
    const result = await executeForgeCommand('issue-view', {}, {
      forgeConfig: { 'issue-view': join(MOCK_SCRIPTS_DIR, 'invalid-json.sh') },
    });
    // Invalid JSON returns null (not raw string) to prevent downstream cast errors
    expect(result).toBeNull();
  });

  it('returns raw string when raw option is true', async () => {
    const result = await executeForgeCommand('pr-diff', {}, {
      forgeConfig: { 'pr-diff': join(MOCK_SCRIPTS_DIR, 'diff-output.sh') },
      raw: true,
    });
    expect(typeof result).toBe('string');
    expect(result).toContain('diff --git');
  });

  it('loads forge config from workspaceRoot .codev/config.json', async () => {
    const result = await executeForgeCommand('issue-view', {}, {
      workspaceRoot: TEST_DIR,
    });
    expect(result).toEqual({ title: 'Test Issue', state: 'open' });
  });

  it('prefers explicit forgeConfig over workspaceRoot loading', async () => {
    const result = await executeForgeCommand('issue-view', {}, {
      workspaceRoot: TEST_DIR,
      forgeConfig: { 'issue-view': join(MOCK_SCRIPTS_DIR, 'json-array.sh') },
    });
    // Should use the explicit config (array output), not the workspaceRoot config (object output)
    expect(Array.isArray(result)).toBe(true);
  });
});

// =============================================================================
// Sync execution with mock scripts
// =============================================================================

describe('executeForgeCommandSync', () => {
  it('parses valid JSON output', () => {
    const result = executeForgeCommandSync('issue-view', {}, {
      forgeConfig: { 'issue-view': join(MOCK_SCRIPTS_DIR, 'json-output.sh') },
    });
    expect(result).toEqual({ title: 'Test Issue', state: 'open' });
  });

  it('returns null for unknown concepts', () => {
    const result = executeForgeCommandSync('nonexistent-concept', {});
    expect(result).toBeNull();
  });

  it('returns null on non-zero exit code', () => {
    const result = executeForgeCommandSync('issue-view', {}, {
      forgeConfig: { 'issue-view': join(MOCK_SCRIPTS_DIR, 'fail.sh') },
    });
    expect(result).toBeNull();
  });

  it('passes environment variables', () => {
    const result = executeForgeCommandSync('issue-view', {
      CODEV_ISSUE_ID: 'TEST-99',
    }, {
      forgeConfig: { 'issue-view': join(MOCK_SCRIPTS_DIR, 'echo-env.sh') },
    }) as { issue_id: string };

    expect(result).toBeTruthy();
    expect(result.issue_id).toBe('TEST-99');
  });

  it('returns raw string when raw option is true', () => {
    const result = executeForgeCommandSync('pr-diff', {}, {
      forgeConfig: { 'pr-diff': join(MOCK_SCRIPTS_DIR, 'diff-output.sh') },
      raw: true,
    });
    expect(typeof result).toBe('string');
    expect(result).toContain('diff --git');
  });
});

// =============================================================================
// Known concepts
// =============================================================================

describe('getKnownConcepts', () => {
  it('returns all 21 known concept names', () => {
    const concepts = getKnownConcepts();
    expect(concepts).toContain('issue-view');
    expect(concepts).toContain('pr-list');
    expect(concepts).toContain('issue-list');
    expect(concepts).toContain('issue-search');
    expect(concepts).toContain('issue-comment');
    expect(concepts).toContain('pr-exists');
    expect(concepts).toContain('recently-closed');
    expect(concepts).toContain('recently-merged');
    expect(concepts).toContain('user-identity');
    expect(concepts).toContain('team-activity');
    expect(concepts).toContain('on-it-timestamps');
    expect(concepts).toContain('pr-create');
    expect(concepts).toContain('pr-merge');
    expect(concepts).toContain('pr-search');
    expect(concepts).toContain('pr-view');
    expect(concepts).toContain('pr-diff');
    expect(concepts).toContain('auth-status');
    expect(concepts).toContain('repo-archive');
    expect(concepts).toContain('commit-checks');
    expect(concepts).toContain('workflow-runs');
    expect(concepts).toContain('overview-bundle');
    expect(concepts.length).toBe(21);
  });
});

describe('getDefaultCommand', () => {
  it('returns the on-disk script path for a known concept', () => {
    const cmd = getDefaultCommand('issue-view');
    expect(cmd).toContain(join('scripts', 'forge', 'github', 'issue-view.sh'));
  });

  it('returns the on-disk script path for recently-closed', () => {
    const cmd = getDefaultCommand('recently-closed');
    expect(cmd).toContain(join('scripts', 'forge', 'github', 'recently-closed.sh'));
  });

  it('returns the on-disk script path for recently-merged', () => {
    const cmd = getDefaultCommand('recently-merged');
    expect(cmd).toContain(join('scripts', 'forge', 'github', 'recently-merged.sh'));
  });

  it('returns null for unknown concepts', () => {
    expect(getDefaultCommand('nonexistent')).toBeNull();
  });
});

// =============================================================================
// Config validation (for codev doctor)
// =============================================================================

describe('validateForgeConfig', () => {
  it('reports OK for valid overrides of known concepts', () => {
    const results = validateForgeConfig({ 'pr-list': 'glab mr list --json id,title' });
    expect(results).toHaveLength(1);
    expect(results[0].status).toBe('ok');
    expect(results[0].concept).toBe('pr-list');
  });

  it('reports disabled for null concepts', () => {
    const results = validateForgeConfig({ 'team-activity': null, 'on-it-timestamps': null });
    expect(results).toHaveLength(2);
    expect(results.every(r => r.status === 'disabled')).toBe(true);
  });

  it('reports unknown_concept for unrecognized concept names', () => {
    const results = validateForgeConfig({ 'made-up-concept': 'some command' });
    expect(results).toHaveLength(1);
    expect(results[0].status).toBe('unknown_concept');
  });

  it('reports empty_command for empty string commands', () => {
    const results = validateForgeConfig({ 'pr-list': '' });
    expect(results).toHaveLength(1);
    expect(results[0].status).toBe('empty_command');
  });

  it('handles mixed config with multiple statuses', () => {
    const results = validateForgeConfig({
      'pr-list': 'glab mr list',
      'team-activity': null,
      'unknown-thing': 'command',
      'issue-comment': '',
    });
    expect(results).toHaveLength(4);
    const statuses = results.map(r => r.status);
    expect(statuses).toContain('ok');
    expect(statuses).toContain('disabled');
    expect(statuses).toContain('unknown_concept');
    expect(statuses).toContain('empty_command');
  });
});

// =============================================================================
// Config loading
// =============================================================================

describe('loadForgeConfig', () => {
  it('returns null when no config exists', () => {
    expect(loadForgeConfig('/nonexistent/path')).toBeNull();
  });

  it('returns forge section from .codev/config.json', () => {
    const config = loadForgeConfig(TEST_DIR);
    expect(config).toBeTruthy();
    expect(config!['team-activity']).toBeNull();
    expect(config!['issue-view']).toContain('json-output.sh');
  });

  it('returns null when config has no forge section', () => {
    // Create a temp config without forge section
    const noForgeDir = join(TEST_DIR, 'no-forge');
    mkdirSync(join(noForgeDir, '.codev'), { recursive: true });
    writeFileSync(join(noForgeDir, '.codev', 'config.json'), JSON.stringify({ shell: {} }));
    expect(loadForgeConfig(noForgeDir)).toBeNull();
    rmSync(noForgeDir, { recursive: true, force: true });
  });
});

// =============================================================================
// Provider presets
// =============================================================================

describe('provider presets', () => {
  it('returns known providers including linear', () => {
    const providers = getKnownProviders();
    expect(providers).toContain('github');
    expect(providers).toContain('gitlab');
    expect(providers).toContain('gitea');
    expect(providers).toContain('linear');
  });

  it('uses provider preset when no manual override', () => {
    const config = { provider: 'gitlab' };
    const cmd = getForgeCommand('pr-merge', config);
    expect(cmd).toContain(join('scripts', 'forge', 'gitlab', 'pr-merge.sh'));
  });

  it('manual override takes precedence over provider preset', () => {
    const config = { provider: 'gitlab', 'pr-merge': 'my-custom-merge $CODEV_PR_NUMBER' };
    const cmd = getForgeCommand('pr-merge', config);
    expect(cmd).toBe('my-custom-merge $CODEV_PR_NUMBER');
  });

  it('falls back to default when provider does not define concept', () => {
    // github preset uses on-disk scripts, same as defaults
    const config = { provider: 'github' };
    const cmd = getForgeCommand('issue-view', config);
    expect(cmd).toContain(join('scripts', 'forge', 'github', 'issue-view.sh'));
  });

  it('returns null for concepts disabled in provider preset', () => {
    const config = { provider: 'gitlab' };
    // team-activity is null in gitlab preset
    const cmd = getForgeCommand('team-activity', config);
    expect(cmd).toBeNull();
  });

  it('validates unknown provider', () => {
    const results = validateForgeConfig({ provider: 'bitbucket' });
    expect(results[0].status).toBe('unknown_concept');
    expect(results[0].message).toContain('bitbucket');
  });

  it('validates known provider', () => {
    const results = validateForgeConfig({ provider: 'gitlab' });
    expect(results[0].status).toBe('provider');
    expect(results[0].message).toContain('gitlab');
  });

  it('linear provider uses linear scripts for concepts with scripts', () => {
    const config = { provider: 'linear' };
    const cmd = getForgeCommand('issue-view', config);
    expect(cmd).toContain(join('scripts', 'forge', 'linear', 'issue-view.sh'));
  });

  it('linear provider falls through to github default for concepts without scripts', () => {
    const config = { provider: 'linear' };
    const cmd = getForgeCommand('pr-list', config);
    expect(cmd).toContain(join('scripts', 'forge', 'github', 'pr-list.sh'));
  });

  it('linear provider omits (not nulls) concepts without scripts so they fall through', () => {
    const config = { provider: 'linear' };
    const resolutions = resolveAllConcepts(config);
    const prList = resolutions.find(r => r.concept === 'pr-list');
    // pr-list has no linear script — should fall through to default, NOT be disabled
    expect(prList?.source).toBe('default');
    expect(prList?.command).toContain(join('github', 'pr-list.sh'));
  });

  it('linear provider disables explicitly disabled concepts', () => {
    const config = { provider: 'linear' };
    const resolutions = resolveAllConcepts(config);
    const teamActivity = resolutions.find(r => r.concept === 'team-activity');
    expect(teamActivity?.source).toBe('disabled');
    expect(teamActivity?.command).toBeNull();
  });

  it('linear provider falls through to the gh default for pr-create (spec 719)', () => {
    // Linear is a hybrid forge: it owns issues, and every PR concept falls
    // through to the github default. Disabling pr-create here would make Linear
    // the one provider that can merge a PR but not open one — spec 719 fixed
    // `buildPresetFromScripts` precisely so missing PR scripts fall through.
    const config = { provider: 'linear' };
    // getForgeCommand is the resolver porch actually calls to substitute
    // {{pr_create_command}}, so pin it directly, not just the doctor view.
    expect(getForgeCommand('pr-create', config)).toBe(getForgeCommand('pr-create', null));
    const prCreate = resolveAllConcepts(config).find(r => r.concept === 'pr-create');
    expect(prCreate?.source).toBe('default');
    expect(prCreate?.command).toContain(join('github', 'pr-create.sh'));
    expect(prCreate?.executable).toBe('gh');
    // The sibling PR concepts fall through the same way.
    const prMerge = resolveAllConcepts(config).find(r => r.concept === 'pr-merge');
    expect(prMerge?.source).toBe('default');
  });

  it('linear provider leaves no concept unresolvable (hybrid model guard)', () => {
    // Class-level guard for spec 719: issue concepts resolve to linear scripts,
    // every other concept falls through to gh. Only the two concepts linear
    // genuinely cannot serve are disabled, plus overview-bundle (#2017). The
    // GitHub bundle would read issues from GitHub, so a Linear workspace's
    // overview makes its four calls instead. This fails loudly if anyone
    // disables a PR concept again, rather than only catching pr-create by name.
    const resolutions = resolveAllConcepts({ provider: 'linear' });
    const disabled = resolutions.filter(r => r.source === 'disabled').map(r => r.concept);
    expect(disabled.sort()).toEqual(['on-it-timestamps', 'overview-bundle', 'team-activity']);
    expect(resolutions.every(r => r.command !== null)).toBe(false); // the three above
    expect(resolutions.filter(r => r.source !== 'disabled').every(r => r.executable !== null)).toBe(true);
  });

  it('linear provider resolves issue-view as preset', () => {
    const config = { provider: 'linear' };
    const resolutions = resolveAllConcepts(config);
    const issueView = resolutions.find(r => r.concept === 'issue-view');
    expect(issueView?.source).toBe('preset');
    expect(issueView?.command).toContain(join('linear', 'issue-view.sh'));
  });

  // Jira (#1740) is hybrid on the Linear model: issue concepts from acli
  // scripts, every PR concept (pr-create included) on the github default.
  const JIRA_ISSUE_CONCEPTS = [
    'auth-status', 'issue-comment', 'issue-list', 'issue-search', 'issue-view', 'recently-closed', 'user-identity',
  ];

  it('jira is a known provider', () => {
    expect(getKnownProviders()).toContain('jira');
  });

  it('jira provider resolves every issue concept to its acli preset script', () => {
    const resolutions = resolveAllConcepts({ provider: 'jira' });
    for (const concept of JIRA_ISSUE_CONCEPTS) {
      const r = resolutions.find(x => x.concept === concept);
      expect(r?.source, concept).toBe('preset');
      expect(r?.command, concept).toContain(join('scripts', 'forge', 'jira', `${concept}.sh`));
      expect(r?.executable, concept).toBe('acli');
    }
  });

  it('jira provider falls through to the gh default for every PR concept, pr-create included', () => {
    const config = { provider: 'jira' };
    for (const concept of ['pr-create', 'pr-merge', 'pr-list', 'pr-view', 'pr-diff', 'pr-search', 'pr-exists', 'recently-merged']) {
      expect(getForgeCommand(concept, config), concept).toBe(getForgeCommand(concept, null));
    }
  });

  it('jira provider leaves no concept unresolvable (hybrid model guard)', () => {
    const resolutions = resolveAllConcepts({ provider: 'jira' });
    const disabled = resolutions.filter(r => r.source === 'disabled').map(r => r.concept);
    // overview-bundle (#2017): as on linear, the GitHub bundle would read the wrong issues.
    expect(disabled.sort()).toEqual(['on-it-timestamps', 'overview-bundle', 'team-activity']);
    const preset = resolutions.filter(r => r.source === 'preset').map(r => r.concept);
    expect(preset.sort()).toEqual([...JIRA_ISSUE_CONCEPTS].sort());
  });
});

describe('isHybridProvider (#1740)', () => {
  it('is true for the issue-only providers, whose PR concepts run gh', () => {
    expect(isHybridProvider('linear')).toBe(true);
    expect(isHybridProvider('jira')).toBe(true);
    expect(isHybridProvider('Jira')).toBe(true);
  });

  it('is false for full forges and for no provider', () => {
    for (const p of ['github', 'gitlab', 'gitea']) expect(isHybridProvider(p), p).toBe(false);
    expect(isHybridProvider(undefined)).toBe(false);
  });
});

describe('resolveIssueIdKind (#1740)', () => {
  it('reports numbers for the full forges, including the github default', () => {
    expect(resolveIssueIdKind(null)).toBe('number');
    expect(resolveIssueIdKind({})).toBe('number');
    expect(resolveIssueIdKind({ provider: 'gitlab' })).toBe('number');
    expect(resolveIssueIdKind({ provider: 'gitea' })).toBe('number');
  });

  it('reports keys for the trackers', () => {
    expect(resolveIssueIdKind({ provider: 'jira' })).toBe('key');
    expect(resolveIssueIdKind({ provider: 'linear' })).toBe('key');
  });

  it('reports nothing when an issue concept is overridden by hand', () => {
    // The interim Jira wiring: provider unset, issue concepts overridden.
    expect(resolveIssueIdKind({ 'issue-view': 'my-jira-view' })).toBeUndefined();
    expect(resolveIssueIdKind({ provider: 'jira', 'issue-list': 'my-list' })).toBeUndefined();
  });

  it('ignores PR-concept overrides and disabled issue concepts', () => {
    expect(resolveIssueIdKind({ 'pr-list': 'my-pr-list' })).toBe('number');
    expect(resolveIssueIdKind({ provider: 'jira', 'issue-search': null })).toBe('key');
  });

  it('reports nothing for an unknown provider', () => {
    expect(resolveIssueIdKind({ provider: 'bitbucket' })).toBeUndefined();
  });
});

// =============================================================================
// Graceful degradation (no gh CLI)
// =============================================================================

describe('graceful degradation when command not found', () => {
  it('executeForgeCommand returns null when command fails', async () => {
    // Use a command that doesn't exist — simulates "no gh installed"
    const result = await executeForgeCommand('issue-view', {
      CODEV_ISSUE_ID: '42',
    }, {
      forgeConfig: { 'issue-view': 'nonexistent-cli-tool-that-does-not-exist view 42' },
    });
    expect(result).toBeNull();
  });

  it('executeForgeCommandSync returns null when command fails', () => {
    const result = executeForgeCommandSync('issue-view', {
      CODEV_ISSUE_ID: '42',
    }, {
      forgeConfig: { 'issue-view': 'nonexistent-cli-tool-that-does-not-exist view 42' },
    });
    expect(result).toBeNull();
  });

  it('disabled concepts return null immediately without executing', async () => {
    const result = await executeForgeCommand('team-activity', {}, {
      forgeConfig: { 'team-activity': null },
    });
    expect(result).toBeNull();
  });
});

// =============================================================================
// resolveAllConcepts (for codev doctor full reporting)
// =============================================================================

describe('resolveAllConcepts', () => {
  it('returns all 21 concepts with default source when no config', () => {
    const resolutions = resolveAllConcepts();
    expect(resolutions).toHaveLength(21);
    expect(resolutions.every(r => r.source === 'default')).toBe(true);
    expect(resolutions.every(r => r.executable !== null)).toBe(true);
  });

  it('marks overridden concepts as override source', () => {
    const config = { 'pr-list': 'my-custom-pr-list' };
    const resolutions = resolveAllConcepts(config);
    const prList = resolutions.find(r => r.concept === 'pr-list');
    expect(prList?.source).toBe('override');
    expect(prList?.executable).toBe('my-custom-pr-list');
  });

  it('marks disabled concepts correctly', () => {
    const config = { 'team-activity': null };
    const resolutions = resolveAllConcepts(config);
    const teamActivity = resolutions.find(r => r.concept === 'team-activity');
    expect(teamActivity?.source).toBe('disabled');
    expect(teamActivity?.command).toBeNull();
  });

  it('marks preset concepts when provider is set', () => {
    const config = { provider: 'gitlab' };
    const resolutions = resolveAllConcepts(config);
    const prMerge = resolutions.find(r => r.concept === 'pr-merge');
    expect(prMerge?.source).toBe('preset');
    expect(prMerge?.executable).toBe('glab');
  });

  it('marks preset-disabled concepts as disabled', () => {
    const config = { provider: 'gitlab' };
    const resolutions = resolveAllConcepts(config);
    const teamActivity = resolutions.find(r => r.concept === 'team-activity');
    expect(teamActivity?.source).toBe('disabled');
  });

  it('override takes precedence over preset', () => {
    const config = { provider: 'gitlab', 'pr-merge': 'my-merge-cmd' };
    const resolutions = resolveAllConcepts(config);
    const prMerge = resolutions.find(r => r.concept === 'pr-merge');
    expect(prMerge?.source).toBe('override');
    expect(prMerge?.command).toBe('my-merge-cmd');
  });

  it('extracts executable from shell conditionals', () => {
    const resolutions = resolveAllConcepts();
    const recentlyClosed = resolutions.find(r => r.concept === 'recently-closed');
    // Default command is: if [ -n "$CODEV_SINCE_DATE" ]; then gh issue list ...
    expect(recentlyClosed?.executable).toBe('gh');
  });

  it.each(['dot-source.sh', 'source-keyword.sh'])(
    'skips `.`/`source` when a script opens by sourcing a helper (%s)',
    (script) => {
      // #1146's read scripts open with `. "$(dirname "$0")/_lib.sh"`. Without
      // treating `.`/`source` as builtins, this reports the executable as "."
      // (or "source") and `codev doctor` warns that's missing from PATH,
      // instead of naming the real CLI the script actually needs.
      const config = { 'issue-view': join(MOCK_SCRIPTS_DIR, script) };
      const resolutions = resolveAllConcepts(config);
      const issueView = resolutions.find(r => r.concept === 'issue-view');
      expect(issueView?.executable).toBe('gh');
    },
  );

  // SHELL_BUILTINS governs the *inline-command* branch too, not just the
  // script-file branch above — so adding `.`/`source` to that list changed
  // behavior for inline user overrides as well. Pinned here because that half
  // of the change was otherwise untested.
  it.each([
    '. /etc/forge/env.sh; gh issue view "$1"',
    'source /etc/forge/env.sh; gh issue view "$1"',
  ])('scans past `.`/`source` to the real CLI in an inline command (%s)', (command) => {
    // Both branches must agree. Returning null here would make doctor print a
    // ✓ for this override without ever checking that `gh` is installed, since
    // it treats a null executable as "nothing to check".
    const config = { 'issue-view': command };
    const issueView = resolveAllConcepts(config).find(r => r.concept === 'issue-view');
    expect(issueView?.source).toBe('override');
    expect(issueView?.command).toBe(command);
    expect(issueView?.executable).toBe('gh');
  });

  it('returns null for an inline command that is only builtins', () => {
    // Nothing to check is the right answer when there genuinely is no CLI.
    const config = { 'issue-view': 'set -e; export FOO=1' };
    const issueView = resolveAllConcepts(config).find(r => r.concept === 'issue-view');
    expect(issueView?.executable).toBeNull();
  });

  it('still reports a relative script path, which only starts with a dot', () => {
    // `.` is skipped as a builtin only when it *is* the whole token — a
    // `./tool` override must still be reported as the executable to check.
    const config = { 'issue-view': './bin/my-forge issue view "$1"' };
    const issueView = resolveAllConcepts(config).find(r => r.concept === 'issue-view');
    expect(issueView?.executable).toBe('./bin/my-forge');
  });
});

// =============================================================================
// #1645: failures keep their stderr/exit code; budgets key by resolved backend
// =============================================================================

describe('executeForgeCommandDetailed (#1645)', () => {
  const SCRIPT = join(MOCK_SCRIPTS_DIR, 'rate-limited.sh');
  beforeAll(() => {
    writeFileSync(SCRIPT, '#!/bin/sh\necho "gh: API rate limit already exceeded for user ID 1" >&2\nexit 1\n');
    chmodSync(SCRIPT, 0o755);
  });

  it('surfaces stderr and the exit code of a failing concept', async () => {
    const result = await executeForgeCommandDetailed('issue-view', {}, { forgeConfig: { 'issue-view': SCRIPT } });
    expect(result.data).toBeNull();
    expect(result.error?.exitCode).toBe(1);
    expect(result.error?.stderr).toContain('rate limit already exceeded');
  });

  it('reports a disabled concept as an error without executing', async () => {
    const result = await executeForgeCommandDetailed('issue-view', {}, { forgeConfig: { 'issue-view': null } });
    expect(result).toEqual({ data: null, error: { message: expect.stringContaining('disabled'), stderr: '', exitCode: null, timedOut: false } });
  });

  it('reports a malformed .codev/config.json as an error instead of rejecting', async () => {
    const broken = join(TEST_DIR, 'broken-config');
    mkdirSync(join(broken, '.codev'), { recursive: true });
    writeFileSync(join(broken, '.codev', 'config.json'), '{ not json');
    await expect(executeForgeCommandDetailed('pr-list', {}, { workspaceRoot: broken })).resolves.toMatchObject({ data: null });
  });
});

describe('resolveForgeBackend (#1645)', () => {
  it('keys the github default scripts by their CLI, gh', () => {
    expect(resolveForgeBackend('pr-list', { forgeConfig: null })).toBe('gh');
    expect(resolveForgeBackend('user-identity', { forgeConfig: null })).toBe('gh');
  });

  it("keys a Linear workspace's pr-list (falls through to github) by gh, and its issue-list by provider", () => {
    expect(resolveForgeBackend('pr-list', { forgeConfig: { provider: 'linear' } })).toBe('gh');
    expect(resolveForgeBackend('issue-list', { forgeConfig: { provider: 'linear' } })).toBe('linear');
  });

  it("keys a Jira workspace's issue concepts by acli and its PR concepts by gh (#1740)", () => {
    expect(resolveForgeBackend('issue-list', { forgeConfig: { provider: 'jira' } })).toBe('acli');
    expect(resolveForgeBackend('pr-list', { forgeConfig: { provider: 'jira' } })).toBe('gh');
  });

  it('keys an absolute CLI path like the bare command, lowercased', () => {
    expect(resolveForgeBackend('pr-list', { forgeConfig: { 'pr-list': '/usr/local/bin/GH pr list --json number' } })).toBe('gh');
  });

  it('keys generic transports and custom script paths by provider', () => {
    expect(resolveForgeBackend('pr-list', { forgeConfig: { provider: 'gitlab', 'pr-list': 'curl -s https://forge.example/prs' } })).toBe('gitlab');
    expect(resolveForgeBackend('pr-list', { forgeConfig: { 'pr-list': '/home/me/my-forge-script' } })).toBe('github');
  });

  it('returns null for a disabled concept', () => {
    expect(resolveForgeBackend('pr-list', { forgeConfig: { 'pr-list': null } })).toBeNull();
  });
});

describe('shipped provider scripts declare their executable (#1645)', () => {
  const BUILTINS = new Set(['set', 'if', 'case', 'echo', 'printf', 'test', '[', 'exit', 'export', 'local', '.', 'source']);

  it('no built-in provider resolves a concept to a shell builtin', () => {
    for (const provider of getKnownProviders()) {
      for (const r of resolveAllConcepts({ provider })) {
        if (r.command === null) continue;
        expect(r.executable, `${provider}/${r.concept} resolved to '${r.executable}'`).not.toBeNull();
        expect(BUILTINS.has(r.executable as string), `${provider}/${r.concept} resolved to builtin '${r.executable}'`).toBe(false);
      }
    }
  });
});

describe('validateForgeConfig provider settings (#1740)', () => {
  it('accepts a provider setting when that provider is configured', () => {
    const results = validateForgeConfig({ provider: 'jira', 'jira-site': 'https://x.atlassian.net', 'jira-project': 'ENG' });
    expect(results.filter(r => r.status === 'unknown_concept')).toEqual([]);
    expect(validateForgeConfig({ provider: 'linear', 'linear-team': 'ENG' }).filter(r => r.status === 'unknown_concept')).toEqual([]);
  });

  it('flags a provider setting under a different provider', () => {
    const r = validateForgeConfig({ provider: 'github', 'jira-site': 'x' }).find(x => x.concept === 'jira-site');
    expect(r?.status).toBe('unknown_concept');
    expect(r?.message).toContain("only applies to provider 'jira'");
  });

  it('still flags a typo as an unknown concept', () => {
    const r = validateForgeConfig({ provider: 'jira', 'jira-sitee': 'x' }).find(x => x.concept === 'jira-sitee');
    expect(r?.message).toContain('is not a known forge concept');
  });
});

// =============================================================================
// overview-bundle concept and the overview path decision (#2017)
// =============================================================================

describe('overview-bundle concept (#2017)', () => {
  it('defaults to the github script on github and on a config-less workspace', () => {
    const script = join('scripts', 'forge', 'github', 'overview-bundle.sh');
    expect(getDefaultCommand('overview-bundle')).toContain(script);
    expect(getForgeCommand('overview-bundle', null)).toContain(script);
    expect(getForgeCommand('overview-bundle', { provider: 'github' })).toContain(script);
  });

  it.each(['gitlab', 'gitea', 'linear', 'jira'])('is disabled on the %s preset, never falling through to gh', (provider) => {
    expect(getForgeCommand('overview-bundle', { provider })).toBeNull();
    const row = resolveAllConcepts({ provider }).find((r) => r.concept === 'overview-bundle');
    expect(row?.source).toBe('disabled');
  });

  it('honours a project override on any provider', () => {
    expect(getForgeCommand('overview-bundle', { provider: 'gitlab', 'overview-bundle': './my-bundle.sh' })).toBe('./my-bundle.sh');
  });

  it('the github script declares gh as its executable', () => {
    // Without the `# forge-executable: gh` line, doctor's heuristic would report `echo`.
    const row = resolveAllConcepts({ provider: 'github' }).find((r) => r.concept === 'overview-bundle');
    expect(row?.executable).toBe('gh');
  });

  it.skipIf(process.platform === 'win32')('the github script is committed executable', () => {
    expect(statSync(getDefaultCommand('overview-bundle') as string).mode & 0o111).not.toBe(0);
  });
});

describe('resolveOverviewPath (#2017, spec Decision 2)', () => {
  it('names the four constituents', () => {
    expect([...OVERVIEW_BUNDLE_CONSTITUENTS]).toEqual(['pr-list', 'issue-list', 'recently-closed', 'recently-merged']);
  });

  it.each([
    ['no forge config', null],
    ['an empty forge config', {}],
    ['provider github', { provider: 'github' }],
    ['an unrelated setting', { 'team-activity': null }],
  ])('takes the bundle with %s', (_label, config) => {
    expect(resolveOverviewPath(config as Record<string, string | null> | null)).toEqual({ mode: 'bundle' });
  });

  it.each(['gitlab', 'gitea', 'linear', 'jira'])('takes four calls on the %s preset', (provider) => {
    expect(resolveOverviewPath({ provider })).toEqual({
      mode: 'four-calls',
      reason: `overview-bundle not implemented by provider ${provider}`,
      calls: 4,
    });
  });

  it('takes four calls when the project disables overview-bundle', () => {
    expect(resolveOverviewPath({ 'overview-bundle': null })).toEqual({
      mode: 'four-calls',
      reason: 'overview-bundle disabled in project config',
      calls: 4,
    });
  });

  it('takes four calls when a constituent is overridden, naming it', () => {
    expect(resolveOverviewPath({ 'issue-list': 'my-issues' })).toEqual({
      mode: 'four-calls',
      reason: 'issue-list customised in project config',
      calls: 4,
    });
  });

  it('counts only the constituents still enabled when one is disabled', () => {
    expect(resolveOverviewPath({ 'recently-merged': null })).toEqual({
      mode: 'four-calls',
      reason: 'recently-merged customised in project config',
      calls: 3,
    });
  });

  it('takes the bundle when the project supplies its own, whatever else it customises', () => {
    expect(resolveOverviewPath({ 'overview-bundle': './b.sh', 'issue-list': 'my-issues' })).toEqual({ mode: 'bundle' });
    expect(resolveOverviewPath({ provider: 'gitlab', 'overview-bundle': './b.sh' })).toEqual({ mode: 'bundle' });
  });
});
