# Testing Guide

Procedures for testing Codev changes locally before publishing or claiming a fix works.

## Local Testing (Without Publishing)

See the **Local Build Testing** section in `CLAUDE.md` for the build/install procedure. Key points:
- Build and pack **before** stopping Tower to minimize downtime
- Do NOT use `npm link` — it breaks global installs

## Signals in unit tests

The unit suite replaces `process.kill` (`packages/codev/vitest-signal-guard.ts`, #2221): a signal to a
process the test did not start is not sent, and the test fails naming the id and the caller. Never put
a made-up process id where code under test may signal it: on the machine running the suite it is
someone's. Use the id of a child the test spawned, or stub `process.kill`. The test process itself
counts as foreign too (`process.kill(process.pid, …)`). A liveness probe (signal 0) goes through.

## Temp folders in tests

Every vitest and Playwright config loads `scripts/test-run-temp.mjs` first (#2293). It makes one folder
per run, `codev-run-<pid>-XXXXXX` (under `/tmp` on POSIX, the host's temp directory on Windows), points
`TMPDIR`, `TEMP` and `TMP` at it, and removes it as the run's main process exits. So a test may leave
what it makes under `os.tmpdir()`, and must not write to `/tmp` by name, or start a process without the
run's `TMPDIR`: CI's unit, Tower and CLI jobs fail when a run leaves an entry in the temp directory.

- Don't remove temp folders in a `process.on('exit')` hook in a worker: vitest ends every worker with
  SIGTERM, so the hook never runs.
- A Unix socket's directory goes under `socketTempRoot()`, with a prefix of at most 18 characters
  (`bugfix-2293-run-temp.test.ts` checks it).
- A `codev-run-<pid>-*` folder is in use while process `<pid>` runs. Once it does not, the folder was left
  by a run killed outright, and the next run removes it.

## UI Testing with Playwright

**IMPORTANT**: When making changes to UI code (tower, dashboard, terminal), you MUST test using Playwright before claiming the fix works. Do NOT rely solely on curl/API tests - they don't catch UI-level bugs.

**Default to headless mode** for automated testing:

```javascript
const browser = await chromium.launch({ headless: true });
```

**Test the actual user flow**, not just the API, and against a throwaway Tower, never the real one on
port 4100. The Playwright suites in `packages/codev/src/agent-farm/__tests__/e2e/` start one:

```bash
# From packages/codev; TOWER_TEST_PORT is the throwaway Tower's port
TOWER_TEST_PORT=14103 npx playwright test --config playwright.machine-manager.config.ts spec-2045-machine-view
```

A Playwright Tower is not "under test" (`isUnderTest()` is false there), so every Tower webServer in
a Playwright config sets `CODEV_TOWER_USAGE_HOME` (`e2e/usage-home-env.ts`): without it Tower's
quota and session-record readers would read the real home directory and Keychain and call the real
Claude usage endpoint. `spec-2093-playwright-isolation.test.ts` fails on a config that leaves it out.
Give it an absolute path: `emptyUsageHome()` refuses an empty or relative one, and Tower reads
nothing at all when the variable is set but empty.

Example test pattern (the landing page's Workspaces tab: start a stopped workspace):
```javascript
const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();

  // A throwaway Tower, as above.
  await page.goto(`http://localhost:${process.env.TOWER_TEST_PORT}/`);
  // The tree is on the Workspaces tab.
  await page.getByRole('tab', { name: /^Workspaces\b/ }).click();
  const tree = page.getByRole('treegrid', { name: 'Workspaces' });
  const row = tree.getByRole('row', { name: 'my-project', exact: true });
  await row.getByRole('button', { name: 'Start my-project' }).click();

  // A refused start is reported on its row
  const refusal = row.getByRole('alert');
  if (await refusal.count()) {
    console.error('ERROR:', await refusal.textContent());
    process.exit(1);
  }

  // Take screenshot for verification
  await page.screenshot({ path: '/tmp/test-result.png' });
  await browser.close();
})();
```

**When to use headed mode**: Only for debugging when you need to see what's happening visually. Add `{ headless: false }` temporarily.

### The conversation view (Spec 2136)

Its page scenarios are written once, in `apps/web/playwright/conversation/*.scenarios.ts`, against two
driver interfaces (`driver.ts`). They run twice:

- **On every PR**, against apps/web's stub Tower (`playwright/fixture/`), in Chromium:
  `CI=1 pnpm exec playwright test --workers=2` from `apps/web`. `CONVERSATION_ALL_BROWSERS=1` adds
  Firefox and WebKit (the nightly run does).
- **Nightly**, against two real scratch Towers through the Codev Cloud prefix stand-in
  (`e2e/spec-2136-conversation.test.ts`, drivers in `e2e/conversation-tower-driver.ts`). One Tower runs
  on `TOWER_TEST_PORT`, the other on the next port with live extraction off. Each agent is an echo
  stub named `claude` or `codex`; its record is written into the Tower's scratch HOME, and a reply in
  progress is drawn into its terminal as Claude Code draws one:

```bash
# From packages/codev, after a build; neither port may be 4100
TOWER_TEST_PORT=14104 npx playwright test --config playwright.conversation.config.ts
# SC1.26's screenshots (1280×800 and 390×844) into a folder:
CONVERSATION_SCREENSHOTS=/tmp/cv-shots TOWER_TEST_PORT=14104 npx playwright test --config playwright.conversation.config.ts -g SC1.26
```

Spec 2141's box (typing and Stop) has its scenarios in `input.scenarios.ts` and `channel.scenarios.ts`,
run the same two ways: against the stub Tower on every PR (`playwright/conversation-input.spec.ts`), and
nightly through the prefix stand-in on the main scratch Tower (`e2e/spec-2141-input.test.ts`, driver in
`e2e/conversation-input-driver.ts`). There the agent is a stand-in `claude` (`e2e/claude-stand-in.ts`, run
by tsx) that draws Claude Code's screen with step 1's `ClaudeScreen`, takes keys as Claude Code does
(typed text, a bracketed paste and its placeholder, LF as a new line, Enter, Esc with the interrupt row or
the hand-back, Ctrl+U), and is told what to draw through a commands file; Tower decides every line and
key from that screen. The stand-in proxy delays, resets and closes the terminal's socket for the network
scenarios (`delaySockets`, `dropSockets`, `closeSockets`). A scenario that scripts a Tower answer no screen
gives is listed, with its reason, in the suite's `FIXTURE_ONLY`; the real refusals have tests of their
own there. `CONVERSATION_EVIDENCE=<dir>` adds SC2.6's key-to-paint measurement:

```bash
TOWER_TEST_PORT=14104 npx playwright test --config playwright.conversation.config.ts spec-2141-input
```

Neither runs Claude Code. What the view relies on in Claude Code's records and screen is checked
against the real thing by `pnpm claude-contract-check` (packages/codev, after `pnpm build`), which runs a few `haiku`
turns on a scratch Tower with the person's own sign-in; since Spec 2141 it also sends lines and keys
through the page's own frames (detail 11's framing, Stop and the hand-back, the safe menu commands), and
since Spec 2337 a line with an image. The RELEASE protocol runs it before each release; `--evidence` adds
the review's timing measurements.

`pnpm claude-image-session` (packages/codev, after `pnpm build`) sends images from the page itself, at phone
width through the prefix stand-in, to a real Claude Code (`haiku`) on a scratch Tower, and checks that its
replies say what is in them (Spec 2337, SC12). It is run by hand, when the way images reach Claude Code
changes. Both scripts take `--stand-in`, which runs all of it against a scripted stand-in, with no session
and no sign-in: run that first, so that a real run never stops on the script itself. Both stop, with no
further key, at a usage or limit, account, sign-in or update notice anywhere on Claude Code's screen
(`scripts/lib/screen-notices.mts`): a real run spends the person's own usage, under their own account.

Spec 2410's Codex tabs have their scenarios in `codex.scenarios.ts`, run against the stub Tower on every PR
(`playwright/conversation-codex.spec.ts`) and, for SC-PAGE-4, nightly on a real scratch Tower
(`e2e/spec-2136-conversation.test.ts`): its Codex builder is a stand-in that reports as Codev's reporter
would, its record a rollout written under the scratch HOME's `.codex`. Nothing runs Codex. What the view
relies on in Codex's records and hooks is checked against a real session only on the architect's word
(spec R13), with Codex's format check on the session's records and the scratch Tower's log, run with
`CODEV_DEBUG` so it logs each report it receives:

```bash
# From the repository root, after a build
node scripts/codex-format-check.mjs --record <rollout.jsonl> --codex-home <scratch CODEX_HOME> \
  --posts <scratch Tower log> --codex-features <file> --codex-help <file> --mark <codex-trust-mark.json>
```

### The Tower page's notifications (Spec 2296)

`e2e/spec-2296-notifications.test.ts` runs in **full Chromium** (`channel: 'chromium'`), through a config
of its own: the headless shell the other suites use reports every notification permission as `denied`,
also when it is granted, while full Chromium shows a real notification and fires its `show` and `close`
events. Its Tower (`e2e/notifications-tower.ts`) has a stand-in Machine Manager named `claude`, drawn at
a ready prompt, so the inbox's gate delivers it the messages of changes; a test makes it run the built
`afx` (`afx:<JSON array>` in its `stub-command` file), as the real one would. Each test clears the
notification limit and the browsers in that Tower's database first. The page's `Notification` is
wrapped only to record what was made; a press is a `click` event sent to the real one.

```bash
# From packages/codev, after a build; not 4100. CI's dashboard-e2e.yml installs full Chromium's system
# libraries (playwright install-deps chromium) in a step of their own just before it.
TOWER_TEST_PORT=14108 npx playwright test --config playwright.notifications.config.ts
# The whole path alone: a rule, a request answered, the Machine Manager's afx notify, the press
TOWER_TEST_PORT=14108 npx playwright test --config playwright.notifications.config.ts -g 'the whole path'
```

The Machine Manager's side without a browser is `spec-2296-manager-told.e2e.test.ts` (vitest e2e: a
trial Tower, a workspace's file edited by hand, the held message, its delivery, `afx notify` from the
stand-in's terminal; POSIX only for the parts that need the gate).

## Tower/Agent Farm Regression Prevention

**CRITICAL PRINCIPLE**: Never claim a fix works without actually testing it.

The Tower Single Daemon architecture (Spec 0090) has state management complexity that unit tests don't catch. Before claiming any Tower/Agent Farm change works:

1. **Build, install, restart**: Follow the Local Build Testing procedure in `CLAUDE.md`
3. **Test the actual scenario**: Use Playwright or manual testing to verify the specific bug/feature
4. **Verify multi-project scenarios**: If touching project management, test with 2+ projects

### Known Regression Patterns

| Pattern | Root Cause | How to Test |
|---------|------------|-------------|
| Second dashboard kills first | WebSocket cleanup on disconnect | Activate 2 projects, verify both stay active |
| Project shows inactive | projectTerminals Map not updated | Check `curl localhost:4100/api/projects` |
| Terminal shows blinking cursor only | Command parsing (string vs args) | Verify terminal shows actual output |
| File view broken | React route handling | Navigate to `/project/enc/` paths |

### State Split Awareness

The Tower has TWO sources of truth that can diverge:
- **SQLite (global.db)**: Persistent port allocations
- **In-memory (projectTerminals)**: Runtime terminal state

Changes to either must consider the other. See `codev/resources/arch.md` for details.
