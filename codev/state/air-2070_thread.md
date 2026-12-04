# air-2070 — decision items: impact first, hub's check, options table, rewrite in place

## 2026-12-04 — implement

- Scope per issue #2070: `resources/decision-protocol.md` in both trees (kept byte-identical),
  plus the one other restatement of the old fixed-label rule: the "Presenting a decision to the
  human (PRFT)" section of `roles/architect.md` in both trees, which said "lead with Problem ·
  Root Cause · Fix · Testing". It now leads with Impact, then Context, Cause, what changes,
  Testing. Skills and `commands/agent-farm.md` carry no label rule; nothing to change there.
- Section 2 rewritten: fixed parts (Impact, Context, Recommendation, Links, word line), free
  labels between; new template; web-4 rewritten (two options, no table); new ops-3 (three
  options with the table). Sections 1/3 gain the file intake form, the hub's check + lint step,
  3d (rewrite in place, named corrections) and 3e (chat line, "Waiting on you", plain "ok").
- Interpretation I made: "Every word on the word line is an option, `hold` included", so the
  table threshold counts `hold`. This matches how #2071 (`afx decisions lint`) counts options.
  Consequence: the old example's `retry / signout / hold` would need a table, so web-4 is now
  two words (`retry` / `signout`) and ops-3 is three with no `hold`, matching the issue's
  "a second worked example with three options and a table".
- `afx decisions lint` is named, not built (that's #2071). Until #2071 ships, the hub step
  that runs it refers to a command that does not exist — sequencing is the architect's call.
- Caught in proofreading: ops-3's storage figures originally implied the storage fills on
  2026-10-28, not 2026-11-02; fixed the earlier reading to 2.7 TB.
- Test: `decision-protocol-doc.test.ts` now feeds every example item (template, web-4, ops-3)
  to `parseDecisions` and checks no problems + a description on every option, plus section 2's
  shape, the table rows, the "(recommended)" warning, the rewrite refusal (fingerprint), and the
  chat example's "Waiting on you" words.

## 2026-12-04 — PR #2078 and CMAP

- Full suite under porch: run 1 had 3 load timeouts in files outside this change
  (spec-2041-harness-checks, agy-lane-model); both pass alone. The architect filed them under
  #2076 and said not to fix them here. Run 2 passed (build 38 s, tests 764 s).
- codex REQUEST_CHANGES, and it was right: the worked examples relied on artifacts their
  Links did not link (staging runs, restore log, price figure). All are now linked and pinned,
  and the test checks each example's Links against what the item rests on.
- claude APPROVE, with nits I fixed: where the options table goes (between Context and
  Recommendation, no `**Options:**` label); "91% full" → 90% (3.6 of 4 TB); "What the tab reads"
  no longer gives `hold` as the bare-word example; the flow rules (file intake, check→lint→post,
  named corrections, plain "ok", Waiting on you) are now pinned by a test.
- Its point about #2071 (an architect linting before the hub's check exists): #2071's checks as
  written don't require a hub's check, so linting an author's file works. Passed on to the
  architect anyway.
