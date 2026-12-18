# Spec 2410, plan iteration 1: answers to the reviews

Both reviewers asked for changes and both found the same real gap (legacy pairing against backward
reads). Every point is answered; the plan was revised, and the spec too where a point reached it (R5.5,
R6.2, R6.4, R6.8, SC-REC-3, SC-REC-7).

## Codex (REQUEST_CHANGES)

1. **A stateless `allowLine` cannot pair legacy calls and outputs.** Agreed that Tower cannot do it, and
   the answer is not to try: pairing moves to the page, which already pairs Claude Code's calls and
   results by id over every entry it holds and rebuilds when "Show earlier" adds more
   (`apps/web/src/conversation/model/items.ts`, `collectResults` and `finish`). Tower passes each call and
   each output as its own entry, the output carrying the call's id, and keeps no state across lines. An
   orphan output draws nothing and a second output replaces the first, as for Claude Code today. Entry
   ids are now byte offsets (unique within a file whatever Codex's ids are), with `:call`/`:result` for
   a paginated line that gives two entries. Spec R6.4, R6.8 and SC-REC-3 changed; the plan adds a window
   boundary test (server) and a "Show earlier" pairing test (page).
2. **Page capabilities held twice.** Agreed. Definitions hold only the server-side flags (interrupt watch,
   session follow, ask handling); `input`, `asks` and `live` are read from the types package's table by
   Tower and the page alike.
3. **SC-REP-3 incompletely covered.** Agreed. Phase 5 now has integration tests: reports through the
   lifecycle route set the served state the overview and `afx status` read; `askReported` false and the
   interrupt watch never arming; the session follow writing neither the architect's `session_id` nor a
   builder's `.builder-session-id`, each in its named test file.
4. **Cleanup by `ON DELETE CASCADE`.** Not taken, for a reason found in the code: Tower's reconcile deletes
   and re-inserts every terminal's row under the same id at each restart (`tower-terminals.ts:1093`, again
   at 1494), and `saveTerminalSession` uses `INSERT OR REPLACE` (line 419). A cascade would wipe the
   remembered record at every restart, the one moment it exists for. Instead, stale rows are deleted when
   found: at use (the process check) and in one sweep after the reconcile. That also leaves the eleven
   delete sites untouched, which was the point of your suggestion. Spec R5.5 and SC-REC-7 say so, and a
   test covers a row deleted and re-inserted under its id keeping its record.
5. **Commit boundaries.** Agreed: phase 1 is two commits, the golden frame test on the unchanged code
   first, then the refactor. Said in the summary and in phase 1.

## Claude (REQUEST_CHANGES)

1. **One registry, two harnesses.** Agreed. The definition is passed per `acquire(path, sessionId,
   definition)` and held by each reader, so the one registry shared by both scopes serves every harness;
   `RecordNotContainedError` and the misfit log name the harness. A test acquires a Claude Code record and
   the test harness's record from one registry.
2. **Pairing state and window boundaries.** As Codex point 1: pairing is the page's, as R6.8's ids already
   allowed; the window boundary and "Show earlier" tests are added.
3. **`codex-probe.ts` in two phases.** Agreed. Phase 5 creates it and its test; phase 6 only uses it.
4. **Closed unions.** Agreed. Phase 1 generalises `RecordRejection`, `DropReason` and `AllowResult`'s drop
   member to harness-supplied reason strings (Claude Code's strings unchanged) and lists `counters.ts`.
5. **`AllowResult`.** As 4.

**Suggestions:** cascade, answered under Codex 4. The table as one source: done. The head line: named as
a new read direction, and a first line not yet complete is waited for like an empty record, never a misfit
(spec R6.2). Quoting: phase 6 now says the quoting is what is compared, through the shell and as argv, on
POSIX and Git Bash, by the argv a stand-in `codex` receives. `codex-sandbox.ts`: mentioned and left.
Phase 7 now names R13's possible work (R4.8's clearing rule, R5.3's amendment, a failed R9.1 item). R11's
other half: added to phase 3's criteria, measured with the existing contrast checks.
