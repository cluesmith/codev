# air-2057 thread — pre-review lists in builder phase prompts

## 2026-12-02 — implement

- **Mechanism:** the `{{> }}` include works from every phase prompt (porch's `loadPromptFile` runs
  `resolveCodevIncludes` through the four-tier resolver), so each list is one file per tree:
  `protocols/pre-review-{spec,plan,implement}.md`, included by the 10 prompts in the issue's table.
- **Location:** the `protocols/` root, next to `protocol-schema.json`. A subdirectory such as
  `protocols/shared/` would be listed as a protocol by `afx spawn`'s "available protocols" hint
  (`listAvailableProtocols`) and `scripts/measure-prompt-surface.sh`, which list directories
  without checking for `protocol.json`. (I first also named `listProtocolNames`; it does require
  `protocol.json` — Claude's PR review caught it.)
- **Parity:** the prompts stay byte-identical across trees (several Spec 1280 guards require it).
  Only the two list files differ, by exactly the three lines the issue permits. No existing test
  requires whole-tree parity, so nothing had to give way.
- **Placement:** right after "What must be true when you finish". In SPIR/ASPIR specify and plan
  that is before `## Output`, not just before `## When you finish`: the spec/plan templates are
  inlined unfenced under Output, and a list after them would read as part of the template.
- **PIR has neither anchor heading.** Its plan/implement prompts are Resumption Check → Process
  (numbered steps ending in `porch done`). The list goes immediately before `## Process`. That is
  my call, named in the PR for the architect.
