# Review (PR), iteration 1: responses

PR: #2059, the Tower page's Site view. Fixes in ad8be1c76; `main` merged in dcf3b0b95.

## Codex (REQUEST_CHANGES)

1. **Stopped-workspace rows have no Dashboard or IDE icon (R9 vs R7).** Settled by the architect's
   ruling (3 Dec), with no code change. Issue #2045 already says it: stopped workspaces, expanded,
   are each "a row with its name and one **Start** button. This is the only action button on the
   panel." R9's "every workspace row" was loose wording. The spec is amended: R9 now covers every
   *running* workspace's row, and R7 and R9 both state that a stopped row is name, chips and Start,
   with no open icons.
2. **R11, the real workbench check, was open.** Done, with the architect's go-ahead and within his
   limits: my own Playwright profile, only this worktree as the folder, restricted mode, no
   terminal, no extension, no setting, nothing started or stopped.
   - The Tower page was loaded with every request aborted except its document, `/api/status` and
     the mint, so no pane bundle and no terminal socket loaded.
   - `/api/status` said the IDE was available, which was checked before minting, since the mint
     would start a stopped server.
   - The page's own `authFetch('./api/ide/session')` answered 204, and its `ideTargetUrl(<this
     worktree>)` opened the workbench (HTTP 200).
   - The window is titled `aspir-2045 — Codev`, the Explorer lists the worktree's tree, and the
     Codev sidebar reads "Connected". It opened in Restricted Mode with no trust prompt, no dialog
     and no error notification.
   - The page was closed, and the screenshot stays local.
3. **The branch was 28 commits behind `main`; CI not yet green on the head.** Taken. `origin/main` is
   merged (dcf3b0b95, clean; only `arch.md` was touched on both sides). Build and unit tests were
   rerun on the merged tree. Windows and dashboard-e2e are dispatched again on the new head, and the
   PR is not called ready until every check on that head is green.
4. **A blank line at the end of `SiteTreeView.test.tsx`.** Fixed (ad8be1c76). `git diff --check` is
   now clean.

## Claude (APPROVE)

1. **A `<picture><source srcset>` loads outside the workspace image route (R19a).** Taken, and wider
   than reported. A probe of the sanitizer (DOMPurify 3.4.8, default config, as `renderMarkdown` uses
   it) found that it also keeps several other attributes that make the browser fetch a URL by itself:
   - `<source>` `src` and `srcset`;
   - `<video poster>` and `src`;
   - `<audio src>` and `<track src>`;
   - `<table background>`;
   - SVG `<image href>` and `xlink:href`;
   - `<input type="image" src>`;
   - inline `style` with `url()`, including one spelled with a CSS escape.

   `decisionsHtml` now drops those attributes on every element except `<img>` (whose source is
   parked, as before) and `<a>` (decided on click). It also drops any inline style holding a CSS
   function or escape; markdown's own styles, such as `text-align:right`, have neither. The renderer
   is shared, so the dashboard's Decisions tab, which had the same gap, is fixed too.

   Tests in `DecisionsView.images.test.tsx`, one per element kind, as the architect asked:
   - twelve cases each check that no `leak-` URL is left in the markup: `<picture>` with a source's
     srcset, `<picture>` with a source's src, video poster and src, a video's `<source>`, audio,
     track, table background, SVG image href, SVG image xlink:href, image input, a style with
     `url()`, and a style spelling `url()` with a CSS escape;
   - a picture's own `<img>` still loads through the host;
   - a style that cannot fetch (`color: red`), and the `text-align:right` markdown writes, are kept.

   All thirteen fetch checks fail with the fix taken out. workspace-views and apps/web pass, and
   both typechecks are clean.
2. **Decision row keys count ruled occurrences, so a duplicate's expansion resets when a ruled sibling
   leaves `## Open`.** Rebutted, no change. Only items sharing an id get an occurrence number, and
   such items carry the duplicate-id problem, so their cards are read-only: nothing on this page
   rules them. No key for duplicates is stable under every edit. Counting all occurrences keeps the
   key across a ruling written in place, which is the edit the Decisions file sees first. Counting
   listed rows would shift it at that point instead.
3. **`codev-site-expansion` entries are never pruned.** Rebutted, no change. Pruning against the
   current tree would also forget the choices for a workspace that is only stopped, or a builder
   missing from one read. Each entry is a few dozen bytes, and a storage that refuses a write keeps
   choices for the page, as tested.
4. **Merge gating** (CI on the head; R11; the R7/R9 ruling). As Codex 1–3 above.
5. **The review's diff file was empty and it read about 15 files.** Noted. Codex's lane read the
   branch with 16 commands, none refused, and found nothing in the code beyond the blank line.
