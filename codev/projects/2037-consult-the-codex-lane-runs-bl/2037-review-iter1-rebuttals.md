# Rebuttal: PIR #2037, review iteration 1

Verdicts: codex REQUEST_CHANGES, claude COMMENT, gemini COMMENT (the Gemini lane was skipped: `agy` exited with code 1, so there is no Gemini review).

PIR's consultation is single-pass: these fixes were **not** independently re-reviewed. Please check them at the `pr` gate.

## Codex REQUEST_CHANGES (also Claude's first point): Windows probe filename injection

**Accepted and fixed.** On Windows the probe ran `cmd /c type <name>` with the first filename at the workspace root. `cmd.exe` parses its own command line, so a name like `a&calc.exe` could run a second command, reachable from `codev doctor` in an untrusted clone (inside Codex's read-only sandbox, but still).

Fix (`codex-isolation.ts`, `pickProbeFile`): only names matching `^[A-Za-z0-9._-]+$` are ever read, on every platform. If no such file exists the probe reports could-not-run (fails on Windows, warns elsewhere). Regression test: `a&calc.exe`, `b c.txt`, `c%PATH%.txt` and `d^e.txt` are never picked (`bugfix-2037-codex-sandbox-read.test.ts`).

## Claude's other points

1. **Any non-zero exit was "denied", so an old `consult.codexPath` codex without `sandbox`/`-P` got the wrong message.** Accepted and fixed: a usage error from the binary (`Usage:`, `error: unexpected argument`, `unrecognized subcommand`, `the following required arguments`) is now `could-not-run`. A refusal such as `blocked by policy` or `Operation not permitted` is still `denied`. Tested.
2. **16 MB `maxBuffer` on an arbitrary first file.** Accepted and fixed: files over 1 MB are skipped (`PROBE_FILE_MAX_BYTES`, size from the existing `statSync`). Tested.
3. **`doctor.ts` orphaned `joinWithAnd` doc comment.** Fixed: the comment is back on `joinWithAnd`.
4. **`doctor-codex-sandbox.test.ts` header named a renamed test file.** Fixed.
5. **`scripts/windows/pir-2037-verify.ps1` ships though never run; `Copy-Item auth.json` throws for API-key-only logins.** The copy is now conditional (an API-key setup uses `CODEX_API_KEY`, inherited by the child). Whether to keep, drop or rename the script is the owner's call, raised in the PR. I recommend keeping it until the Windows verification it exists for has been run, since `unelevated` is still unverified on a Windows host.
6. **The linked Windows CI run is not on the current head.** A fresh run is dispatched on the head with these fixes and linked in the PR conversation.

## Verification

- Consult and doctor tests: 420 passed; `tsc --noEmit` clean; full suite re-run before the gate.
- The real probe against the bundled Codex 0.167.0 on macOS still reads (`AGENTS.md` picked, `ok: true`).
