# bugfix-1751 thread

## Investigate (2026-12-03)

**Reproduced on myself.** This builder's own spawn prompt says "The full protocol text is
inlined below under **## Protocol Reference (full text)**" and has no such section.

**Root cause.** `buildPromptFromTemplate` (`packages/codev/src/agent-farm/commands/spawn-roles.ts`)
resolves `protocol.md` and passes it to `renderTemplate` as `protocol_reference`. `renderTemplate`
only substitutes placeholders that are in the template. `235f012f6f` (Spec 1280 phase 4, rewrite of
the nine builder prompts) dropped the trailing `## Protocol Reference (full text)` /
`{{protocol_reference}}` block and kept the sentence promising it. All nine
`codev-skeleton/protocols/*/builder-prompt.md` files and their byte-identical `codev/protocols/`
twins have 0 placeholders.

**Why no test caught it.** The `spawn-roles.test.ts` #1011 tests render synthetic fixture templates
that carry the placeholder. Nothing rendered a shipped template. The Spec 1280 deletion guard
compares against post-1280 baselines, which were captured after the block was already gone.

**Safety check.** `renderTemplate` substitutes in one callback pass after `{{#if}}` processing, so
inlined protocol.md text (which can contain `{{...}}`) is not re-rendered.

**Scope.** Restore the block in 18 files (9 skeleton + 9 instance twins), plus a regression test
that renders each shipped template through the real resolver. Well inside BUGFIX.

## Fix (2026-12-03)

- Test first: `packages/codev/src/agent-farm/__tests__/bugfix-1751-protocol-reference.test.ts`
  renders every shipped `builder-prompt.md` from both trees through the real resolver (temp
  workspace with a copy of `<tree>/protocols` as its `codev/` tier) and requires protocol.md's
  title under a `## Protocol Reference (full text)` heading line. 18/18 failed before the fix.
- Surprise worth knowing: my first heading check matched the promise sentence itself ("inlined
  below under **## Protocol Reference (full text)**"), so it would have passed on a prompt with
  no section. The check now matches the heading only as a line of its own.
- Fix: appended `---` / heading / `{{protocol_reference}}` to all 18 files; twins byte-identical.
- Checked by rendering a real bugfix spawn prompt from this checkout: full BUGFIX protocol.md,
  `protocol.json` expanded, no `{{` left.

## PR (2026-12-04)

- PR #2077. I opened it before reading the owner ruling posted on #1751, and codex round 1 caught
  the gap: the ruling wanted a template-level "exactly one placeholder, under the heading" check
  and a strict "no `{{`" check on the rendered prompt. Both are added. The ruling also asked for a
  re-read of the `validateProtocol` warning: it is accurate again, so its wording is unchanged.
- Merged origin/main (12 behind, no overlap with changed files).
- Final CMAP on head 45eab26: claude APPROVE. Codex REQUEST_CHANGES, on commit subjects only
  (porch's `chore(porch):` commits and the merge). I declined: that is porch's standard format on
  main, and renaming needs a force-push.
- Lesson for next time: read the issue's comments, not only its body, before opening a PR. The
  owner ruling was there.
- `pr` gate pending human approval.
