# Phase 6 (page_drawing), review round 2: response

Codex: REQUEST_CHANGES (three points). Claude: APPROVE, with three minor points. All six are fixed;
the reasoning is below. The changes are in the commit after 59c109018.

Two of the points, and Claude's first, are the same kind of gap: one tool field at a time was
missing a rule. So this round fixes the rule's structure, not just the fields named, and a test
covers every field of every tool.

## Codex

1. **TodoWrite showed its result only on an error.** Fixed. `Todo.tsx` now always draws
   `ToolResultView`. The TodoWrite test asserts the successful result "ok" is shown.

2. **The 20-line rule missed WebSearch's query, AskUserQuestion's options and TodoWrite's content.**
   Fixed at the level of the helpers, not one field at a time:
   - `InputValue` draws every input value (file path, pattern, query and so on) and now applies the
     size rule itself, so a multi-line value of any tool is clipped. `.cv-value` keeps its line breaks.
   - The two lists apply it with each item as a line: AskUserQuestion's options and TodoWrite's todos
     (`ClippedLines` over the items).
   - So does each item's own text: an option's description and a todo's content (`ClippedPlain`). An
     option's description is now drawn below its label instead of after a dash.
   - New tests: a 21-line WebSearch query, a 21-line Grep pattern, a 21-line option description, a
     21-line todo, a list of 21 options and one of 21 todos. Each shows 20, then "Show all (1 more
     line)".

3. **A successful AskUserQuestion answer was reduced to its text, dropping image, withheld or
   unknown parts.** Fixed. The rule "draw a result its own way only when it is whole text, no error
   and no cut" is now one function, `wholeTextResult` in `tools/shared.tsx`. The sub-agent's result
   and the answer both use it. Anything else goes to `ToolResultView`, which keeps every part and
   its marks. Test: an answer of text plus an image shows the text and "An image: shown only in the
   terminal." with Open terminal.

## Claude

1. **Some renderers drew input fields cut by Tower with no cut mark (R4.3).** Fixed for every field,
   and the code is built so a renderer cannot lose a mark.
   - Each renderer in `tools/index.tsx` now declares the input paths it marks beside the value
     (`marks`). `ToolBody` lists every other cut by its path after the renderer's body. That covers
     fields a renderer does not draw at all (Grep's `type`, a todo's `activeForm`).
   - The renderers now mark their own fields: the file path, the search pattern, path and glob, the
     URL, query and prompt, the command's description, the question, an option's description, a
     todo's content and the plan. A cut URL is shown as text, not a link.
   - The new test `every cut in a call's input is marked, exactly once` puts a single cut on every
     string field of each tool's full input. That is 14 tools and 43 cases, generic tool included,
     and each must draw exactly one "Cut here: 5 bytes more in the terminal."
   - A renderer that claims a path but does not mark it draws none. A path marked both inline and in
     the list draws two. Either fails.
   - Found while doing this: a cut Bash command could still be read as the agent's own `afx send` and
     drawn as a message, with no mark. `toolKind` in `model/items.ts` now never reads a cut command
     as a send. It is drawn as the Bash call, with its cut. Test included.

2. **`returned` is missing from R5.14's table, so `expectTable` would crash on a `popAll`.** Fixed
   in the scenario. The note is model state, not an item, so R5.14 has no row for it and I did not
   add one. `expectTable` now checks the note has no control, and fails with a named message ("R5.14
   has no row for the kind …") for any other unknown kind. SC1.23 now also opens a short
   conversation ending in a `popAll`, so the table check really meets the note. (A queued line and
   the note cannot both be on the page at the end of one session: the next queued line clears the
   note.)

3. **The compaction summary is drawn preformatted, not as markdown.** This is my own choice and it
   will be named in the PR. The summary arrives as injected user text (`isCompactSummary`), not as the
   agent's recorded text, so R5.4's markdown does not cover it. It is also recorded in the thread's
   list of rendering choices.

## Verification

- **Unit tests:** conversation 253 passed. 51 are new this round: the 43 cut cases, the cut `afx send`,
  6 size-rule cases and the answer's parts.
- **Type-check:** `pnpm check-types` clean. It includes `__tests__/conversation` and the playwright
  harness.
- **Playwright:** `conversation-items.spec.ts` 6 passed, SC1.23 now including the `popAll` note.
- **Mutation checks:** each change below fails exactly its intended test:
  - the leftover-cut list removed: 13 cut cases fail;
  - Read claiming `pages` without marking it;
  - the query's cut mark removed;
  - the todo result shown only on an error;
  - a cut command read as a send;
  - the answer dropping its parts;
  - the table check without the note branch: "R5.14 has no row for the kind "returned"".
- **Whole suites:** apps/web vitest 78 files, 1288 passed, 1 skipped; Playwright 24 passed.
