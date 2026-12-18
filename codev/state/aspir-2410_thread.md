# aspir-2410 — Conversation view for Codex agents

## Context
Issue #2410, the owner's request: Codex agents get the conversation view Claude Code agents have.
Spec 2136 R15 sets the check first: (1) a record, (2) asks answerable from outside, (3) turn state.
No Baked Decisions section in the issue.

Architect's rules for this work (2026-12-16): Codex's public source and docs read on the web only
(no clone, no download); never launch codex, never read `~/.codex`; a check against a real session
is asked for separately, naming exactly what would be run or read. One line to the architect when
the spec, then the plan, is written and consulted (they read the spec before I build). Whole-suite
runs one at a time among the architect's builders: ask, wait for "go". If too large for one PR,
propose reading first, sending second.

## Specify — what the code says (2026-12-16)
- The view is Claude-only at: `stream.ts` (hello `not-claude-code`), `entries-route.ts`,
  `live/tracker.ts` (turn start from the lifecycle reporter), `tower.ts` (`isClaudeCodeTerminal`,
  interrupt watch), the input channel (`composer.ts` reads the box with `CLAUDE_PROFILE`), and the
  page (`AgentPane.tsx`: `harness === 'claude'`).
- Per-harness parts of reading: record location + containment (`record-location.ts`,
  `session-record.ts`), line → entry (`allowlist.ts`), the version a line names (`raw.version`),
  the contract-version list. The reader itself (lines, cursors, identity, tail) is generic JSONL.
- Codex today: no `session` capability (no pinning, no resume), no lifecycle reporter, so Tower
  holds **no turn state** for a Codex agent (only liveness). Messages reach Codex through the
  render gate with `CODEX_PROFILE`.
- Spec 2093 already reads Codex rollouts (`session-tokens/codex.ts`, `quota/codex-quota.ts`):
  `$CODEX_HOME` or `~/.codex`, `sessions/YYYY/MM/DD/rollout-*.jsonl`, `session_meta.cwd` on line 1.

## Specify — the R15 check (2026-12-16)
Read on the web from `openai/codex` main (commit 93fa3c4, release 0.178.0) and learn.chatgpt.com docs;
nothing launched, downloaded, or read under `~/.codex`. A research sub-agent swept the source; the
load-bearing claims were re-checked by separate page fetches (hooks docs, `rollout/src/policy.rs`, history line types,
`tui/src/cli.rs`, features, hook discovery and trust).
- (1) record: holds. Two history modes (legacy / paginated, paginated the default for new threads);
  the person's prompt is its own event, injected context lives in `response_item` messages.
- (2) asks from outside: a `PermissionRequest` hook that decides hides Codex's own dialog, so no.
  Asks stay in the terminal; an async hook can say one waits.
- (3) turn state: holds through hooks (and turn events in the record).
- Tie: no pinning flag; directory discovery can't be made safe. Hooks give `session_id` +
  `transcript_path`, but under the default shared daemon they run with the daemon's env, so the
  reporter needs `--no-daemon` to know its agent. Non-managed hooks need one trust in `/hooks`.
- Spec proposes: reading in this project, sending from the page as the next issue (architect's
  suggestion). Open questions for the architect: Q1 `--no-daemon`, Q2 trust route, Q3 the split.

## 2026-12-16: spec reviewed, architect's read, plan

- Spec consulted (codex, claude: both REQUEST_CHANGES); every point answered in the rebuttal, spec revised.
- Issue #1796 (the Codex lifecycle reporter, open, PIR) is the reporter half of this project; Spec 1595
  measured on Codex 0.162.1 that `-c hooks.<Event>` hooks fire and see the launch environment.
- From Codex's source (read on the web): an untrusted or changed hook makes Codex stop at start-up on
  "Hooks need review" and wait for a key, every start (`tui/src/startup_hooks_review.rs`). Declaring
  hooks before the person trusts them would park every unattended Codex builder. Trust is kept per
  declaration (key: layer + event + place; hash of the declaration, not of the script it runs).
  `SessionStart` fires at the first turn, not at launch; `SessionEnd` at shutdown, with or without a turn.
  A quiet hook leaves no line in Codex's screen (`history_cell/hook_cell.rs`).
- Architect read the spec. Confirmed D1 (with "--no-daemon only together with the hooks"), D2, D3.
  Asked for: (1) no stall at start-up from untrusted hooks; (2) after a Tower restart, the last session
  id and record path of a Codex agent remembered, bound to its terminal's process (their decision,
  narrowing Spec 1595's memory-only rule for these two values); (3) an early check of the risky Codex
  assumptions before the reporter is built.
- Answers in the spec: hooks declared only once a trust mark shows Codex ran exactly these declarations
  (written by the reporter from a hook Codex ran; asked for once with `afx codex-reporter`, D4, name
  open); restart memory in a new global.db table (migration 36); early check as R12, real-session check
  renumbered R13.
- Plan: 7 phases. Seam and record reading first (may be built once the plan is consulted); page and
  restart memory on the architect's word; reporter and launch after the early check.

## 2026-12-16 19:31Z: architect's word on the plan

- Build now: seam, record reading, the page, the restart memory (phases 1–4). Reporter and launch
  (phases 5–6) wait for the early check.
- D4 confirmed; the command is named `afx codex-view` (with `--off`), the architect's choice: the
  start-up card and the help use that name (spec and plan still say `afx codex-reporter`: rename when
  touched).
- Migration 36 is mine (no other open branch adds a schema step); if main has one at merge, take the next.
- Early check before the owner as main-362: `run` (README as written, step 5's model call included),
  `mine` (owner's own Codex home, no sign-in, trust entries left), `hold`. Start nothing, not even
  `codex --version`, before the architect passes on the word. README additions: (1) never accept an
  update; stop and tell the architect at any unexpected screen; (2) sign-in first and alone, send the
  link and code at once; never print, copy or read the scratch home's sign-in file; (3) before `rm -rf`,
  check S is the full scratch path created and no check Codex runs; (4) for `mine`: CODEX_HOME unset,
  skip step 2 and the logout, read only S/out.txt and the first line of step 5's one record file; list
  the trust entries' names from what Codex shows, without opening its configuration file.

## 2026-12-16 19:51–20:00Z: the early check (R12), on the owner's word `mine`

Four launches of the owner's own Codex (0.177.4), in a private terminal multiplexer, in a scratch folder
outside git, each with the two declarations Codev would use (`SessionStart` async, `SessionEnd` sync,
timeout 3) given by `-c`, and `--no-daemon`. Nothing of Codev ran. One short prompt (launch D).
- Read-only first: `--no-daemon` is in `codex --help`; `features list` has `hooks` and `daemon_auto_start`
  both stable and on.
- Hooks given by `-c` are honoured: both ran.
- An untrusted hook stops Codex at start-up: "Hooks need review / 2 hooks are new or changed", still waiting
  30 s later, no hook run. Two was exactly ours, so "Trust all and continue" trusted ours alone.
- A trusted `SessionEnd` runs at quit with no turn, in the very launch the trust was given.
- Trust lasts between launches: the next three launches showed no review screen.
- Under `--no-daemon` a hook runs with the launching process's environment: two launches at once in one
  folder each reported their own tag and their own session id.
- `SessionStart` fires at the first turn, not at launch (only the launch with a prompt reported one,
  `source: startup`); its `transcript_path` names `sessions/YYYY/MM/DD/rollout-…-<session id>.jsonl`.
  `SessionEnd`'s `transcript_path` is a string even with no turn. The record's first line: `session_meta`,
  `payload.id` = the session id, `cli_version` present, `history_mode: "paginated"` (so this Codex writes
  paginated records), about 28 KB. Hook inputs: `SessionStart` has session_id, transcript_path, cwd,
  hook_event_name, model, permission_mode, source; `SessionEnd` the first four and reason.
- Nothing of the hooks showed on Codex's screen. No folder-trust question in a folder outside git.
- **Not expected: an update question before everything else** ("Update available · 0.177.4 → 0.178.0",
  "Update now" marked, Enter runs a global npm install). Esc skipped it (by Codex's source, Esc/Skip writes
  nothing; "Skip until next version" writes a dismissed version). `-c check_for_update_on_startup=false`
  (in Codex's `-c` list) took it and the update banner away for the later launches. With an update
  waiting, every Codex agent Codev starts without a prompt (an architect, a Machine Manager) stops there
  today; a builder, started with its task as the prompt, likely not (from source, not seen). The delivery
  gate holds mail to it, by the screen's shape (`no-region-end`), not by knowing it. Spec R12a has the
  finding, a fixture and test, and proposal D5 (the `-c` key on every Codex launch); nothing built
  without the architect's answer.
- R4 needs no change: every assumption it rests on held. Left: two trust entries for the check's own
  declarations, one short conversation, Codex's own per-run state. The scratch folder is deleted.

## 2026-12-16 20:05Z: D5 decided

The architect's word on R12a: yes, every Codex launch by Codev carries `-c check_for_update_on_startup=false`
when the probe shows Codex takes it, independent of the hooks, built in phase 6. Additions: one plain line in
the release notes, and R13 sees the question gone on a real agent and Codex still starting when the stand-in
probe refuses the key. The gate's words for Codex's screens are issue #2415, after this merge, on my fixture.
Spec (D5, R12a, R13.5) and plan (phases 6 and 7) say so.

## 2026-12-16 ~20:10Z: phase 1 (seam), built

Golden frames committed first on the unchanged code (SC-SEAM-3), steady over four runs once two races in my
own test were fixed (a record written in place could be read half-written; the shrink case now truncates the
same file). Then the seam: `harnesses/` (types, Claude Code's definition wrapping today's functions, a registry
by harness and kind), the types package's table with Claude Code's row, the reader taking a definition per
`acquire` (one registry for every harness, keyed by path), the stream, the entries route and the session lookup
through the definition, Tower building the registry, and the page reading the table (line channel by `input`).
The golden passes byte for byte after it; no existing test file changed.

Decisions and deviations, small:
- Old callers keep working: `ConversationDeps.claudeHome` without `harnesses` still means "Claude Code alone"
  (the existing tests build deps that way); `findSessionRecord` stays as a wrapper; `acquire` without a
  definition is Claude Code's when the registry has a Claude home.
- `allowlist.ts` and `record-location.ts` keep their closed unions as Claude Code's own; the shared types and
  the counters take plain strings.
- `followAgentSession` stays Claude Code's (no other harness writes derived records); the definition's
  `followsDerived` decides whether it is called. The "ask handling" flag the plan names is not added: nothing
  server-side differs by harness there yet (`askReported` reads the store), so it waits for the phase that
  needs it.
- A line that gives several entries is counted on a copy of the item counter (new `clone()` in the types
  package): peeking each against one counter would miscount entries that depend on each other.
- Test-only toy harness in `harness-seam.test.ts`: head line, a two-entry line never split between windows or
  pages, drops by its own reasons, head misfit, a first line not yet whole, its own record place in errors,
  one registry serving it and Claude Code.
- Setup note for anyone in a fresh worktree: `bugfix-2252-machine-manager-conversation.test.ts` fails 19 of 23
  until the codev package is built once (`npm run build` in `packages/codev`): the Machine Manager's restart
  options need the bundled afx skill, which only the build copies in. Same 19 on the base code; not flaky,
  and all 23 pass after the build.
- Checked, single files: the conversation tests (13 files), the tower routes, #2252, #2290, #2300, unseen
  attach, the Machine Manager role, conversation screen, websocket line, foreign session, line channel; the
  web app's AgentPane, agent-pane-off, ConversationControl, MachineManagerPane, fullscreen. The codev build
  (its type check) and the web app's type check pass. The whole suites wait for the architect's "go".

## 2026-12-16 20:23Z: D5 moved out

The architect's word: the update question stopped newly created Codex architects in two workspaces today, so
D5 ships sooner as its own fix, issue #2417; I take it from main when merged and do not build it. Learned
today, for R13 and the start-up card (issues #2415, #2417, not mine to fix): Codex's folder-trust dialog
("Trust this folder?", "Trust and continue" marked) stops an agent in a folder Codex has not been told to
trust, drawn after an ordinary composer; and a line starting with `/arch-init` stays unsent in Codex's box
(Codex does not run skills as slash commands). Spec (R12a, R13.5, D5) and plan (phases 6, 7) say so.

## 2026-12-16: phase 2 (reading Codex's record), on single files

Codex is registered beside Claude Code: its definition (location, head, allowlist, version list empty) under
`harnesses/codex/`, the shared `codexHome()` (quota code now uses it too), and an `interrupted` system entry
that the page draws as the plain interrupt and the counter counts as one item. Live attach follows the types
table's `live` capability, so a Codex agent gets no live cards. Things worth knowing:

- R5.3 needed a stream change: the session check now notices when the agent's latest report names another
  record for the session shown, and sends `reset { replaced }` and the new record's window (or "no record"
  when the named one is refused). Claude Code's report names one record per session, so its streams never
  take that branch; the golden frames are unchanged.
- A head that does not fit now carries the version it names, so the `misfit` event and the log say Codex's
  version rather than "unknown".
- Read from memory, to be confirmed by R13 or the format check: `exec_command` takes `cmd` (also read as
  `command`), and `shell_command` is a command tool. A wrong guess only changes which card is drawn.
- Codex's compaction is a `compact_boundary` with no summary after it: the page's pairing of the two halves
  is checked in phase 3 when the Codex row is added.
- The fixtures are written by hand from the format, each with fields that must never pass marked SECRET.

Single files run: the three new Codex test files (39), stream, golden, seam, Spec 2093 quota tests (146),
the whole conversation server directory and its neighbours (1530), the page's item, card and message tests
(87); codev, web and web-test type-checks clean. Whole suites still wait for the architect's slot.

## 2026-12-16 20:37Z: R13 gains the skills check

The architect's addition: in the real-session check, `/skills` (or `$`) in a real Codex agent should list
Codev's skills with repo scope (issue #2419's builder read in Codex 0.178.0's source that a project's
`.codex/skills` is still read; R13 sees it once). Added to R13.5.

## 2026-12-16: phase 3 (the Codex tab's view)

Codex's row is in the types table (`input: false, asks: 'terminal', live: false`). The page's words for
the program live in `apps/web/src/conversation/program.ts`, one set per row (name, reply label, thinking
note, start-up text), given to the cards through a context; a view not told its harness keeps Claude Code's
words, so every existing test and caller is unchanged. Codex's steps get their own labels ("Command", "File
change", ...) on the closed line, not the `codex.` names, and cards in `tools/Codex.tsx`; a file change's
unified diff is drawn line by line (`render/diff.ts`, `unifiedDiffLines`).

Decisions a reader should know:
- The Machine Manager pane on Tower's page passes the view only a harness whose definition serves the
  Machine Manager (Claude Code's), so a Codex Machine Manager's pane is as it was (R3.4). The page has no
  per-kind list in the table, so this is a small set in `MachineManagerPane.tsx`, beside the one place it
  matters.
- Existing tests that took Codex as "a harness the view does not read" now use `agy` for that, and assert
  Codex's new behaviour beside it (`AgentPane.test.tsx`, `App.agent-pane-off.test.tsx`,
  `view.scenarios.ts`), as R2.4 lists.
- The browser scenarios run against the stub Tower (single view and dashboard tabs). Their check that the
  conversation's requests stay under the page's place is the fixture's half of SC-PAGE-4; the real half
  (Codev Cloud's prefix stand-in, content policy) needs a scratch Tower with a Codex agent, which the
  real-Tower suite cannot make yet: that comes with the launch phase's stand-in `codex`.
- The screenshots showed one wrong sentence: an opened compaction said "The summary is not in the record
  yet.", which on a Codex tab is never true (R6.6: the summary never leaves Tower). The compaction note is
  now one of the program's words: Codex's says its summary is not shown here.
- Checks: the page's unit tests (the conversation folder, AgentPane, the setting-off app, the Machine
  Manager pane) and the browser scenarios in Chromium (Codex's, and the existing view and channel ones,
  whose Codex tab is now an agy tab) pass; screenshots at phone width, then desktop, are in
  `codev/reviews/2410-conversation-view-for-codex-ag/`.

## 2026-12-16: the start-up card, decided for phase 6

The architect read the phone pictures: one Open terminal on the screen (the line under the conversation
keeps it, the card drops its own), and the card says only what applies. That needs to know whether this
agent was launched with the reporter, which Tower learns in phase 6, so the change is there (spec R7.6,
plan phase 6). A third case beside the two asked for: the mark exists now but this agent was started
before it, so "it shows from the first prompt" would be untrue; the card says the agent was started before
the setup and that agents started from now on show theirs. SC-PAGE-4's real half (a stand-in codex in the
real-Tower suite) is in phase 6 too, by the architect's agreement.

## 2026-12-16: phase 4 (restart memory)

Migration 36 adds `conversation_record`: per terminal, the session id and record path of a Codex agent's
latest report, and the terminal's process (its shellper's id, else its own, and the start time) as
`terminal_sessions` held it. The plan also named "when it was written"; it is left out, because SC-REC-7
checks that only the session, the record and the process are stored, and nothing would read it.

- Written from the store's applied-report notice (as the session follow listens), for a harness whose
  definition says `remembersRecord` (Codex only); only when what the row would hold changes, so a turn's
  many reports write once. A report of a new session with no record yet deletes the row, so a restart shows
  what the view showed.
- Read by the stream at its start, and by the entries route, only when the store holds nothing for the
  agent; the record is judged by the harness's check as a reported one is. The read checks that the
  terminal still records that process and that the process runs with that start time, else deletes the
  row. The delete names the whole row, so a report that replaced it meanwhile is kept.
- The sweep runs right after Tower's terminal reconcile and deletes rows whose terminal is gone or records
  another process. No foreign key, as the spec says.
- Ten older migration tests list every later step; each now lists v36 too.

## 2026-12-16: phase 5 (the reporter, its trust mark and afx codex-view)

Built on stand-in `codex` programs only; no real Codex was started and nothing of Codex's own home was
read.

- The script and everything around it live in a module of their own, `utils/codex-lifecycle-reporter.ts`,
  rather than inside Claude Code's `lifecycle-reporter.ts` as the plan said: Claude Code's file only exports
  its write-if-changed helper now, so its installed files cannot change. The script is installed beside
  Claude Code's in the hooks folder.
- The trust mark is written on `SessionStart` and `SessionEnd` whatever the identity (the command's own run
  is no agent's), keyed by the resolved Codex home, through a temporary file and a rename, keeping the other
  homes' entries. The hash in `CODEV_CODEX_DECLARATIONS` must look like one, or no mark is written.
- `afx codex-view` ignores Ctrl+C while Codex has the terminal, so quitting Codex never ends the command
  before it reads the mark. It counts only a mark written for these declarations after it started Codex.
  `--off` deletes this Codex home's entry, and the file with the last one.
- R4.7: a definition flag `asksReported` (Claude Code's true, Codex's false) for `askReported`, and the
  session follow now asks the definition's `sessionFollow` before anything else, so a Codex agent's reports
  write nothing and log nothing there. The interrupt watch was already gated by its flag; a test now shows
  Tower's watch finds no target for a Codex terminal beside a Claude Code one.
- Checked by hand, outside the test runner: `afx codex-view --help`, `--off`, and a whole run with a
  stand-in on a PATH that holds no real Codex (eight declarations and `--no-daemon`, the mark written,
  exit 0), all on scratch folders.

## 2026-12-16: phase 6, part 1 (Codex agents launched with the reporter)

- One router, `utils/reporter-injection.ts`, for every launch path: Claude Code's settings injection
  unchanged (its own resolver, untouched), Codex's declarations when the probe of the program the launch
  runs and the trust mark allow, nothing for OpenCode, a custom harness or a Codex Machine Manager. It is
  a module of its own, not a branch inside `resolveLifecycleReporterInjection` as the plan said, so the
  Codex modules and Claude Code's reporter do not import each other in a circle.
- Codex's provider gains `buildHookDeclarationInjection` (argv as is; in the launch script each argument
  is one single-quoted word). Tests have `sh` and `bash` parse the fragment back and compare it byte for
  byte with the argv form, for script paths with spaces, quotes and a Windows drive; the same test runs on
  Git Bash in the Windows workflow.
- The probe is keyed by the program the launch runs (the record's first word, else the configured
  command's), so a flag is only passed to the program that was asked. Change from the plan: Tower does not
  probe at its start (that would run `codex` for people who have none, and warn each time); Tower's start
  of a Codex architect waits for the probe once, within its 5 s, as `afx spawn` does before writing a
  builder's script. Restarts are synchronous and read the kept answer; one built before any answer is
  today's. Callers at once share one probe.
- A Codex architect only launches through `buildArchitectArgs` (its provider has no sessions), so the
  program is passed there: a start from config or from its record, and the clean-exit rerun. `afx
  architect` without Tower strips the agent's identity and has no Tower to report to, so it stays as it is.

## 2026-12-16: phase 6, part 2 (the start-up card's three cases; SC-PAGE-4 on a real Tower)

- `session` gains an optional `reporter` (`launched`, `not-set-up`, `set-up-since`), sent only for a Codex
  agent while its record is not found; spec R8.3 now names it. Tower decides it per agent: an architect
  whose launch arguments hold the declarations, or a builder whose launch script exports their hash, was
  launched with the reporter; otherwise the trust mark for the current declarations and Tower's Codex
  home says whether it was set up since.
- The page says only that case's text (R7.6, word for word); a Codex card has no Open terminal of its own,
  so the screen has one, the line's. Claude Code's card keeps its button and text. A frame with no case
  (no Tower serving Codex sends none) gets the text that asks for the setup.
- The real-Tower suite (nightly): its driver now launches an `agy` stand-in for the shared view
  scenario's `builder-agy` tab (it launched the `claude` one, which Tower would read as Claude Code), and
  SC1.4 expects a Codex builder's control. SC-PAGE-4's real half: a Codex builder on a scratch Tower behind
  the prefix stand-in shows the not-set-up case, then the conversation of a rollout record written under
  the scratch HOME's `.codex` and reported as its reporter would, with nothing outside the prefix and no
  policy violation. The scratch Towers blank `CODEX_HOME`, as they blank `CLAUDE_CONFIG_DIR`.

## 2026-12-16: phase 1's porch done

- The first run of the codev suite failed one test: bugfix #2277's rule that no unit test writes a new
  executable file (macOS checks each new one before its first run, one at a time for the machine). The
  Codex stand-ins of phases 5 and 6 did; they now go through `writeNodeScript`, as the rule asks. The
  second run passed, and porch recorded the build.
- The web suite had two older tests that used a Codex agent as the one with no conversation view
  (fullscreen `view=conversation`, and a stuck session's Open). Since phase 3 Codex's is read; they use
  `agy` now, the harness whose view is not read, as phase 3's AgentPane tests do.

## 2026-12-16: a change from the plan for phase 7 (R13.4)

- R13.4's check against a real session reads "a scratch Tower's log of the reports it received". Tower
  only logs a lifecycle report that it could not apply, so that log did not exist. Phase 7 adds one line
  per report received, behind `CODEV_DEBUG`: the agent, session id, event, time, record path and the
  kind of input it waits for. Never the summary or tool text. The format check prints full session ids,
  because the prefixes of two ids made within the same minute collide.

## 2026-12-16: phase 7 written ahead; phases 2 to 5 recorded

- Phase 7's code and docs are committed ahead of its porch turn: the record-format check (a module, a
  script that runs it over a record, and its test), the received-report line under `CODEV_DEBUG` with its
  tests, and the docs (arch-critical's state line for `conversation_record`, arch.md's Codex section and
  the pattern exception it is, agent-farm.md in both trees, the four afx skill copies, the testing guide).
  Not yet done: R13 against a real session, and the contract-versions update, both on the owner's word.
- Phase 4's first porch done failed one test, `skill-refresh.test.ts`: the afx skill had changed and the
  shipped skill hashes had not. They are regenerated (`pnpm generate-skill-hashes` in packages/codev);
  any further skill edit needs the same. The second run passed.
- Porch has recorded phases 2 (reading), 3 (page), 4 (memory) and 5 (reporter), each on the architect's
  go; no flaky test seen. Phase 6 (launch) waits for the architect's next go.

## 2026-12-16: phases 6 and 7 recorded; review next

- Porch has recorded phase 6 (launch) and phase 7 (check), both on the architect's go, each passing the
  build and the whole unit suite on the first run. All seven plan phases are done, and the project is in
  review. No flaky test seen in any phase.
- The Windows workflow passed every job on phase 6's launch code; a new run is due on the gate head.
- Still to come, in review: merge main (and take #2417's update key once it merges), the whole suite and
  e2e on that merge (a heavy run, on a slot from the architect), the real-Tower e2e for SC1.4 and
  SC-PAGE-4, the dashboard browser suite once on the gate head, and the PR. R13 against a real Codex
  session and the contract-versions update wait for the owner's word.

## 2026-12-17: review

- Main merged in; one conflict in `AgentPane.tsx` (#2404's read-only rule kept beside the harness table).
  #2417's update key is not in main yet (its PR is open), so it is not here.
- The heavy runs, one after another on the architect's go: codev units (807 files passed), web units
  (132 files passed), the codev e2e suite, then the real-Tower conversation suite on two trial Towers with
  stand-ins only. Nothing needed a real Codex, agy or Claude Code.
- Two of this branch's own tests failed there, and are fixed: the stream e2e still expected a Codex
  architect to be refused (R2.4's list missed it; its other harness is now a builder named `agy`, since
  OpenCode cannot be an architect), and SC-PAGE-4's real-Tower half, first run here, reported for a builder
  Tower had no row for (its driver now writes the row as `afx spawn` does) and took xterm's hidden input for
  the view's box. SC-PAGE-4 passes three runs of three.
- Review written (`codev/reviews/2410-conversation-view-for-codex-ag.md`); four lessons routed to the cold
  file, one of them added to an existing lesson that already said porch never runs the e2e files.
- Still to come: the PR, its consultation, the Windows run and the dashboard browser suite on the gate head.
  R13 waits for the owner's word.

## 2026-12-17: PR consultation and the gate head

- PR #2430. Its consultation: Codex and Claude both asked for changes. Every point is answered in
  `2410-review-iter1-rebuttals.md`. Changed: a quoted program path is one program; a test that the page's
  words and the harness table hold the same harnesses; two stray comments; a deviation named. The rest
  (R13, the e2e suites whole, Windows and the dashboard suite) belonged to the gate head.
- Main taken twice more: #2417's update key now sits beside the reporter in every Codex launch; #2401's
  upload folder beside the harness's words in the view. Skill hashes regenerated for main's afx skill.
- Three failures found on the way to the gate head, none in the feature's code: `afx architect`'s new #2417
  test, which only failed once both changes were in one branch (it now passes the program it spawns); Spec
  2402's Peers panel test, which failed on every Windows checkout (CRLF; it is on main too, and fixed here);
  and this branch's golden of Claude Code's frames, which labelled files by inode, and Linux reuses a freed
  one (the test now keeps replaced records linked).
- On the architect's go, every local suite whole on `e1e4c94ee`, then the Linux CI, Windows and the
  dashboard suite on the gate head `34333c01a`.
- Next: R13, on the owner's word; then the `pr` gate.

## 2026-12-17: R13, the real Codex session

- Ran on the owner's word, with their own Codex home (no separate sign-in), Codex 0.177.4, the smallest
  model the account lists by `--model`, on a scratch Tower on its own port; about 13.5 of the 20 minutes of
  Codex time allowed. No limit, upgrade, payment or account screen. Each of Codex's own screens met (folder
  trust, the update question, the hooks review) was named to the architect before it was answered.
- Passed: a builder launched as today before setup; `afx codex-view` and trusting exactly Codev's 8 hooks;
  hooks given by `-c` honoured, trust kept between launches, each session reporting as its own agent; a
  plain answer, a file edit, an approval approved and declined, `/compact`, Esc Esc, `/new`, a relaunch,
  `/skills`, a Tower restart with an idle agent, all in the view at phone width; the format check on the
  records the reports named. Not reached: Codex architects, two reporting agents at once, a skill's slash
  name left unsent, the input box measurements.
- Found one fault: Codex runs `PreToolUse` at the same moment as the ask it comes with, our hooks are async,
  and once its tool activity arrived second and ended the ask, so the view said working while Codex waited
  for an approval. `PreToolUse` is no longer declared. Also fixed: `afx codex-view` passes #2417's update key
  (R13 met Codex's update question there first), and the format check no longer asks a session that called
  no tool to report one.
- A surprise worth knowing: on restart Tower ends every session of a workspace under the system's temporary
  folder, so a scratch workspace for a restart check must live elsewhere.
- Everything the run made outside the owner's Codex home is deleted; what Codex wrote into that home by its
  own working was listed for the architect, with how to remove each; nothing there was removed by me.
- Main taken once more (#2429, #2433). 0.177.4 added to the versions the format check passed.
- Next: push, CI on the new head, then the `pr` gate.

## 2026-12-18: one Open terminal on the waiting screen

- The architect read the phone pictures: a Codex agent's waiting screen showed Open terminal twice, in the
  asking card and in the line under it. The card now keeps its sentence and drops its button where that
  line is drawn (both buttons switched the tab to its terminal); Claude Code's card is unchanged. Main
  taken again with the decision cards; the waiting pictures redrawn at phone width and desktop.

## 2026-12-18: verify, the approved head running

- The owner approved the PR on head 1f89d4cc7. No dev command is set for worktrees here, and a real Codex
  session needs the owner's word (R13 was that, on an earlier head), so the head was shown running two ways:
  - The page: the Codex browser spec in Chromium, the head's page code against the fixture Tower: 11 passed.
    Its phone pictures, looked at: waiting reads "Codex is asking in the terminal: Bash rm -rf build", with
    no button in the card and the one Open terminal in the line under it; idle with the steps open shows the
    tool, the command and the compacted note open, "Idle" above that line.
  - The Tower side: the built format check, the head's reader, on the committed Codex fixture records
    (paginated, Codex 0.178.0; legacy, 0.162.1): no item failed; envelope, head, the lines and fields, and
    the legacy tool names passed; the 7 items that need a live Codex or its home were not checked.
- verify-approval not asked; porch records verify as not requested.
