# Spec 2245, iteration 1: answers to the reviews

Both reviewers asked for changes. I agreed with every point, and the spec changed for each one.

## Codex

1. **The store needs a workspace path, so a second instance means a sentinel.** Agreed that the spec
   was contradictory. I resolved it by keeping the reuse the architect asked for and stating the
   invariant precisely, instead of writing a key-free store class. The machine-scope instances key
   the Machine Manager by a fixed internal key (`machine-manager`, `machine-manager`), which is not
   a path. That key lives only in instances that no workspace reader is ever handed. The
   constraint now forbids what would actually be harmful:
   - a machine entry in the workspace store or registry;
   - a machine value reaching a path normaliser, a workspace reader, a workspace broadcast or a
     served payload.

   The key-free wrapper was weighed and is recorded under Approach 4: it would duplicate the
   store's ordering, or add a second set of event shapes. (Constraints, "Machine-scope instances,
   not a mixed store", Approach 4.)
2. **"Opens no event stream" vs the view's stream.** Agreed. The constraint now says no `api/events`
   stream of the pane's own. The conversation stream is the view's, opened only while shown or
   lingering, as on an agent tab.
3. **Restart-generation isolation.** Agreed, a real gap. Added "Runs do not mix" and SC16. The
   machine store is emptied at every launch: start, restart, stop, shellper relaunch, and a
   reconnect counted from the reconnect. A report whose hook time is before the current run's start
   is ignored. A `/clear` within the run still supersedes by the store's own ordering. Unit test 8.
4. **The initial setting.** Agreed. SC15: a plain `GET` at mount. A failed read shows the
   unreadable control with "try again", never nothing. A re-read happens when the landing page's
   stream comes back after being down; the page hands the pane that signal.
5. **"One root route".** Normalised to "one root route pair (`stream` and `entries`)".
6. **"Pass unchanged".** Agreed. SC14 now says the suites pass, and any test the work must change is
   named in the PR.

## Claude

1. **Sentinel contradiction.** As Codex 1. The key is named (`machine-manager` for both parts), and
   the prohibition is scoped to workspace readers, normalisers, broadcasts and served payloads.
2. **SC14 vs `tower-websocket-line.test.ts`.** Agreed. Connection scope is passed explicitly by the
   upgrade handler that matched the route, with workspace scope as the default when none is
   passed. So existing callers and that suite behave as today (Line channel; unit test 11).
3. **The setting's first value.** As Codex 4 (SC15). The unreadable path and the re-read after a gap
   are both specified.

Smaller points, all taken:
- **`harnessOf` scope.** The constraint now says the mailbox's machine-scope convention (mail scope
  `null`, kind `machine-manager`) is used as it is. The ban is on the workspace registry and store.
- **Interrupt dispatch.** The one entry point is routed by terminal: the live Machine Manager's
  arms the machine watch, any other the workspace watch (unit test 10).
- **`PaneId`.** The pane passes `left`. The bundle holds one feed, so the id only names a slot.
- **The setting event and `refresh()`.** It is handed to the pane and does nothing else: no toast,
  no notification, no refresh (Desired State; unit test 12).
- **Stand-in identity log.** Page scenario 13 now requires the stand-in's log to show which
  identity variables were set.

SC5's page half is now stated as unit-level only (scenario 14), with the reason: a second real
harness would need its own sign-in stub on the scratch Tower.
