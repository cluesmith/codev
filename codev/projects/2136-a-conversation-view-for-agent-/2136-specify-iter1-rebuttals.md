# Spec 2136, specify iteration 1: responses to review

Both reviewers asked for changes; all of their points except two cut suggestions (noted below) are
taken. Changes are in commit "[Spec 2136] Address review round 1 (codex, claude)".

## Codex (REQUEST_CHANGES)

1. **Ask arbitration race.** Agreed: "any later event" would have released a hold on the ask's own
   async twin. R9.4 now lists the signals that release a hold and the ones that never do: the
   reporter's own `needs-input` report of the same request (PermissionRequest, and PreToolUse for a
   question), `tool-activity`, `Notification`. Since the hook input does not give Tower the call's id,
   correlation is by tool name plus identical input for record results (oldest matching ask first), by
   session for turn end or start, and by screen for the dialog leaving. Concurrent asks (parallel
   sub-agents) are held and settled independently (R9.3); the sub-agent id is carried when the hook
   gives one (R9.2, R13.6). Tested by SC2.13.
2. **Record parsing and resets.** Added R3.4 (only complete lines are parsed; a complete non-JSON line
   is skipped and counted, not a misfit), R3.5 (shrink or replacement → `reset` and a new window; items
   keyed by `uuid`, never drawn twice), R3.6 (cursors carry session, file identity and offset; stale →
   `409`, page reloads the window), R3.7 (reconnection by cursor). SC1.17 and SC1.22 test them.
3. **Fail-closed stripping.** R4.4 now defines the scan exactly (each opening tag matched with the
   next closing tag), and any imbalance (stray closing tag, nested opening tag, unterminated) withholds
   the whole text. SC1.5 includes those cases.
4. **Path validation.** R3.1 now requires, after resolving symbolic links, a regular file named for the
   report's own session, directly inside a directory directly inside `<Claude home>/projects/` (itself
   resolved), `<Claude home>` being `CLAUDE_CONFIG_DIR` or `~/.claude`. The discovery fallback gets
   the same check. Tested in SC1.17.
5. **`live-end` semantics.** `live-end` now has two reasons with defined effects: `recorded` removes the
   card in favour of the formatted item, `not-recorded` freezes and marks it (R6.8, R6.9, R13.1). The
   ambiguous `turn-ended` reason is gone.
6. **Sub-agent paging.** R5.10 and R13.3 now page sub-agent steps like the main conversation.
7. **C1 at the gate.** Yes, deliberately: it is the owner's decision and is presented as such.
8. **Step 4 detection.** R11.4 now defines it: a daily scheduled job reads `claude --version`; a version
   absent from the recorded results starts the check once; incomplete runs are retried the next day;
   one issue per failing version, deduplicated by title (comment on the open one); filing failures are
   logged and retried the next day, never in a loop. SC4.1 tests it against stand-ins.
9. **Cut steps 2–4 detail under Option B.** Kept, with the reason now in C1: those requirements settle
   what step 1 must leave room for (wire contract, reporter shape, setting), and the issue asks this
   spec to settle the order and contents of every step. Each later issue's own spec may refine them.

## Claude (REQUEST_CHANGES)

1. **R6.6 vs R6.2 (alternate screen privacy hole).** Agreed; R6 is rewritten. The card shows text only
   from an anchored reading (R6.3); Tower holds the text itself and extends it only by an overlap of at
   least three rows (R6.4), so a reply longer than the mirror keeps its start and the "start missing"
   marker is gone. The alternate screen, a mirror seeded after a restart, and a page opened after the
   reply's start left the mirror all give the fallback, never text (R6.2). A reading that does not
   continue the held text adds nothing and sets a closing line: never text after a gap. SC1.11 now
   includes an alternate-screen capture with markers on every row.
2. **R9.6 guard too narrow.** Agreed. The guard now releases a hold whose dialog markers are not on
   screen 2 s in, whatever else the screen shows; the hooks-running status is no longer a condition.
   Three such releases in a row stop holding for that version. The same marker check is also how Tower
   learns the terminal answered (R9.4).
3. **R6.3 anchor source in step 1.** The anchor no longer depends on prompt text (which Tower never sees
   in step 1, and which Claude Code draws as `[Pasted text …]` for mail). When the reporter reports the
   turn's start (`UserPromptSubmit`, which fires before the model call), Tower marks the row just above
   the input box in the mirror; the reply is searched at and below that mark (R6.3). The ordering is
   added to R11.1's relied-on list.
4. **R3.3 vs R9.4, no page streaming.** R3.3 now reads the record while a page streams the agent or
   while an ask is held for it; nothing read for an ask leaves Tower.
5. **Stream reconnection.** R3.7 (backoff, resume by cursor, `reset` when the session or file changed,
   live card re-sent whole), R13.1 (`?after=`), SC1.22. Also added R3.8: one conversation stream per
   page (only the tab in view), so many tabs never reach a browser's per-origin connection limit.
6. **Cuts invisible.** R4.3 now marks each cut with its size; the page shows "Cut here: … more in the
   terminal" with Open terminal.
7. **Ask input unbounded.** R9.2 cuts ask input like record input and marks it; an ask whose input was
   cut offers only Deny and Open terminal (R9.7), so nothing is approved unseen.
8. **Setting broadcast scope.** Verified in `tower-server.ts`: the event stream's clients are Tower-wide.
   R13.5 says so; the setting route is served under every workspace base and at Tower's root with one
   value; SC1.2 now uses two different workspaces.
9. **Automated vs evidence.** Every criterion is now marked (auto) or (evidence); evidence criteria run
   on a scratch Tower with `--model haiku` and are recorded in the review, never in CI.

Cuts:

- **Box-drawing clause (R6.6).** Cut, as suggested: a markdown table in a reply is now kept (SC1.10).
- **R7.3's clearing arm.** Taken in substance. Tower never clears Claude Code's input box by itself; it
  reports that the box holds text (and whether it is the page's stopped line), and the page offers
  **Clear it** as the person's explicit action. A further change closes the underlying fault: a line
  is written only when the render gate's composer check finds the input box empty (R8.6), so a line can
  never merge with leftover text or land in a dialog as an answer (`composer-busy`, `not-ready`).
- **R8.4's credential table.** Kept. It is carried over unchanged from #2120's reviewed spec, each row is
  a single pattern, and a table-driven test with a match and a near miss per row is cheap. Cutting to
  four would drop shapes that are pasted in practice (AWS key ids, Google API keys, JWTs, bearer
  headers), and the cost of keeping them is a few table rows.

Smaller observations: added a risk row for a line landing during a composer redraw; times are now
covered (R5.9: a quiet time line after 10 minutes, each item's time in its tooltip and accessible
name). The SC1.14 headroom concern is moot: the "grew across two readings" rule is gone with the
rewrite of R6.
