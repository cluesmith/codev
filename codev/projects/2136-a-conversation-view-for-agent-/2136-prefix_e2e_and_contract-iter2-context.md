### Iteration 1 Reviews
- codex: REQUEST_CHANGES — Phase 9 is comprehensive, but the contract report can leak machine-specific paths into retained release evidence.
- claude: APPROVE — Phase 9 is complete and carefully built — real-Tower drivers, the full scenario set through the prefix stand-in, the real-Tower-only criteria, and a contract check that passed on Claude Code 2.1.341 with its evidence recorded.

### Builder Response to Iteration 1
# Phase 9 (`prefix_e2e_and_contract`), iteration 1: responses

**Reviews:**
- Codex: REQUEST_CHANGES, 1 point. Fixed.
- Claude: APPROVE, 5 notes. I fixed 3 and left 2, with reasons below.

I checked each point against the code before changing it. Commit: def13306e.

## Codex 1: the contract report can carry paths into release evidence (fixed)

Agreed. `writeReport` wrote the first line of any failure's message into `contract-report.md` and `.json`. The
SC1.27 "not measured" evidence line did the same. A system error's message names the file it failed on, which
can be under the person's home. The report is kept with a release's evidence, and the script's header promises
no paths and no account facts.

**Change** (`scripts/claude-contract-check.mts`): every error that reaches the report goes through `reportable()`.
- A `Stopped` is the script's own words, written path-free; its first line is kept. Any later lines, which can
  hold screen rows, are dropped as before.
- Any other error is given only by its kind and code, for example "Error ENOENT (its message is in the run's
  output)". The full message is still logged to the run's console output, which is not kept as evidence.

**Checked:** a real `ENOENT` from reading a file under a home path becomes `Error ENOENT (…)`. A `Stopped` with a
second line keeps only its first. A non-error value becomes `Error (…)`. The script still parses (TypeScript
transpile, no diagnostics).

## Claude's notes

1. **CSP violations from earlier documents were lost (fixed).** The init script kept the violations in each
   document's `window`, so a reload or a visit to another Tower path (SC1.3, SC1.22) dropped the earlier
   document's. They are now collected Node-side through `context.exposeBinding`, per context.
   - `violationsIn` makes a round trip to each open page first, so a report still on its way arrives.
   - **Checked in Chromium:** two documents, each with an image a meta CSP blocks. Both violations were kept,
     even after the page closed.
   - The full real-Tower suite still passes: 41 passed, 3 skipped.
2. **The STOP sentence never reached the report (fixed).** A `tool_result` without `content` failed its item,
   but the "STOP: … the misfit rule must change" sentence was only a log line. It is now part of that item's
   detail, so the report carries it wherever it is pasted.
3. **The release step repeated the script's work (fixed).** The step said to add the passing version to
   `claude-contract-versions.ts` by hand, but `recordPassingVersion` already does that on a full pass. It now
   says the script adds it, and to commit that change with the release.
4. **The real-Tower drivers are outside every tsc run (left, as the note suggests).** The whole `__tests__` tree
   of packages/codev is excluded from its tsconfig; that is the directory's convention, not this phase's to
   change. During the phase I type-checked the drivers, the suite, its config and the tracker test with a
   throwaway config extending packages/codev's. They pass, including after this iteration's changes.
5. **The fixture records say 2.1.340, so the real-Tower suite runs `verified: false` (left).** The stub suite
   covers `verified: true`, and the real-Tower suite checks the unverified path end to end. Both sides of R11.5
   are exercised. The pairing is accidental, as the note says, but it does no harm.


### IMPORTANT: Stateful Review Context
This is NOT the first review iteration. Previous reviewers raised concerns and the builder has responded.
Before re-raising a previous concern:
1. Check if the builder has already addressed it in code
2. If the builder disputes a concern with evidence, verify the claim against actual project files before insisting
3. Do not re-raise concerns that have been explained as false positives with valid justification
4. Check package.json and config files for version numbers before flagging missing configuration
