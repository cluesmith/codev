# Plan: Conversation view for Codex agents

**Specification**: [codev/specs/2410-conversation-view-for-codex-ag.md](../specs/2410-conversation-view-for-codex-ag.md)

## Executive Summary

The spec's chosen approaches: one definition per harness behind a seam that the shared stream, routes and
reader consume, with Claude Code moved behind it unchanged; Codex's record read from what Codex itself
shows (`event_msg` items by history mode, and call/output `response_item`s in legacy records); the record
found only from the agent's own reports, from a Codex reporter given per launch by `-c` hook declarations
under `--no-daemon`, declared only once Codex has been seen to run them (the trust mark, asked for with
`afx codex-view`); a Codex agent's last record remembered across Tower restarts while its terminal's
process lives.

**Order, as the architect set it.** The seam comes first and record reading second; neither depends on
Codex running. The page and the restart memory follow; they do not depend on it either, and are built
only on the architect's word (asked when phase 2 is done). The reporter and the launch change come after
the early check (spec R12) has run on the owner's word and its findings are in the thread. The format
check, the docs and the real-session check (spec R13) close it. All seven phases are commits in one PR;
phase 1 is two commits (the golden frame test on the unchanged code first, then the refactor).

**What every phase keeps.** No test, script or CI job launches Codex or reads a real Codex home: every
Codex input is a fixture written from the public format, and a stand-in `codex` (a test script on a
temporary `PATH`) wherever a command would run Codex. Tests that need Tower state use a temporary
`CODEV_AGENT_FARM_DIR` (the existing test helpers do); none touches port 4100, the real
`codev/state/pending-decisions.md` or the live Machine Manager. Single test files run at any time; a
whole-suite run is asked of the architect first, one line, then waits for "go".

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "seam", "title": "The harness seam, with Claude Code through it unchanged"},
    {"id": "reading", "title": "Reading Codex's record"},
    {"id": "page", "title": "The Codex tab's view"},
    {"id": "memory", "title": "A Codex agent's record kept across Tower restarts"},
    {"id": "reporter", "title": "Codex's reporter, its trust mark and afx codex-view"},
    {"id": "launch", "title": "Codex agents launched with the reporter"},
    {"id": "check", "title": "Format check, docs and the real-session check"}
  ]
}
```

## Phase Breakdown

### Phase 1: The harness seam, with Claude Code through it unchanged

**Dependencies**: None

#### Objective

Move everything harness-specific in the conversation server behind one definition per harness, with
Claude Code's definition holding exactly today's behaviour, so that a second harness is an addition
(spec R2). No behaviour changes for anyone.

#### Files to Create / Modify

All under `packages/codev/src/agent-farm/servers/conversation/` unless named otherwise.

- **Create** `harnesses/types.ts`: the definition's interface: `id` and display name; the agent kinds it
  serves; `home(env)`; `acceptRecord(path, sessionId, home)` returning a path or a rejection reason;
  optional `discoverRecord(cwd, sessionId, home)` and launch-session use (Claude Code only); optional
  `readHead(firstLine)`; `allowLine(raw, place, head)`, a pure function of one line and the head (no state
  across lines: pairing is the page's, spec R6.4); `versionOf(...)` and `isVerified(version)`; and only
  the server-side flags (interrupt watch, session follow, ask handling). The page-facing capabilities
  (`input`, `asks`, `live`) are read from the types package's harness table (spec R2.3), never held twice.
  The closed unions become harness-supplied: `RecordRejection` (`record-location.ts:26`), `DropReason`
  and `AllowResult`'s drop member (`allowlist.ts:39`, `:53`) become a shared result type whose reason is
  a string each definition names, with Claude Code's existing reason strings unchanged.
- **Create** `harnesses/claude.ts`: Claude Code's definition, wrapping today's functions unchanged
  (`record-location.ts`'s `claudeHome`, `acceptReportedRecord`, `discoverRecord`; `allowlist.ts`'s
  `allowEntry`; `claude-contract-versions.ts`; how today's code takes the version).
- **Create** `harnesses/index.ts`: a registry built from definitions; the lookup by harness id and agent
  kind returns the definition or null (null keeps today's `not-claude-code` refusal).
- **Modify** `stream.ts`: the two `harness !== 'claude'` checks (the hello at line 219 and the session
  check at line 416) and `isClaudeVersionVerified` (line 384) go through the registry, taken from
  `ConversationDeps` (a new `harnesses` field; `claudeHome` becomes the definition's home).
- **Modify** `entries-route.ts` (the check at line 67 and `findSessionRecord` at line 94),
  `session-record.ts` (`findSessionRecord` and `followAgentSession` take the definition),
  `record-reader.ts`: the one `RecordReaderRegistry` (shared by the workspace and machine scopes,
  `tower.ts:277–287`) is no longer built with a `claudeHome`; the definition is passed per
  `acquire(path, sessionId, definition)` and held by each `RecordReader`, so one registry keyed by path
  serves every harness; `allowEntry` (line 627) becomes the definition's `allowLine`; the head line is
  read from offset 0 once per file identity, within the line limit, for a definition with `readHead`, a
  first line not yet complete being waited for like an empty record (a new read direction: today's reads
  go back from the end or on from a cursor); `RecordNotContainedError`'s message (line 122) and the
  misfit log and its once-per-key set (line 853) name the definition's harness. `counters.ts` (line 21,
  `countRejectedRecord` at line 42) and the drop counts (`record-reader.ts:200`) key on the shared reason
  strings.
- **Modify** `tower.ts`: builds the registry with Claude Code's definition and passes it in; the interrupt
  watch (line 158) and the session follow's wiring (line 140) read the definition's flags.
- **Create** `packages/types/src/harnesses.ts` (exported from the package's index): the harness table
  (spec R2.3) the page and Tower both read, holding Claude Code's row only in this phase.
- **Modify** `apps/web/src/components/AgentPane.tsx`: `const claude = harness === 'claude'` (line 146)
  becomes a lookup in the table, and the line channel follows the row's `input`. With only Claude Code
  in the table, nothing changes on any tab.
- **Create** `__tests__/claude-frames-golden.test.ts` and its fixtures (`__tests__/fixtures/golden/`):
  added and committed **first**, on the unchanged code, recording the frames of `hello`, `session`,
  `entries`, `reset`, `misfit` and the entries route for the existing Claude Code fixture records; the
  refactor must leave it passing.
- **Create** `__tests__/harness-seam.test.ts`: a third harness defined in the test alone (a home in a
  temporary folder, a trivial line format, the architect kind), streamed and paged by the shared stream
  and routes through `ConversationDeps`.

#### Deliverables

- [ ] The golden frame test, committed before the refactor and passing on it.
- [ ] The seam and Claude Code's definition; the registry; the types table with Claude Code's row.
- [ ] The test-only third harness.

#### Acceptance Criteria

- [ ] SC-SEAM-1: no existing test file changes in this phase (`git diff --stat` on `__tests__` folders and
      `apps/web/__tests__` shows only added files); every existing conversation test passes, the counters'
      and drop reasons' tests included.
- [ ] One registry serves two definitions at once (a test acquiring a Claude Code record and the
      test-only harness's record from one registry).
- [ ] SC-SEAM-2: `harness-seam.test.ts` passes with no change outside the test.
- [ ] SC-SEAM-3: `claude-frames-golden.test.ts` passes byte for byte after the refactor.
- [ ] SC-SEAM-4: the Codex Machine Manager's refusal and the machine route's tests in `stream.test.ts`
      pass unchanged (a Codex architect or builder is still refused too: no Codex definition yet).
- [ ] `pnpm --filter @cluesmith/codev-types build` and the codev package's type check pass.

#### Test Plan

Single files, as they change: `stream.test.ts`, the record reader's, entries route's and session record's
tests, `line-channel.test.ts`, `agents.test.ts`, `apps/web/__tests__/AgentPane.test.tsx`,
`App.agent-pane-off.test.tsx`; then the two new files. A whole-suite run for the codev package and the
web app at the phase's end, on the architect's "go".

### Phase 2: Reading Codex's record

**Dependencies**: Phase 1

#### Objective

Codex's definition, serving architects and builders: where its records may be (spec R5.2), its head
(R6.2), its allowlist for both history modes (R6.3–R6.9), its versions and runtime fit check (R9.2,
R9.4), and the session taken from reports only (R5.1, R5.3, R5.4). After this phase a Codex architect's
or builder's stream answers `hello` and serves its record from fixture reports; the page still shows no
control for Codex (its row comes in phase 3).

#### Files to Create / Modify

- **Create** `packages/codev/src/agent-farm/utils/codex-home.ts`: `codexHome(env, home)`, moved out of
  `servers/quota/usage-home.ts` (line 137: `CODEX_HOME` when set, else `~/.codex`), which then imports it,
  so Spec 2093's readers and the view resolve one home. (`commands/consult/windows/codex-sandbox.ts:107`
  resolves it a third way, with a trim; it is outside this spec and left as it is.)
- **Create** under `servers/conversation/harnesses/codex/`: `definition.ts` (kinds architect and builder;
  no discovery; no launch session; flags: no interrupt watch, no session follow, no ask handling, no live
  card, no input), `location.ts` (R5.2's acceptance, both name forms, links resolved, refusals counted
  by reason), `head.ts` (R6.2), `allowlist.ts` (R6.1, R6.3–R6.8: the required fields per line and item
  kind, the legacy tool names, calls and outputs as separate entries carrying the call's id for the
  page's pairing, ids by byte offset, cuts through `allowlist.ts`'s `cutUtf8`), `contract-versions.ts`
  (Codex's passed versions, empty). Codex's entries use the existing model's shapes (a call as an
  assistant entry's tool-use block named `codex.…`, an output as a user entry's tool-result block), so
  the page's existing pairing (`apps/web/src/conversation/model/items.ts`, `collectResults`) pairs them.
- **Modify** `harnesses/index.ts` and `tower.ts` (register Codex's definition), `session-record.ts`
  (Codex: the stored report's session and record only).
- **Modify** `packages/types/src/conversation.ts`: the `system` entry's `interrupted` subtype (R8.2), sent
  only by Codex's allowlist.
- **Modify** the existing tests named in spec R2.4 for the server: in `stream.test.ts`, the Codex builder's
  `hello` (lines 402–405) and the entries route's 404 (line 1377) now assert what Codex agents get.
- **Create** `__tests__/fixtures/codex/`: records in both history modes written from the public format,
  with a README naming the Codex source files and the commit they were read at (`93fa3c4`): a full
  conversation per mode, injected context in user and developer roles, unknown line types, `event_msg`
  types and item kinds, each misfit of spec Test Scenario 5, an edited-message second file, and a
  record in the archived and compressed forms for the refusals.
- **Create** `__tests__/codex-allowlist.test.ts`, `__tests__/codex-location.test.ts`,
  `__tests__/codex-stream.test.ts`.

#### Deliverables

- [ ] Codex's definition, location check, head reader, allowlist and versions; the shared Codex home.
- [ ] The interrupt entry in the types package.
- [ ] Fixtures and tests.

#### Acceptance Criteria

- [ ] SC-REC-1 (`codex-location.test.ts`, with real links in a temporary folder).
- [ ] SC-REC-2 and SC-REC-3's server half (`codex-allowlist.test.ts`; SC-REC-2's key walk over every
      entry); a window boundary between a legacy call and its output gives both entries, each in its own
      window; an incomplete first line gives an empty record, not a misfit.
- [ ] SC-REC-4, SC-REC-5 and SC-REC-6 (`codex-stream.test.ts`, reports applied to a store in the test).
- [ ] SC-SEAM-4 still: a Codex Machine Manager refused; the golden test still passes.
- [ ] Spec 2093's Codex readers' tests pass unchanged with the moved home function.

#### Test Plan

Unit tests per module on the fixtures; stream-level tests through `ConversationStreams` with a store and
a temporary Codex home; the existing quota and session-token tests for the moved function.

### Phase 3: The Codex tab's view

**Dependencies**: Phase 2. Built on the architect's word.

#### Objective

The page for Codex tabs (spec R3, R7, R8.4, R10, R11): the control from the harness table, the column,
Codex's tool cards, the state line, the "takes typing in its terminal" line in place of the box, the
waiting card and start-up card with Codex's words, the interrupt marker.

#### Files to Create / Modify

- **Modify** `packages/types/src/harnesses.ts`: Codex's row.
- **Modify** `apps/web/src/components/AgentPane.tsx` (no line channel when `input` is false),
  `apps/web/src/conversation/ConversationView.tsx` (the line and **Open terminal** in place of the box;
  no Stop; the menu's "Not yet checked against Codex <version>"), `cards/StartupCard.tsx`,
  `cards/WaitingCard.tsx` and `cards/MisfitBanner.tsx` (the program's name and Codex's start-up text),
  `model/items.ts` (the `interrupted` entry drawn as "Interrupted"), `tools/index.tsx` (the `codex.`
  names).
- **Create** `apps/web/src/conversation/tools/Codex.tsx`: the command card (reusing `Bash.tsx`'s parts),
  the file change as one diff per file (`render/diff.ts`), the patch as monospaced text, web search via
  `Web.tsx`, the plan as text, MCP and other tools via `Generic.tsx`.
- **Modify** the page tests named in spec R2.4: `apps/web/__tests__/AgentPane.test.tsx` (lines 158–159,
  193, 444–453), `apps/web/__tests__/App.agent-pane-off.test.tsx` (lines 183–220),
  `apps/web/playwright/conversation/view.scenarios.ts` (lines 89–196).
- **Create** `apps/web/__tests__/conversation/codex-tab.test.tsx` and
  `apps/web/playwright/conversation/codex.scenarios.ts` (through `fixture-driver.ts` with a Codex fixture
  stream; the prefix stand-in; 390×844 with touch).
- **Create** screenshots, phone width first, then desktop, in `codev/reviews/2410-conversation-view-for-codex-ag/`.

#### Deliverables

- [ ] Codex's row, the view's Codex states, Codex's tool cards; tests; screenshots.

#### Acceptance Criteria

- [ ] SC-PAGE-1 to SC-PAGE-5 (`codex-tab.test.tsx`, `codex.scenarios.ts`; `channel.scenarios.ts` unchanged and
      passing shows the Codex tab sends no frame of the box).
- [ ] SC-PAGE-3's other half: every Claude Code card and banner test passes unchanged.
- [ ] SC-REC-3's page half (`apps/web/__tests__/conversation/codex-tab.test.tsx` on the page model): a legacy
      call and its output pair once "Show earlier" brings the call; an orphan output draws nothing; a
      second output replaces the first.
- [ ] Spec R11's other half for the Codex states: the log region, keyboard order, accessible names, and AA
      contrast in both themes (the existing accessibility checks in `checks.ts` run on `codex.scenarios.ts`).
- [ ] Web app build passes.

#### Test Plan

Component tests with the fixture entries; Playwright scenarios locally against the fixture driver (no
Tower); screenshots taken there. SC-PAGE-6 (the dashboard browser suite dispatched once on the gate head)
runs at the PR.

### Phase 4: A Codex agent's record kept across Tower restarts

**Dependencies**: Phase 2. Built on the architect's word.

#### Objective

Spec R5.5: Tower keeps a Codex agent's last reported session id and record path, bound to its terminal's
process, and uses it after a restart only while that process is the same.

#### Files to Create / Modify

- **Modify** `packages/codev/src/agent-farm/db/schema.ts` and `db/migrations.ts`: migration 36 (renumbered
  if another branch takes 36 first) adds one table, keyed by terminal id, with the session id, the record
  path, the process identity (shellper id and start time, or the terminal's own process's) and when it was
  written; the same declaration in `GLOBAL_SCHEMA`, so fresh and upgraded installs converge.
- **Create** `servers/conversation/remembered-record.ts`: write on each accepted Codex report that names a
  record (an upsert, a single statement, so atomic); read with the process check, using the same
  identification as Issue #2221's (`servers/recorded-process.ts`, `startTimeMatches` in
  `servers/shellper-husk-sweep.ts`); delete when the process does not match.
- **Modify** where reports are accepted (`servers/agent-state/route.ts`, or the store's applied-report
  notice) to call the write for Codex agents only; `session-record.ts` to fall back to the remembered row
  when the store has no session for a Codex agent; and Tower's start, after its terminal reconcile
  (`servers/tower-terminals.ts`), to sweep rows whose terminal has no `terminal_sessions` row. No foreign
  key with `ON DELETE CASCADE`: the reconcile deletes and re-inserts each terminal's row under the same id
  (`tower-terminals.ts:1093`, and again at line 1494), and `saveTerminalSession` writes with `INSERT OR
  REPLACE` (line 419), so a cascade would wipe the remembered record at every restart, the one moment it
  exists for. Stale rows are instead removed when found (at use, by the process check) and by the sweep,
  which leaves the eleven delete sites untouched.
- **Create** `packages/codev/src/agent-farm/__tests__/spec-2410-migration-v36.test.ts` (fresh and upgrade,
  in the shape of `spec-2225-migration-v31.test.ts`) and
  `servers/conversation/__tests__/remembered-record.test.ts`.

#### Deliverables

- [ ] Migration 36 and its schema declaration; the write, read and delete; tests.

#### Acceptance Criteria

- [ ] SC-REC-7, with the process table injected (the same process; a gone process; an id reused by a
      process started at another time); the table's columns checked; a Claude Code report writing nothing;
      a terminal row deleted and re-inserted under its id (as the reconcile does) keeping the remembered
      record; the sweep deleting a row whose terminal is gone.
- [ ] A grep shows nothing but the conversation view reads the table.
- [ ] The migration tests pass for a fresh database and for one at migration 35.

#### Test Plan

Unit tests against a temporary database; a stream test where the store is empty and the row exists,
standing for a Tower just restarted.

### Phase 5: Codex's reporter, its trust mark and afx codex-view

**Dependencies**: Phase 2, and the early check (spec R12) run on the owner's word with its findings in the
thread and R4 brought into line with them.

#### Objective

The Codex reporter script (spec R4.1–R4.3, R4.8), its trust mark (R4.6), the declarations it is given by
(R4.4), and the one command that asks for it. Nothing launches agents with it yet.

#### Files to Create / Modify

- **Modify** `packages/codev/src/agent-farm/utils/lifecycle-reporter.ts`: a Codex-named script
  (`codex-lifecycle-reporter.cjs`, installed beside Claude Code's, as the file's comment on #1796 says),
  with R4.2's translation, the same identity, key, port, posting and silence as Claude Code's, and the
  trust mark written on `SessionStart` and `SessionEnd` (a temporary file and a rename; the other homes'
  entries kept); the declarations builder (the `-c` arguments of R4.4, their script fragment, and the hash
  passed as `CODEV_CODEX_DECLARATIONS`); reading the mark.
- **Create** `packages/codev/src/agent-farm/utils/codex-probe.ts`: `codex features list` and `codex --help`,
  each with a 5 s limit, parsed (the `hooks` and `daemon_auto_start` rows; `--no-daemon` listed), cached
  per process; and its test, `packages/codev/src/agent-farm/__tests__/codex-probe.test.ts` (fixture
  outputs; a stand-in `codex` for timeouts and failures).
- **Create** `packages/codev/src/agent-farm/commands/codex-view.ts` and register `afx codex-view`
  (with `--off`) in `packages/codev/src/agent-farm/cli.ts`: the probe, Codex run in the foreground with
  the terminal inherited, then the mark read and the result said.
- **Modify** `servers/conversation/tower.ts` and `servers/conversation/session-follow.ts`: `askReported`
  and the session follow act for Claude Code's definition only, by its flags, not by where a record lies
  (R4.7).
- **Create** `packages/codev/src/__tests__/codex-lifecycle-reporter.test.ts` (the script run by Node with
  fixture stdin against a local HTTP stub, as `packages/codev/src/__tests__/lifecycle-reporter.test.ts`
  does for Claude Code's) and `packages/codev/src/agent-farm/__tests__/codex-view.test.ts` (a stand-in
  `codex`).

#### Deliverables

- [ ] The script, the mark, the declarations; `afx codex-view`; the Claude-only effects made explicit.

#### Acceptance Criteria

- [ ] SC-REP-1 and SC-REP-4.
- [ ] SC-REP-3 in full, as integration tests: a Codex architect's and builder's reports, posted to the
      lifecycle route (`servers/agent-state/__tests__/route.test.ts`), set the served state the overview
      and `afx status` read (working, needs-input with its tool, idle); for them `askReported` is false and
      the interrupt watch never arms (`interrupt-watch.test.ts`); the session follow writes neither the
      architect's `session_id` nor a builder's `.builder-session-id` (`session-follow.test.ts`).
- [ ] Claude Code's reporter tests (`lifecycle-reporter.test.ts`, `lifecycle-reporter.windows.test.ts`)
      pass unchanged, and its installed files are unchanged.

#### Test Plan

The script tested as a process, as Claude Code's is; the command tested against stand-in programs for
trusted, not trusted, missing, too old, and a probe timing out.

### Phase 6: Codex agents launched with the reporter

**Dependencies**: Phase 5.

#### Objective

Every Codex launch path carries the declarations and `--no-daemon` exactly when the probe and the trust
mark allow (spec R4.4, R4.5), and is today's command otherwise. The update key (spec R12a, D5) is not
built here: it ships as issue #2417 and is taken from main once merged; this phase keeps its launch
arguments beside it without disturbing it.

#### Files to Create / Modify

- **Use** phase 5's `utils/codex-probe.ts`: Tower warms it at start without blocking, and a launch before
  it is ready is today's; `afx spawn` waits for it, within the limit.
- **Modify** `packages/codev/src/agent-farm/utils/harness.ts`: Codex's provider gains a reporter capability
  of its own shape (declarations, not a settings file), beside Claude Code's unchanged
  `buildLifecycleReporterInjection`; `resolveLifecycleReporterInjection` in `lifecycle-reporter.ts` routes
  by capability and returns nothing for a Codex Machine Manager.
- **Modify** the call sites: `commands/spawn-worktree.ts` (line 1129: the builder's launch script and its
  relaunch loop), `servers/tower-utils.ts` (line 259: an architect's start and restart);
  `servers/machine-manager.ts` (line 744) checked to stay as it is.
- **Modify** the start-up card (spec R7.6, the architect's decision of 2026-12-16; phase 3 built the
  single text, which stands until this phase): Tower tells the page, with `session { recordFound: false }`,
  which of R7.6's three cases holds for the agent (launched with the reporter; without it and no mark;
  without it and the mark there now), from what this phase's launch recorded for the agent's terminal and
  the mark; the page says only that case's text, and a Codex tab's card drops its own **Open terminal**
  (the line under the conversation has it). The two start-up screenshots retaken, phone first.
- **Create** SC-PAGE-4's real half (the architect's agreement, 2026-12-16): a stand-in `codex` in the
  real-Tower suite (`agent-farm/__tests__/e2e/conversation-suite.ts`, as its stand-in `claude`), so a
  scratch Tower runs a Codex agent behind Codev Cloud's prefix stand-in and content policy, and the
  Codex tab's view is checked there.
- **Modify** the harness and launch tests (`agent-farm/__tests__/harness.test.ts`,
  `harness-integration.test.ts`, `spawn-worktree.test.ts`, `tower-utils.test.ts`) with SC-REP-2's matrix;
  Claude Code's assertions in them stay as they are. **The quoting is what is compared**: R4.4's
  declarations are TOML inline tables full of `"`, `=`, `{` and `[`, spliced into the builder's generated
  shell script (`spawn-worktree.ts:1131`) and passed as argv elements for an architect
  (`tower-utils.ts:247`); the tests check that both forms give Codex byte-identical values, on POSIX
  shells and on Git Bash (the Windows workflow), by running the script fragment through the shell and
  comparing the argv a stand-in `codex` receives.

#### Deliverables

- [ ] The probe; Codex's reporter capability; every launch path; tests.
- [ ] The start-up card's three cases and its single Open terminal; SC-PAGE-4's real half.

#### Acceptance Criteria

- [ ] SC-REP-2, over the whole matrix, with `--no-daemon` never without the hooks; #2417's update key, once
  in main, still on every Codex launch it puts it on.
- [ ] Every existing Claude Code, OpenCode and custom harness launch test passes unchanged.
- [ ] Each of R7.6's three cases shows its own text and no other; one Open terminal on a Codex tab's
  screen while the start-up card shows; Claude Code's start-up card unchanged.
- [ ] SC-PAGE-4 against a real scratch Tower with a stand-in Codex agent.
- [ ] The Windows workflow dispatched on the branch for the launch code, and linked in the PR.

#### Test Plan

Probe outputs as fixtures; launch commands and scripts compared exactly; a stand-in `codex` for the
probe's process handling (timeouts, failures).

### Phase 7: Format check, docs and the real-session check

**Dependencies**: Phases 1–6.

#### Objective

The format check (spec R9.3), the docs, and spec R13 on the owner's word.

#### Files to Create / Modify

- **Create** `scripts/codex-format-check.mjs`: checks a given Codex record and a capture of the reporter's
  posts against every item of R9.1 and reports pass or fail per item with Codex's version; and its test on
  the phase 2 fixtures.
- **Modify** docs: `codev/resources/arch.md` (the Conversation View section: the seam, Codex's
  definition, the reporter, the remembered record and its table); `codev/resources/commands/agent-farm.md`
  and `codev-skeleton/resources/commands/agent-farm.md`, the afx skill in `.claude/skills/afx/SKILL.md`,
  `codev-skeleton/.claude/skills/afx/SKILL.md`, `.codex/skills/afx/SKILL.md` and
  `codev-skeleton/.codex/skills/afx/SKILL.md` (`afx codex-view`); a repository-wide grep for
  `not-claude-code`, "Claude Code only" and the conversation view across `codev/` and `codev-skeleton/`.
- **Modify** `codev/resources/arch-critical.md`'s line on state (harness-reported agent state is Tower
  memory only, never `global.db`) and the matching text in `arch.md` to name this project's exception
  exactly: two values (a Codex agent's last session id and record path) in `conversation_record`, bound to
  its terminal's process, why (Codex has no launch session to fall back to after a restart), and when
  rows go (at use when the process is not the same, and in the sweep after Tower's reconcile); within the
  hot file's cap (the architect's word, 2026-12-16).
- **Modify** `harnesses/codex/contract-versions.ts` with the version R13 passes.
- **Possible work R13 may call for**, each fixed in this PR before the merge (spec R13): a rule that ends a
  needs-input after a declined approval if no report does (R4.8); R5.3 amended if `transcript_path` does
  not name the new file after an edit of an earlier message; any relied-on item of R9.1 that fails.
- **Create** R13's report and screenshots in `codev/reviews/2410-conversation-view-for-codex-ag/`.

#### Deliverables

- [ ] The format check and its test; the docs in both trees; R13's report.

#### Acceptance Criteria

- [ ] SC-LIM-1 (a grep: no test, script or workflow runs `codex` other than through a stand-in), SC-LIM-2.
- [ ] SC-R13: R13 passed on the PR's head, or the owner's word to merge without it recorded in the review.
- [ ] SC-PAGE-6: the dashboard browser suite dispatched once on the gate head and named in the PR.

#### Test Plan

The format check on fixtures. R13 is run as the spec lists, on a scratch Tower and preferably a scratch
Codex home, and nothing of it is left running afterwards.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| The refactor changes a Claude Code frame | Medium | Regression for most users | The golden test is committed before the refactor; no existing test file changes in phase 1 |
| The early check finds Codex behaves otherwise | Medium | R4 changes | Phases 5–6 wait for it; phases 1–4 do not depend on it |
| Migration 36 is taken by another branch first | Medium | A clash on merge | Renumbered on rebase; the fresh and upgrade tests catch a mismatch |
| A future rebuild migration of `terminal_sessions` | Low | Remembered records lost once | They are a cache: the next report restores each; no foreign key ties them to the rebuilt table |
| The probe slows a launch | Low | A slow architect start | Tower warms it without blocking; a launch before it is ready is today's |
| Page tests in R2.4's list change more than the Codex assertions | Low | Hidden behaviour change | Each changed test's diff limited to the Codex lines; reviewed in the PR |

## Documentation Updates

`codev/resources/arch.md`; the agent-farm command reference and the afx skill, in both `codev/` (and the
repository's `.claude`/`.codex` skill copies) and `codev-skeleton/`. Lessons are routed at review.
