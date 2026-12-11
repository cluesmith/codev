### Scope of this review (written by the builder)

This review covers plan phase 6, `page_drawing`: commit e91d4bed7 (`git show e91d4bed7`). It draws phase 5's
items, under `apps/web/src/conversation/` (nothing in the dashboard imports it yet; phase 7 loads it lazily):

- `markdown.ts`: markdown-it with `html: false` (raw HTML shown as text), `validateLink` admitting only
  `http`, `https` and `mailto` (any other destination stays the text written), links in a new tab with
  `rel="noopener noreferrer"`, images drawn as links and never loaded, `linkify` off, then DOMPurify with the
  tags and attributes markdown writes and a last pass over classes and link schemes (`sanitizeRendered`,
  exported for its tests). Deliberately not artifact-canvas's `renderMarkdown` (which sets `html: true`).
- `render/diff.ts`: a line diff (common start and end trimmed, then LCS), both texts whole above 1,000,000
  comparisons.
- `Foldable.tsx`: the fold button (`aria-expanded`, a native button for Enter and Space) and the 20-line
  size rule; `items/*`: a component per item kind; `tools/*`: a renderer per R5.5 tool and the generic one;
  `ConversationList.tsx`: one column in a `log` region, the fold control and Hide messages; `usePrefs.ts`;
  `conversation.css`; `--conversation-*` colours added to `index.css` (the dashboard's one dark theme,
  Amendment A; each measured at 4.5:1 or better with the text colours used on it).
- The scenario harness: `playwright/conversation/driver.ts` (the interface phase 9's real-Tower driver also
  implements), `fixture-driver.ts`, `checks.ts`, `items.scenarios.ts` (SC1.6, SC1.7, SC1.23, SC1.24), run by
  `playwright/conversation-items.spec.ts` against `playwright/fixture/stub-tower.ts`, a vite middleware
  registered only in serve mode with `CODEV_WEB_FIXTURES=1` (set by `playwright.config.ts`). The fixture page
  reads the stub's stream with a plain `EventSource` only until phase 7's stream manager replaces it.

**Porch's checks run only packages/codev's build and unit suite, not apps/web.** The builder ran apps/web
itself on e91d4bed7: `tsc --noEmit` (src, configs, playwright) clean; the conversation tests type-checked with
a scratch tsconfig (apps/web's excludes `__tests__`); vitest 78 files, 1224 passed, 1 skipped (on this Mac's
Node 26 with `NODE_OPTIONS=--localstorage-file=…`, which Node 26 needs for jsdom's localStorage; CI is Node 22);
Playwright 24 passed (6 new: SC1.6 and SC1.24 at both sizes, SC1.7 and SC1.23 at desktop); `pnpm build`
passes and the view's code is not in the main bundle.

Choices the plan left open, made here (the builder's own, to be named in the PR):

- A single line break inside a paragraph is kept as a break (markdown-it `breaks`, which CommonMark leaves to
  the renderer): the terminal shows each line, messages are written in lines, and the live card's plain text
  (phase 8) gives way to the formatted reply without its lines joining.
- A closed reply's line is its first line as it reads (`markdownLineText`: "Summary", not "## Summary").
- Message bodies are drawn as markdown; an opened message's line carries its sender, so the body names only
  the recipient and time. Task notifications open to their fields by name.
- Slash commands and "Compacted" take the quiet look; a sub-agent's result is markdown under the size rule.
- Grep's closed line shows its `path` when one is given: R5.5's rule (the reporter's) puts path before pattern.
- Carried from phase 5 and judged: a time line after a "Messages hidden (N)" row stays below it (it dates the
  item under it); a prompt of whitespace alone draws nothing.
