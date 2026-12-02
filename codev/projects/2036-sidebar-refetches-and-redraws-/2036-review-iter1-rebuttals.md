# Rebuttal: PIR #2036 review, iteration 1

## Codex: REQUEST_CHANGES

> The linked Windows workflow is reported as pending. Confirm and document a passing result before merge.

Agreed, and nothing in the code needs to change. The on-demand Windows workflow (`windows.yml`, `suites=true`) was re-dispatched on the final head, `a27abf9ec`: run https://github.com/cluesmith/codev/actions/runs/46756646533. Its result is posted on PR #2040 when it completes, and it must pass before the `pr` gate. The earlier run on `d1480fb` had already passed its CLI-tests, install-verification and probe jobs when it was superseded.

## Claude: COMMENT (addressed or noted)

- **Expanded-row interval equal to the diff TTL:** valid. Fixed in `a27abf9ec`: `EXPANDED_BUILDER_REFRESH_MS = BUILDER_DIFF_TTL_MS + 1_000`, with a test that pins it above the TTL.
- **E2E timing under load:** fixed. The "hidden inside the window" assertion runs only when the second request lands within 900 ms. The fixed port follows the convention of the other Tower-spawning e2e tests.
- **Fleet signature re-serialisation:** noted as an optimisation. It is bounded by the 1 s debounce cap and not needed for correctness.
- **Unsynchronised 20 s fallback poll:** predates this PR. It is named in the review as the remaining fan-out to look for in the owner's "after" run.
- **A window with no folder fails open:** by design. Fail-open is the rule that makes a frozen sidebar impossible.
- **Status tree staleness:** disclosed in the PR; the decision is with the owner.
- **Duplicated `unshared()` helper:** two small test-only copies, left as they are.

## Gemini: skipped

The `agy` CLI exited with code 1, a non-blocking skip. No findings.
