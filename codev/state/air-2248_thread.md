# air-2248 — a second answer to the same question supersedes the first

## Implement

- Derivation in `recordedEntries` (`servers/decisions/thread.ts`), as the issue decided: per question
  number, the answer row with the highest id is the answer; each earlier one gets `superseded: true`
  on its `DecisionQaEntry`. The mark is absent on the latest and on a lone answer, so one answer reads
  exactly as before, on the wire too. The latest is picked by row id, not by the order rows arrive in.
  `answered` on a question now reads the same map. No schema change; nothing deleted.
- Page (`Thread.tsx`, shared by the dashboard, the Tower page and the VS Code view): a superseded
  answer keeps its place, gets `decisions-thread-superseded` (opacity 0.6, its markdown
  `line-through`) and a "· Superseded" after its time. The label is not struck.
- `afx attention show`: `(superseded)` after the time.
- `afx attention answer`: reads the question's answers from the document Tower returns after
  recording, which carries the same mark, so the message and the page come from one derivation. One
  superseded: "It replaces the earlier answer, which now shows as superseded on the item." Several:
  "the N earlier answers".
- Surprise: the table's unique index is `(workspace, item, number, kind, agent, text)`, so an
  architect giving the very same words again after a later answer records nothing, and the old copy
  stays superseded. The command used to say "Answered" there too. It now warns that this answer was
  given before and a later one replaces it, and says to change its words to give it again. No
  database change, as the issue requires.
- `pnpm install --offline` was needed (the worktree had no node_modules); it came from the local store,
  nothing downloaded.
- The full unit suite caught one failure of mine: editing the afx skill means
  `generate-skill-hashes` must be rerun (`skill-refresh.test.ts`). Regenerated; two entries added.

## Verify (scratch Towers only)

- `attention.e2e.test.ts` (its own `TestTower`: isolated HOME, agent-farm dir and socket dir, a stub
  `claude` script): 5/5, with a new case where another architect answers again. The command prints
  "It replaces the earlier answer, which now shows as superseded on the item."; `afx attention show`
  prints `(superseded)` after the first answer's time.
- `decisions-tab.test.ts` (Playwright, port 14248, `CODEV_AGENT_FARM_DIR` and `SHELLPER_SOCKET_DIR`
  in the scratchpad): new phone (390) and desktop (1440) cases on the dashboard tab and the Tower
  page. Computed style checked: the superseded answer's markdown is `line-through`, the entry's
  opacity below 1, the label not struck. One answer to a question: no class, no word.
- Surprise: the Tower page leaves any workspace under a temp directory off its lists
  (`isTempDirectory`), and this suite made all its workspaces in the OS temp dir. The Tower-page case
  places its workspace under `~/.agent-farm/test-workspaces`, as ten other e2e files do; removed with
  the suite's other workspaces (checked: none left behind).
- VS Code unit tests 149 files pass. apps/web: under Node 26 it fails on the built-in web storage
  replacing jsdom's localStorage (known, not a flake); under Node 22 (installed via fnm, what CI
  runs) 109/109 files pass.

## PR #2249

- CMAP: codex APPROVE (high), claude APPROVE (high); no blocking issues. Claude's notes, weighed:
  the CLI infers "nothing new was recorded" from name and words rather than being told. A lone
  surrogate cannot reach it from the CLI (Node decodes argv and UTF-8 files with replacement), and
  the race with another architect's answer between insert and read-back is real but narrow; exact
  would need the answer route to return its outcome, an API change past this issue, so it is named
  in the PR rather than built. The tag's contrast matches the thread's existing time styling; the
  word, not the colour, carries the meaning. No code change from review.
- Stopping at the `pr` gate: the human decides it.
- `pr` gate approved by the human (relayed by the architect, 17:58 UTC). Porch's merge command is
  refused by GitHub's review-required rule; the human's ruling is that I merge with `--admin`, a
  merge commit, matched to the head porch names, once `codev check pr` reports CLEAR on it and the
  head differs from the approved one only in porch's record and this thread.
