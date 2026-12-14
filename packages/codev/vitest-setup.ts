/**
 * Global test harness — sandboxes every user-global side effect a suite can
 * reach (#1323). Wired into all three vitest configs via `setupFiles`.
 *
 * Three escapes motivated this file:
 *
 *  1. Any test that reached the gemini consult lane without pinning
 *     `CODEV_AGY_BIN` resolved the developer's REAL `agy` binary and spawned it.
 *     With agy's login lapsed that is one browser window per spawn — the #1077
 *     forkbomb, back through the test path that PR #1250 explicitly scoped out.
 *  2. In-process tests ran under the developer's real `HOME`, so every
 *     `recordMetrics()` call appended junk rows (with temp-dir workspace paths)
 *     to the real `~/.codev/metrics.db`, silently skewing `consult stats`.
 *  3. Suites reaching core auth read AND created the developer's real
 *     `~/.agent-farm/local-key` (#1597) — see the `CODEV_AGENT_FARM_DIR` pin
 *     below.
 *  4. A module this file imports came to import codev-core (Spec 2041), which
 *     then read the directory before the pin was set: tests overwrote and deleted
 *     the real `cloud-config.json`. The guard after the pin stops every test
 *     whenever the directory a test would use is the real one.
 *
 * Both are failures of *omission*: safety depended on each test remembering to
 * opt out. This harness inverts that — the sandbox is on by default and a test
 * must opt in, explicitly and by name, to touch the real thing.
 *
 * Subprocess coverage is free: the CLI helpers spawn `codev` / `consult` with
 * `{ ...process.env }`, so children inherit these pins. The complementary guards
 * in `src/lib/test-env.ts` catch anything that still slips past.
 */

import { beforeAll, beforeEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { realAgyOptIn, realClaudeOptIn, runTestResets } from './src/lib/test-env.js';
import { npmCmdShim } from './src/__tests__/helpers/npm-cmd-shim.js';
import { writeShScript } from './src/__tests__/helpers/warm-executables.js';
import { BUILDER_WORKTREE_ENV, TOWER_PORT_ENV } from './src/lib/agent-env.js';
import { SHELLPER_SESSION_ENV } from './src/terminal/shellper-endpoint.js';
import { MACHINE_MANAGER_ENV } from './src/agent-farm/utils/machine-manager-identity.js';
// Imports Node built-ins only. Nothing this file imports may import @cluesmith/codev-core: static
// imports run before this file's body, so codev-core would read CODEV_AGENT_FARM_DIR before the pin
// below sets it (the Spec 2041 incident). The guard below names any such chain.
import { CORE_PACKAGE, agentFarmGuardError, importChainTo, realAgentFarmDir } from './src/__tests__/helpers/agent-farm-guard.js';

/**
 * Stand-in for the Antigravity CLI: no network, no browser tab, no OAuth. It
 * answers `--version` (so `agyRespondsToVersion` accepts it) and appends its
 * argv to `$CODEV_TEST_AGY_LOG` when set — the hook the isolation canary uses to
 * prove that no suite invoked the real binary.
 */
const FAKE_AGY = `#!/bin/sh
# Fake agy installed by the Codev vitest harness (#1323). See vitest-setup.ts.
if [ -n "$CODEV_TEST_AGY_LOG" ]; then
  printf '%s\\n' "fake-agy $*" >> "$CODEV_TEST_AGY_LOG"
fi
case "$1" in
  --version) echo "codev-fake-agy 0.0.0" ;;
  *) echo "VERDICT: COMMENT" ;;
esac
exit 0
`;

/**
 * Stand-in for the `claude` CLI (#1912): no model call, no subscription spend. It
 * answers `--version` above the lane's floor, `auth status --json` as logged in,
 * and a print-mode review with a minimal successful stream-json transcript (an
 * init event listing only Read/Glob/Grep, one assistant text block carrying a
 * VERDICT, and a result event), so suites that reach the claude lane in-process
 * run against this rather than the real CLI. Tests that need to vary or record
 * the CLI's behaviour use `src/__tests__/helpers/stub-claude.ts` instead.
 *
 * A launch without `-p` is an interactive session (`codev update`'s conflict merge,
 * #1922): it appends its argv to `$CODEV_TEST_CLAUDE_LOG` when set and exits at once,
 * since an interactive session's stdin never ends under the runner.
 */
const FAKE_CLAUDE_EVENTS = [
  { type: 'system', subtype: 'init', tools: ['Glob', 'Grep', 'Read'], mcp_servers: [], model: 'claude-opus-5' },
  {
    type: 'assistant',
    message: { content: [{ type: 'text', text: '---\nVERDICT: COMMENT\nSUMMARY: fake claude (vitest harness)\nCONFIDENCE: LOW\n---\n' }] },
  },
  {
    type: 'result', subtype: 'success', is_error: false, result: 'VERDICT: COMMENT',
    usage: { input_tokens: 1, cache_read_input_tokens: 0, output_tokens: 1 }, total_cost_usd: 0,
  },
];
const FAKE_CLAUDE_STREAM = FAKE_CLAUDE_EVENTS.map((event) => `printf '%s\\n' '${JSON.stringify(event)}'`).join('\n');

const FAKE_CLAUDE = `#!/bin/sh
# Fake claude installed by the Codev vitest harness (#1912). See vitest-setup.ts.
case "$1" in
  --version) echo "2.1.326 (Claude Code)"; exit 0 ;;
  auth) echo '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","subscriptionType":"max"}'; exit 0 ;;
esac
print_mode=
for arg in "$@"; do
  case "$arg" in -p|--print) print_mode=1 ;; esac
done
if [ -z "$print_mode" ]; then
  if [ -n "$CODEV_TEST_CLAUDE_LOG" ]; then
    printf '%s\\n' "fake-claude-interactive $*" >> "$CODEV_TEST_CLAUDE_LOG"
  fi
  exit 0
fi
cat > /dev/null
${FAKE_CLAUDE_STREAM}
exit 0
`;

/**
 * The same fake for native Windows (Spec 1658, M16), which cannot run a `#!/bin/sh` script: the
 * npm-shaped `claude.cmd` for this script, answering exactly as FAKE_CLAUDE does.
 */
const FAKE_CLAUDE_NODE = `// Fake claude installed by the Codev vitest harness (#1912, Spec 1658). See vitest-setup.ts.
const arg = process.argv[2];
if (arg === '--version') { console.log('2.1.326 (Claude Code)'); process.exit(0); }
if (arg === 'auth') { console.log('{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","subscriptionType":"max"}'); process.exit(0); }
if (!process.argv.slice(2).some((a) => a === '-p' || a === '--print')) {
  if (process.env.CODEV_TEST_CLAUDE_LOG) {
    require('fs').appendFileSync(process.env.CODEV_TEST_CLAUDE_LOG, 'fake-claude-interactive ' + process.argv.slice(2).join(' ') + '\\n');
  }
  process.exit(0);
}
process.stdin.resume();
process.stdin.on('data', () => {});
process.stdin.on('end', () => {
  for (const event of ${JSON.stringify(FAKE_CLAUDE_EVENTS)}) console.log(JSON.stringify(event));
  process.exit(0);
});
`;

/**
 * setupFiles re-executes for every test file. Under vitest's default `isolate: true`
 * each file gets its own fork, but with `isolate: false` one process runs many files,
 * and a sandbox (and exit hook) per file would mean hundreds of temp dirs and
 * listeners on the same emitter — enough to trip Node's MaxListenersExceededWarning.
 * Cache on globalThis so the setup is genuinely one-shot per process.
 */
const SANDBOX_KEY = '__codevTestSandbox1323';
const g = globalThis as Record<string, unknown>;
const firstRun = typeof g[SANDBOX_KEY] !== 'string';
if (firstRun) g[SANDBOX_KEY] = mkdtempSync(join(tmpdir(), 'codev-test-sandbox-'));
const sandbox = g[SANDBOX_KEY] as string;

// The developer's real Agent Farm directory, taken once per process, before any test can change
// HOME: the guard below compares against it.
const REAL_AGENT_FARM_KEY = '__codevRealAgentFarmDir2041';
if (typeof g[REAL_AGENT_FARM_KEY] !== 'string') g[REAL_AGENT_FARM_KEY] = realAgentFarmDir();
const realDir = g[REAL_AGENT_FARM_KEY] as string;

// Pin the gemini lane to a fake binary. Unconditional by design: a shell that
// already exports CODEV_AGY_BIN must not be able to feed the real CLI back into
// the suites. CODEV_ALLOW_REAL_AGY is the single, named way through.
if (!realAgyOptIn()) {
  const fakeAgy = join(sandbox, 'agy');
  writeShScript(fakeAgy, FAKE_AGY);
  process.env.CODEV_AGY_BIN = fakeAgy;
}

// Pin the claude lane to a fake binary, unconditionally, for the same reason as
// agy: a shell that exports CODEV_CLAUDE_BIN must not feed the real CLI back into
// the suites. CODEV_ALLOW_REAL_CLAUDE is the single, named way through.
if (!realClaudeOptIn()) {
  if (process.platform === 'win32') {
    writeFileSync(join(sandbox, 'fake-claude.cjs'), FAKE_CLAUDE_NODE);
    const fakeClaude = join(sandbox, 'claude.cmd');
    writeFileSync(fakeClaude, npmCmdShim('fake-claude.cjs'));
    process.env.CODEV_CLAUDE_BIN = fakeClaude;
  } else {
    const fakeClaude = join(sandbox, 'claude');
    writeShScript(fakeClaude, FAKE_CLAUDE);
    process.env.CODEV_CLAUDE_BIN = fakeClaude;
  }
}

// Keep the #1077 auth cache ACTIVE but sandboxed. `agyAuthCacheDisabled()` turns
// itself off under VITEST unless a directory is named, which is what left burst
// protection inert for tests; naming one here restores it without writing into
// the developer's real ~/.cache/codev.
if (!process.env.CODEV_AGY_AUTH_CACHE_DIR) {
  process.env.CODEV_AGY_AUTH_CACHE_DIR = join(sandbox, 'agy-auth-cache');
}

// Mirror the real `~/.codev/metrics.db` layout inside the sandbox so metrics
// writes land here instead of the user-global database.
if (!process.env.CODEV_METRICS_DB) {
  const metricsDir = join(sandbox, '.codev');
  mkdirSync(metricsDir, { recursive: true, mode: 0o700 });
  process.env.CODEV_METRICS_DB = join(metricsDir, 'metrics.db');
}

// Point the whole user-global Agent Farm tree (cloud credentials, `local-key`,
// `global.db`) into the sandbox (#1597). Without this, `ensureLocalKey()` —
// reached in-process via the e2e fetch patch and `towerWsProtocols()`, and by
// any suite touching core auth — read AND created the developer's real
// `~/.agent-farm/local-key`. Auth stays consistent end-to-end because both
// sides derive from the same call: `createIsolatedAgentFarmDir()` seeds each
// spawned test Tower with a copy of whatever key `ensureLocalKey()` resolves
// here. The env var must be set before `@cluesmith/codev-core` is first
// imported (its key path is a module-load const); `setupFiles` order guarantees
// that for `vitest-e2e-setup.ts`. A pre-set value is respected — exporting
// `CODEV_AGENT_FARM_DIR` is the one named way to point suites elsewhere.
if (!process.env.CODEV_AGENT_FARM_DIR) {
  const agentFarmDir = join(sandbox, '.agent-farm');
  mkdirSync(agentFarmDir, { recursive: true, mode: 0o700 });
  process.env.CODEV_AGENT_FARM_DIR = agentFarmDir;
}

// The guard on that directory (Spec 2041 incident). Pinning the variable is not enough: codev-core
// reads it once, when the module is first evaluated, so a module evaluated before the pin keeps
// the real directory whatever the variable says. Every test stops when the directory it would use
// is the real one:
//  - here, at setup: when the variable itself is the real directory, or when this file's own
//    imports reach codev-core (then the constant is already evaluated, and reading it evaluates
//    nothing new);
//  - before each file's hooks and each test: codev-core's constant as the test file holds it.
//    Not read here, where it would be evaluated before a test file's `vi.hoisted` points the
//    variable at its own directory (cloud-config, tower-cloud-cli, bugfix-1871 do).
const SETUP_FILE = fileURLToPath(import.meta.url);
const setupChain = importChainTo(SETUP_FILE, CORE_PACKAGE);
function stopIfRealAgentFarmDir(resolved: string, source: string): void {
  const error = agentFarmGuardError({ resolved, source, realDir, chain: setupChain, root: dirname(SETUP_FILE) });
  if (error) throw error;
}
stopIfRealAgentFarmDir(process.env.CODEV_AGENT_FARM_DIR!, 'CODEV_AGENT_FARM_DIR');
if (setupChain) {
  stopIfRealAgentFarmDir((await import('@cluesmith/codev-core/constants')).AGENT_FARM_DIR, "codev-core's AGENT_FARM_DIR");
}
async function guardAgentFarmDir(): Promise<void> {
  const { AGENT_FARM_DIR } = await import('@cluesmith/codev-core/constants');
  stopIfRealAgentFarmDir(AGENT_FARM_DIR, "codev-core's AGENT_FARM_DIR");
}
beforeAll(guardAgentFarmDir);
beforeEach(guardAgentFarmDir);

// A suite run from inside a builder session inherits that builder's identity
// (`CODEV_BUILDER_WORKTREE`, Issue #1783), which would override every cwd the
// identity tests set up. Tests that exercise it set it themselves.
delete process.env[BUILDER_WORKTREE_ENV];
// The Machine Manager's identity variable (Spec 2041), for the same reason: a suite run from its
// terminal would otherwise be the Machine Manager wherever a test puts it.
delete process.env[MACHINE_MANAGER_ENV];
// The same session also exports its shellper marker and Tower port (#1922). With the
// marker set, `afx tower start` on Windows takes the CIM branch, which no `spawn` mock
// intercepts: the #1691 tests created a real tower-server process. The port aims
// in-process Tower clients at the developer's live Tower.
delete process.env[SHELLPER_SESSION_ENV];
delete process.env[TOWER_PORT_ENV];

if (firstRun) {
  process.on('exit', () => {
    try {
      rmSync(sandbox, { recursive: true, force: true });
    } catch {
      // A sandbox we cannot remove is temp-dir litter, never a failed test run.
    }
  });
}

// Module-level caches (e.g. team-github's origin cache) reset before every test.
beforeEach(() => {
  runTestResets();
});
