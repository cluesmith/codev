# bugfix-2274 thread

## 2026-12-14 03:45 UTC: investigate, cause found (no code yet)

Evidence read, read-only, as the architect allowed: Tower's log around the send, and the shape
(types, field names, lengths) of the transcript the agent writes. No text of the conversation.

What happened, in order:

- The agent is a long-running architect. Its Claude Code was launched with lifecycle hooks, resuming
  session A. At a compaction (Dec 13 00:04 UTC) Claude Code went on in a new record, B: B's
  `derived-from` record names A, via compact and fork. Same process, same terminal.
- Hooks reported B's id afterwards (the interrupt watch, which arms only on a stored turn, ran on
  Dec 13 after the fork), so the view followed B for as long as Tower's in-memory agent state held it.
- Tower restarted at 00:33 UTC Dec 14. Agent state is memory-only, so it was empty, and the
  architect's row still names A (Tower logs "Resuming architect … session A" on every restart). The
  stream fell back to A, whose record stopped growing at the compaction.
- The line was written at 03:34:43.528 (319 bytes, `written`). Claude Code recorded it in B at
  03:34:43.545 as a user entry with string content of 318 ASCII characters, with no newline. The byte
  of difference is white space, which the page's match ignores. The page was not following B, so it
  never saw the entry.
- The prompt's turn-started report did not take effect: the status line stayed "State not known
  yet", and any accepted report would have shown Working and moved the stream to B. The log can't
  say why. Refusals on the lifecycle route and the reporter's own timeouts are not logged.
- So the page had neither route: no record entry (wrong file) and no turn start (no report). After
  3 s it said "has not taken this line yet" and offered Press Enter. Tower's box reading then
  answered, correctly, `not-the-line` twice (03:34:56, 03:34:58), because the box was empty: the
  line had been taken.

Ruled out: the wrapped rows (the record holds the line whole), the text match (white space only),
string content (Tower makes it a text block), the 03:36:44 "ended a stream of architect main" warning
(a different agent; its 97-byte window is a `session { recordFound: false }` frame).

Open with the architect: which fix scope, before building.

## Scope set by the architect (03:46 UTC)

(1) A report naming another session writes it to the agent's stored session: the architect's row,
and for builders `.builder-session-id`, which the builder's loop now reads back before a crash
resume. (3) Never "not taken" when the view cannot tell. (4) Find why that session's reports did not
take effect, and log a refused or unapplied report by code and terminal. (2), following the lineage
when no report names the session, is its own issue after this one.

Builders had the same gap: the view reads `.builder-session-id`, which only the launch loop wrote,
and the loop's crash resume used its own shell variable, so after a fork both named the launch session.

## (4), working notes

- What the reporter gets at launch, and whether a restart changes it: the identity from env
  (workspace path and name, or the worktree), the port from env, and the key read from the local key
  file on every hook. There is no terminal id and no per-Tower token. The script path is fixed, and
  Tower rewrites the script on start. Nothing in it is invalidated by a restart.
- The architect read the live Tower (03:59): that agent's state is null 18 min after the 03:41
  restart, with a turn at 03:47. Many agents had not reported since the restart, every architect
  of that workspace among them.
- What I compared across the running agent processes: their launch env (no key override, no other
  state dir, port 4100; same for both groups), `node` on each one's PATH (resolves for all), the
  workspace's architect rows (clean paths), and the workspace's and user's Claude settings (no hook
  switch-off). The Claude Code versions differ: some processes are on an early-December version,
  the rest on later ones. That agent is on the newest.

## (4), the cause (04:05 UTC)

The conversation does not run in the agent's process any more. At Dec 13 00:04 UTC (the "fork")
Claude Code moved it into its background daemon (`claude daemon run`): a `bg-pty-host`, then
`claude --session-id B --fork-session --resume A --settings <our reporter settings>`. The agent's
own process is now only the terminal attached to it, and B's entries carry `sessionKind: "bg"`.
That hosted process inherits the daemon's environment, and the daemon was started days earlier by
an architect of another workspace. So every hook of this conversation posts that other architect's
identity. Tower resolves it and applies it there. This agent's state stays null after every
restart. Its Stop hook did run (B's own hook summary at 03:48:03 lists the reporter, no error).
The architect's read agrees: the other workspace's architect shows "working" at the times this
agent's terminal was busy.

Consequences, and what the architect decided:
- (1)'s write is guarded. A session is recorded only when the agent's own resume can open it (its
  record is in that agent's project folder). Otherwise this case would write B into the other
  architect's row, and its next restart would `--resume` a conversation its project does not hold.
- Tower refuses a positively foreign report: 409 FOREIGN_SESSION, one log line, nothing changed.
  It is never a 400, because the reporter resends a 400 without its record. Foreign means the
  record (the hook's own transcript path, which the reporter now sends on every event) exists in
  the projects folder, and a resume from the named agent's folder does not find the session. Also
  foreign: for an architect, a record derived from a session that a sibling architect's row names
  and its own does not, since siblings share a project folder. A record not found, or outside the
  projects folder, is applied as before. A verdict once reached for the agent and session is kept.
- The root, identity carried in the environment, is to be fixed by a per-agent settings file
  carrying the identity in Claude Code's `env` key, since `--settings` does travel to the hosted
  process. That waits on one real Claude Code run, on the architect's terms. If the file's `env`
  does not win over the inherited environment, it goes into issue 2275 instead.
- This agent itself gets nothing from (1): no report of its own reaches Tower. Following it needs
  lineage (issue 2275). Until then (3) says the view cannot tell.

## The real run, and the root fix (04:16 UTC onward)

- One real Claude Code run, on the architect's terms: `claude -p --model haiku`, one short prompt,
  in a new scratch folder against a scratch Tower (its own port, agent-farm and socket folders). A
  wrong identity was in its environment and the right one in the `--settings` file's `env`.
  SessionStart, UserPromptSubmit and Stop all posted the right one, and the scratch Tower applied
  it. Exit 0, no stderr, no dialog. Nothing left running; the scratch folder was removed. The run
  wrote its own record under the Claude projects folder, which was left as written.
- So the root fix is built. Every Tower launch (architects, builders, the Machine Manager) hands
  Claude Code a settings file of the agent's own: `<agent-farm dir>/hooks/agents/<16 hex>.json`
  (folder 0700, file 0600). It holds the shared hooks plus `env` with that agent's identity
  variables, every other identity variable set empty (a builder's worktree outranks an architect's
  name in the reporter, and the daemon's inherited one must not win), and Tower's port. There is
  no secret: the key is still read from `local-key` at each hook. The launch environment carries
  the same values as before, so a Claude Code that ignored the file's `env` would behave as today.
- The name is a hash of the env, so one agent gets one file, and each test or scratch Tower writes
  under its own agent-farm folder (the architect's point (a)).
- At start, Tower deletes the file of an agent positively gone: a builder whose worktree folder is
  missing; an architect whose workspace folder is missing, or whose rows, read cleanly, lack its
  name. It keeps a file it cannot parse or judge (a read that throws, a stat other than ENOENT),
  and the Machine Manager's always (point (b)).
- Agents already running keep the shared file until next started. A moved conversation among them
  is refused from the install on, not misattributed (point (c)).
- The no-Tower CLI path (`afx architect` without Tower) keeps the shared file; it has no rows to
  name.

## Acceptance and tests (~04:40 to 05:00 UTC)

- The harness (`packages/codev/scripts/bugfix-2274-restart-follow-harness.mts`) runs a scratch
  Tower with the stand-in architect. Two things I had to learn the hard way: a restarted Tower does
  not reconnect a session whose workspace is under /tmp or /var/folders, and it refuses to activate
  a folder inside a builder worktree. So the workspace lives under /var/tmp, and the sockets, HOME
  and agent-farm folder under /tmp. Both are removed at teardown.
- With this branch: every check passes at phone and desktop width. Against the main branch's
  build: 12 of 12 fail, and the screenshot is the owner's (the view stuck on the launch record,
  "Claude Code has not taken this line yet", Press Enter, "State not known yet").
  Screenshots and the checks are in `codev/reviews/bugfix-2274/`.
- Reviewing against the fix phase's checklist, I tightened the foreign check. `findSessionFile`
  is an existsSync, so an unreadable folder looked like "not there". Foreign now also needs the
  record's own project folder (a key comparison, no read) to be another project's.
- Suites: codev full run green apart from two files. foreign-session failed only because I edited
  its source and test mid-run (it passes clean). `consult/tripwire-wiring.test.ts` timed out at
  5 s on a dynamic import, a different case in each of two full runs; it passes alone. apps/web is
  green on Node 26 only with `--no-experimental-webstorage`: Node 26's own localStorage global
  shadows jsdom's (CI's unit job pins Node 22). Neither is this change.

## CMAP on the PR, round 1

- codex REQUEST_CHANGES: (1) an "own" verdict was kept, so a sibling's lineage written after the
  first report was never seen; (2) the resume lookup could not tell absent from unreadable, so an
  unreadable agent folder with the record elsewhere counted as foreign; (3) the PR body lacked a
  Fix heading. All three fixed. The lookup is three-way now (found, absent, unreadable).
- claude APPROVE, with notes. Fixed: a throwing check (locked rows) now judges nothing instead of
  failing the POST; the refused and stale log lines carry the session's first eight characters; a
  foreign verdict is no longer kept for good, because every report carrying its record is judged
  afresh; an id starting with "-" is refused by both writer and launch loop; the atomic write
  removes its temp file when it fails. Not changed: the temp file name already starts with
  `.builder-`, which cleanup counts as spawn's own file. Recorded in the PR: the real run covered
  architect identities only. A builder-started daemon hosting an architect also needs Claude Code
  to apply the file's empty worktree variable; if it does not, the guard refuses that report.

## CMAP on the PR, round 2

- codex REQUEST_CHANGES: when a report carrying its record hit a throwing check, the judge fell
  back to the kept foreign verdict. Now it returns unknown. Test added.
- claude APPROVE, with notes. Fixed: a sibling's row naming the reported session itself is
  foreign too (one more cheap step); a record's lineage is memoized by path and size, so the
  per-report cost stays small and an appended line is still seen; a stranded doc comment in the
  route. Named in the PR and left for #2275: a sibling's row stale by two or more compactions
  passes the check, and the session follow can then write the moved conversation into this
  architect's row; Machine Manager reports were never judged, and its session follow (#2252) has
  no resume check.

## CMAP on the PR, round 3

- codex APPROVE, no issues. claude APPROVE, nothing blocking.
- Taken from claude's notes: the lineage memo now keeps a record's lineage once the record is past
  the head that is read (appends land beyond it), so an architect's every hook no longer re-reads
  256 KB; and arch.md says the per-agent file's `env` reaches the whole session, so a reader must
  treat an empty identity variable as unset.
- For the architect, not changed: after one refused Press Enter, that line offers only the
  terminal from then on; and the #2275 sibling case (a sibling's row stale by two compactions or
  more) can write the moved conversation into this architect's row, not only misread it.

## Issue #2275 taken in (the architect's decision, after the owner's second screenshot)

- The owner's second screenshot showed exactly the predicted case: a conversation already moved
  into Claude Code's background daemon before this install gets nothing from the per-agent file.
  Its reports stay refused, its row keeps the old record, and the view stays a day behind. So the
  lineage came into this project, as separate commits:
  - (a) the view follows the chain;
  - (b) an architect's restart resumes where the chain went.
- Cut, by the architect's agreement: (c), reassigning a foreign report to the one agent whose
  chain holds it. Proving "exactly one" means listing every agent across workspaces from inside
  the ingestion route, which is more than a few lines. The refusal stays as it is. (b) is for
  architects only; a builder's resume is unchanged.
- The chain is `utils/session-lineage.ts`.
  - A child is a record in the agent's own project folders whose head `derived-from` names the
    session and which was written no earlier. File times only narrow the read; they never decide.
  - A fork copies history. A record that also names another record derived from the same parent
    descends from that record.
  - At a fork it stops at the record before it.
  - An architect's chain never enters a session a sibling's row names.
  - A failed read keeps the session.
- Surprise found on my own record: in this Claude Code a compaction can stay in the same record.
  It then writes a `derived-from` naming its own session, megabytes into the file. Self-references
  are ignored; a fork's line sits at line 3.
- The second real Claude Code run, on the architect's terms: one holder process (stream-json -p)
  held session X, and a `-p --resume X --fork-session --session-id Y` run asked one question.
  - Y's record has `derived-from` X (via fork) at its head.
  - Y answered a word only X's history held.
  - X's record was byte-identical across the fork, and the holder answered a second turn
    afterwards.
  - The holder was ended with one SIGTERM, and nothing is left running.
- (b)'s design:
  - A plain `--resume` of the session the daemon holds collides, and the #1224 guard would then
    mint a fresh conversation. So when the chain's end differs from the row and a process holds
    it, the launch forks: `--resume <end> --fork-session --session-id <new>`.
  - A free end is resumed as it is.
  - The row takes the session launched.
  - When Codev cannot tell, it forks too. A fork never collides; a plain resume of a held session
    would collide and spend the crash loop. Cannot-tell means Windows' synchronous read in the
    crash relaunch, or a failed census.
  - The paths that follow the chain are the workspace start, a sibling's respawn and the crash
    relaunch. The restart bake does not: it records nothing, so a copy it named would never be
    written.
  - The holder is left alive and untouched. The launch says so in words, in `afx workspace
    start`'s notices and Tower's log.
- Evidence on this head (scratch Tower, own port, both folders set; the Machine Manager off).
  The acceptance harness now runs three more steps:
  - 6: the move into a holder process. Record D is derived from B, and nothing is reported for it.
  - 7: the architect's process is killed.
  - 8: the copy C is written.
  All 24 checks pass at phone and desktop width:
  - the view follows D, then C, and a line sent in each reads Sent;
  - the relaunch's command line is `--resume D --fork-session --session-id C`;
  - the row names C;
  - Tower's log says in words that the holder stays alive, untouched;
  - the holder was still running.
  The first rerun stopped at step 7 on the harness's own `ps` read (the default 1 MB buffer
  overflowed on this machine). Tower's own read already has `-ww` and 16 MB. Nothing was left
  running or on disk after either run.
- CI's Tower Integration Tests failed on the previous head. The Machine Manager e2e test still
  expected the shared reporter settings file, which I missed in the per-agent change. It is fixed,
  and passes locally 8/8 on a fresh build. The full codev suite: 16984 passed.

## CMAP round 4, main merged, and Option A (2026-12-14)

- Round 4: codex and claude both asked for changes. Both named the conflict with main. It was one
  file, `apps/web/src/conversation/input/lineChannel.ts`, against #2260's drafts. I merged main
  and kept both private methods (`notInBox` and `draftResult`). After the merge, `packages/types`
  had to be rebuilt, or main's draft constants read as undefined in the codev tests.
- Codex: an unreadable record's head was taken for "no lineage", which could hide a fork. Now
  `derivedFromRecord` throws for a record that exists but cannot be read; a gone record still
  reads as none. Every caller keeps the start on a throw.
- Claude raised two smaller points:
  - A record that disappears between the folder listing and its stat is now left out rather
    than ending the walk.
  - The view's follow is now remembered per agent and session for 2 s.
- Claude's builder point raised a decision, and the architect took it: Option A, with one line
  drawn inside it.
  - The case: an architect launched after the install reports as itself from the daemon, so its
    row follows the move, and the daemon holds that very session. The chain's end is the row, so
    nothing in (b) applied, and #1224's rule (a foreign holder means a fresh conversation) threw
    the conversation away.
  - A holder is now placed by its chain of parents against Tower's agents: every agent row in
    the terminal table, plus any shellper whose config names an architect or the Machine Manager.
    - Outside every agent → a copy, and the row takes it.
    - Another agent's process (or one under this architect's own leftover terminal) → fresh, as
      before.
    - Not placeable → each path as before: fresh at workspace start and sibling respawn, a plain
      resume in the crash relaunch.
  - The crash relaunch leaves this architect's own live terminal out, since its child just exited
    and its shellper's config still names the launch session.
  - On Windows a parent created after its child, or not listed, ends the chain; no creation time
    means cannot tell.
  - A moved conversation whose end another agent holds is not followed.
  - Builders and the Machine Manager are unchanged.
- The ordinary-agent check the architect asked for already held: an architect that never moved,
  whose holder is unknown or a failed census, resumes plainly with no new record. A test now
  shows it.
- Harness: the stand-in daemon now starts as a child of init, as the real daemon does, since its
  parents now decide. A new step 9 covers the case Option A is for: a second holder takes the row's
  session C and the architect's process is killed. The relaunch is
  `--resume C --fork-session --session-id E`, the row names E, the log says the holder stays
  alive, and the holder is still running. 28 of 28 checks pass. Nothing was left running.

## CMAP round 5, CI, and the gate (2026-12-14)

- Round 5: claude approved. Codex asked for changes, its only point that the CI runs it saw were
  for an older head; they were then run on the new one. From claude's notes:
  - Fixed: with `CODEV_SKIP_RESUME=1` the chain and its process census were read for nothing.
  - Fixed: a record kept on a `needs-input` report had no test.
  - Named in the PR as known gaps: a fork a person makes by hand looks like the daemon's move, and
    there is no Claude Code version check for the copy.
- Windows CI failed two of the new placement tests. Their processes had no creation times, and on
  Windows that correctly reads as "cannot tell". The census always gives one; the tests now do too.
- Green before the gate: every PR check and the Windows suites on the last code commit, and the
  dashboard suite on the commit before it (the last one changes only a test's fixtures).
- Flaky, left running and named in the PR: `spec-2225-machine-shells.e2e.test.ts` (failed once in CI,
  passed on the next head and locally) and `tripwire-wiring.test.ts` (a 5 s import timeout in two
  local full runs, passes alone).
- The owner approved the `pr` gate on 2026-12-14, relayed by the architect. After the approved head
  only porch's records and this thread change.
