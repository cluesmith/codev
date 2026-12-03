# bugfix-2049 thread

## 2026-12-02 — investigate

**Reproduced.** A stub `agy` that writes an `AGY_ERROR` quota line to stderr and exits 3 yields a
skip file reading `Gemini lane skipped — agy exited with code 3 … install the CLI … run agy once to
sign in`, with none of agy's text in it.

**Root cause** (`packages/codev/src/commands/consult/index.ts`, `runAgyConsultation`):
- The `close` handler's skip branch maps every non-zero exit on an unconfigured lane to the bare
  reason `agy exited with code N`, and `agySkipContent()` appends the install/sign-in advice to
  every reason unconditionally. The output tail is collected (`outputTail`) but only the
  configured-model hard-fail path uses it.
- Timeout detection keys on `AGY_NONRESPONSE_MARKER` (`timed out waiting for response`). The
  installed agy (1.5.22) never prints that. Captured live with `--print-timeout 8s`: exit 3,
  stderr `[agy] print timeout after 8s with turn in progress; returning partial output` plus
  `AGY_ERROR: {"short_error":"print timeout after 8s …","status":"DEADLINE_EXCEEDED","retryable":false,"reason":"print_timeout"}`,
  partial essay on stdout. agy's own changelog (in the binary) confirms: a `--print-timeout` cut
  exits 3. Codev's 6-minute cap never fires because agy exits first at 5m.
- So on a configured lane, a 5m timeout currently HARD-FAILS (non-zero exit, marker absent) — the
  invariant "timeout stays a skip" is broken for the real agy.
- Quota: agy's log has the provider message verbatim (`Individual quota reached. Please upgrade
  your subscription to increase your limits. Resets in 116h44m59s.`, transport error
  `ResourceExhausted, HTTP 429`). Quota is not exhausted today (`agy usage`: 79% weekly left), so
  a live quota capture is impossible right now; the fixture is reconstructed from agy's log text
  and the binary's `AGY_ERROR` format. Detection keys on the provider's message, not the envelope.
- Model: agy 1.5.22 reports the model it used in neither text nor `--output-format json` output
  (checked live) — only in its own log file. So there is nothing to print; the skip text says an
  unconfigured lane uses agy's own default model and how to pin one.
- Porch: `findReviewFiles` / `formatVerdicts` (porch/next.ts) treat a skip file as a COMMENT
  verdict, indistinguishable from a reviewer that ran. Nothing counts reviewers that ran.

**Scope:** consult lane classification + retry + configurable limit (`consult.geminiTimeoutMinutes`,
default 10) + porch reviewer count at the phase and in the gate notice. Prescribed in the issue;
~300 LOC of code, at the BUGFIX guideline.

## 2026-12-02 — fix

Done as prescribed in the issue. Decisions worth knowing:
- **Skip marker:** skip artifacts carry `LANE_SKIPPED: <reason>` in their `---` header; porch reads
  it only from that header (`parseLaneSkip`, porch/verdict.ts), never from review prose.
- **Count location:** `2 of 3 reviewers ran; gemini skipped: <reason>` goes in the gate task, the
  rebuttal task, the gate record (`gates.<gate>.reviewers` in status.yaml) and the `afx send
  architect` command porch prints (`gateNoticeCommand`, porch/notify.ts — strips backticks/`$`/`\`
  so a pasted notice cannot execute a skip reason). For once phases (BUGFIX/AIR PR), `porch done`
  reads each lane's latest review file; a lane with none on file counts as skipped, and a later
  `done` refreshes the count.
- **Partial output safety:** the output tail is quoted line by line (`> `), because a timed-out
  partial review can contain its own `VERDICT:` line and porch reads the LAST one.
- **Adjacent bug fixed:** a configured gemini lane HARD-FAILED on the real agy's 5m timeout (exit 3,
  no `timed out waiting for response`), breaking the "timeout stays a skip" invariant. Timeout and
  quota are now classified before the configured-lane hard-fail.
- **Not done:** printing the model agy reports — agy 1.5.22 reports it in neither text nor JSON
  output, only in its own log file. The skip text says agy chose its default and how to pin one.
- **Flaky under full-suite load, unrelated (pass alone, passed in porch's run):**
  `bugfix-2021-codex-isolation.test.ts` (5s timeout) and `bugfix-1853-check-output.test.ts`.
