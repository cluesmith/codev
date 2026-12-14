# bugfix-2288: the summary line outside the printed tail

## Investigate

Cause confirmed, in `packages/codev/src/commands/porch/checks.ts`. It is the one the issue proposed.

- **CI evidence.** The failing run printed `... (23 earlier lines)`, then warnings 22 to 50 and the FAIL line. The test's
  script writes 53 lines and the tail is 30, so 23 is exactly "all 53 were captured, and the summary was read second, right
  after the banner". Nothing was lost. This rules out the first guess on #2277 (the end was read before it was written).
- **Mechanism.** `runCheck` reads stdout and stderr as two pipes and appends to `transcript` in the order the chunks arrive.
  With a child that finishes before porch's first read (parent's event loop blocked on purpose), stdout arrives as one chunk
  (banner + summary), then all of stderr. `formatCheckResults` then cuts the last 30 lines of that, so any stderr of 30
  lines or more pushes the summary out.
- **Order cannot be recovered.** Two pipes carry no common order. One shared pipe would keep it, but then a line from one
  stream can land in the middle of a line from the other, which #1853 fixed and tests.
- **So the fix is in the product, not the test.** The test asks for what a person needs (the failure and the summary), and a
  real check loses its summary the same way. Plan: the printed tail keeps the last 30 lines of *each* stream, still in the
  order read.

## Fix

- Each transcript line now carries the stream it came from. The printed tail is the last 30 lines of each stream, in the
  order porch read them, with `... (n earlier lines)` at each gap. It always contains what the old tail showed. The log file
  and `transcript` are unchanged.
- **Why 30 of each, not a smaller reserve for the other stream.** A vitest failure block is about 18 lines plus npm's own
  closing lines, and the failing test's name is at its top. A short reserve keeps the summary when stdout is first, but
  loses the name when stderr is first. One rule covers both. The cost is up to 60 lines printed instead of 30.
- **Adjacent bug, same lines of `runCheck`:** each chunk was decoded alone, so a character split between two reads (a ✗, say)
  became `�`. The streams now decode.
- **Test.** The child is a stand-in that delivers its chunks in a named order, one at a time: no sleeps, no load. All four
  tests fail on the old code. Dropped a fifth (unterminated last line) because it passed on the old code.
- **Real children too.** With the event loop held until the #1853 script had exited, the old code printed CI's exact output
  (`23 earlier lines`, no summary); the new code prints the summary. A real failing vitest file ends in its FAIL block and
  summary.
- The #1853 test is untouched. The porch skill's sentence about the tail is updated in its four copies, hashes regenerated.

## PR

- PR #2292. Porch's build and full unit suite passed. Dashboard browser suite dispatched on the branch: run 49300791105.
- CMAP: codex APPROVE (no issues), claude APPROVE (three nits). Taken: the type comment now states the line-for-line
  alignment, and the PR body counts the gap markers in the cost. Not taken: rewording `... (n earlier lines)`, which the
  #1853 tests assert and which is still true at each gap.
- Outcome recorded on #2277.

## Approved

- The owner approved the `pr` gate, relayed by the architect, with the word to merge. Every check was green on 26559fcf1;
  only porch records and this entry come after it. Porch's final record is next, then the merge.
- For whoever takes the rest of #2277: this one looked like the others (passes alone, fails now and then) and was not a time
  limit at all. The count in the printed marker (`23 earlier lines`) was enough to tell the two apart.
