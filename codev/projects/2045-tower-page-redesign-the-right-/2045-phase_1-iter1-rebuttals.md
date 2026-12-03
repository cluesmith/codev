# Phase 1 — iteration 1 rebuttal

## Codex (REQUEST_CHANGES)

- **Gated fallback age.** Taken. Every gated reading is now aged from `activityAt`, else the gate's
  `since`, including a reported `working` the staleness rule reads as idle, and the no-report case;
  the PTY-silence rule still decides working or idle there. Tests updated.

## Claude (COMMENT)

1. **Path of an unreadable file.** Taken: `SiteDecisionsWorkspace.filePath` (the configured path,
   whenever it resolves), documented.
2. **Phase 4 typing on the narrower document.** Noted in the thread for phase 4.
3. **Gated no-report age.** Taken (as Codex), with a test for no report and no output.
4. **`formatAgeWords` parsing `formatAge`'s string.** Taken: both now read one internal `ageParts`;
   `formatAge`'s output and tests are unchanged.
5. **Untested branches.** Taken: a served `working` with no PTY clock, and with an unreadable one.
6. **Signature deviations.** Recorded in the thread.
