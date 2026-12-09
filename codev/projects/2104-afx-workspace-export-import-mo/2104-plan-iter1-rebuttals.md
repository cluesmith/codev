# Plan 2104, iteration 1: responses to review

Both reviewers asked for changes (Codex and Claude, HIGH confidence). Every point was taken. None was
rebutted. The plan grew from 9 phases to 12; no spec behaviour changed.

## Codex

1. **The archive is reopened between validation and extraction.** Taken. Both passes read the same
   open file descriptor (`ArchiveReader`). Extraction re-runs every check on each entry, compares
   type, size and sha256 with the validated list, and computes `archive_sha256` from the bytes it
   actually reads. New tests: an in-place change after validation is refused at extraction (Phase 2),
   and that refusal rolls back the claimed folders (Phase 6).
2. **`readCloudConfig()` reads `api_key` and has no root parameter.** Taken. A new
   `readSourceIdentity(stateDir)` returns only `towerId` and `towerSlug`, with a canary test. Export
   never calls `readCloudConfig()`.
3. **The wire types must live in `codev-types`.** Taken. They are in `packages/types/src/workspace-import.ts`:
   the import route, the cutover route, and the activation response's `held` entries.
4. **I7 first-run screens and X2 reporting.** Taken.
   - Import's output now lists the first-run screens predicted from local state (no `.claude.json`;
     untrusted carried paths; the bypass-permissions warning), with a test.
   - X2 gains tests for excluded-folder byte totals and the git-tracked credential note.
5. **Phase 8's restart criterion contradicted S2.** Taken. Now two cases: the Site Manager goes
   through the gate again at boot (started when signed in, held when not); a held workspace is not
   restarted until `afx workspace start`.
6. **The unknown-manifest-field refusal is cuttable.** Kept, as a two-line check. The spec's
   format-version discipline is easier to keep with it, and it costs one test.

## Claude

1. **The Playwright tests would hit the live Tower.** Taken, and verified against
   `playwright.config.ts`. `SITE_MANAGER_SUITE` gains `'**/spec-2104-*.test.ts'`, so the default config
   ignores these tests and `playwright.site-manager.config.ts` runs them. That config uses fresh
   Towers, refuses port 4100, and is already run by `dashboard-e2e.yml`, so no CI step is added. The
   copy-label test intercepts the state response with `page.route`. The first-run pane test is a new
   `spec-2104-first-run-pane.test.ts`, not an edit to the `site-manager-page.ts` helper.
2. **The through-symlink rule was too narrow.** Taken. The rule now refuses any entry (file,
   directory or symlink) whose name has an earlier symlink entry's name as a prefix, with one test
   per entry type.
3. **`readTrustFlags` was needed a phase early.** Taken. `lib/claude-trust.ts` starts in Phase 3 with
   the reader; Phase 9 adds the writer and the listing.
4. **The accessors had no database parameter.** Taken. The read accessors take an optional handle,
   and export passes its read-only one. Writers take the handle explicitly.
5. **Coverage gaps.** Taken:
   - a `tar -tzf` readability test, skipped where there is no `tar`;
   - a round trip of a name over 100 bytes and of an empty directory;
   - C3 text with and without a carried conversation;
   - E2E-1 now checks that the imported worktree works (`git status`, `git worktree list`) and runs
     `afx spawn <id> --resume`;
   - a test of the read-back mismatch report.

Observations also acted on:
- Export and import are pre-split (Phases 3/4 and 5/6).
- The trust offer is one phase (9), not spread over three.
- `statfs` is behind an injected `freeBytes` seam.
- Path abbreviations are fixed (`codev-lib/`).
- The redundant CLI-parsing test is cut.
- Phase 11 uses a gate-owned 30 s timer with a `refreshHarness` call, not a subscription API.
- Phase 2 no longer depends on Phase 1.
