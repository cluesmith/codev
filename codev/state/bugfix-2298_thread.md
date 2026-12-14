# bugfix-2298: the Windows suites fail on main, in two test files

## Investigate

Two failures, both in tests. Neither is a fault in Codev on Windows.

1. `tower-routes.test.ts`, the overview's count of requests. The issue asked to treat this as a
   product fault until shown otherwise, so I followed the key from every route. All of them take it
   from one place, `towerThreadReader` (`servers/machine-decisions.ts`), which canonicalizes: sending,
   replying, Done, answering, the thread, the document, the overview's `attention.waiting`,
   `openDecisions` and both machine reads. `afx attention requests` goes through those routes.
   The test is what differs. It puts its rows straight into the database under the raw temp path, and
   the Windows runner's temp path is an 8.3 short name (`RUNNER~1`). Node's JS `realpathSync` leaves
   that as it is; Tower's key is the expanded name. Tower looked under the right key and found nothing.
2. `air-2282-machine-manager-role.test.ts` finds a section by its heading and `\n`. A Windows checkout
   ends that line `\r\n`.

## Fix

- The overview test stores its rows under `normalizeWorkspacePath`, as Tower does. What it asserts is
  unchanged.
- New, because reading the code is not proof: one lifecycle of a request (send, the same press again,
  list, answer, document, reply, thread, Done) with every count read after each step, where what one
  spelling writes the other reads, both ways round. On Windows the spellings are the 8.3 short name,
  another letter case, a trailing separator and forward slashes; elsewhere a symbolic link and a
  trailing separator. The rows must all sit under the one key. The file's path helper is a stand-in
  that returns paths as given, so this test switches the real one in.
- The role test reads the role with LF endings, once, where the file is read. The check that the file
  Tower writes is the skeleton's still compares the text exactly as it is on disk.
- Looked for the same shape in the other tests that read skeleton or role files. None has it: each one
  that matches across a line end already reads the file as LF or accepts either ending, and the rest
  match within single lines or compare two files of the same checkout.
- Checked that the new test can fail: with `towerThreadReader` keying by the path as given, both
  spellings fail on macOS. Put back.

## Runs

- Windows, the targeted job of run 49305891633 on 415a14d2b: `tower-routes.test.ts` 437 passed, none
  skipped, so the 8.3 short name case ran. The product is right on Windows.
- Porch's local check failed on four tests in three files this branch does not touch. Three are named in
  #2277, the tests that fail only on a busy machine: two in `record-reader.test.ts` and one in
  `tripwire-wiring.test.ts`. The fourth has the same shape and is not on that list yet:
  `consult/__tests__/bugfix-1754-dotenv-auth.test.ts`, "still writes the review when the result is a
  real success", a 5 s timeout. The check needs a green run before the fix phase can end.
- The same Windows run's unit suite: both files of this issue pass, and one other test failed, a 60 s
  `beforeEach` timeout in `peer-commands.test.ts`. Cause: the hook creates the whole schema in a
  database on disk, one synced transaction per statement, before each of 101 tests. On Windows that
  file took 562 s in this run and 244 s in main's. `tower-routes.test.ts` builds the same schema in
  memory, 437 tests in 26 s. Nothing in `peer-commands` reopens the file, so it is in memory now too.
- Other files build the schema on disk per test and are slow on Windows the same way, among them
  `spec-2178-architect-choice`, `spec-2225-machine-shells`, `peer-list` and
  `spec-2041-machine-manager-controls`. They passed, so they are reported for #2277 and not changed here.
- The full Windows run after that, 49316619242 on c46a91806: green. Unit suite 16388 passed, none
  failed; CLI suite, install check and probes passed. `peer-commands` took 1.2 s.
- Dashboard browser suite, run 49305899147 on 415a14d2b: green. One test passed on retry,
  `spec-823-builder-attribution.test.ts`, already listed in #2277.
- Porch's local check passed on the third try. The second was stopped at its 30 minute limit with 27
  failures on a busy machine, in files this branch does not touch; none of them came back. The PR names them.

## PR

- PR #2307. Reviews of e0b7feae8: codex APPROVE, claude APPROVE, both with high confidence and nothing
  blocking.
- Claude suggests a follow-up: pin the skeleton's Markdown to LF in `.gitattributes`, which would end the
  line-ending fault at the checkout instead of in each test. Not done here: it changes what every Windows
  checkout holds. Passed to the architect.
- The architect decided against the `.gitattributes` follow-up for now: the test reads either ending and
  the package is built with LF. An issue is filed if a product reader is ever shown to break on CRLF.
- The owner approved the `pr` gate on 5f3ee56d2. Next: porch's final record, then the merge. After it, the
  Windows workflow runs on main and the result goes to the architect.
