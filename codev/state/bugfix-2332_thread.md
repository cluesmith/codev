# bugfix-2332 thread: the workspace-views build runs out of heap on the macOS runner

## Investigate

**The crash.** Run 49433335574's macOS job died in `node ./scripts/build-workspace-views.mjs` at
2047 MB of heap, Node 22.23.5 arm64. Node's default heap limit there is about 2 GB; the Ubuntu
runner's is about 4 GB, which is why only macOS fails. The `JSON.parse` in the stack is only the
allocation that crossed the line (an AST read in tsdown's deps plugin), not what holds the heap.

**Measured, clean build, `--trace-gc` peak of used heap before each GC:**

| Build | Peak heap |
|---|---|
| as it is | 1962 MB, climbing steadily for 16 s with almost nothing collected |
| without `deps.onlyImport` (my first guess, from the `JSON.parse`) | 1940 MB: not it |
| without declarations (`dts: false`) | 34 MB: all of it is the `.d.ts` build |

**Root cause.** With `DEBUG=rolldown-plugin-dts:*` the build makes **17 TypeScript programs**:
one for the views, then one for `packages/types/src/index.ts` and one for each of 15 modules it
re-exports. rolldown-plugin-dts keeps every program it makes, and reuses one only for a file that is
already in it. The script points `paths` for `@cluesmith/codev-types` at `src/api.ts`, but the
plugin's default `oxc` resolver ignores `paths`: it resolves the package through its `types`
export to `src/index.ts`, which the views' program never loaded. So each types module gets a full
program of its own: views, DOM lib, React and Node types (about 115 MB each).

**Why it grew.** One program per module that `index.ts` re-exports: 14 modules when the step
landed (#2155, 2026-12-09), 22 now. Each new types file adds about 115 MB to the step.

**The fix, measured.** `dts.resolver: 'tsc'` makes the declaration bundler resolve the package the
way the program does, through `paths`. `paths` must then name `src/index.ts`, not `api.ts`: the
sdk's declarations import three types `api.ts` does not hold (`MISSING_EXPORT`), and without `paths`
at all TypeScript treats the package as an external library and emits no declarations for it (43
`MISSING_EXPORT`s). With `resolver: 'tsc'` and `paths` to `src/index.ts`: **1 program, peak 188 MB,
output byte-identical** to the current build (`diff -r` of the whole folder).

**The check.** The build will profile its own GCs (`v8.GCProfiler`) and fail when the peak passes a
stated budget well under the smallest runner's limit, and print the peak on every build.

## Fix

- `dts.resolver: 'tsc'` with `paths` for `@cluesmith/codev-types` pointing at `src/index.ts`. The
  views' declarations now build in one TypeScript program. On a clean build here: **189 MB peak**
  (was 1962 MB), 4.4 s (was 17 s), output byte-identical (`diff -r` of the whole folder).
- The check: the build starts a `v8.GCProfiler`, takes the peak as the largest used heap any
  collection found (or the heap in use at the end, if larger), and fails over a **512 MB budget**,
  a quarter of the macOS runner's 2 GB limit and about 2.7 times the fixed peak. Every build prints
  `peak heap N MB of a 512 MB budget`, so growth shows in the log before it fails anything.
- Shown failing without the fix: the old `dts` block with the check exits 1 with
  `the build's peak heap, 1970 MB, is over its 512 MB budget`. With the fix it passes at 189 MB.
- Unit tests (`workspace-views-folder.test.ts`): the peak arithmetic, a profile without heap sizes
  refused, and the budget's pass and fail.
- Measured here on Node 26. The CI run on the PR prints the peak on Node 22 on both runners. That
  run is the arm64 macOS measurement.

## PR #2333

- **Node 22.23.5 in CI** (CLI Integration Tests run 49438867987, the fix before the review nit):
  `peak heap 196 MB` on the arm64 macOS runner and `198 MB` on Ubuntu, both of a 512 MB budget.
  Both `CLI Tests` jobs passed. The macOS run that failed on this step had died at 2047 MB.
- CMAP: codex APPROVE, claude APPROVE (high confidence, nothing blocking). Taken from claude: the
  peak is read with `reduce` instead of spreading one argument per collection, and both heap errors
  carry one prefix. Clarified in the PR body: the budget is a constant, not an environment variable,
  and the check runs at the end of the build, so only the Ubuntu job would report a jump straight
  past 2 GB.
- Dashboard browser suite dispatched on the branch: run 49438901050 (head before the nit) and run
  49439499508 (head with it).
