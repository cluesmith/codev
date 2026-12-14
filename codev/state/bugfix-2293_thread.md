# bugfix-2293: tests and consult leave temp folders behind

## Investigate

**consult (the product).** `consultSandboxDir()` in `commands/consult/index.ts` makes one
`codev-consult-XXXXXX` per process and nothing removed it: its doc comment said "OS /tmp rotation
handles cleanup". Every gemini run, every claude run and every PR review left one, and a PR review
left the PR's full diff in it. The suite calls the same function about 33 times per run, so most of
the folders on a developer machine are the tests' and empty, but the cause is the product.

**The test sandbox.** `vitest-setup.ts` removed its folder in a `process.on('exit')` hook. Vitest 4
ends every forked worker with `fork.kill()` (SIGTERM) after each file, pass or fail, and Node runs no
`exit` hook on an unhandled signal. So the hook never ran, on any run: one folder per test file.

**The other prefixes** (`spawn-roles-*`, `fw-ref-*`, `spec1280-*`, `porch-*`, the `*.windows.test.ts`
ones that make their folder at module level and skip the suite that removes it) are tests with no or
partial cleanup of their own.

**Shape of the fix.** One folder per test run, made and removed by the run's main process, with
everything else inside it through `TMPDIR`/`TEMP`/`TMP`. Not a hook per folder: a killed worker runs
none. It sits under `/tmp` on POSIX because a Unix socket path inside it must stay under 104 bytes on
macOS.
