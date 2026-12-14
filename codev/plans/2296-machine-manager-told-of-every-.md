# Plan: Machine Manager: told of every Attention change, and able to notify the person by its own rules

**Specification**: [codev/specs/2296-machine-manager-told-of-every-.md](../specs/2296-machine-manager-told-of-every-.md),
approved 14 December 2026

## Executive Summary

Spec Approach 1: Tower compares each running workspace's Attention list with the last one, on a timer, and
keeps what differs in its database. Everything else reads those rows.

1. A comparison writes changes (Phase 1).
2. A writer turns untold changes into one held, replaceable inbox message to the Machine Manager (Phase 2).
3. Tower records a notification, holds it to the limit and offers it to the open Tower pages (Phase 3).
   `afx notify` sends one (Phase 4).
4. The Tower page shows it, once in each browser, and pressing it opens the item (Phases 5 and 6).
5. The role text, the documents, and the whole path shown running (Phase 7).
6. Stuck items and tracked requests, once #2294 and #2299 have merged (Phase 8).

Phases 1 to 7 need nothing from another open project. They are complete without Phase 8, so if #2294 slips,
leaving Phase 8 for a later PR is the architect's decision, as the spec says.

**What people will see change** (for the gate): the Tower page stops asking for notification permission when
it loads, and Tower's other events stop showing as browser notifications (Spec 0081). They still show as the
short message inside the page.

`AF` below is `packages/codev/src/agent-farm`, and `T` is `AF/__tests__`.

## Phases (Machine Readable)

```json
{
  "phases": [
    {"id": "changes_noticed", "title": "Tower notices every change on the Attention page"},
    {"id": "manager_told", "title": "The Machine Manager is told, in one message that waits"},
    {"id": "notifications_kept", "title": "Notifications are recorded, limited and offered to each browser once"},
    {"id": "notify_command", "title": "afx notify, and Tower's own notification when nobody is listening"},
    {"id": "page_shows", "title": "The Tower page shows each notification once in each browser"},
    {"id": "press_opens", "title": "Pressing a notification opens its item, and what waited shows in the page"},
    {"id": "role_docs_proof", "title": "The Machine Manager's role, the documents, and the whole path shown running"},
    {"id": "stuck_tracked", "title": "Stuck items and tracked requests"}
  ]
}
```

## Decisions made here

Each settles something the spec leaves open. The reviewers should look at these first.

| # | Decision | Why |
|---|---|---|
| D1 | "Running" is `runningWorkspacePaths()` (`AF/servers/tower-messages.ts`), not `getInstances()` | The first reads Tower's memory. The second rebuilds the terminal map from the database and may reconnect a session, which a timer must not do with no page open. They differ only for a workspace whose last terminal has just exited |
| D2 | `attention_seen` also holds each item's title, and one row for each workspace itself | A closed item's line needs its title, and the item is gone by then. The workspace's row says it was compared before (a workspace with no items has no other row) and whether its file could be read |
| D3 | An item's stored state is a few short digests and counts (text, word, questions, answers), never its words | One digest could say "changed" but not "ruled" or "asked" |
| D4 | A change is told when the mailbox row naming it is `delivered` or `dismissed`, read on the next tick, which sets `told_at`. Once set, `told_at` is never cleared, and the mailbox row is looked at only while it is empty. A row missing then (Tower was down for longer than the inbox keeps settled rows) counts as untold | The inbox and this table forget at different times, so a told change must not depend on a row that may be gone. Telling twice is allowed, losing one is not |
| D5 | While `attentionChanges` is false or the Machine Manager's state is `off`, each tick withdraws a message still held and leaves its changes untold | Otherwise the drainer would deliver an old message as soon as the Machine Manager starts, before a comparison has added what changed meanwhile. They are told, up to date, when it is on again |
| D6 | A first comparison that finds nothing open tells nothing | "0 open" is not news. The workspace's row is still written |
| D7 | Two items under one id in a file are compared as one | The page marks them `duplicate-id`. Nothing can tell them apart |
| D8 | `notifications` has an `ended_at`. Tower's own "not listening" notification ends when a message is delivered | It is then untrue, so a browser opened later must not show it. It is also what allows the next one, and it survives a restart |
| D9 | The page reports "shown" on the browser's `show` event, or after 3 s with neither `show` nor `error` | A browser that never sends `show` would otherwise be offered the same one for ever |
| D10 | A page takes as `page` (the corner message) only while it can be seen, and never with `?pane=manager` | A hidden tab would take what a visible one should show. That address has no Attention tab to open |
| D11 | The page's part is TypeScript in the pane's bundle, with the browser handed in, not script in `tower.html` | It can be tested without a browser, as `machineReads.ts` is. If the bundle is missing, the page already says so, and the notification waits |
| D12 | The browser tests run in full Chromium (`channel: 'chromium'`) | Checked: the headless shell reports permission `denied` even when it is granted. Full Chromium shows a real notification and sends `show` and `close` |
| D13 | The comparison may reuse a parse that holds a time-only stamp; the page's reads still may not | The cache parses such a file on every read, because "14:05" means another day after midnight. The spec's cost rule allows no read of an unchanged file, and the comparison uses no times from the file |

## Phase Breakdown

### Phase 1: Tower notices every change on the Attention page

**Dependencies**: None

#### Objective

With no page open, every lasting change to a running workspace's items, requests and decisions file becomes a
row in Tower's database within about 10 seconds, at almost no cost.

#### Files to Create / Modify

Create:

- `AF/utils/attention-item-code.ts`: `attentionItemCode(workspacePath, id)`.
- `AF/db/attention-changes.ts`: every query on `attention_seen` and `attention_changes`.
- `AF/servers/attention/snapshot.ts`: what one workspace's read holds, as comparable items. Pure.
- `AF/servers/attention/compare.ts`: the stored items and the new ones in, changes out. Pure.
- `AF/servers/attention/comparer.ts`: the timer, the reads and the writing.
- `AF/servers/attention/settings.ts`: `attentionChanges`, read again only when a config file's date or size
  changes.
- `T/spec-2296-item-code.test.ts`, `T/spec-2296-compare.test.ts`, `T/spec-2296-comparer.test.ts`,
  `T/spec-2296-migration.test.ts`.

Modify:

- `AF/db/schema.ts`, `AF/db/migrations.ts`, `AF/db/types.ts`: the spec's five tables, in the base schema and
  one migration.
- `AF/db/canonicalize-workspace-paths.ts`: `attention_seen`, `attention_changes` and `notifications` in
  `WORKSPACE_TABLES`, each with its move.
- `AF/servers/workspace-removal.ts`, `AF/lib/workspace-removal-contract.ts`,
  `AF/commands/workspace-remove.ts`: the workspace's rows go with it, and are counted in the report.
- `AF/servers/decisions/parse-cache.ts`, `AF/servers/machine-decisions.ts`: a read for the comparison that
  reuses any parse whose file is unchanged (D13). `T/decisions-parse-cache.test.ts` covers both kinds of read.
- `packages/codev/src/lib/config.ts`: `machineManager.attentionChanges`, checked beside `enabled`.
- `AF/servers/tower-server.ts`: start after the startup reconcile, beside `startMachineManager()`; stop in
  `gracefulShutdown` beside `stopMailboxDrainer()`.
- Tests that name the newest migration or list tables: `db.test.ts`, `spec-2269-migration-v32.test.ts`,
  `spec-2209-migration.test.ts`, `spec-2225-migration-v31.test.ts`, `spec-2136-migration-v28.test.ts`,
  `peer-storage-migration.test.ts`, `issue-2126-migration-v25.test.ts`, `send-architect-identity.test.ts`,
  `spec-2041-purge-route.test.ts`, `spec-2041-workspace-remove.e2e.test.ts`,
  `spec-1658-workspace-path-canonical.test.ts`, and for the setting
  `spec-2041-machine-manager-config.test.ts`. Other tests read `GLOBAL_CURRENT_VERSION`; they are found by
  running the suite.

#### Deliverables

- [ ] **Five tables in one migration**: the next free number when this merges. `main` is at v32 and #2299
      plans v33. Columns are the spec's, with D2's title, D8's `ended_at`, `told_at` on a change, and
      `detail` for a ruling's word or a first comparison's counts. `notification_shows` is unique on
      notification and browser. A change is indexed by `told_at`.
- [ ] **Codes**: the first 8 hex digits of SHA-256 over the workspace's canonical path
      (`normalizeWorkspacePath`), a NUL, and the item's id.
- [ ] **The read** goes through Tower's one parse cache (`towerDecisionsCache`), shared with the page's reads.
      Every caller gives it the running workspaces, so none drops an entry another needs. Then
      `withItemThreads` and `recordedRequests` from `AF/servers/decisions/thread.ts`. These are the page's own
      functions, so the page and the comparison cannot disagree.
- [ ] **The changes of the spec's table** for items, requests and the file. A question or an answer is
      found by its count going up. Any other difference in an item's text is "edited".
- [ ] **A file is compared once it has been the same in two reads in a row**, judged by a digest of its items'
      text alone, with no instant in it. A page's read may replace the cached object between two ticks, so
      the same object only saves working the digest out again. Requests come from the database and need no second
      read.
- [ ] **A file that cannot be read** is one change with its reason, and its items are not taken as closed.
      Readable again is one change, and the items are then compared with the last readable read. A decisions
      file that was deleted closes its items.
- [ ] **One timer**: a tick every 5 s, never two at once. A tick that throws is logged once for each
      different reason, and the next one runs. `unref`'d, like the drainer's.
- [ ] **When it runs**: the Machine Manager's state is not `off` (`machineManagerPresence().state()`, so one
      started by hand counts) and `attentionChanges` is not false. A machine config that cannot be read
      pauses it, with one log line naming the reason. Nothing is lost: the next comparison finds the
      difference.
- [ ] **Keeping**: told changes are deleted after 30 days, checked once an hour.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] Every row of the spec's table for items, requests and files gives exactly the change it names.
- [ ] A tick with nothing changed reads no file's content, parses nothing and starts no process, also for a
      file with a time-only stamp.
- [ ] Build and tests pass.

#### Test Plan

- `spec-2296-compare.test.ts` (pure): each change alone; two to one item; filed and ruled between two reads;
  a word typed into the file by hand; a word removed (edited); a duplicate id; a first comparison with items
  and with none.
- `spec-2296-comparer.test.ts`: a temporary `global.db` with the real schema, real decisions files in a
  temporary folder, an injected clock and an injected list of running workspaces. A half-written file; an
  unreadable one, and readable again; a workspace stopped and started with nothing changed; changes made
  while Tower was down (a second comparer on the same database); a throw in one workspace leaves the others
  compared; `attentionChanges` off and on; state `off`, then on; `enabled: false` with state `running`. The
  cost rule with counting stand-ins for `stat`, `readFile` and `parse` (`DecisionsParseCacheDeps`) and for
  the config's read, for files with and without a time-only stamp. A page's read between two ticks; midnight
  passing over a time-only stamp tells nothing.
- `spec-2296-item-code.test.ts`: a rename keeps the code; ids with a colon, a space, a quote, `$( )`; a path
  with a drive letter in two spellings.
- `spec-2296-migration.test.ts`: a v32 database gains the tables and keeps its rows; a new one has the same
  tables; run twice.

### Phase 2: The Machine Manager is told, in one message that waits

**Dependencies**: Phase 1

#### Objective

What Phase 1 found reaches the Machine Manager as one message, quoting the person's rules, through the inbox
and its gate. One message waits, never a queue. The Machine Manager can also look for itself.

#### Files to Create / Modify

Create:

- `AF/servers/attention/message.ts`: the message's text from changes, rules and the waiting count. Pure.
- `AF/servers/attention/rules.ts`: reads `notification-rules.md` in `machineManagerHome()`. Three answers:
  text, none, unreadable with its reason.
- `AF/servers/attention/tell.ts`: when to write, the write, the delivery, and what became of the last one.
- `T/spec-2296-message.test.ts`, `T/spec-2296-tell.test.ts`, `T/spec-2296-machine-attention.test.ts`,
  `T/spec-2296-manager-told.e2e.test.ts`.

Modify:

- `packages/types/src/messaging.ts`, `packages/types/src/index.ts`: `ATTENTION_CHANGES_SENDER =
  'af-attention'`.
- `AF/servers/tower-routes.ts`: `af-attention` in `NON_AGENT_SENDERS`.
- `AF/utils/message-format.ts`: its frame, with no reply line.
- `AF/db/mailbox.ts` (the query for the last delivered row under a key, kept in this file as its header asks;
  the comment that calls supersede keys cron's alone) and `AF/servers/cron-delivery.ts` (the same comment).
- `AF/servers/mailbox-wiring.ts`: `escalateHeldToSenders` skips `af-attention` without a log line. Today a
  sender with no workspace is logged again at every drainer tick. #2299 plans the same skip for the Attention
  tab's rows. The second to merge adds its sender to the first one's list.
- `AF/servers/attention/comparer.ts`: calls the writer at the end of a tick.
- `packages/sdk/src/tower-client.ts`: `getMachineDecisions()`, unless #2299 has added it by then.
- `AF/commands/machine.ts`, `AF/commands/machine-render.ts`: this Tower's requests and codes.
- `T/helpers/machine-manager-test-tower.ts`, `T/e2e/machine-conversation-tower.ts`,
  `packages/codev/playwright.machine-manager.config.ts`: `attentionChanges: false` in the config of trial
  Towers whose suites count what their Machine Manager receives.

#### Deliverables

- [ ] **The message** as the spec shows it: the three groups; oldest latest-change first; the latest five
      changes of an item and how many came before; titles on one line, control characters removed, cut at 120
      characters; a line cut at 600 bytes, never in its code or workspace; at most 50 items or 40 KB, one
      line always; how many are left over. Cuts never split a character.
- [ ] **The rules part** by what the file holds, whole up to 4 KB, each line quoted with `> `.
- [ ] **Names** looked up when the message is written (`printableAddressName`), the path where there is none.
- [ ] **Waiting on the person now**: `unruledCount` plus `waitingRequestCount` over the running workspaces,
      the one count the other surfaces use.
- [ ] **When**: 5 s after the first untold change, and no sooner than 60 s after the last delivered message. A
      held message is replaced whenever there are newer changes, with no wait beyond the 5 s.
- [ ] **The write is one transaction**: supersede the held row, insert the new one, and put its id on every
      change it names. Then one gated delivery attempt, as `deliverCronMail` makes. The drainer does the rest.
- [ ] **Told**: D4. **Turned off**: D5, in one transaction.
- [ ] **`afx machine attention`** on this Tower, with or without `--workspace`, prints requests and codes
      beside the items. The added fields are extra keys in `--json`. With `--tower`, output and the read that
      crosses to another Tower are unchanged.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] A change made with no page open is in the Machine Manager's inbox within 30 s on a trial Tower.
- [ ] With the Machine Manager stopped, 20 changes over time leave exactly one held row.
- [ ] Nothing in this phase writes to a terminal. The only path is the mailbox and
      `deliverAgentMailSerialized`.
- [ ] Build and tests pass.

#### Test Plan

- `spec-2296-message.test.ts`: every row of the spec's rules table; 70 items with the longest line and 4 KB
  of rules stay under 40 KB and 48 KB; 100 changes to 40 items; a title holding a line break, a frame marker
  (`###`) or an escape sequence stays one harmless line.
- `spec-2296-tell.test.ts`: real mailbox functions on a temporary database, an injected clock, fake delivery
  ports as `cron-delivery`'s tests use. A burst; 70 items in two messages; a held one replaced; a delivery
  that lands as it is being replaced (told twice, none lost); a dismissal; a missing row; a restart between
  the write and the settling; a told change whose mailbox row has since been pruned stays told; rules changed
  between two messages; `attentionChanges` off with one held, and state `off` with one held.
- `spec-2296-manager-told.e2e.test.ts`: a trial Tower from `machine-manager-test-tower.ts` with the stub
  Machine Manager. A file edited by hand, then a request answered, are delivered onto its prompt. Stopped,
  changed several times, started: one message. Turned off with one held, changed again, turned on: the first
  message delivered names everything, and the old one never arrives. This is also where Windows is covered.
- `spec-2296-machine-attention.test.ts`: the printed lines and `--json`; a request marked; `--tower`
  unchanged, through the existing `machine-commands.test.ts`.

### Phase 3: Notifications are recorded, limited and offered to each browser once

**Dependencies**: Phase 1 (codes, reads, tables)

#### Objective

Tower can take a notification for the person, record it, hold it to the limit, offer it to the open pages once
in each browser, and say what became of it.

#### Files to Create / Modify

Create:

- `packages/types/src/notifications.ts`: the routes' bodies, answers and refusal codes.
- `AF/db/notifications.ts`: every query on the three notification tables.
- `AF/servers/notifications.ts`: send, take, report, targets, and what still waits.
- `AF/servers/notification-routes.ts`: the five routes.
- `T/spec-2296-notifications.test.ts`, `T/spec-2296-notification-routes.test.ts`,
  `packages/sdk/src/__tests__/notifications.test.ts`.

Modify:

- `packages/types/src/index.ts`; `packages/types/src/sse.ts`: `notification-waiting`.
- `AF/servers/tower-routes.ts`: `GET` and `POST /api/notifications` and `POST /api/notifications/take` in
  `ROUTES`; the two with an id in `handleRequest`'s pattern routes.
- `AF/servers/tower-server.ts`: starts and stops the notification service.
- `packages/sdk/src/tower-client.ts`: `notifyPerson` and `getNotifications`. `sendNotification`
  (`POST /api/notify`) stays.

#### Deliverables

- [ ] **An item by its code**: 8 hex digits, looked up in a fresh read of the running workspaces. None:
      `item-not-open`. Two: `item-ambiguous`, naming both.
- [ ] **The limit**: the two counts and the insert in one immediate transaction. The refusal says when the
      next may be sent. Every sender counts.
- [ ] **Take**: one transaction that inserts a row for each notification that waits for that browser, or takes
      again one taken 30 s ago with no report. `browser-tab` from a browser that is not on is `target-off`.
      `page` needs no target and adds none. The answer also says whether the Machine Manager is `listening`,
      `not-listening`, `off` or `not-told`.
- [ ] **Last seen**: every take from a browser that is on sets its `last_seen_at` in the same transaction, also
      when nothing waits. A page takes each time its stream connects, so an open page never goes stale.
- [ ] **What still waits** follows the spec: not shown there, not pressed anywhere, its item still open, under
      24 hours old, and not ended (D8). A stopped workspace's item still waits. An unreadable file is not a
      closed item. Only the workspaces of waiting notifications are read.
- [ ] **Offered again**: 31 s after a take with no report, Tower announces `notification-waiting` again. After
      a restart the pages reconnect and ask.
- [ ] **The event** carries no words of the notification. Its title and body read "The Machine Manager has a
      notification" and "reload this page", for a page from before the upgrade.
- [ ] **Not through the tunnel**: `POST /api/notifications` answers `not-allowed` with `isOverTunnel` and
      `notOverTunnelMessage`. The other four work through it, since the page is opened that way.
- [ ] **Tower's log** gets one line for each notification: its id, sender and code, never the words.
- [ ] Rows go after 30 days, with the shows of a deleted notification, and browsers unseen for 30 days.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] The 11th in 10 minutes is refused, also after a restart and when two are sent at once.
- [ ] Two tabs of one browser that ask together: one gets it, the other gets nothing.
- [ ] `POST /api/notify` answers as before.
- [ ] Build and tests pass.

#### Test Plan

- `spec-2296-notifications.test.ts`: temporary database, injected clock and reads. The limit at its edge for
  both windows, on two connections to one database file, and after reopening it. Waiting: pressed elsewhere,
  25 hours old, item closed, workspace stopped, file unreadable, a browser that was never on, a tab that dies
  holding one. A browser added 40 days ago that took an hour ago is kept; one last seen 31 days ago goes.
- `spec-2296-notification-routes.test.ts`: through `handleRequest`, as `tower-routes.test.ts` does. Every
  refusal code and status; the tunnel header; the 5 s wait with a report at 1 s and with none; no words in the
  event or the log.

### Phase 4: `afx notify`, and Tower's own notification when nobody is listening

**Dependencies**: Phase 2 (what is untold, and the rules) and Phase 3

#### Objective

The Machine Manager and the person can send a notification from a terminal and learn what became of it. Tower
sends one of its own when the Machine Manager is not listening.

#### Files to Create / Modify

Create:

- `AF/commands/notify.ts`.
- `AF/servers/attention/not-listening.ts`: when Tower sends its own. Pure, but for the send it is handed.
- `T/spec-2296-notify-command.test.ts`, `T/spec-2296-not-listening.test.ts`.

Modify:

- `AF/cli.ts`: the command.
- `AF/servers/attention/comparer.ts`: asks `not-listening.ts` at the end of a tick.
- `AF/servers/attention/tell.ts`: a delivered message ends Tower's own notification (D8).

#### Deliverables

- [ ] **The command** as the spec writes it: text or `--file`, never both; line breaks to spaces, control
      characters out, at most 300 characters; the three answers, exit 0; a refusal, exit 1; `--status`;
      `--json` for both. An older Tower is named as other commands name it.
- [ ] **"In the page only"** is this command's wording for a browser whose answer has the channel `page`. Here it
      is tested with such an answer. Phase 6 is where a real page gives one, and its browser test checks the
      printed line.
- [ ] **Who may**: `resolveIdentity()` from `AF/commands/whoami.ts`. An architect or a builder is refused in
      the spec's words. `WhoamiError` of kind `none` is the person. Kind `invalid` is an error, never the
      person.
- [ ] **Tower's own**: when a change has waited untold for 15 minutes and a rule exists or the rules cannot be
      read. (A tracked request joins in Phase 8.) One, until a message is delivered (D8). Refused by the
      limit, it is tried again at the time the refusal names, not on every tick.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] The command is refused in an architect's and a builder's terminal, for an item that has gone, and with
      neither text nor item.
- [ ] With a change untold for 15 minutes and a rule present, there is one notification, and no second until a
      message has been delivered.
- [ ] Build and tests pass.

#### Test Plan

- `spec-2296-notify-command.test.ts`: each kind of terminal by its environment; text with quotes, backticks
  and `$( )`; `--file`; both; neither; 301 characters; the three answers; `--status`; an older Tower.
- `spec-2296-not-listening.test.ts`: an injected clock. At 14 and 15 minutes; a rule, no rule, unreadable
  rules; once; again after a delivery; refused, then sent at the time named; a restart between; state `off`.

### Phase 5: The Tower page shows each notification once in each browser

**Dependencies**: Phase 3

#### Objective

The person presses **Turn on notifications** once. From then on a notification shows from an open Tower page in
any tab, once in each browser. Nothing is asked on loading, and Tower's other events no longer show as browser
notifications.

#### Files to Create / Modify

Create:

- `apps/web/src/pane/notifications/pageNotifications.ts`: what this browser can do, its id, on and off, take,
  show, report. The browser, storage, fetch, clock and visibility are handed in.
- `apps/web/src/pane/notifications/NotifyLine.tsx`: the line at the foot of the Attention tab.
- `apps/web/src/pane/notifications/browserName.ts`: "Chrome on Mac", for reading only.
- `apps/web/__tests__/pageNotifications.test.ts`, `apps/web/__tests__/NotifyLine.test.tsx`.
- `packages/codev/playwright.notifications.config.ts`, `T/e2e/spec-2296-notifications.test.ts`,
  `T/e2e/notifications-tower.ts`, `T/e2e/notifications-teardown.ts`.

Modify:

- `apps/web/src/pane/paneApi.tsx`: `codevMachineManagerPane.notifications` with `mount(element, host)` and
  `towerEvent(payload)`; `apps/web/src/pane/pane.css`.
- `packages/codev/templates/tower.html`: an element below `#machine-decisions-view`; the mount; the event and
  the stream's `connected` handed over; the request for permission in `init()` and the browser notification in
  `handleTowerEvent` removed; the comments that describe them.
- `T/spec-2045-tower-page.test.ts` and `T/e2e/spec-2041-parity.test.ts`: they expect a browser notification for
  an ordinary event. They now expect the message in the page and no browser notification.
- `packages/codev/playwright.config.ts`: the new suite's name, kept out of the default run.
- `.github/workflows/dashboard-e2e.yml`: a step for the new config, on a port of its own, and `--with-deps` on
  the step that installs Chromium: the full browser needs system libraries that the headless shell does not.

#### Deliverables

- [ ] **Every state of the line** in the spec's two tables. "Not https" comes from `isSecureContext`. "Cannot
      show" comes from `Notification` being absent, or from the page's own first try throwing, never from the
      browser's name.
- [ ] **Permission is asked only in the press's own handler.** Granted: the browser is turned on
      (`PUT …/targets/<id>`), the first notification shows, and the line says the spec's words about it. A
      permission given long ago does not turn it on.
- [ ] **The browser's id** is random, kept in `localStorage`, shared by its tabs. With storage cleared it is a
      new browser, and off. Permission withdrawn, or `target-off` from Tower: the line says off, and Tower is
      told when it did not know.
- [ ] **When it asks for what waits**: on loading, on each `connected` of the page's stream, on
      `notification-waiting`, and when the page is looked at again. No second stream.
- [ ] **Showing**: `requireInteraction`; one tag for each item, with `renotify`, so a later one replaces the
      earlier. More than three together show as one. `shown` (D9), `failed`, `pressed` and `closed` are
      reported.
- [ ] **Other events** still show their message in the page, and refresh it, as now.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] In a browser never asked, loading the page asks nothing.
- [ ] Three tabs of one browser show one notification between them. Two browsers show one each.
- [ ] The line fits at phone width with no sideways scrolling.
- [ ] Build and tests pass, and the pane's stylesheet stays scoped to its root.

#### Test Plan

- `pageNotifications.test.ts`: a stand-in `Notification` for each kind of browser (absent, throws, `denied`,
  `default`, granted, never sends `show`, sends `error`); storage refused; D10; five waiting; the same item
  twice; a take that fails while Tower is unreachable, then the stream's return.
- `NotifyLine.test.tsx`: each state's exact words; the button by keyboard; an item's words are text, never
  markup.
- `spec-2296-notifications.test.ts`, in full Chromium on a trial Tower: two browser contexts are two browsers.
  **A real notification** shows from a background tab. The page's `Notification` is wrapped only to record
  each one, since a test cannot press a desktop notification: a press is the `click` event sent to the real
  object. Screenshots of every state at phone width first, then desktop.

### Phase 6: Pressing a notification opens its item, and what waited shows in the page

**Dependencies**: Phase 5

#### Objective

A press brings the tab forward with the item open. Where a browser cannot notify, or notifications are off, what
waited shows in the page on opening, and leads to the same place.

#### Files to Create / Modify

Create:

- `apps/web/src/pane/notifications/WaitedMessage.tsx`: the corner message.
- `apps/web/src/machine/openItem.ts`: which row an item is, or the line that says why there is none. Pure.
- `apps/web/__tests__/WaitedMessage.test.tsx`, `apps/web/__tests__/machine/openItem.test.ts`.

Modify:

- `apps/web/src/machine/machineInput.ts`: `openItem: { workspace, item, seq } | null`.
- `apps/web/src/machine/MachineView.tsx`: keeps the press pending, then lands with the Overview links' own
  `land`.
- `apps/web/src/machine/DecisionsPanel.tsx`: the line when there is no row.
- `apps/web/src/pane/notifications/pageNotifications.ts`: the press, and taking as `page`.
- `packages/codev/templates/tower.html`: the host's `openItem(workspace, item)`: the window's focus,
  `showNarrowPane('tabs')`, the Attention tab, then the view; the same from `?workspace=…&item=…`, removed
  from the address once used; the corner message's element.
- The machine view's existing tests beside these files; `T/e2e/spec-2296-notifications.test.ts`.

#### Deliverables

- [ ] **Opening**: a press stays pending until a read that began after it has answered, and only then lands.
      `decisionsChanged()` in `machineReads.ts` already does the first half: it drops any answer on its way and
      reads at once, or as soon as the tab is shown. The view remembers the snapshot it held at the press. The
      first good one that is not that one decides, and a failed read leaves the press pending. So `reveal`,
      which runs once, is given only a row that is already in the list.
  - Found: the row is open, in view and focused, and the workspace menu gives way, as `reveal` already does.
  - Not found: "main-120 is no longer open." Its workspace is not in the read: "shop is not running." Neither
    line takes the focus.
  - A second press replaces a pending one.
- [ ] **No item**: the page comes forward and nothing else changes. Several shown as one: the Attention tab.
- [ ] **The address**: the path encoded as `encodeWorkspacePath` does, removed with `history.replaceState`. A
      malformed one is removed and opens nothing. `?pane=` and the rest of the address stay.
- [ ] **The corner message**: the latest three, a line each, then "and N more"; a press on a line opens its
      item; it stays until closed; Escape closes it when it holds the focus. Showing it reports `shown`,
      closing it `closed`, and neither turns notifications on.
- [ ] With the Machine view missing (the page's own plain list), a press still brings the page forward.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] From another tab of the page, from the Machine Manager's pane at phone width, and under `/t/<tower>/`, a
      press ends on the open item.
- [ ] Every request of this feature stays under the page's own address.
- [ ] Build and tests pass.

#### Test Plan

- `openItem.test.ts`: an item, a request, an id that appears twice, gone, stopped, an unreadable file.
- `MachineView.test.tsx`: a press while an older read is on its way (its answer is dropped, and nothing says "no
  longer open"); a press before the first read; a read that fails, then one that answers; two presses.
- `spec-2296-notifications.test.ts`: a press from each starting place; an item closed and a workspace stopped
  between the showing and the press; no tab open, then one; a browser without `Notification`, with notifications
  off, and one that stays off afterwards, where `afx notify` prints "in the page only"; pressed in one browser,
  then another opened; the address, through `T/e2e/prefix-stand-in.ts` too, with every request recorded and
  checked.

### Phase 7: The Machine Manager's role, the documents, and the whole path shown running

**Dependencies**: Phases 1 to 6

#### Objective

A new Machine Manager knows what to do with a message of changes and with a rule the person gives. The path in
the spec's first paragraph runs end to end on a trial Tower.

#### Files to Create / Modify

- `codev-skeleton/roles/machine-manager.md`: the section on the person's notification rules. The skeleton holds
  the only copy. #2299 adds "Requests the owner tracks" to this file; whichever merges second fits its words to
  the other's.
- The `afx` skill, four copies: `.claude/skills/afx/SKILL.md`, `.codex/skills/afx/SKILL.md`, and both again
  under `codev-skeleton/`. Then `packages/codev/src/lib/shipped-skill-hashes.ts`, regenerated with
  `pnpm --filter @cluesmith/codev generate-skill-hashes`.
- `codev/resources/commands/agent-farm.md` and `codev-skeleton/resources/commands/agent-farm.md`: `afx notify`,
  `afx machine attention`, `machineManager.attentionChanges`, the Tower page's line.
  `codev/resources/commands/overview.md` and its skeleton copy: the command's line.
- `codev/resources/arch.md`: the comparison, the tables, the sender, the landing page's paragraph.
- `codev/resources/testing-guide.md`: how to run the new suite.
- `T/spec-2296-role-text.test.ts`; `T/e2e/spec-2296-notifications.test.ts`.
- `codev/reviews/2296-machine-manager-told-of-every-/`: the screenshots, phone width first.

#### Deliverables

- [ ] **The role text** says each point of the spec's Part 3.
- [ ] **The headline path as one browser test**: the rule in `notification-rules.md`; the page in a background
      tab with notifications on; a request answered in a workspace; the message delivered to the stub Machine
      Manager; the stub runs the real `afx notify --item <the code in the message>`, through its existing
      `afx:` command; a real notification; the press; the request open. Then the same with no page open, and
      at phone width in a browser that cannot notify.
- [ ] **The cost, measured** on a trial Tower with 20 workspaces and 40 terminals, nothing changing and no page
      open: processor time over 10 minutes with `attentionChanges` on, less the same with it off. Written in
      the review as a share of one core, with no machine's name or load. Half the files hold a time-only stamp,
      since both kinds must cost the same (D13). The target is under 1%.
- [ ] **The existing suites pass with the feature in**: the dashboard browser suite run on the branch by
      `gh workflow run dashboard-e2e.yml --ref builder/spir-2296`, and the Windows workflow with
      `-f suites=true`. Both runs are named in the PR.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] The headline test passes, and is watched once by hand for the review.
- [ ] Both workflow runs are green on the head that goes to the `pr` gate.

#### Test Plan

- `spec-2296-role-text.test.ts`: the role names the file, the command and its limits; the four skill copies and
  both command references name `afx notify`. The existing hash test covers the skills.
- Whether a real Machine Manager weighs a plain-words rule well cannot be tested here: no real harness is a test
  subject. The review says so, and the person sees it at the first use. What can be tested is: a new
  conversation's first message carries the rules.

### Phase 8: Stuck items and tracked requests

**Dependencies**: Phases 1 to 7; #2294's Phase 1 (`stuckTerminals`) and its landing-page items merged; #2299
merged

If only one of the two has merged, its half is built and the other is the architect's decision.

#### Objective

The Machine Manager is told when a terminal becomes stuck and when it clears, and which changes are on requests
the person tracks. Both can be notified about, and open from a notification.

#### Files to Create / Modify

- `AF/servers/attention/snapshot.ts`, `compare.ts`, `comparer.ts`, `message.ts`.
- `AF/servers/notifications.ts`: a Stuck item or a tracked request by its code.
- `AF/servers/attention/not-listening.ts`: an untold change to a tracked request.
- `AF/commands/machine-render.ts`: Stuck items, and "tracked" on a request.
- `apps/web/src/machine/openItem.ts`: the Stuck row's key and the Tracking list's, as #2294 and #2299 leave
  them.
- `codev-skeleton/roles/machine-manager.md`, the command references, `codev/resources/arch.md`.
- The tests of Phases 1 to 6 beside these files, and `T/e2e/spec-2296-notifications.test.ts`.

#### Deliverables

- [ ] **Stuck, every third tick (15 s)**, from #2294's `stuckTerminals`: one query for all workspaces, no
      process. No second detector.
- [ ] **Appeared**, with its cause in #2294's words, and **cleared**. The same id with a newer start cleared and
      came back, and is told as appeared. The same id and start, or an earlier one, with another cause is told
      once with the new cause.
- [ ] **The Machine Manager's own** Stuck item is left out.
- [ ] **Stuck items first compared** in a workspace that Phase 1 already knows are told one by one, not as a
      first comparison. They are few, and each wants a person.
- [ ] **Tracked**: "tracked" means `trackedAt` is set, on the open list or the set-aside one. So tracking is
      told as tracked, never as ended. Every line about a tracked request says so. Done on one is "ended, no
      longer tracked".
- [ ] **The sentences for tracked requests** in the message, only when one is named, with or without a rule.
- [ ] Tests for this phase.

#### Acceptance Criteria

- [ ] A Stuck item is in the Machine Manager's inbox within 40 s on a trial Tower.
- [ ] With no rule written, a message naming a tracked request says the person asked to be told, and one naming
      none says nothing calls for a notification.
- [ ] The cost is measured again with Stuck items read. Still under 1%.
- [ ] Build and tests pass, with both workflow runs repeated on the new head.

#### Test Plan

- `spec-2296-compare.test.ts`: cleared and back between two reads; a cause change with a later and an earlier
  start; tracked, answered while tracked, tracked again, ended.
- `spec-2296-notifications.test.ts` (both): a notification about a Stuck item and about a tracked request,
  each pressed, with the stuck terminal drawn by #2294's own stand-in.

## What is atomic, and what a restart keeps

| Write | In one transaction | If Tower stops around it |
|---|---|---|
| A comparison | One workspace's new state and its changes | Before: found again by the next comparison. After: kept |
| A message | The replaced row, the new row, its id on each change | Before: the changes are still untold. After: the drainer delivers the held row |
| Told | `told_at` on the message's changes, and Tower's own notification ended | Settled on the first tick after |
| A notification | The two counts and the row | Before: nothing was sent, and the command fails. After: it waits |
| A take | A row for each notification, unique with its browser | Offered again after 30 s with no report |
| Turning off (the setting, or the Machine Manager) | The held message withdrawn, its changes untold | Either both or neither, and the first tick after does it again |

## Where each criterion is tested

| Spec criterion | Decisive test |
|---|---|
| End to end; no page open; phone width without notifications | `T/e2e/spec-2296-notifications.test.ts` (Phase 7), and shown running at verify |
| Each change within 30 s (40 for Stuck) | `T/spec-2296-manager-told.e2e.test.ts`; every kind in `T/spec-2296-compare.test.ts` |
| 100 changes to 40 items; 70 items; 40 KB | `T/spec-2296-message.test.ts`, `T/spec-2296-tell.test.ts` |
| Tracked lines, and tracked with no rule (two criteria) | `T/spec-2296-compare.test.ts`, `T/spec-2296-message.test.ts` (Phase 8) |
| Stopped Machine Manager: one held message | `T/spec-2296-manager-told.e2e.test.ts` |
| Told once after Tower was down; a workspace stopped and started | `T/spec-2296-comparer.test.ts` |
| Nothing writes to a terminal but the inbox | `T/spec-2296-tell.test.ts` (the only edge is the delivery port) |
| Rules as they are; none or unreadable | `T/spec-2296-message.test.ts`, `T/spec-2296-tell.test.ts` |
| A new conversation applies an earlier rule | `T/spec-2296-manager-told.e2e.test.ts`: after a fresh start the first message quotes it |
| `afx machine attention` | `T/spec-2296-machine-attention.test.ts` |
| Odd ids; a code after a rename | `T/spec-2296-item-code.test.ts`, `T/spec-2296-notify-command.test.ts` |
| No browser on; refusals by terminal, item, and neither | `T/spec-2296-notify-command.test.ts`, `T/spec-2296-notification-routes.test.ts` |
| Cost | `T/spec-2296-comparer.test.ts` (no reads, no process); the measurement in the review |
| Started by hand with `enabled: false` | `T/spec-2296-comparer.test.ts` |
| The 11th refused, after a restart, two at once | `T/spec-2296-notifications.test.ts` |
| Once for three tabs, once in each browser, not after a press | `T/e2e/spec-2296-notifications.test.ts` |
| Permission on the press only | `apps/web/__tests__/pageNotifications.test.ts`, `T/e2e/spec-2296-notifications.test.ts` |
| Other events: no browser notification, message unchanged; `POST /api/notify` | `T/spec-2045-tower-page.test.ts`, `T/e2e/spec-2041-parity.test.ts` |
| Not on a workspace dashboard or in the IDE | `T/e2e/spec-2296-notifications.test.ts`: a workspace dashboard's Attention tab. The IDE draws the same `packages/workspace-views`, where nothing is added |
| Under `/t/<tower>/` | `T/e2e/spec-2296-notifications.test.ts` through `prefix-stand-in.ts` |
| Tower's own after 15 minutes, once | `T/spec-2296-not-listening.test.ts` |
| Each state of the line, with screenshots | `apps/web/__tests__/NotifyLine.test.tsx`, `T/e2e/spec-2296-notifications.test.ts` |

## Testing rules

- Every Tower in a test is a trial one, with `CODEV_AGENT_FARM_DIR`, `SHELLPER_SOCKET_DIR` and `HOME` in a
  scratch folder, its own port (4100 is refused), no IDE, and no real harness. The new config checks this before
  it starts, as `playwright.machine-conversation.config.ts` does.
- Long waits (15 minutes, 24 hours, 30 days) are tested with an injected clock. Tower gets no test switch for
  them.
- Full suites run in the background, only when the machine is quiet. Dependencies are installed from the local
  store, and nothing is downloaded.
- After each browser run nothing is left running, and that is checked by process.

## Risks and Mitigation

| Risk | Probability | Impact | Mitigation |
|------|-------------|--------|------------|
| Messages of changes disturb existing suites that count what a trial Machine Manager receives | High | Medium | `attentionChanges: false` in those Towers' config; the whole browser suite run on the branch |
| #2299 and this work touch the same role file, the same skip and the same SDK method | High | Low | Each is named above with what the second to merge does. `main` is merged in before Phase 8 and before the PR |
| The migration number is taken by another branch | High | Low | The next free number is taken when `main` is merged in, with the tests that name it |
| #2294 or #2299 merges late or changes shape | Medium | Medium | Phase 8 is last and separate. Its reads are behind `snapshot.ts` alone |
| A browser shows a notification but never reports it | Low | Medium | D9 |
| The comparison costs more than 1% on many workspaces | Low | Medium | Counted in tests, measured in Phase 7. If it is over, the tick is made cheaper before the PR, not longer |
| A file that is always being saved is never compared | Low | Low | The spec accepts it: told once the saving pauses |
| The browser suite's real notification does not work on the CI runner | Medium | Low | The suite checks for the `show` event first. If the runner shows none, that one check runs locally and the review says so. The rest does not depend on it. A browser that does not start at all is the install step's `--with-deps` |

## Documentation Updates

Phase 7 has the list: the Machine Manager's role, the `afx` skill in its four copies with the shipped hashes,
the command reference and overview in both trees, `arch.md` and the testing guide. Phase 8 adds Stuck items and
tracked requests to the same places. `docs/workspace-views.md` does not change: the shared views gain nothing.
