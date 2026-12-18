# Review: Conversation view for Codex agents

## Summary

A Codex architect's or builder's tab now has the same one control as a Claude Code tab, and the view
shows the person's messages, Codex's answers and its tool steps as Codex records them. Typing, Stop and
answering approvals stay in the terminal: the view says so and gives Open terminal. Everything that
differs between harnesses is now one definition per harness behind a seam, and Claude Code goes through
it with its frames unchanged byte for byte. Codex agents report their turns to Tower through a reporter
given per launch, and only once the person has trusted it in Codex's own screen (`afx codex-view`).
Built in seven plan phases on one branch. Sending from the page is the next issue (#2414). The check
against a real Codex session (R13) ran on the owner's word, with the owner's own Codex home and 0.177.4:
it found one fault in the view's state (fixed: Codex's `PreToolUse` is no longer declared) and passed
every item it reached; what it did not reach is listed under SC-R13.

## Spec Compliance

**The seam and Claude Code**
- [x] SC-SEAM-1: Claude Code's tests pass unchanged. The existing tests that changed are R2.4's list (a
  Codex architect or builder now served), plus the ones listed under Deviations that R2.4 did not name
  (Phases 1, 3; the stream e2e test in review).
- [x] SC-SEAM-2: a third harness defined in `harness-seam.test.ts` alone is streamed and paged by the
  shared stream and routes; one registry serves it and Claude Code at once (Phase 1).
- [x] SC-SEAM-3: `claude-frames-golden.test.ts` was committed on the unchanged code first, and passes byte
  for byte after the seam and every later phase (Phase 1).
- [x] SC-SEAM-4: a Codex Machine Manager keeps `not-claude-code`, and the Tower page's pane passes the view
  only a harness whose definition serves the Machine Manager (Phases 1, 3).

**The reporter**
- [x] SC-REP-1: the reporter script, fed each hook's documented input, posts R4.2's event with the
  identity, session and record; posts nothing without an identity; writes nothing to standard output and
  exits 0 when Tower is down, slow or refusing, and on malformed input (Phase 5).
- [x] SC-REP-2: every launch path (an architect's start and restart, a builder's script and its relaunch)
  carries the declarations exactly when the probe and the trust mark allow, and is today's command
  otherwise, over every probe outcome; `--no-daemon` never without the hooks; the launch-script fragment is
  parsed back by `sh` and `bash` (and Git Bash on Windows) and compared byte for byte with the argv form
  (Phase 6).
- [x] SC-REP-3: a Codex agent's reports set its served state; `askReported` stays false, the interrupt
  watch finds no target, and the session follow writes nothing (Phase 5).
- [x] SC-REP-4: the trust mark is written atomically per Codex home from `SessionStart` and `SessionEnd`
  with `CODEV_CODEX_DECLARATIONS` set, and not without it; `afx codex-view` against a stand-in launches it
  with exactly the agents' declarations and `--no-daemon`, reports success exactly when the mark appears,
  and `--off` removes it (Phase 5).
- [x] SC-EARLY: the early check (R12) ran on the owner's word before the reporter and the launch change
  were built; its findings are in the thread, and R4 needed no change. It found Codex's update question,
  which became issue #2417 (below).

**Finding and reading the record**
- [x] SC-REC-1 to SC-REC-6: the reported path's checks and refusal counts; both history modes' entries,
  with no field outside R6 (checked by walking every key); unknown lines, events and items skipped and
  counted; misfits with Codex's version; a first line not yet whole waited for; pairing across a window
  boundary on the page; a new session within 2 s, a new record for the same session (`reset { replaced }`),
  shrink and replacement, cursors; two Codex agents in one folder with interleaved reports; no report, no
  record and an unreadable record (Phase 2).
- [x] SC-REC-7: after a restart, a Codex agent whose terminal still runs the recorded process is streamed
  from its remembered session and record; a gone or reused process, a gone terminal and a re-inserted
  terminal row each behave as the spec says; only session, record and process are stored; Claude Code
  writes nothing there (Phase 4).

**The page**
- [x] SC-PAGE-1 to SC-PAGE-3: the control, the conversation from a fixture stream, each tool card, the
  interrupt marker, the line "Codex takes typing in its terminal." with Open terminal and no box, no frame
  of the box on the connection; the waiting card naming the tool; the start-up card; Codex's name in the
  banner and cards, Claude Code's words unchanged (Phase 3; the start-up card's three cases in Phase 6).
- [x] SC-PAGE-4: through the prefix stand-in, nothing outside the prefix and no content-policy
  violation, against the stub Tower (Phase 3) and on a real scratch Tower with a stand-in Codex builder
  (Phase 6). The real-Tower half first ran in review, failed on its own test's setup, and passes since
  (three runs of three; see Deviations).
- [x] SC-PAGE-5: at 390×844 with touch, no sideways scrolling and controls at least 44 px; screenshots in
  `codev/reviews/2410-conversation-view-for-codex-ag/` (Phase 3).
- [x] SC-PAGE-6: the dashboard browser suite passed on the gate head `34333c01a`; the run is linked in the
  PR.

**Limits kept, and the real session**
- [x] SC-LIM-1: no test, script or CI job launches Codex or reads a real Codex home. Every `codex` a test
  runs is a stand-in; Tower's probe is off under a test runner unless a test asks, and then runs a
  stand-in (Phases 5, 6).
- [x] SC-LIM-2: the format check passes its fixtures and reports per item (Phase 7).
- [x] SC-R13: **run on 2026-12-17**, on the owner's word, cut to 20 minutes of Codex time (about 13.5
  used), with the owner's own Codex home (their word: no separate sign-in), Codex 0.177.4, the smallest
  model the account lists by `--model`, a scratch Tower on its own port. No limit, upgrade, payment or
  account screen appeared. Line by line:
  - Before any setup, a Codex builder launched exactly as today (no hooks, no `--no-daemon`, #2417's key):
    **checked**. `afx codex-view`, then trusting the hooks in Codex's screen: **checked**; Codex said "8
    hooks are new or changed" and trusted exactly Codev's 8, none of the owner's own. Before the review
    screen Codex first showed its update question, which the command's words did not prepare for:
    **fixed** (below).
  - Builders spawned with the reporter (five): **checked**: all eight hooks given by `-c` were honoured,
    trust was kept between launches (no review screen after the first), each session's reports named its
    own agent (under `--no-daemon`, in the agent's own environment), and no reporter line appeared on
    Codex's screen. Codex **architects: not checked**.
  - A plain answer, a file edit, `/compact`, an edit of an earlier message (Esc Esc), `/new`, and an agent
    relaunched after its Codex exited: **checked** in the view, phone width and desktop, no sideways
    scroll. Esc Esc wrote a new record for the same thread, the reports named it, and the view followed.
    `/compact` fired no hook (the view stays idle while Codex compacts; its divider comes from the record).
    `/new` first asks where the new conversation should run, in the terminal; the view follows from its
    first prompt.
  - A command approval: **checked**, approved once and declined once. The owner's own settings never
    asked, so the approving builder was launched with `-s read-only -a on-request` (Codex 0.177.4 refuses
    `approval_policy=untrusted`). `PermissionRequest` fired, async, and Codex's dialog stayed in the
    terminal. A decline ended in an interrupt, whose report ended the needs-input (R4.8). **The fault:**
    Codex ran `PreToolUse` at the same moment as `PermissionRequest` (the same millisecond once, 2 ms apart
    once, in either order); arriving second, its tool activity ended the ask, and the view said working
    while Codex waited. Fixed by not declaring `PreToolUse` (Deviations); the other declarations are
    byte-identical, so what was checked of them holds. Not rerun against Codex.
  - A second reporting builder at the same time: **partly**: a reporting builder ran beside one not
    reporting, each session's reports naming its own agent; two reporting builders at once: **not
    checked**. A second architect in the same folder, both on Codex: **not checked**.
  - After the scratch Tower's restart, an idle Codex agent's view showed its last conversation (R5.5):
    **checked**, with the state "State not known yet" until the next report. It holds for a workspace
    outside the temporary folders: on restart Tower ends the sessions of a workspace under the system's
    temporary folder (existing behaviour), which the first try met.
  - No agent stopped at Codex's update question (R12a, D5): **checked**. Codex's folder-trust question met
    once per scratch workspace, answered in Codex's screen. A skill's slash name left unsent: **not
    checked**. `/skills` lists Codev's skills among Codex's own: **checked**. The optional input-box
    measurements (R13.6): **not checked**.
  - The format check (R9.3) on the six records the reports named: every item of R9.1 checked from files
    passed (paginated records, `cli_version` in the head); two not checked (no legacy record, since this
    Codex writes paginated ones; trust is seen on screen). 0.177.4 is now in
    `harnesses/codex/contract-versions.ts`.
  - What the view relies on that was not checked: Codex architects (the same reporter and reader, keyed
    by the architect's identity), and two reporting agents at once.

## Deviations from Plan

- **After R13 (the real session):**
  - Codex's `PreToolUse` is not declared (spec R4.2 amended): it ran at the same moment as the ask it
    comes with and could end it (SC-R13). Seven declarations, not eight. Codex keys its trust by event
    and position, so a home that trusted the eight should keep trusting the seven (not checked); Codev's
    trust mark records the declarations' hash, so `afx codex-view` is run once more.
  - `afx codex-view` passes #2417's update key, as every agent launch does: R13 met Codex's update
    question before the hooks' review, and the command's words did not mention it.
  - The format check asked every session for tool activity; R13's sessions that only answered had none to
    report. It now asks it only of a session whose record holds a tool call (a paginated tool item is read
    as its call and result together).
  - Main taken once more (#2429, #2433): the gate fixtures' notes kept both entries; skill hashes
    regenerated.
  - At the architect's review of the phone pictures: a Codex tab's waiting card no longer carries its own
    Open terminal; the line in the box's place has one, always on the screen, and both switch the tab to
    its terminal. Claude Code's card keeps its button (it has no such line). Main taken again (#2436, and
    the decision cards, PR 2434); the waiting pictures redrawn.
- **Phase 1 (seam):**
  - Older callers keep working: `ConversationDeps` without `harnesses` still builds the definitions from
    `claudeHome` (and Codex's home), so the existing tests' deps needed no change; `findSessionRecord`
    stays as a wrapper.
  - `allowlist.ts` and `record-location.ts` keep their closed unions as Claude Code's own; the shared
    types and the counters take plain reason strings.
  - The plan's "ask handling" flag waited for phase 5, the first phase that needed it (`asksReported`).
  - A line that gives several entries is counted on a copy of the item counter (`clone()`, new in the
    types package): counting each against one counter would miscount entries that depend on each other.
- **Phase 2 (reading):** the legacy command tools are wider than R6.4's list: `shell_command` is drawn as a
  command beside `shell`, `exec_command` and `local_shell`, and a command is read from `cmd` when there is no
  `command` (both from memory of Codex's tools, to be confirmed by R13 or the format check). A wrong guess
  only changes which card is drawn. R5.3 needed a stream change the plan did not name: when an agent's latest report
  names another record for the session shown, the stream sends `reset { replaced }` and the new record's
  window. A head that does not fit carries the version it names. Codex's interrupt is a new `system` entry
  of subtype `interrupted`, as R8.2 says.
- **Phase 3 (page):** the page's words for each program are in `apps/web/src/conversation/program.ts`,
  given to the cards through a context; a view not told its harness keeps Claude Code's words. The
  compaction note became one of the program's words, after the screenshots showed Claude Code's ("The
  summary is not in the record yet.") on a Codex tab, where it is never true.
- **Phase 4 (memory):** the plan's "when it was written" column is left out: SC-REC-7 checks that only the
  session, the record and the process are stored, and nothing read it.
- **Phase 5 (reporter):** the reporter is its own module, `utils/codex-lifecycle-reporter.ts`, not part of
  Claude Code's `lifecycle-reporter.ts`, which only exports its write-if-changed helper now, so Claude
  Code's installed files cannot change. The command is `afx codex-view` (the architect's name; the spec
  said `afx codex-reporter`).
- **Phase 6 (launch):**
  - One router, `utils/reporter-injection.ts`, for every launch path, rather than a branch inside
    `resolveLifecycleReporterInjection`: the Codex modules and Claude Code's reporter would have imported
    each other in a circle.
  - Tower does not probe Codex at its own start: that would run `codex` for people who have none, and warn
    each time. Tower's start of a Codex architect waits for the probe once, within its 5 s, as `afx spawn`
    does before writing a builder's script. A restart reads the kept answer.
  - The start-up card's three cases (R7.6) moved here from phase 3, on the architect's reading of the phone
    screenshots: the card needs to know whether the agent was launched with the reporter.
  - Codex's update question (R12a, proposal D5) is not built here. The architect moved it to its own fix,
    issue #2417, because it stopped new Codex architects in two workspaces that day.
- **Phase 7 (check):** Tower now logs each lifecycle report it receives, under `CODEV_DEBUG` (agent,
  session, event, time, record path, an ask's kind; never its text), because R13.4 reads that log and Tower
  logged only the reports it could not apply. The format check prints whole session ids. Written ahead of
  its porch turn, recorded on the architect's go.
- **Review:**
  - Main merged in, with one conflict in `AgentPane.tsx` (#2404's read-only rule kept beside the harness
    table).
  - The review's e2e runs found two of this branch's own tests broken, both now fixed:
    - `spec-2136-stream.e2e.test.ts` still expected a Codex architect to be refused; R2.4 did not list it.
      It now expects one served (hello, then its session not known) and checks the refusal on a builder
      whose stub is named `agy` (OpenCode cannot be an architect, so it could not stand in). Its scratch
      Tower now blanks `CODEX_HOME`, as the other scratch Towers do, and a failed activation prints
      Tower's log.
    - SC-PAGE-4's real-Tower test, written in phase 6 and first run here, reported for a Codex builder
      Tower had no row for (`UNKNOWN_AGENT`): a builder's terminal made by `POST /api/terminals` is not a
      spawned builder. The driver now writes the builder's row as `afx spawn` does, as other e2e tests
      write rows "as Tower would have". Its check for "no box" looked for any `textarea`, which found
      xterm's hidden input in the tab; it now looks for the view's box (`.cv-input`).
  - Main merged in twice more after the PR consultation. The first brought #2417's update key, which
    every Codex launch now carries ahead of this branch's reporter declarations; the conflicts were in
    the launch code (`spawn-worktree.ts`, `harness.ts`). The second brought #2401's upload folder, which
    `ConversationView` now passes beside the harness's words, and `StuckSession.test.tsx`. Each kept
    both sides. The skill hashes were regenerated for main's afx skill.
  - Together with #2417, the unit suite found one failure that neither branch had alone. #2417's new
    `afx architect` test mocks the config module without `getResolvedCommands`, which the reporter
    called to find the program. `afx architect` now passes the program it spawns, which is also the
    one the probe should ask.
  - The gate head's Windows run failed `peer-panel-template.test.ts` (Spec 2402's, from main): the test
    cuts declarations out of `tower.html` up to `;\n`, and a Windows checkout gives the file CRLF, so
    each cut came back empty. Fixed in place: the test reads the template with LF line ends. It fails
    the same way locally against a CRLF copy without the fix, and passes on LF and CRLF with it.
  - The Linux CI run on that head failed this branch's own golden of Claude Code's frames (SC-SEAM-3), with
    every frame the same and only the cursors' file labels shifted. The golden numbers a cursor's file by
    its device and inode. The test renames a new record over an old one, and Linux handed the freed inode
    to a later record, which took the old one's number. It had passed by chance before. The test now keeps
    each replaced record hard-linked until it ends, so no inode is freed; the golden file is unchanged.
  - The other tests R2.4 did not list were changed in earlier phases: `App.fullscreen.test.tsx` and
    `StuckSession.test.tsx` (agy now plays the harness the view does not read), the ten migration tests
    that list every later step (v36 added), and `session-follow.test.ts` (its fake gains the definition's
    `follows`).

## Consultation Feedback

The workspace's consultation runs two lanes, Codex and Claude (`.codev/config.json`), so no Gemini
review is recorded. ASPIR runs no review per plan phase.

### Specify Phase (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: the launch questions (Q1 to Q3) were left open → **Addressed**: they became decisions D1 to
  D3, which the architect confirmed.
- **Concern**: the real-session check was a prerequisite with nothing enforcing it → **Addressed**: it is a
  condition of merging (now R13, SC-R13).
- **Concern**: the plan for flags did not prove Codex takes them → **Addressed**: R4.5's probe of
  `features list` and `--help`. Codex's source showed an unknown `-c` key stops Codex before it starts, so
  this mattered more than it looked.
- **Concern**: keep Codex sessions out of Claude Code's resume path → **Addressed**: R4.7, SC-REP-3.
- **Concern**: the misfit boundary was vague → **Addressed**: R6 names each line's required and optional
  fields.
- **Concern**: cut R12's input-box measurements → **Partly addressed**: kept as optional, only if the owner
  agrees, to spare a second real session for #2414.

#### Claude (REQUEST_CHANGES)
- **Concern**: SC-SEAM-1 named one changed test when at least seven exist → **Addressed**: R2.4 lists them.
- **Concern**: no page-side capability gate → **Addressed**: one table in the types package (R2.3).
- **Concern**: a Codex Machine Manager's refusal unspecified → **Addressed**: R2.1, R3.4, SC-SEAM-4.
- **Concern**: hooks and the shared-server flag conflated → **Addressed**: probed apart (R4.5).
- **Concern**: a declined approval may leave needs-input stuck → **Addressed**: R4.8, to be confirmed by
  R13.
- **Concern**: two entries from one line need two ids; no neutral interrupt marker → **Addressed**: R6.8,
  R8.2.
- **Smaller points** (the third legacy category, the head read, R5.6, one Codex home, R7.5, the hook
  timeout, the protocol number) → **Addressed**; R7.6's single text kept, then split into three cases in
  phase 6 on the architect's word.

### Plan Phase (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: a stateless line function cannot pair legacy calls and outputs when windows are read
  backward → **Addressed**: pairing moved to the page, which already pairs by id over everything it holds;
  a window-boundary test and a "Show earlier" test were added.
- **Concern**: page capabilities held twice → **Addressed**: definitions hold only server-side flags.
- **Concern**: SC-REP-3 incompletely covered → **Addressed**: integration tests in phase 5.
- **Concern**: use `ON DELETE CASCADE` for cleanup → **Rebutted**: Tower's reconcile deletes and
  re-inserts every terminal row under its id at each start, so a cascade would wipe the remembered record
  at the one moment it exists for. Stale rows are deleted when found and in a sweep after the reconcile.
- **Concern**: commit boundaries → **Addressed**: phase 1 is two commits, the golden test first.

#### Claude (REQUEST_CHANGES)
- **Concern**: how one record-reader registry serves two harnesses → **Addressed**: the definition is passed
  per `acquire`.
- **Concern**: pairing state across window boundaries → **Addressed**: as Codex's first point.
- **Concern**: `codex-probe.ts` owned by two phases → **Addressed**: phase 5 creates it.
- **Concern**: the closed unions of reasons → **Addressed**: reason strings in phase 1.
- **Suggestions** (cascade, one table, the head line, quoting in the launch script, Codex's home resolved
  a third way in `codex-sandbox.ts`, room for R13's contingencies, R11's other half) → **Addressed**,
  except the cascade (above) and `codex-sandbox.ts`, which was left as it is (out of scope).

### PR (Round 1)

#### Codex (REQUEST_CHANGES)
- **Concern**: SC-R13 has not run and no owner's word is recorded → **N/A here**: R13 runs only on the
  owner's word, which the architect asks for once the head is final and #2417 is in it; it stays a merge
  condition.
- **Concern**: SC-PAGE-6 and the Windows run on the gate head are not recorded → **Addressed when the head
  is final**: both are dispatched on the gate head and linked in the PR.
- **Concern**: both e2e suites ended with a failure and only the fixed tests were rerun → **Addressed when
  the head is final**: both suites run whole again on the gate head, on a slot from the architect.
- **Concern**: the PR conflicts with main (`lessons-learned.md`) → **Addressed**: main merged in, both
  sides' lessons kept, the skill hashes regenerated for main's afx skill.

#### Claude (REQUEST_CHANGES)
- **Concern**: the branch does not merge into main → **Addressed**, as above.
- **Concern**: neither e2e suite has a whole clean run on the final head; SC-PAGE-6 → **Addressed when the
  head is final**, as above.
- **Concern**: SC-R13 → **N/A here**, as above.
- **Concern**: a harness added to the table without the page's words would throw at render, and the test
  pinned a literal list → **Addressed**: the test now holds that the table and the words have the same
  harnesses.
- **Concern**: the legacy command tools are wider than R6.4's list → **Addressed**: named under Deviations
  (phase 2).
- **Concern**: `launchProgram()` split a quoted path with spaces, so the probe could never run it →
  **Addressed**: a leading quoted path (double or single quotes) is one program, with tests.
- **Concern**: two doc comments left behind by phase changes (`program.ts`, `MachineManagerPane.tsx`) →
  **Addressed**: removed and moved back.
- **Observation**: a tab open across an `afx codex-view` run keeps its start-up case until it reconnects →
  **N/A**: the spec asks no liveness there, and the text tells the person to start a new agent anyway.

## Lessons Learned

### What Went Well

- **Golden frames before the refactor.** Recording Claude Code's stream frames on the unchanged code and
  committing that first turned "Claude Code behaves exactly as now" into a test. Seven phases moved every
  harness-specific line, and the file never changed.
- **The early check.** Four launches of the owner's own Codex, in a scratch folder with nothing of Codev
  running, confirmed every assumption the reporter rested on before it was built. It also found an update
  question that stops every Codex agent started without a prompt, which became #2417 the same day.
- **Reading Codex's source before deciding.** It showed that an unknown `-c` key stops Codex from
  starting, and that an untrusted hook parks Codex at a review screen at every start. Both shaped the
  design (the probe, and the trust mark written by the hook itself) before any code existed.

### Challenges Encountered

- **The golden test raced itself.** A record written in place could be read half written, and a shrink by
  a new file was a different case from a truncation. Both were fixed in the test before the refactor
  started.
- **Unit tests may not write new executable files** (bugfix #2277): the Codex stand-ins first did, and the
  first whole-suite run failed on it. They now go through `writeNodeScript`.
- **Tests that used Codex as "the harness the view does not read".** Several broke when Codex became read:
  in the web suite, in the browser scenarios, and in one e2e test found only in review.
- **A real-Tower test written without being run.** SC-PAGE-4's real half was written in phase 6, while
  the real-Tower suite waited for a slot, and first ran in review: it failed on its own setup twice
  before passing. Writing it earlier cost nothing; believing it before it ran would have.

### Testing in review

On the merge of main, one after another on the architect's go:
- codev unit suite: 807 files passed, 18 skipped (19,115 tests passed, 125 skipped).
- Web app: type checks clean; 132 files, 2,628 tests passed, 1 skipped.
- codev e2e suite (vitest, scratch Towers): 70 files passed, 8 skipped, 1 failed: the stream e2e above,
  which passes alone since its fix (7 of 7).
- Real-Tower conversation suite (Playwright, two trial Towers on their own ports, HOME and state folder,
  stand-in agents only; nothing real launched): 179 passed, 26 skipped, 1 failed: SC-PAGE-4 above, which
  passes since its fix (three runs of three), with SC1.4.
- Nothing in either e2e suite needed a real Codex, agy or Claude Code, so nothing was skipped for that.

On the gate head, after the PR consultation and main's #2417, #2401 and #2424, every suite whole, one after
another. The local suites ran on `e1e4c94ee`. The gate head `34333c01a` differs from it only by two test
fixes (the Peers panel test's line ends and the golden's inodes, under Deviations), and the architect ruled
no whole local rerun for a test-only change:
- codev unit suite: 813 files passed, 18 skipped (19,250 tests passed, 125 skipped). On `51c590675` it had
  failed one test, `afx architect`'s with #2417 (see Deviations).
- Web app: type checks clean; 135 files, 2,658 tests passed, 1 skipped.
- codev e2e suite: 72 files passed, 8 skipped (476 tests passed, 26 skipped).
- Real-Tower conversation suite: 188 passed, 26 skipped, in 33 minutes.
- On `34333c01a`: the PR's Linux CI passed every job, the Windows run passed (unit, CLI, install verification and both probes), and the dashboard browser suite
  passed (SC-PAGE-6).
- **The probe runs a program.** Under a test runner it is off unless a test asks for it, so no test can run
  a real `codex` by accident.
- After R13's fixes and main's #2429 and #2433: each changed test file alone (the Codex reporter's,
  `afx codex-view`'s, the format check's, the Codex stream's, and the skill-hash tests), all passing; then
  the PR's CI on the head. The fixed format check passed on R13's own records and reports before they were
  deleted.

### What Would Be Done Differently

- Grep every suite, e2e included, for the old behaviour's assertions when the spec lists the tests that
  change. R2.4's list came from the unit and browser suites only, and the vitest e2e suite held one more.
  An existing lesson ([From 2104]) already said porch's checks never run the e2e files.

### Methodology Improvements

- A spec that lists "the existing tests that change" could be checked mechanically: search all test
  globs (unit, e2e, browser) for the identifiers involved (here `not-claude-code`, `NOT_CLAUDE_CODE`, and
  harness ids) before the list is called complete.

## Architecture Updates

- Routed: hot — `arch-critical.md`'s state line now names the one exception to "harness-reported state
  is memory only": `conversation_record` (Spec 2410) keeps a Codex agent's last session id and record
  path, bound to its terminal's process. Edited in place; the file stays within its cap (no demotion).
- Routed: cold — `arch.md`, The Conversation View: a "Codex agents (Spec 2410)" part (the seam,
  Codex's definition, its reporter and trust mark, the restart memory, the page, Codex's format and its
  check); and the State Persistence pattern's exception for `conversation_record`.
- Also: `codev/resources/testing-guide.md` (the Codex scenarios and the format check's command), and
  `commands/agent-farm.md` and the afx skill in both trees (`afx codex-view`).

## Lessons Learned Updates

- Routed: cold — Architecture — [From 2410] Before giving a program you do not control a flag or a config
  key, ask the installed program whether it takes it, and treat no answer as "add nothing".
  - Applies when: launching a third-party program with options newer than some installed versions;
    does not apply when: the program is your own or pinned.
  - Came from: something that went right (read in Codex's source at the spec review, confirmed by the early
    check).
- Routed: cold — Architecture — [From 2410] Before tying a row's life to another table with `ON DELETE
  CASCADE`, read how that table's rows are written.
  - Applies when: the parent rows are rewritten wholesale or by `INSERT OR REPLACE`; does not apply when:
    they are only inserted, and deleted for real.
  - Came from: something that went right (found answering both plan reviews).
- Routed: cold — Testing — [From 2104, 2410] the existing lesson that porch's checks never run
  `*.e2e.test.ts` now carries this project's case: a spec's list of the tests a change breaks came from the
  unit and browser suites, and one e2e test was found only in review. Added to that lesson rather than
  written as a second one.
  - Applies when: a feature turns a "not supported" case into a supported one, or changes what an e2e
    pins; does not apply when: no e2e asserts the old behaviour.
  - Came from: something that went wrong (caught in review, before the PR).
- Routed: cold — Testing — [From 2410] On a scratch Tower, a builder's lifecycle report resolves only
  through its row in `builders`, which `afx spawn` writes; a terminal made by `POST /api/terminals` has
  none. And a "no input box" check in a real tab must look for the view's box, not any `textarea`.
  - Applies when: a real-Tower test reports for a builder, or checks a tab for inputs; does not apply
    when: the agent is an architect.
  - Came from: something that went wrong (SC-PAGE-4's first run, in review).
- Routed: cold — Architecture — [From 2410] When a program reports one moment through several
  asynchronous hooks, their reports arrive in any order: a report that comes before an ask must not be
  able to end it.
  - Applies when: mapping a program's hooks to states one event can end; does not apply when: the hooks
    run one after another, waited for.
  - Came from: something that went wrong (found by the real-session check, R13; stand-ins could not).
- Hot tier unchanged: none of these is more critical than the ten lessons there.

## Flaky Tests

No flaky tests encountered.

## Follow-up Items

- **What R13 did not reach**: Codex architects, two reporting Codex agents at once, a skill's slash name
  left unsent, the input-box measurements (R13.6, for #2414), and the approval fix against a real Codex.
  Each in a later real session, on the owner's word.
- **`/compact` reports nothing** in Codex 0.177.4, so the view does not show the agent working while
  Codex compacts. Small; only if it matters.
- **#2414**: typing and sending from the page for Codex agents, on this seam, after Codex's input box is
  measured.
- **#2417**: Codex's update question (R12a, D5): merged, and taken from main; R13 checked it.
- **#2415**: the delivery gate's words for Codex's update question and hook-review screen.
- **#1796**, the Codex lifecycle reporter: this PR delivers it; whether it closes with this PR is the
  architect's call.
- **#2411**: Gemini's conversation view, on this seam.
- `codex-sandbox.ts` resolves Codex's home a third way (with a trim); left as it is.
