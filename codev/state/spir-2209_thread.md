# spir-2209: the Attention tab

## 2026-12-11 · specify: draft

Read today's Decisions tab end to end (file, parser, lint, splice, notice, both pages, VS Code, CLI).
What shaped the spec:

- There are **two** Decisions tabs: each workspace's dashboard and the Tower page. Both change.
- A question today goes in the ruling's slot, so it locks the item until the hub lifts it out by hand.
- The counts disagree: the Tower page counts items with no word yet; the dashboard and
  `afx machine decisions` count everything under `## Open`. The spec picks the first.
- Trap for whoever builds it: the page skips a document whose `version` (a hash of the file) is
  unchanged. Threads kept outside the file must feed into it, or answers never reach an open page.
- Main recommendation: threads in global.db, so a question and its inbox message are saved in one
  transaction and the hub's file keeps its writers.
- The Work tab already has a "Needs Attention" list; raised as a choice for the owner.
- #1970 (count in the overview and the Cockpit) is not built, so this absorbs it. #1891's rules and
  lint already are.

## 2026-12-11 · specify: review round 1 (the only one)

Codex and Claude both asked for changes; all text-level, nearly all taken. The ones that changed the
design: a question is quoted line by line in the message so it cannot forge the message's frame; the
hub's `QUESTION <id>:` notice keeps its form; the kind filter is cut (the groups do it); the claim
that builders cannot answer is narrowed, since Tower cannot verify who sent an answer.
