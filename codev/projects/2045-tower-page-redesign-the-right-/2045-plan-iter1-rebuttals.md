# Plan 2045 — iteration 1 rebuttal

Both reviewers asked for changes. Every point was taken. The plan was also revised for three of the
architect's rulings made during review: the escape hatch (R19b); hashed, `immutable` and gzipped pane
files with no 304 or 204 (R19c); and the cloud's `blob:` image policy. The spec gained R19b, R19c and an
image verification line. The plan now has 9 phases.

## Codex (REQUEST_CHANGES)

1. **The machine line's last reading and `/api/site` polling.** Taken.
   - Phase 6's `update` carries the reading's time and the latest read's error, and Phase 5's
     `machineLine.ts` uses them for R1's "last reading".
   - Phase 8 polls `/api/site` while either Site or Machine is shown, replacing Home's summary poll.
     The cadence suite is recounted.
2. **`workspace-views` exports one stylesheet.** Taken. Phase 6 imports the sheet whole (27.9 KB raw,
   stated in the PR); splitting it would break `styles-tokens.test.ts`, and copying is the drift Spec
   1963 forbids. A test checks the built CSS's class selectors against `tower.html`'s classes outside
   the Site root.
3. **Windows workflow.** Taken: Phase 9 dispatches it on the branch and links it in the PR.

## Claude (REQUEST_CHANGES)

1. **`blob:` images vs. the cloud's CSP.** Taken and escalated at once. The architect confirmed the
   real policy has no `blob:`. The cloud architect's change adds it; that fix is not ours to build. In
   this PR the card's existing "Image not loaded" note stands in, its tooltip no longer blames the
   file, and a stand-in test records today's truth: the image is refused, the note shows, and the
   item can still be ruled. Phases 4, 6 and 9.
2. **Phase 1 not compiling alone; the spawner source.** Taken.
   - Each R12 field lands in the phase that fills it: decisions fields in Phase 2, `spawnedByArchitect`
     in Phase 3.
   - Phase 1's criteria add `@cluesmith/codev` check-types.
   - Phase 3 adds an injectable `builderOwners` source to `SiteStatusSources`.
3. **Missing suites.** Taken, all listed in Phase 8:
   - `e2e/site-manager-page.ts`;
   - `spec-2041-machine-tab`, with its cadence counts;
   - `spec-2041-pane`'s Stop test;
   - `peer-panel-template.test.ts`;
   - the two-pane stub without `site`, now guarded: a pane API lacking `site`, or one whose
     `mount` or `update` throws, shows the escape hatch, never a TypeError.
4. **No cadence floor on the agents read.** Taken.
   - Client: trailing-edge, at most one read per second. A criterion: fifty nudges in one second
     produce at most two reads.
   - Server: a shared build with 1 s reuse, as #2036 does. A criterion: ten concurrent calls produce
     one build.
5. **Stylesheet mechanism.** Taken: imported whole (Codex 2).
6. **Smaller points.**
   - Windows: taken (Codex 3).
   - `isFinished` is untouched; the new helper is `isSiteFinishedBuilder`.
   - Inode: `ino` `0n` keys on mtime and size alone.
   - `configuredDecisionsPath(…, { fresh: false })`: the 5 s memo, so a config change is seen within
     5 s.
   - `renderMarkdown`'s tree-shaking: already measured through the built entry with only
     `renderMarkdown` imported (63.4 KB gzip), re-measured in Phase 6, and in the risk table.
   - `lucide-react` 1.86.0: resolved from npm during the planning spike, ISC.
   - Timed assertions: a 1 s ceiling, with the figure recorded.
   - `one-copy.test.ts` is extended to the new shared modules.
