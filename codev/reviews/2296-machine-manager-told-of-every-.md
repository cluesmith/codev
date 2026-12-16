# Review: the Machine Manager is told of every Attention change, and can notify the person

## Summary

Tower now compares every running workspace's Attention list on a timer, and tells the Machine Manager what
changed in one held, replaceable inbox message that quotes the person's own rules. The Machine Manager
notifies the person with `afx notify`, which reaches them as a browser notification from an open Tower page
(the owner's choice of channel), shown once in each browser; pressing it opens the item. Eight plan phases,
one PR. Stuck items (#2294) and tracked requests (#2299) are in, both having merged before the last phase.

Screenshots of each state of the page's line, at phone width first, are in
`codev/reviews/2296-machine-manager-told-of-every-/`.

## Spec Compliance

- [x] **End to end** in a desktop browser with the Tower page in a background tab: a rule written once, a
  request sent and answered, the message delivered to a stand-in Machine Manager, which runs the built
  `afx notify --item <code from the message>`; Chromium shows the notification; the press opens the request.
  `e2e/spec-2296-notifications.test.ts`, "the whole path" (Phase 7). To be shown running again at verify.
- [x] The same with no page open: it waits, and shows once when a page opens (Phase 5, Phase 7).
- [x] At phone width in a browser that cannot notify: the page's own message on opening, and the press opens
  the request (Phase 6, Phase 7).
- [x] **Each change in the Machine Manager's inbox within 30 s (40 for Stuck)**, each timed on its own on a
  trial Tower. `spec-2296-manager-told.e2e.test.ts` (30 s bound, 9 of 9 pass): filed, ruled, closed and a first
  look; edited, a question asked and answered, a request sent, answered, replied to, tracked and ended (no
  longer tracked); on POSIX, a file that cannot be read and can be read again, closing nothing. The whole-path
  browser test: a request sent and answered. The Stuck browser test: a Stuck item appearing and cleared, each
  within 40 s of when Tower may write, since a delivery in the minute before spaces the next message, as the
  spec says (11.7 s alone, unspaced). The comparison finds every kind (`spec-2296-compare.test.ts`) (Phases 1,
  2, 8 and Review).
- [x] 100 changes to 40 items give one message naming all 40; 70 items split 50 and 20; no message passes
  40 KB with 70 longest lines and 4 KB of rules (`spec-2296-message.test.ts`, `spec-2296-tell.test.ts`, Phase 2).
- [x] Tracked requests: tracking and Done on a tracked one are told; "tracked" is on every line about a
  tracked request and no other; tracking is never told as ended (Phase 8).
- [x] With no rule: a message naming a tracked request says the person asked to be told of it; one naming
  none says nothing calls for a notification; after Done, no message says so of it (Phase 8).
- [x] The Machine Manager stopped: changes over time leave exactly one held message naming every item; turned
  off with one held, it is withdrawn and the next names everything (`spec-2296-manager-told.e2e.test.ts`, Phase 2).
- [x] What differs after Tower was down is told once when it starts (`spec-2296-comparer.test.ts`, Phase 1).
- [x] Nothing writes to a terminal except through the inbox and its gate: the only edge of the writer is the
  inbox's own supersede step (`spec-2296-tell.test.ts`, Phase 2).
- [x] A workspace stopping and starting with nothing changed tells nothing (Phase 1).
- [x] The rules quoted as they are when the message is written; no rules and unreadable rules told apart (Phase 2).
- [x] A new Machine Manager conversation applies an earlier rule unprompted: every message quotes the rules
  file, so a fresh conversation's first message carries it (Phase 2, Phase 7).
- [x] `afx machine attention` prints open requests, Stuck items and codes, also with `--workspace`
  (`spec-2296-machine-attention.test.ts`, Phases 2 and 8).
- [x] An item whose id holds a colon, a space, a quote or `$( )` is notified about by its code, and a code works
  after a rename (`spec-2296-item-code.test.ts`, `spec-2296-notify-command.test.ts`, Phases 3 and 4).
- [x] `afx notify` says so when no browser has notifications on, and where to turn them on (Phase 4).
- [x] **Cost, measured**: with nothing changing and no page open, 20 workspaces and 40 terminals, half the
  items' files with a time-only stamp, the comparison with the Stuck reads costs **0.42% of one core** (Tower
  at 1.56% with `attentionChanges` on and 1.14% off, ten minutes each; 0.36% before the Stuck reads). The
  spec allows 1%. None of those terminals was stuck: a builder that stays stuck adds a listing of its
  workspace's builder files every 15 s, which is #2294's judgment (Phase 7, measured again in Phase 8).
- [x] A Machine Manager started by hand with `machineManager.enabled: false` is told (Phase 1).
- [x] `afx notify` refused in an architect's and a builder's terminal, for an item that has gone, and with
  neither text nor item (Phase 4). The check reads the terminal's identity; as the spec says, it guards
  against habit, not a hostile agent holding the local key.
- [x] The 11th notification in 10 minutes refused, across a restart and for two sent at once
  (`spec-2296-notifications.test.ts`, Phase 3).
- [x] Three tabs of one browser show one between them; two browsers one each; not in a browser opened after a
  press (browser suite, Phases 5 and 6).
- [x] Permission asked on the press only, never on loading, also in a browser never asked (Phase 5).
- [x] Tower's other events show no browser notification, their messages in the page unchanged, and
  `POST /api/notify` answers as before (`spec-2045-tower-page.test.ts`, `spec-2041-parity.test.ts`, Phase 5).
- [x] A workspace dashboard and the Codev IDE show neither the line nor the corner message (Phase 6).
- [x] Under Codev Cloud's `/t/<tower>/` address the press and every request stay under it (Phase 6).
- [x] With a change untold for 15 minutes and a rule present, one notification says the Machine Manager is not
  listening, and none follows until a message is delivered (`spec-2296-not-listening.test.ts`, Phase 4).
- [x] **The dashboard browser suite has passed on the branch, with the run named in the PR**: Dashboard E2E
  run 49642793613 on the gate head, every step green, the notifications suite 26 of 26 in full Chromium; the
  Windows run with the full suites, 49642788707, passed on the same head (Review).

**Not shown on a real Claude Code.** Every agent in these tests is a stand-in: the Machine Manager is a stub
script, the stuck terminal is #2294's stand-in drawing an account dialog, and the trial Tower's architects are
stubs. Not shown: a real Machine Manager reading a message of changes and choosing, under the person's rules,
to run `afx notify`; the inbox's gate delivering onto a real Claude Code prompt; a real Claude Code at a real
account or permission dialog judged stuck and told; and a notification seen by a person on a real desktop
(Chromium's real notification was recorded, and its press was sent as a click event).

## Deviations from Plan

- **Phase 1**: the memo of a workspace's configured decisions path ran out after 5 s and re-read the config
  files, so every comparison would have read them. It is now kept while every config file has the same date
  and size (`servers/decisions/file.ts`, not in the plan's list). Two columns beyond the plan's tables:
  `attention_changes.item_kind` (a closed item is gone when its line is written) and the browser's name on
  `notification_shows` (a browser that is not on has no row of its own).
- **Phase 2**: "newer than the held message" is judged by change id, not by time: a test showed that a change
  in the same millisecond, or after the clock was set back, would not have refreshed it. The held-mail notices
  leave these messages out by excluding them from every query the notice is judged by, not by a skip where
  it is sent as the plan had it. `afx machine attention` makes a second read for requests and codes, and fails
  rather than print a list without them.
- **Phase 4**: the "not listening" notification also needs Tower to have watched for two minutes without a
  break, beyond the spec's 15. After a restart, a sleep or a time switched off, an old change is about to be
  told and the notice would have been false. A dismissed message does not end it; only a delivery does.
- **Phase 6**: pressed in a tab that shows only the Machine Manager's pane (`?pane=manager`), the page's tabs
  come in beside it, because that tab had nowhere to show the item. The page's host is one `open(target)`, not
  the plan's `openItem(workspace, item)`: a press also leads to the Attention tab (several shown as one) or
  only to the page.
- **Phase 7**: the browser suite's Machine Manager became a stand-in at a ready prompt, so the inbox's gate
  really delivers to it; the headline test needs the message to arrive and the built `afx notify` to run.
- **Phase 8**: the migration is v35 (#2299 took v33 and #2303's kept log v34). The comparison feeds #2303's
  kept log through the shared parse cache, which writes only when a file's version changes. The Stuck browser
  test starts #2294's stand-in as a second architect on a profile, since the suite's architect stub replaces
  every architect started on the default.
- **Review, the Machine Manager's role**: the Windows run on the first PR head found that the Machine Manager
  could not start on native Windows (`spawn ENAMETOOLONG`). Its role travels as `--append-system-prompt <role>`
  inside the shellper's JSON config, with its whole environment, on one command line of at most 32,767
  characters; this work had grown the role from 12.5 KB to 17.5 KB. On the architect's word the role now holds
  only judgment, and how a message reads and how `afx notify` behaves moved into the `afx` skill, which Tower
  writes into the Machine Manager's directory at every launch (15.4 KB). On the runner the command line then
  left about 2,000 characters (main: about 5,000); from an installed package, whose role has LF where a Windows
  checkout reads CRLF, about 2,500 (main: about 5,450). Main's next change to the role (#2370, 380 bytes, in both)
  brings these to about 1,600 and 2,100 (main: about 4,650 and 5,050). A Windows machine whose environment was
  larger than the runner's by more than that was refused. `spec-2296-role-size.test.ts` guarded the size until the shellper's config
  left its command line (#1697, started beside this work; the architect is to say at release time that it must
  be merged first). *Since #1697 (#2385):* the environment counts against no command line, and the shellper's
  carries no role; the role is still an argument on the agent's own line, which node-pty hands `CreateProcess`
  on Windows, with more than 16,600 characters of room there when Claude Code is started directly, as every install
  now is (#2389). The guard now measures that line.
- **Review, a test of Spec 2338**: the same Windows run failed the History route test in `tower-routes.test.ts`.
  Only the test: it recorded the log under the real `normalizeWorkspacePath` while the file mocks the route's to
  the path as given, and a Windows temp folder has two spellings. In Tower both are one function. Fixed in its own
  commit.
- **Review**: the CI workflow's system-library install for full Chromium moved from the first install step
  to a step of its own before the notifications suite. One dashboard run failed before any test ran, when the
  runner's package sources refused an unsigned third-party repository; with the libraries installed first,
  that took every suite in the job down with it.

The plan's checkboxes were left as approved.

## Consultation Feedback

This project's lanes are Codex and Claude (`porch.consultation` in `.codev/config.json`); Gemini is not one.

### Specify Phase (Round 1)

The owner's channel decision arrived while the first round was reading the old draft. Codex had finished;
its points on the parts that stayed were taken in. Claude's run was stopped. Both then reviewed the
rewritten text.

#### Codex (REQUEST_CHANGES, on the first draft)
- **Changes while Tower is down, overflow, a removed workspace, what counts against the limit, the order of
  lines, an unreadable rules file, "not listening" for "stopped"** → **Addressed** in the rewrite.
- **The push services** → **N/A**: no push service is built, by the owner's decision.

#### Codex (REQUEST_CHANGES)
- **Messages bounded by items, not bytes** → **Addressed**: a line shows an item's latest five changes and is
  cut at 600 bytes; a message stops at 50 items or 40 KB, the rest in the next.
- **"Within about 80 seconds" cannot hold for any burst** → **Addressed**: it holds for what fits in the next
  message; each further 50 items take another minute.
- **The page says "none will be sent" while Tower may send its own** → **Addressed**: the line has its own
  words for not listening, off, and not told of changes.
- **Tower's own notification and the limit** → **Addressed**: it counts, and a refused one is tried again at
  the time the refusal names.
- **Browsers that are off or cannot notify** → **Addressed**: a take says how it will show what it takes;
  only `PUT …/targets/<id>` turns a browser on.
- **Cut Tower's own notification** → **Rebutted**: kept as the owner's choice, as the architect directed;
  the owner approved the spec with it.

#### Claude (REQUEST_CHANGES)
- **`<workspace>:<id>` is ambiguous** → **Addressed**: items are named by a code Tower makes from the
  canonical path and the id, one plain word to any shell; two open items with one code are refused.
- **The address name is not stable** → **Addressed**: codes and rows go by the path.
- **The command cannot say no browser is on** → **Addressed**.
- **The Stuck read has no cost budget** → **Addressed**: every 15 s, not 5, with a cost paragraph and a
  measured criterion.
- **"Gives access to nothing" is wrong**, **`enabled: false` is not off**, **what other hosts of the Attention
  view show**, **two smaller holes** → **Addressed**, each with a criterion.
- **The headline rests on #2294** → **Addressed**: the headline is an answered request; Stuck built last.
- **Cut the corner messages** → **Rebutted** in part: reduced to one message of at most three lines, shown only
  where a browser cannot notify or is off. It is all a phone gets in this version.
- **Cut the last 20 in `--status`** → **Rebutted**: it is how anyone finds out what became of a notification.

### Plan Phase (Round 1)

#### Codex (REQUEST_CHANGES)
- **A held message when the Machine Manager is switched off would be delivered stale on restart** →
  **Addressed**: a real fault. D5 withdraws it on both ways of turning off; a trial-Tower test covers held,
  off, more changes, on.
- **`last_seen_at` refreshed on every take** → **Addressed**, with tests at 31 and 40 days.

#### Claude (COMMENT)
- **A file with a time-only stamp is parsed on every read, breaking the cost rule** → **Addressed**
  differently from the suggestion: the comparison may reuse such a parse (D13), since it uses no times from
  the file; the page's reads are unchanged.
- **Which cache, the press and `reveal`, D4's two 30-day windows, `--with-deps`, retrying Tower's own** →
  **Addressed**.
- **Phase 3 too large** → **Addressed**: split, giving eight phases.
- **"In the page only"** → **Addressed**: the wording is the command's (Phase 4), a real page first gives that
  answer in Phase 6.

### Implementation phases

No per-phase consultation: SPIR's default since this project started (`opt_in_reviews: true`).

### PR (Round 1)

#### Codex (REQUEST_CHANGES)
- **The Dashboard E2E and Windows runs are not named as green on the gate head** → **Addressed** at the gate:
  one of each on the gate head, after main is taken and the whole suite has run, named in the PR.
- **Not every kind of change was timed on a trial Tower** → **Addressed**: `spec-2296-manager-told.e2e.test.ts`
  now makes edited, a question asked and answered, a request sent, answered, replied to, tracked and ended, and
  (on POSIX) a file unreadable and readable again, one at a time, each waited for at most 30 s on its own
  item's line (9 of 9 pass on a trial Tower); the Stuck browser test also waits for "cleared" in the inbox,
  and both its 40 s bounds now count from when Tower may write, checked every time (Flaky Tests).

#### Claude (COMMENT)
- **The dashboard run is not named in the PR** → **Addressed**, as Codex's first point.
- **The heading counts items and calls them changes** → **Addressed**: it counts the changes the message names;
  the overflow line still counts items. The existing test had three changes under "2 changes".
- **`Date.parse(request.trackedAt)` is unguarded; a `NaN` would be found changed on every tick** →
  **Addressed**: a time that is not one fails that workspace's comparison, logged once, as `stuckState` does.
- **While the Machine Manager is stopped, "named in the next message" waits on its return** → **N/A**, as
  intended: the held message is replaced, not followed, while nobody reads it. Said under Follow-up Items so
  it is not read as a bug.

### PR (Round 2)

#### Codex (REQUEST_CHANGES)
- **The gate-head runs are not yet named** → **Addressed** at the gate, as in round 1.
- **The review's timing criterion and the suite count are stale** → **Addressed**: the criterion lists every
  kind timed on its own; the PR gives the suite on the merged head.

#### Claude (COMMENT)
- **The gate-head runs** → **Addressed** at the gate.
- **A `detail` that cannot be read fails every message, logged once** → **Addressed** in part: the `detail` is
  Tower's own `JSON.stringify`, so the message still fails where the fault is; but that failure no longer
  silences the look after it, so the person hears within 15 minutes, by Tower's own notification, that nothing
  reaches them.
- **A workspace name is not cut in a line** → **Rebutted**: the spec says a line is cut "its code and
  workspace never"; the 40 KB bound is measured on the lines as written, and one line always fits.
- **The skill describes dated rules that nothing asks for** → **Addressed**: the instruction to date each rule
  was lost in the move to the skill; the skill now tells the Machine Manager to write it, with an example.

### PR (Round 3, the last)

#### Codex (REQUEST_CHANGES)
- **The gate-head Dashboard E2E and Windows runs are not named** → **Addressed** at the gate: one of each on
  the head after this round, named in the PR.

#### Claude (COMMENT)
- **The gate-head run is not named** → **Addressed** at the gate, as above.
- **"One line always fits" does not check that the message still goes into the inbox** → **Addressed**: it now
  checks the framed message, with a path as long as the room for every line and 4 KB of rules, against the
  inbox's 48 KB.
- **The Flaky Tests path for `record-reader.test.ts` is wrong** → **Addressed**.

## Lessons Learned

### What Went Well

- **Comparing lists, not hooking writers.** Items are filed and closed by editing a file that passes no Tower
  route, so a comparison was needed anyway; with it, every source of change is covered by one path, and #2294's
  and #2299's additions were each one more input to the same comparison.
- **The inbox's existing atomic replace** (built for cron mail) gave one held, replaceable message with no new
  delivery code. The feature writes to no terminal.
- **Quoting the rules in every message** made a fresh Machine Manager conversation obey an earlier rule with
  nothing remembered.
- **Checking the browser before designing the test.** Playwright's headless shell reports notification
  permission as denied even when granted; finding that at the plan gave the suite its own full-Chromium config
  instead of a late surprise.
- **The plan review found a real fault** (the stale held message on restart) before any code.

### Challenges Encountered

- **The channel changed while the spec was being reviewed**, so the spec round ran twice.
- **Three branches in flight touched the same files.** #2299 and #2294 each merged before the last phase,
  bringing seven and nineteen conflicted files; the migration number moved from v33 to v35. Phase 8 was built
  last and kept behind one read (`snapshot.ts`), which kept each merge contained.
- **Windows found three faults in the tests, none in the product.** A code computed from a drive-less path at
  load time, a code compared over a path Tower spells differently, and an in-process Tower reached at
  `localhost` that reset new connections. Each was fixed and shown on a Windows re-run.
- **A browser test that waited in vain**: the suite's architect stub replaces every architect started on the
  default, so the Stuck stand-in never ran until it was started as a second architect on a profile.
- **Machine load**: whole suites and browser runs could only run when the machine was quiet, and two
  pre-existing tests timed out under load (see Flaky Tests).

### What Would Be Done Differently

- Ask for the owner's channel decision before the spec consultation starts, not during it.
- Dispatch the Windows run at the first phase that adds tests over paths, not at Phase 7.
- Keep CI's extra system-library installs in their own step from the start, so an outside package source can
  stop only the suite that needs it.
- After merging main, run each touched package's type check and the e2e files beside what changed, not only the
  unit suite: vitest does not check types, and the first PR checks on the gate head found a prop main had made
  required (a web test) and two peer-read comparisons that predate this work's own-Tower fields.

### Methodology Improvements

- The plan's "Where each criterion is tested" table paid off at review: each success criterion mapped to a
  decisive test, which made this review a check rather than a search. Worth keeping in the plan template.
- A spec consultation could be held back while the issue has an open owner decision that reshapes the spec.

## Architecture Updates

- Routed: **cold** (`codev/resources/arch.md`), during Phases 7 and 8:
  - the five new tables of migration v35, after the migration notes;
  - **Attention changes** (`servers/attention/`): the comparison, what counts as running, the Stuck reads, the
    held message, item codes, the message's limits, told on delivery, withdrawal when off, the held-mail
    exclusion, `afx machine attention`'s second read;
  - **Notifications**: the routes, `afx notify` and who may run it, the limit, take and report, Tower's own
    not-listening notification, the records;
  - **The page's notifications**: the line, permission on the press, tags per Tower address, the press and
    the corner message, no notification on workspace dashboards or in the IDE;
  - the Landing page paragraph: since Spec 2296 no Tower event is a browser notification.
- `codev/resources/testing-guide.md`: the notifications browser suite, its full-Chromium config, its stand-in
  Machine Manager, and how CI installs its system libraries.
- Hot (`arch-critical.md`): **no change**. The new messages go through the inbox and its gate, which the
  existing inbox-first fact already requires; the rest is subsystem detail a builder needs only when touching
  the Attention tab or notifications, which the hot map's "Agent Farm Internals" entry points to.

## Lessons Learned Updates

- Routed: cold — Testing — [From 2296] Playwright's headless shell reports `Notification.permission` as
  `denied` even when the context grants it; full Chromium (`channel: 'chromium'`) shows a real notification
  and fires `show` and `close`.
  - Applies when: a browser test depends on notifications or another permission-gated API; does not apply
    when: the API is mocked.
  - Came from: something that went right (checked at the plan, before a test relied on it).
- Routed: cold — Testing — [From 2296] A trial Tower's `TOWER_ARCHITECT_CMD` stub replaces every architect
  started on the default harness, `main` included, and `/api/launch` ignores a launch choice; a stand-in that
  must really run as an architect is started as a second architect on a profile.
  - Applies when: a browser or e2e suite needs one architect to be a particular stand-in; does not apply
    when: every architect may be the stub.
  - Came from: something that went wrong (the Stuck test waited for a stand-in that never ran).
- Routed: cold — Testing — [From 2296] Work out a value derived from a path inside the test, after its folder
  is set, never at module load: on Windows a path with no drive takes the drive of the current folder, so an
  item code computed at load from `/w/shop` differed from Tower's once the test moved to a folder on another
  drive.
  - Applies when: a test hashes, keys or compares a path the code canonicalises; does not apply when: the
    path is absolute with a drive and passed through unchanged.
  - Came from: something that went wrong (caught by the on-demand Windows run).
- Routed: cold — Architecture — [From 2296] Judge "newer than" between records by a monotonic id, not by the
  clock: two writes in one millisecond, or one after the clock was set back, both failed a time comparison.
  - Applies when: a writer decides whether a stored row is stale relative to later rows; does not apply when:
    the time is the fact being recorded.
  - Came from: something that went wrong (found by a test while building).
- Routed: cold — Architecture — [From 2296] An alarm for "nothing has happened for N minutes" needs the
  watcher to have been watching without a break for part of that time. After a restart, a sleep or a change
  of the system time, an old untold change is about to be told, and an alarm then would be false.
  - Applies when: a timeout alarm is computed from stored timestamps across process lifetimes; does not apply
    when: the alarm's clock starts with the process.
  - Came from: something that went right (found while building).
- Routed: cold — Architecture — [From 2296] An agent's role passed on its command line counts against Windows'
  32,767-character limit twice over: on Windows the shellper's JSON config, with the agent's arguments and its
  whole environment, is itself on the shellper's command line. Growing the Machine Manager's role by 5 KB stopped
  it starting on the Windows runner, whose environment is large, while every POSIX run passed. (Since #1697 it
  counts once, on the agent's own command line; #2385.)
  - Applies when: adding text to a role or prompt passed as an argument (`--append-system-prompt`); does not apply
    when: the harness reads its role from a file in its directory.
  - Came from: something that went wrong (caught by the on-demand Windows run before the gate).
- Routed: cold — Process — [From 2296] Hold a spec consultation while the issue has an open owner decision
  that reshapes the spec: the channel decision arrived mid-round, the reviewers read a draft about to be
  rewritten, and the round ran twice.
  - Applies when: an owner decision on the approach is pending at the spec's first draft; does not apply when:
    the decision is local to one section.
  - Came from: something that went wrong.
- Hot (`lessons-critical.md`): **no change**. None of these is cross-cutting enough to displace a current
  entry.

## Flaky Tests

- `packages/codev/src/agent-farm/__tests__/bugfix-2193-clean-stop.test.ts`, "waits, when it stops, for the close
  of a connection a reconnect let go a moment before": failed one run in three, alone too; its clock was
  wrong. #2299's builder found and fixed it; the same lines were taken here so the branches agree.
- `packages/codev/src/agent-farm/servers/conversation/__tests__/record-reader.test.ts`, "reads the same entries both ways, wherever
  lines and chunks end": ran out of its 5 s limit on a loaded machine, under 2 s alone. Took the architect's
  `CODEV_TEST_LOADED_MACHINE=1` from PR #2297 for local runs; the default and CI are unchanged.
- `packages/codev/src/agent-farm/__tests__/e2e/spec-2296-notifications.test.ts`, the Stuck test (this work's own):
  failed once here and once on CI (74 s and 68 s after the dialog, against a 40 s bound). Tower was right: a
  message held at the dialog was delivered after it, and the minute's spacing then held the next one back. The
  test exempted only a delivery before the dialog. Both its bounds (stuck, cleared) now count from when Tower may
  write, and apply every time; the rerun gave 4.9 s after the spacing allowed, each. On CI its retries failed
  too, on the first attempt's message still in the same Tower's inbox; it now counts only a message written
  after its own attempt's dialog.
- Not a test: one Dashboard E2E run failed in its install step when the runner's package sources refused an
  unsigned third-party repository; no test ran. A fresh dispatch passed that step. The install is now in its
  own step (Deviations, Review).

## Follow-up Items

- **Reaching a phone in a pocket.** By the owner's decision, only notifications from an open Tower page are
  built; a phone stops a page it is not showing. A push channel (through the cloud page or a browser push) is
  the next step if the owner wants it, and `afx notify`'s interface names no channel, so it would not change.
- **A real Machine Manager, end to end** (the list under Spec Compliance): worth running once by hand with a
  real Claude Code before relying on it daily.
- **The cost while a builder stays stuck**: each 15 s Stuck read lists that workspace's builder files. It is
  #2294's one judgment and the plan forbids a second detector; if it shows up in a profile, the fix belongs
  there.
- **Per-workspace rules and notifying anyone but the owner**: out of scope, as the issue says.
- **More than 50 changed items while the Machine Manager is stopped**: the held message ends "named in the next
  message", and that message comes only once the held one is delivered, since a held message is replaced, not
  followed. Intended, not a fault.
