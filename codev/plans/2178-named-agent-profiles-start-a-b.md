# Plan: Named agent profiles: start a builder or an architect on a chosen command in one flag

**Specification**: [codev/specs/2178-named-agent-profiles-start-a-b.md](../specs/2178-named-agent-profiles-start-a-b.md)

## Executive Summary

The spec's Approach 1: profiles are named entries in the config layers Codev already reads; every
start records `{ profile, command, harness }` for the agent, and every relaunch reads that record
instead of current config. An architect's record lives in three new nullable columns on its
`architect` row; a builder's lives in `.builder-launch.json` in its worktree.

The order follows the dependencies. First the pure parts that everything else uses: the config
layer, the one resolver that applies R1–R4, and `afx profiles` to show its verdicts. Then the
architect's storage, then every Tower launch and relaunch reading it (still only `default` records),
then choosing a profile for an architect. Builders follow, then what shows the choice, then the VS
Code picks, then the docs.

Words. In user-facing text a "profile" is a launch profile and a "screen profile" is the mailbox's
`GateProfile`. In code the new things are called `launch` (`LaunchProfile`, `LaunchRecord`,
`LaunchChoice`, module `launch-profiles.ts`), so nothing new is named like `agent-profile.ts` or
`resolveAgentProfile`, which are about screen profiles.

Decisions this plan takes inside the spec's latitude (named here so the gate can see them):

1. **Unrecorded means `profile` is NULL.** A `default` record whose command names no harness (a
   wrapper, with no `shell.*Harness`) is recorded with `harness: null`. Every relaunch resolves it
   from its **recorded command alone**, as `resolveHarness(undefined, customHarnesses, command)` does
   today (detection, else Claude's harness; #1062 left open per R10). It never re-reads
   `shell.*Harness`, so a later config edit cannot pair the recorded command with a new harness. The
   mailbox and sign-in gate treat it as today (not identified). Recording `claude` there would change
   what mail and sign-in do for today's default users, which R10 and the Unchanged criterion rule
   out. The one representation, everywhere:

   | Agent | `profile` | `harness` | `afx status` | `--json` / overview |
   |---|---|---|---|---|
   | Unrecorded (an older row or worktree) | NULL | NULL | `unrecorded` | `profile: null, harness: null` |
   | Default naming a harness | `default` | its name | `default · claude` | `profile: "default", harness: "claude"` |
   | Default naming none | `default` | NULL | `default · (none named)` | `profile: "default", harness: null` |
   | Profile or one-off | its name or `one-off` | its name (never NULL) | `codex · codex` | both strings |

   A reader tells "unrecorded" from "recorded" by `profile` alone. R6's notice and record write apply
   only when `profile` is NULL.
2. **A relaunch uses the record it was launched with.** Crash-relaunch and clean-exit factories get
   the record when they are built. The record cannot change while the agent runs: a re-choice
   (R5) needs a stop or a remove first. The Tower-restart re-bake reads the row. A custom harness's
   `harness` block is looked up again at every launch (R5), and a missing block stops the relaunch.
3. **Tower resolves an architect's choice; `afx spawn` resolves a builder's.** The CLI sends Tower the
   choice: a profile name, or a one-off `command` plus `harness`, plus whether the person's flag was
   given. Tower runs R4 a–h against the workspace's config on its own `PATH`, then writes the record
   in the same statement that writes the row. Both sides call one resolver (Phase 1).
4. **R11's check is the liveness route's `schemaVersion`.** Migrations are linear, so a Tower whose
   `GLOBAL_CURRENT_VERSION` is at least this spec's migration number has this spec's code. The CLI
   reads `GET /health/live` before sending an architect a profile or one-off, and refuses below that
   number with `olderTowerError(...)`. No new route is needed for the check.
5. **A builder's profile command is written into the launch script with each word quoted only when it
   needs it.** A word made only of `[A-Za-z0-9_@%+=:,./-]` is written bare; any other word is
   single-quoted. So `codex -m gpt-5` stays readable, and `harnessInvokedIn`, which matches a bare
   command word, still identifies the harness from the script as a fallback.

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "launch_profiles", "title": "Profiles in config, the launch resolver, and afx profiles"},
    {"id": "architect_record_storage", "title": "Architect launch record storage (migration, state, import/export)"},
    {"id": "architect_relaunch_from_record", "title": "Every Tower architect launch and relaunch runs from its record"},
    {"id": "architect_profile_choice", "title": "Starting an architect on a profile or one-off"},
    {"id": "builder_profiles", "title": "Builders on a profile: spawn, record, resume, refresh"},
    {"id": "status_and_views", "title": "Showing each agent's profile: afx status, overview, VS Code, dashboard"},
    {"id": "page_profile_pick", "title": "VS Code Spawn Builder and Add Architect profile picks"},
    {"id": "docs_and_role", "title": "Docs, skill and architect role line in both trees"}
  ]
}
```

## Phase Breakdown

Paths below are relative to `packages/codev/src/` unless they start with `packages/`, `apps/`,
`codev/`, `codev-skeleton/` or a dot-directory. Unit tests go in `agent-farm/__tests__/` (vitest,
`pnpm --filter @cluesmith/codev test`). Every e2e test runs on the existing `TestTower` helper
(`agent-farm/__tests__/helpers/machine-manager-test-tower.ts`). That helper sets
`CODEV_AGENT_FARM_DIR`, `SHELLPER_SOCKET_DIR`, its own port and HOME, and opens no IDE.

**The agent stand-in, shared by Phases 4–6** (`agent-farm/__tests__/helpers/agent-stand-in.mjs`,
installed by `agent-stand-in.ts`). The installer writes executables named `agy`, `codex` and `claude`
into a temporary directory. Each one is a shell script that execs Node on the stand-in. A run:

- appends `{ name, argv, cwd }` to a JSONL log;
- answers `--version` and exits 1, logged, on any non-interactive subcommand (`exec`, `auth`,
  `login`, `usage`);
- otherwise draws that program's composer prompt, so the render gate sees an empty prompt;
- appends each line it is typed to an input log;
- exits 0 on `/exit-clean` and 1 on `/crash`, which drives the clean-exit and crash relaunch paths.

Profiles in tests name the stand-ins by **absolute path**. The program's basename (`agy`, `codex`) is
what the screen-profile and R4g rules read, and no `PATH` lookup can reach a real program. Each e2e
run gives the Tower and the CLI a `PATH` of the stand-in directory, Node's directory and
`/usr/bin:/bin` only. A guard at the start of each e2e file asserts that `command -v` for `agy`,
`codex` and `claude` under that `PATH` resolves into the stand-in directory, and fails the file
otherwise. So the real codex, agy or claude is never launched, and no `/model` is ever typed. The
harness sign-in checks get the same `PATH` (`CODEV_TOWER_HARNESS_PATH` for Tower). Their non-interactive
calls reach only the stand-in, which refuses them, so the check reports "not checked" and the start
goes ahead.

**Load rule for every phase:** read `uptime` first. Hold builds, full suites and e2e while the 1-minute
load is above 30. Run one heavy job at a time, and the touched test files before the full suite.

### Phase 1: Profiles in config, the launch resolver, and `afx profiles`

**Dependencies**: None

#### Objective

The pure core every later phase calls. `profiles` load from the config layers with whole-entry
precedence. One resolver turns a role, a choice and the config into a `LaunchRecord` plus its
`HarnessProvider`, or into R4's first refusal. `afx profiles` shows what this workspace can choose.
Nothing launches differently yet.

#### Files to Create / Modify

- `lib/config.ts`: `profiles?: Record<string, unknown>` in `CodevConfig`. `mergeConfigLayer` replaces
  `profiles` by name: a name in the higher layer replaces the lower entry whole, `null` removes it,
  and names in only one layer are kept. That is the same pattern as its `forge` special case.
  `validateProfilesLayer(raw, file)` runs on each layer as it is read: in `loadMachineLayers` for the
  cache and global files, and in `loadConfig` for the project and local files. A malformed profile
  throws, naming the profile and the file, as a malformed `harness` entry does today. As with the
  `harness` block, a malformed profile in `~/.codev/config.json` therefore fails unrelated commands
  (`afx status`); that is the existing fail-fast contract (the comment in `loadConfig` says so), and
  validating per layer rather than on the merged config is what lets the message name the file.
- `agent-farm/utils/launch-profiles.ts` (new):
  - Types `LaunchProfile`, `LaunchRecord` (`{ profile, command, harness }`), `LaunchChoice`
    (`{ kind: 'default' } | { kind: 'profile', name } | { kind: 'one-off', command, harness }`) and
    `LaunchRole`.
  - `validateProfile(name, value, file)`. Name: `^[a-z0-9-]{1,32}$` and not `default` or `one-off`.
    `command`: a non-empty array of strings, or a string split on whitespace; no `$` or backtick in
    any word. `harness`: a non-empty string. `for`: a non-empty subset of `builder`/`architect`,
    default both. `choose`: `anyone` (the default) or `person`.
  - `parseCommandWords()`, shared with the one-off `--cmd`.
  - `defaultLaunchRecord(role, config)`. Its `command` is the `shell.*` text before expansion (an
    array joined with spaces). Its `harness` is `shell.*Harness` or the harness detected from the
    command, else null (Decision 1).
  - `resolveLaunchChoice(role, choice, config, { approved, findProgram, screenProfileFor })` applies
    R4 a–h in the spec's order and returns `{ ok: true, record, provider }` or
    `{ ok: false, step, message }`. Step d uses `resolveHarness`'s own words. Step f checks the
    program first, then the harness name, through `gate-profiles.ts` `resolveProfile`. Step g uses a
    `mailboxHarnessOf(name)` that applies the mailbox's rule (agy/antigravity, then
    `detectHarnessFromCommand`). Step h is `findOnHostPath` (`lib/host-executable.ts`), or the
    path's existence when the word contains a separator. `findProgram` and `screenProfileFor` are
    injected for tests.
  - `describeLaunch(record)` gives the profile, the harness and at most the first word of the
    command. It is the only form output and logs use (R9).
- `agent-farm/commands/profiles.ts` (new), registered in `agent-farm/cli.ts` as
  `afx profiles [--json]`. `default` comes first, once per role, with `definedIn` naming the `shell.*`
  settings and their file (from `findConfigSource`) or `built-in default`, and `harness` null when it
  names none. Then each profile, with `definedIn` its file. `startsHere` and `why` are the resolver's
  verdict on this CLI's `PATH` for every role in `for`, with R3's step skipped, because `choose` is
  reported on its own. For `default`, `why` is the held-mail notice `codev doctor` prints today for
  that role, else null: `configuredMailNotices` in `agent-profile.ts` is split into one helper per
  role, and both callers use them (an architect's sources pass `scriptHarness: () => null`; a
  builder's pass `harnessInvokedIn` of its command line, as doctor does).
- `packages/types/src/api.ts`: `LaunchProfileListing` (the `--json` element), so VS Code (Phase 7)
  reads a typed shape.

#### Deliverables

- [ ] Profile layering and per-layer validation naming profile and file
- [ ] `launch-profiles.ts` resolver with R4 a–h and the R9 description helper
- [ ] `afx profiles` table and `--json`
- [ ] At this phase's start, `afx send architect` asking for the owner's `harness.agy` block (for Phase 8)
- [ ] Tests below

#### Acceptance Criteria

- [ ] A profile defined in machine config, replaced whole in workspace config and removed by `null` in
      the local file resolves as R1 states. A key from a lower layer's entry never survives into a
      higher layer's entry.
- [ ] Each malformed shape (a missing or empty `command`, a non-string word, `$`, a backtick, a missing
      `harness`, a bad `for`, a bad `choose`, a bad name, `default`, `one-off`) fails `loadConfig`
      with a message naming the profile and the file.
- [ ] The resolver refuses a–h each with its own message, in order. A wrapper name (`run-agent.sh`)
      with a custom harness passes g. A custom harness `agy` whose program is `agy` passes f. Command
      `agy` with harness `claude` fails g. OpenCode for an architect fails e, and for a builder fails f.
- [ ] `afx profiles --json` returns exactly `{ name, for, harness, choose, definedIn, startsHere, why }`
      per entry, `default` first, once per role.
- [ ] Build and unit tests pass. No existing config test changes.

#### Test Plan

- `agent-farm/__tests__/spec-2178-profiles-config.test.ts`: HOME and the workspace are temporary
  directories, as `config.test.ts` makes them. It covers the layers, whole replacement, `null`
  removal and every malformed shape, asserting the file named in each message.
- `agent-farm/__tests__/spec-2178-launch-resolver.test.ts`: one test per refusal a–h with an injected
  `findProgram` and the real `resolveProfile`; refusal order (a profile failing both b and h reports
  b); the wrapper and agy-custom passes; `defaultLaunchRecord` with and without a `*Harness`;
  `describeLaunch` never prints an argument.
- `agent-farm/__tests__/spec-2178-afx-profiles.test.ts`: runs the command function against a
  temporary workspace and asserts the table and the `--json` shape and order.

### Phase 2: Architect launch record storage

**Dependencies**: Phase 1 (`LaunchRecord`)

#### Objective

An architect row can hold a launch record that survives Tower restart, reboot and
`afx workspace stop`, written atomically with the row. Nothing writes one yet except tests, so
behaviour is unchanged.

#### Files to Create / Modify

- `agent-farm/db/migrations.ts`: the next free migration number, read from `origin/main` when this
  phase starts. It is v29 or later: PR #2172 (the conversation view) takes v28. The step adds
  nullable `profile TEXT`, `harness TEXT` and `command TEXT` (JSON) to `architect`. Each
  `ADD COLUMN` is gated on `pragma_table_info`, in one transaction with its marker, as v26 is.
  `GLOBAL_CURRENT_VERSION` moves to that number. This phase exports the constant
  `AGENT_LAUNCH_SCHEMA_VERSION`, equal to the number, for Phase 4's R11 check.
- `agent-farm/db/schema.ts`: the `architect` DDL in `GLOBAL_SCHEMA` gains the three columns.
- `agent-farm/db/types.ts`: `DbArchitect` gains the columns. `dbArchitectToArchitectState` maps them
  to `launch` and parses `command` JSON. Three outcomes, kept apart: `profile` NULL → no record
  (R6 applies); a well-formed record → `launch: LaunchRecord`; `profile` set but `command` or
  `harness` unreadable → `launch: { unreadable: <reason> }`. Phase 3 refuses a start on an
  unreadable record and configures no auto-restart from one; it never treats it as unrecorded,
  because that would relaunch an agy architect as the default (finding 4, R5's "never falls back").
- `agent-farm/types.ts`: `ArchitectState.launch?: LaunchRecord` (server-side only; Phase 6 decides what
  goes on the wire).
- `agent-farm/state.ts`: `upsertArchitectRow` writes the three columns only when `architect.launch` is
  given, in the same `INSERT … ON CONFLICT DO UPDATE` statement, so a row and its record are written
  together or not at all. Without `launch` it leaves them as they are, as it leaves `imported_from`.
  `setArchitectSessionId` is unchanged.
- `agent-farm/lib/workspace-export/rows.ts`, `agent-farm/lib/workspace-import/validate.ts`,
  `agent-farm/servers/workspace-import.ts`, `packages/types/src/workspace-import.ts`
  (`WorkspaceRowArchitect` gains optional `profile`, `harness`, `command`):
  - Export writes the three columns **only for a profile or one-off record**. A `default` or
    unrecorded architect exports exactly as today, so such an archive is still importable by an older
    Tower. On the new machine it starts on that machine's default with R6's notice, which is what a
    default means there.
  - Import accepts the three columns as optional (an older archive has none) and writes them.
  - An archive that carries a profile record is refused by an older Tower's existing `unknown-column`
    check (`validate.ts`), naming the column. That is the stated limit; R11 does not ask an older
    Tower to read what it does not know.
  - Export's and import's C8 decision (which architects resume a conversation and which start fresh)
    reads the recorded harness first, then `harnessOf(row.cmd)` as today. A custom-harness (agy)
    architect has no conversation, and detection from `cmd` cannot know that. The `harnessOf` seam
    keeps its signature, so the existing import tests run unedited.
- `agent-farm/__tests__/send-architect-identity.test.ts`: its pinned `GLOBAL_CURRENT_VERSION = 27`
  moves to the new number, and the comment above it gains the new step's sentence. That is the only
  edit to an existing test, and it is mechanical.

#### Deliverables

- [ ] Migration, schema, mapping and atomic writer
- [ ] Export/import carry the record
- [ ] Tests below

#### Acceptance Criteria

- [ ] A fresh database has the columns. A database at v27 (and at v28 when #2172 has merged) gains
      them NULL, with exactly one new marker. Running the migration twice changes nothing.
- [ ] A row written with a record reads back the same record, including a command array with a word
      containing a space. A later session-id write or a write without `launch` leaves it intact.
- [ ] `afx workspace stop` (`clearRuntime`) leaves the architect row and its record.
- [ ] An exported then imported profile architect keeps its record, and its C8 decision follows the
      recorded harness (an agy record starts fresh). A default architect exports without the columns.
      An older archive imports them as NULL.

#### Test Plan

- `agent-farm/__tests__/spec-2178-migration.test.ts`: follows `spec-2104-migration.test.ts`'s
  per-version harness. It also asserts that no two steps record one number, as
  `peer-storage-migration.test.ts` does.
- `agent-farm/__tests__/spec-2178-architect-record-state.test.ts`: round trip, partial writes,
  `clearRuntime`, and the three mapping outcomes (NULL, well-formed, unreadable).
- An addition to `spec-2104-import.test.ts`'s fixtures through a new file,
  `spec-2178-import-record.test.ts`, so existing import tests stay unedited.

### Phase 3: Every Tower architect launch and relaunch runs from its record

**Dependencies**: Phases 1, 2

#### Objective

Finding 2 and finding 4's relaunch half are fixed for every architect. Each launch path resolves the
architect's launch from its row's record. An architect with no record starts on the default, says so,
and is recorded. The harness that liveness, the sign-in gate and the mailbox use is the architect's
own. Choosing a profile comes in Phase 4. Here, records are `default` ones, or ones a test writes.

#### Files to Create / Modify

- `agent-farm/servers/architect-launch.ts` (new): `architectLaunchFor(workspacePath, name)` returns
  `{ record, argv, provider, recorded: boolean, notice?: string }`.
  - With a record: `argv` is the record's words. For a `default` record it is the `shell.*` text
    split on whitespace, as today. If `TOWER_ARCHITECT_CMD` is set and the record is `default`, that
    stub's words are used instead, and the stub is never recorded.
  - With none (`profile` NULL): the current default record, plus R6's one-line notice.
  - With an unreadable record: a start refuses, naming the architect and the way to re-choose (remove
    and add it again; for `main`, `afx workspace start --profile`). A re-bake configures no
    auto-restart and logs the reason at WARN. Neither falls back to the default.
  - A row read that **throws** (global.db unreadable) is treated as no record only on a fresh start,
    as the session-id read beside it already is (`tower-instances.test.ts` mocks `getDb` without
    `.get` and relies on that). It is logged. On the restart re-bake a throwing read configures no
    auto-restart, so it never re-arms the default over a recorded agent.
  - `provider` comes from `resolveHarness(record.harness ?? undefined, workspaceConfig.harness,
    recordedCommandText)`. A recorded harness name is used as written; a `default` record whose
    harness is NULL resolves from its recorded command alone, never from the current
    `shell.*Harness` (Decision 1). Only the custom `harness` block is looked up again.
  - A missing custom block or a retired name throws `RetiredHarnessError` or a new
    `LaunchHarnessGoneError`. Both are handled as #1338's retirement is: refuse the start, stop the
    relaunch.

  This replaces the four duplicated command blocks: `tower-instances.ts` `launchInstance` (~697) and
  `addArchitect` (~1330), and `tower-terminals.ts` (~861, ~1348).
- `agent-farm/servers/tower-utils.ts`. `buildArchitectArgs`, `resolveArchitectLaunch`,
  `resolveArchitectRestart`, `buildArchitectFreshLaunch`, `buildArchitectCrashRelaunch`,
  `buildArchitectReconnectRestartOptions` and `siblingRegistrationIsLive` each take an optional
  `launch` (the record and provider). With it they use it, and they never call
  `getArchitectHarness(workspacePath)`. Without it they behave as today, so the existing
  `tower-utils.test.ts` passes unedited.
  - The fresh-launch and crash-relaunch factories capture the record at build time (Decision 2). At
    each exit they look up the custom block again; a missing block returns `{ stop: true }` (fresh)
    or no relaunch (crash), with the reason logged.
  - `siblingRegistrationIsLive` judges by the recorded harness. An agy sibling (custom harness, no
    session capability) is live without a conversation id, so it is kept, not pruned.
  - The crash relaunch's `holdBack` takes the recorded harness's name for the sign-in gate.
- `agent-farm/servers/tower-instances.ts`:
  - `launchInstance` and `addArchitect` use `architectLaunchFor`, and pass the record into
    `setArchitect`/`setArchitectByName` (`architect.launch`), so the row and its record are one
    write. `cmd` is still written as the words joined with spaces.
  - `architectHarnessForGate(workspacePath, name)` reads that architect's record.
  - `checkArchitectsSignIn` checks `main` on `main`'s record. If `main` is held, its siblings are held
    with it, as today. Each sibling recreated by the reconcile loop is checked on its own record
    inside `addArchitect` (it already checks per name; only the harness source changes).
  - The R6 notice joins `launchNotices` on the result.
- `agent-farm/servers/tower-terminals.ts`: the startup reconcile and the on-the-fly reconnect build
  their restart options from `architectLaunchFor` (the row's record), not current config.
- `agent-farm/servers/gate-profiles.ts`: `AgentProfileSources` gains `recordedHarness: () => string |
  null`. In `resolveAgentProfile` it sits **after** both `resolveProfile(command)` and the
  `if (detectHarnessFromCommand(command)) return null` guard, and before the script and config tiers.
  So an identified command with no screen profile (opencode) is never overridden by a record, as PIR
  #1475 requires.
  `agent-farm/servers/agent-profile.ts`: `SessionAgent` gains `name`, and for an architect
  `recordedHarness` reads its row's record. `agent-farm/servers/mailbox-wiring.ts` passes `toAgent`
  as `name`. The Machine Manager's sources are unchanged.
- `packages/types/src/api.ts` and `packages/sdk/src/tower-client.ts`: the activate response gains
  `launchNotices?: string[]`. `agent-farm/commands/start.ts` prints each one.

#### Deliverables

- [ ] One architect-launch resolver behind all four launch sites
- [ ] Record-driven relaunch factories, liveness, sign-in and mail tier
- [ ] R6 for architects, with its notice
- [ ] Tests below

#### Acceptance Criteria

- [ ] With a record naming command X and harness H written for a sibling, and the workspace config then
      changed, each of these uses X and H: crash relaunch, clean-exit rerun, startup-reconcile re-bake
      (Tower restart), on-the-fly reconnect, and sibling recreation at workspace start.
- [ ] A custom-harness record whose session-less sibling has no conversation id is kept at workspace
      start, not pruned.
- [ ] A removed `harness` block: a start refuses naming it; the clean-exit rerun returns stop; the crash
      relaunch does not relaunch; the reconnect configures no auto-restart. None of them falls back to
      Claude.
- [ ] `TOWER_ARCHITECT_CMD` set: a `default` (or unrecorded) architect launches the stub at every
      launch, and the stub is never written to the record. A profile record launches its own command.
- [ ] Sign-in: with `main` recorded on claude and a sibling on codex, codex signed out holds only the
      sibling, under its own key. With claude signed out, `main` and the sibling are held together.
- [ ] An architect row with no record starts on the default, returns one notice line, and has a
      `default` record afterwards.
- [ ] An architect row with an unreadable record refuses a start, naming the way to re-choose, and its
      re-bake configures no auto-restart. A `default` record naming no harness relaunches on the
      harness its recorded command resolves to, even after `shell.architectHarness` is set in config.
- [ ] `tower-utils.test.ts`, `tower-instances.test.ts`, the Machine Manager suites and the `afx architect`
      tests pass with no edits.

#### Test Plan

- `agent-farm/__tests__/spec-2178-architect-relaunch.test.ts`: `../state.js` mocked as
  `tower-utils.test.ts` mocks it, holding one record per architect, and config files in a temporary
  workspace. It writes a record, edits the config files, and drives each factory and the reconcile
  re-bake, asserting the command and args. It also covers the `TOWER_ARCHITECT_CMD` cases and the removed custom block.
- `agent-farm/__tests__/spec-2178-sign-in-per-agent.test.ts`: the sign-in gate with a fake harness
  check, as `spec-2104-sign-in-gate.test.ts` drives it, and two architects on different recorded
  harnesses.
- `agent-farm/__tests__/spec-2178-mail-tier.test.ts`: `resolveAgentProfile` with a wrapper command and
  a recorded harness `agy` gives `AGY_PROFILE`. A running `codex` command still wins over a recorded
  `claude` (PIR #1475). A running `opencode` command with a recorded `claude` gives null (held), not
  Claude's screen profile.

### Phase 4: Starting an architect on a profile or one-off

**Dependencies**: Phase 3

#### Objective

`afx workspace add-architect --profile <p>`, `afx workspace start --profile <p>` and the one-off
`--cmd … --harness …` start an architect on that choice, refused loudly by R3/R4 before anything
exists, with R11's protection against an older Tower.

#### Files to Create / Modify

- `agent-farm/cli.ts`:
  - `workspace add-architect` and `workspace start` gain `--profile <name>`, `--cmd <command>`,
    `--harness <name>` and `--a-human-explicitly-approved-this`.
  - `--profile` and `--cmd` are mutually exclusive, and `--cmd` and `--harness` each require the
    other.
  - The global `--architect-cmd` given to either command is refused, naming `--cmd`. It is a
    program-level option that the `preAction` hook turns into `setCliOverrides`, so each action reads
    it from `program.opts()` (the `afx --architect-cmd x workspace start` form). Written after the
    subcommand, commander already rejects it as an unknown option; that form is left as it is.
- `agent-farm/commands/workspace-add-architect.ts`, `agent-farm/commands/start.ts`: before sending
  **any** `--profile` (including `--profile default`) or `--cmd`, they call `client.getLiveness()`. A
  `schemaVersion` below `AGENT_LAUNCH_SCHEMA_VERSION`, or `unknownRoute`, refuses with
  `olderTowerError('cannot start an architect on a profile')` and sends nothing. Only a start with
  none of these flags skips the check, as an older CLI's would. They print Tower's refusal or
  notices.
- `packages/types/src/api.ts`: `LaunchChoiceRequest` (`{ profile?: string; command?: string[];
  harness?: string; approved?: boolean }`).
- `packages/sdk/src/tower-client.ts`: `addArchitect(workspacePath, name?, launch?)` and
  `activateWorkspace(workspacePath, { mainLaunch? })` send it.
- `agent-farm/servers/tower-routes.ts`: the architects POST and the activate route parse and validate
  the body field (shape only), and pass it on.
- `agent-farm/servers/tower-instances.ts`:
  - `addArchitect(…, choice?)` and `launchInstance(…, { mainLaunch? })` run `resolveLaunchChoice`
    (role `architect`, Tower's `PATH` for step h) before any terminal, row or hold.
  - `launchInstance` with `mainLaunch` while `main` runs refuses, saying so.
  - A held start's closure carries the choice, so a start released after sign-in uses it.
  - A new record whose harness differs from the stored one clears `session_id` in the same upsert, so
    the new harness starts a fresh conversation, and the result says so.
  - `launchInstance` adds the one-line notice when `main`'s record differs from the current default,
    with the command that switches it (`afx workspace stop`, then `afx workspace start --profile
    default`).
- `agent-farm/utils/architect-launch-flags.ts` (new, small): turns the flag set into a
  `LaunchChoiceRequest`, applying the exclusivity rules. The CLI tests target it directly.

#### Deliverables

- [ ] Flags, exclusivity and the `--architect-cmd` refusal
- [ ] R11 check before any request
- [ ] Tower-side R3/R4 with nothing created on refusal; held starts keep the choice
- [ ] Harness change clears the conversation; `main` differs-from-default notice
- [ ] Stand-in helper and e2e
- [ ] Tests below

#### Acceptance Criteria

- [ ] `add-architect --profile p` and `workspace start --profile p` start on p and record it.
      `--cmd`/`--harness` record a `one-off`. `--profile default` records `default`.
- [ ] Each of R4 a–h at Tower refuses with its message, and afterwards there is no new architect row,
      terminal or hold. A `choose: person` profile and every one-off refuse without the flag and start
      with it.
- [ ] Each exclusive or unpaired flag combination refuses before contacting Tower.
      `--architect-cmd` with either command refuses, naming `--cmd`.
- [ ] Against a liveness `schemaVersion` below the new number, a `--profile p`, a `--profile default`
      and a `--cmd` request each refuse with the older-Tower message, and no architect request is
      sent.
- [ ] `workspace start --profile x` while `main` runs refuses. After a stop it replaces `main`'s
      surviving record. A harness change starts a fresh conversation and says so.
- [ ] e2e: an architect added on a stand-in `agy` profile (custom harness `agy` with test `roleArgs`)
      is launched with those `roleArgs` and no Claude flag, and receives an `afx send`. After the
      config file is restored to name no agy, each of these brings back the stand-in `agy` with its
      `roleArgs`: Tower restart, `/crash`, `/exit-clean`, and workspace stop+start (the sibling is
      kept and recreated). Command `agy` with harness `claude` is refused. With the `harness.agy`
      block removed, a new add is refused and a `/exit-clean` relaunch stops.

#### Test Plan

- `agent-farm/__tests__/spec-2178-architect-flags.test.ts`: the flag-to-choice function and the
  `--architect-cmd` refusal.
- `agent-farm/__tests__/spec-2178-older-tower.test.ts`: a fake fetch answering liveness with
  `schemaVersion` 27, as `spec-1940-older-tower-send.test.ts` fakes it. It asserts the message and
  that no POST was made.
- `agent-farm/__tests__/spec-2178-architect-choice.test.ts`: `addArchitect`/`launchInstance` with fakes
  as `tower-instances.test.ts` builds them. It covers each refusal leaving nothing, R3, the held
  closure, the session clear on harness change, and the `main`-running refusal.
- `agent-farm/__tests__/spec-2178-profiles-tower.e2e.test.ts` (new e2e file, extended in Phases 5–6):
  `TestTower`, the agent stand-in, the guarded `PATH`, `main` on `TOWER_ARCHITECT_CMD` (the existing
  architect stub). It asserts the launch argv from the stand-in's log and the running process's
  command line (`ps -o command=` for the session pid).

### Phase 5: Builders on a profile: spawn, record, resume, refresh

**Dependencies**: Phases 1 and 3 (Phase 3 adds the `recordedHarness` mail tier this phase fills in for
builders)

#### Objective

`afx spawn … --profile <p>` (and the one-off) starts a builder on that choice in every worktree mode.
The choice is recorded in `.builder-launch.json`, and `--resume`, `workspace recover`, `afx refresh`,
the sign-in check and the mailbox read the record.

#### Files to Create / Modify

- `agent-farm/cli.ts` (`spawn`): `--profile`, `--cmd`, `--harness` and
  `--a-human-explicitly-approved-this`. `--profile`, `--cmd` and the global `--builder-cmd` are
  mutually exclusive, and `--cmd`/`--harness` are paired. Any of them with `--shell` is refused.
- `agent-farm/utils/builder-launch-record.ts` (new): `readBuilderLaunchRecord(worktree)` returns
  `{ record } | { missing } | { unreadable, file }`. `writeBuilderLaunchRecord(worktree, record)`
  writes a temporary file and renames it (atomic), `{ "version": 1, profile, command, harness }`.
  `scriptCommandFor(record)` returns the `default` text as today (a shell line) or Decision 5's quoted
  words.
- `agent-farm/commands/spawn.ts`:
  - `spawn()` resolves a fresh choice with `resolveLaunchChoice` (role `builder`, this CLI's `PATH`)
    before dispatch, next to the retirement and sign-in checks, so a refusal creates no worktree,
    porch project or row.
  - `builderSignIn` takes the chosen record's harness instead of `identifiedBuilderHarness`.
  - Each handler that builds a launch reads the worktree's record on `--resume`. Missing: the
    default, with R6's notice. Unreadable: refuse, naming the file and `--profile`.
    `--resume --profile Y`: Y, recorded. A harness change skips `discoverResumeSession` (a fresh
    conversation), with a notice. Those handlers are `spawnSpec`, `spawnTask`, `spawnProtocol`,
    `spawnWorktree` and `spawnIssueDrivenBuilder`.
  - The handlers write the record before the launch script and pass the launch on, instead of
    `getResolvedCommands().builder`. `spawnShell` is unchanged.
- `agent-farm/commands/spawn-worktree.ts`: `startBuilderSession` and `buildWorktreeLaunchScript` keep
  their parameters (`baseCmd: string` stays where it is; six test files call them positionally:
  `spawn-worktree`, `harness-integration`, `pir-1233-session-launch-loop`, `launch-loop-exit-code`,
  `windows-launch-sites`, `bugfix-2101-resume-without-forge`). Each gains an optional trailing
  `launch?: BuilderLaunch { record, provider, scriptCommand }`. Given, its provider and script command
  are used. Absent, `baseCmd` and `getBuilderHarness(workspaceRoot)` are used as today. The handlers
  always pass `launch`. So existing call sites and their tests run unedited, and the default launch's
  script is byte-identical to today's.
- `agent-farm/commands/reset/context.ts`: `afx refresh` takes the harness from the record first, then
  the script.
- `agent-farm/servers/agent-profile.ts`: for a builder, `recordedHarness` reads the record at
  `session.cwd`.
- `agent-farm/lib/builder-scaffold.ts`: no change; the `.builder-` prefix already classifies
  `.builder-launch.json` as scaffold. A test pins that.

#### Deliverables

- [ ] Spawn flags in all four worktree modes; `--shell` and exclusivity refusals
- [ ] `.builder-launch.json` written atomically before the script; quoting for profile words
- [ ] Resume, re-choice, R6, unreadable-file refusal; refresh, sign-in and mail read the record
- [ ] e2e extension and tests below

#### Acceptance Criteria

- [ ] `--profile` works with an issue, `--task`, `--protocol` and `--worktree`, writing the record. The
      record and the script name the profile's words and harness.
- [ ] Each R4 a–h refusal at spawn leaves no worktree, no porch project and no builder row. The
      `--shell`, unpaired and exclusive combinations refuse. R3 holds as for architects.
- [ ] A profile word containing a space, a quote or `;` reaches the builder's process as the same argv
      an architect's process receives from the same profile. A default `shell.builder` with `$VAR`
      still expands.
- [ ] After a config change, `--resume` and `workspace recover` launch the recorded command and
      harness. `--resume --profile Y` records Y; a harness change starts fresh and says so.
- [ ] A worktree without the file resumes on the default with a notice and then has a record. An
      unreadable file refuses, naming it and `--profile`.
- [ ] `afx refresh` and the mailbox take a recorded `codex` builder's harness from the record.
- [ ] e2e: a builder spawned on the stand-in `codex` profile runs the stand-in. After a Tower restart
      its process is still the stand-in `codex`. After a config change, `--resume` runs it again.

#### Test Plan

- `agent-farm/__tests__/spec-2178-spawn-flags.test.ts`: flag combinations, and refusals a–h through
  `spawn()` with the fakes the existing spawn tests use. It asserts no worktree directory, no porch
  `status.yaml` and no `builders` row after each.
- `agent-farm/__tests__/spec-2178-command-words.test.ts`: generates a builder script from a profile,
  runs it under `bash` with a stand-in that prints its argv as JSON, and compares that argv with the
  architect argv from Phase 3's resolver for the same profile. It also checks that a default
  `shell.builder` with `$HOME` still expands.
- `agent-farm/__tests__/spec-2178-builder-resume.test.ts`: the record read and write, re-choice,
  missing and unreadable files, the harness-change notice, `builderSignIn` on the record's harness,
  refresh's harness source, and the scaffold classification.
- `spec-2178-profiles-tower.e2e.test.ts`: the builder cases above.

### Phase 6: Showing each agent's profile: `afx status`, overview, VS Code, dashboard

**Dependencies**: Phases 3–5

#### Objective

R7: every builder and architect shows `<profile> · <harness>` (`unrecorded` for an older one) in
`afx status`, in Tower's overview, in VS Code's Builders and Architects views, and on the web
dashboard's builder cards and architect list. The command's arguments never appear (R9).

#### Files to Create / Modify

- `packages/types/src/api.ts`: `OverviewBuilder` and the wire `ArchitectState` gain
  `profile?: string | null` and `harness?: string | null`. Absent means an older Tower; null means
  unrecorded.
- `agent-farm/servers/live-agents.ts` (`liveArchitects`): reads the workspace's rows once per call
  (`getArchitects`) and sets `profile`/`harness` by name. It sets only those two fields, never the
  command.
- `agent-farm/servers/overview.ts`: each builder's `profile`/`harness` from
  `readBuilderLaunchRecord(worktreePath)`.
- `agent-farm/commands/status.ts`: a profile column for architects and builders in the table, and
  `profile`/`harness` in `--json`.
- `apps/vscode/src/views/builder-row.ts` (label and `builderRowTooltip`),
  `apps/vscode/src/views/architect-display.ts` and `architect-tree.ts`: the profile name on every row,
  and both values in the tooltip.
- `packages/workspace-views/src/components/BuilderCard.tsx`,
  `apps/web/src/components/ArchitectTabStrip.tsx`: the profile name on each card and tab, and both
  values in the title attribute.

#### Deliverables

- [ ] Wire fields, server population, CLI table and `--json`
- [ ] VS Code and web rendering, with Playwright coverage
- [ ] The done-when composite in the e2e file
- [ ] Tests below

#### Acceptance Criteria

- [ ] `afx status` shows each agent's `<profile> · <harness>`, or `unrecorded`. `--json` carries
      `profile` and `harness`, null when unrecorded. No command argument appears in either.
- [ ] Overview and `/api/state` carry both fields for builders and architects.
- [ ] VS Code rows show the profile name, and both values in the tooltip.
- [ ] The web dashboard renders them for one and for several architects, and for an unrecorded builder
      (Playwright, in the browser).
- [ ] e2e done-when composite, on the stand-ins: a builder on the default, a builder on `codex` and an
      architect on `agy`, each started with one command line and no file edited in between. The test
      Tower is then restarted. Each agent's process command line is still what it started as, and
      `afx status --json` labels all three.

#### Test Plan

- `agent-farm/__tests__/spec-2178-status-labels.test.ts`: the table and `--json` from a fixture
  overview.
- `agent-farm/__tests__/spec-2178-overview-launch.test.ts`: overview and `liveArchitects` with
  recorded, default (naming a harness and naming none) and unrecorded agents, per Decision 1's
  table. It counts reads: one record read per builder and one `architect` query per workspace per
  build.
- `apps/vscode/src/__tests__/builder-row.test.ts` and `architect-display.test.ts`: new cases in new
  `describe` blocks, so existing cases are untouched.
- `agent-farm/__tests__/e2e/spec-2178-profile-labels.test.ts` (Playwright, `pnpm test:e2e:playwright`):
  renders the dashboard on a scratch Tower with N=1 and N>1 architects and an unrecorded builder,
  and asserts the visible text and the title attribute.
- `spec-2178-profiles-tower.e2e.test.ts`: the composite.

### Phase 7: VS Code Spawn Builder and Add Architect profile picks

**Dependencies**: Phases 1, 4, 5

#### Objective

R8: the person picks a profile in VS Code. Spawn Builder adds a pick after the protocol pick. Add
Architect adds a pick and names the choice in its request to `main`. A `choose: person` profile is
confirmed in a modal naming its harness. The command relay can open Spawn Builder but cannot choose a
profile.

#### Files to Create / Modify

- `apps/vscode/src/commands/profile-pick.ts` (new, vscode-free logic plus a thin UI function).
  - It runs `afx profiles --json` through `cli-process.ts` in the workspace, and keeps the entries for
    the role that `startsHere`, `default` first.
  - The pick is skipped when only `default` exists.
  - A `choose: person` choice opens a `showWarningMessage(…, { modal: true })` naming the harness, as
    `approve.ts` does. Only a confirmed choice adds `--a-human-explicitly-approved-this`.
- `apps/vscode/src/commands/spawn.ts`: the pick after the protocol, and `--profile` in the `afx spawn`
  args. Neither command takes a profile as an argument.
- `apps/vscode/src/commands/add-architect.ts` and `apps/vscode/src/extension.ts`: the pick after the
  name. `addArchitectRequestMessage(name, choice?)` names the profile, and for a confirmed
  `choose: person` profile says the person confirmed it, so `main` passes the flag.
- `apps/vscode/src/command-relay.ts`: no change. A test pins that the relay's `spawn-builder` cannot
  carry a profile.

#### Deliverables

- [ ] Profile pick for both commands, the modal and the flag on confirmation
- [ ] Tests below

#### Acceptance Criteria

- [ ] Spawn Builder offers the builder entries that start here, `default` first, and skips the pick
      when only `default` exists. The chosen name reaches `afx spawn` as `--profile`.
- [ ] Add Architect's request to `main` names the chosen profile.
- [ ] A `choose: person` profile passes the flag only after the modal is confirmed. Cancelling starts
      nothing.
- [ ] A relayed `spawn-builder` with extra arguments cannot set a profile.

#### Test Plan

- `apps/vscode/src/__tests__/profile-pick.test.ts`: filtering, order, skip, modal confirm and cancel,
  with `vscode` mocked as the existing command tests mock it.
- `apps/vscode/src/__tests__/add-architect.test.ts`: new cases for the message with a profile.
- `apps/vscode/src/__tests__/command-relay.test.ts`: new case for the relay.

### Phase 8: Docs, skill and architect role line in both trees

**Dependencies**: Phases 1–7

#### Objective

R13 and R3's role line: a person can learn profiles from the shipped docs alone, including the worked
agy example.

#### Files to Create / Modify

- `.claude/skills/afx/SKILL.md`, `.codex/skills/afx/SKILL.md`,
  `codev-skeleton/.claude/skills/afx/SKILL.md`, `codev-skeleton/.codex/skills/afx/SKILL.md`: identical
  today, kept identical. They cover the `profiles` block, `--profile`/`--cmd`/`--harness` and the
  flag, `afx profiles`, the examples, and R9's rule (no secrets in a command; a wrapper script outside
  the repository for one).
- `packages/codev/src/lib/shipped-skill-hashes.ts`: regenerated with
  `pnpm --filter @cluesmith/codev generate-skill-hashes`, never by hand.
- `codev/resources/commands/agent-farm.md`, `codev-skeleton/resources/commands/agent-farm.md`: the same
  material, plus the worked agy example: the `harness.agy` block, the profile naming it, the one-line
  start, and what a relaunch does (a fresh conversation, the role given again).
- `codev/roles/architect.md`, `codev-skeleton/roles/architect.md` (identical today): one line: pass
  `--a-human-explicitly-approved-this` only when the person named that choice.

**The agy block is not invented and not read from any workspace.** R13 requires the example, so this
phase is not done without it. I ask the architect for the block the owner supplies, with
`afx send architect`, as soon as implementation begins (the start of Phase 1), not at this phase.
That leaves the whole implementation for it to arrive. If it still has not arrived when Phase 8's
other work is done, I commit nothing, tell the architect I am blocked on it, and wait.

#### Deliverables

- [ ] Four skill copies, two command docs, two role files, regenerated hashes
- [ ] The agy worked example from the owner's block

#### Acceptance Criteria

- [ ] The skill copies are byte-identical; the role files are byte-identical. `skill-refresh.test.ts`
      (which reads `SHIPPED_SKILL_HASHES`) and the skeleton-parity tests pass.
- [ ] A repository-wide grep finds no doc naming `--architect-cmd` for `add-architect` or
      `workspace start`. No doc shows a command with an argument containing a secret-like value.

#### Test Plan

- The existing hash, parity and doc-sweep suites (`skill-refresh.test.ts`, `bugfix-527-spawn-docs.test.ts`,
  `templates.test.ts`) pass after the regeneration. Read the docs through once against R13's list.

## Acceptance criteria → tests

| Spec criterion | Phase | Test |
|---|---|---|
| R1 layers, malformed shapes, `$`/backtick | 1 | `spec-2178-profiles-config.test.ts` |
| R1 same argv for builder and architect | 5 | `spec-2178-command-words.test.ts` |
| R2 spawn four modes, combinations, `--shell` | 5 | `spec-2178-spawn-flags.test.ts` |
| R2 add-architect, workspace start, `--architect-cmd` | 4 | `spec-2178-architect-flags.test.ts`, `spec-2178-architect-choice.test.ts` |
| R2 `afx profiles --json` shape | 1 | `spec-2178-afx-profiles.test.ts` |
| R3 flag for `choose: person` and one-offs | 1, 4, 5 | resolver, architect-choice, spawn-flags tests |
| R4 a–h, nothing created after | 1, 4, 5 | resolver (messages, order); architect-choice (no row/terminal); spawn-flags (no worktree/porch/row) |
| R5 relaunch paths after a config change | 3, 4, 5 | `spec-2178-architect-relaunch.test.ts`, profiles e2e, `spec-2178-builder-resume.test.ts` |
| R5 per-agent sign-in | 3 | `spec-2178-sign-in-per-agent.test.ts` |
| R4/R5 custom harness (stand-in agy) | 3, 4 | architect-relaunch, mail-tier, profiles e2e |
| R6 older agents | 3, 5 | architect-relaunch, builder-resume |
| R7 display | 6 | status-labels, overview-launch, VS Code view tests, Playwright |
| R8 page picks, relay cannot pick | 7 | profile-pick, add-architect, command-relay tests |
| R11 older Tower refusal; import carries | 4, 2 | `spec-2178-older-tower.test.ts`, `spec-2178-import-record.test.ts` |
| Unchanged (MM, `afx architect`, default first start, `TOWER_ARCHITECT_CMD`) | 3, 5 | existing suites pass unedited |
| Done-when | 6, verify | e2e composite on stand-ins; the owner's run with the real programs at verify |

## Build, packaging and CI

- No new dependencies. New wire types are in `packages/types` (codev-types). Both codev-core and
  codev-sdk import them, and neither imports the other (the boundary tests run in CI).
- `pnpm build` builds types → sdk → codev → apps in the existing order. The VS Code extension and
  `apps/web` consume the new optional fields.
- The e2e file runs under `vitest.e2e.config.ts` (`*.e2e.test.ts`), and the Playwright test under
  `pnpm test:e2e:playwright`. Neither is in the unit run porch's phase checks use.
- **Windows.** This touches process spawning and launch scripts, so the PR dispatches
  `gh workflow run windows.yml --ref builder/spir-2178 -f purpose='profiles: builder launch-script quoting and program lookup' -f suites=true`
  and links the run. Program lookup uses `findOnHostPath`, which already applies Windows' `PATHEXT`.
- Before each push of tests: `scripts/tmp-residue-check.mjs`.

## Costs measured

- **Overview.** One small JSON read per builder per overview build, plus one indexed `architect`
  query per workspace in `liveArchitects`. The cost is measured as a count, not a timing: Phase 6's
  overview test asserts exactly one record read per builder and one `architect` query per workspace
  per build, so a regression that reads more shows as a failure rather than as noise. No cache is
  added; if the overview ever shows this cost, caching by mtime in `resolved-enrichment-cache.ts` is
  the follow-on.
- **Spawn.** R4h's `PATH` lookup is one directory scan per `PATH` entry, run once per spawn.

## What is atomic, and what survives a restart

- An architect's row and its record are written by one SQL statement. A harness change clears
  `session_id` in that same statement.
- If Tower dies between creating the terminal and writing the row, the result is as today: a sibling
  without a row is not recreated, and `main` restarts on the default with R6's notice.
- A builder's record is written by a temporary file plus `rename`, before its launch script. A
  `--resume --profile Y` whose start then fails leaves Y recorded, which is what the person chose.
- Tower restart, reboot and `afx workspace stop` keep architect rows and worktree files. Removing an
  architect (or its permanent exit) deletes the row, and the record goes with it. `afx cleanup`
  removes the worktree, and the builder's record goes with it.
- Held starts are kept in Tower's memory only, as today. Their closures carry the choice. After a
  Tower restart, the person runs the start again.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|---|---|---|---|
| A relaunch path still reads current config | Medium | Agent changes harness mid-life | One resolver behind all four launch sites; each path has a named test in Phase 3; a repository grep for `getArchitectHarness(` and `shell?.architect` in `servers/` at the end of Phase 3 must find only the no-launch-spec branches |
| Changing `tower-utils` signatures forces edits to the Unchanged tests | Medium | Breaks a success criterion | New parameters are optional; without them behaviour is today's; those suites run unedited each phase |
| A test reaches the real codex, agy or claude | Low | Owner's quota or account touched | Stand-ins by absolute path; a guarded `PATH`; the guard fails the file; sign-in checks see only stand-ins |
| Quoting changes what a default builder runs | Low | Builders break | The default path writes today's text byte-identically; existing script tests pass unedited |
| Migration number collides with #2172 or a later PR | Medium | A step skipped | Number read from `origin/main` at Phase 2 and again before the PR; the two-steps-one-number test |
| "profile" confused with screen profile in code | Medium | Wrong module edited | `launch` names in code; "screen profile" in user text |
| Phase 3 is large to review | Medium | Slow review | Its changes are one resolver plus threading it through existing functions; the four duplicated blocks are deleted, not edited |
| The agy block is not supplied in time | Low | Phase 8 cannot finish | Asked for at the start of Phase 1; Phase 8 waits for it, reported as blocked, never shipped without it |

## Documentation Updates

- Phase 8: the afx skill (four copies), `resources/commands/agent-farm.md` (both trees) and the
  architect role (both trees).
- Review phase: `codev/resources/arch.md` gets agent launch records (architect columns,
  `.builder-launch.json`, the record-first rule for relaunch, mail and sign-in) under Agent Farm
  Internals. Whether a hot-tier fact displaces one in `arch-critical.md` is decided there with the
  `update-arch-docs` skill. Lessons go to `lessons-learned.md`.
