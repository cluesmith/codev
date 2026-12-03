# Review (PR), iteration 2: responses

PR: #2059, the Tower page's Site view. Both reviewers asked for changes. Both points were taken to
the architect, who ruled on 3 Dec; the fixes follow his rulings.

## Codex (REQUEST_CHANGES)

1. **R19a: an http(s) `<img>` is left for the browser to fetch, not routed through the workspace
   image route.** Settled by the architect's ruling (a), with the spec amended.
   - A workspace path loads only through the workspace image route.
   - An http(s) `<img>` loads as the Decisions tab loads it today (#1938): one card, one behaviour,
     in both places. There is no host flag.
   - R19a now states the tradeoff in two lines. On the local page the browser fetches the
     third-party URL; under Codev Cloud the policy's `img-src 'self'` refuses it. The item's author
     is the person's own agent.
   - After this round's allow list (below), `<img src>` is the only attribute in an item that
     fetches at all, so this rule is the whole of R19a's image rule.
2. **Required checks were not current.** Taken.
   - Windows and dashboard-e2e had been re-dispatched on 1467f0eb2, which differs from the head this
     review read (c39984612) only by porch's `status.yaml`.
   - They are dispatched again on the head carrying this round's fix.
   - The PR is not called ready until every check on the head I name is green.

## Claude (REQUEST_CHANGES)

1. **`<style>` elements survive the sanitizer and the iteration-1 strip list.** Correct. A probe
   confirmed it: in HTML and in SVG alike, a `<style>` survives unless it is the very first thing in
   the item. It could restyle the whole page and fetch through `url()` or `@import`. The same audit
   found SVG presentation attributes naming another file (`fill`, `filter`, `mask`, `clip-path`,
   `marker-*` with `url(other.svg#x)`).

   The architect ruled that two rounds had each found a hole in a list of things to strip, so the
   approach changed to an **allow list**. The card now passes the rendered HTML through DOMPurify a
   second time and allows only what markdown writes:
   - tags: headings, `p`, `br`, `hr`, `em`, `strong`, `s`, `del`, `code`, `pre`, `blockquote`,
     lists, `a`, `img`, table parts, `details`, `summary`, `kbd`, `sub`, `sup`, `span` and `div`;
   - attributes: `href`, `src`, `alt`, `title`, `class`, `colspan`, `rowspan`, `align`, `start` and
     `tabindex`;
   - no `data-*` attributes from the item.

   `<img src>` is the only attribute left that fetches. The iteration-1 strip lists are gone.

   Before cutting, I checked what today's Decisions tab renders. Sources: this workspace's Decisions
   file (64 KB), every test fixture, and the shipped decision protocol. They use only `a href`,
   `code` (with its language class), `em`, `h1`–`h3`, `li`, `ol`, `p`, `pre`, `strong`, `ul`, and
   `img` with `src` and `alt`. Against what the renderer itself writes, and agreed with the architect
   line by line:
   - **Added to the list:** `tabindex` (a wide code block stays keyboard-scrollable), `s` (how
     markdown-it writes strikethrough), `ol start`, and `h3`–`h6`.
   - **Translated:** a table's alignment arrives as `style="text-align:…"` and is carried as `align`.
   - **Cut:** `data-line` and `data-row`, which the card's CSS never reads, and `id`, which nothing
     uses and which could shadow one of the page's own ids.
   - **Not added:** `input`, since no task lists are used today.
2. **`leaks()` was blind to text nodes.** Fixed. It now walks text as well as attributes, since a
   `<style>` element's sheet is text.

Tests in `DecisionsView.images.test.tsx`:
- **One case per refused kind:** the twelve from iteration 1, plus
  - an HTML `<style>` element;
  - an `@import` inside a `<style>`;
  - an SVG `<style>`;
  - SVG `fill`, `filter`, `mask`, `clip-path` and `marker-start` naming another file;
  - an SVG value spelled with a CSS escape;
  - SVG `<feImage href>`.
- **A `<picture>`:** its own `<img>` still loads through the host.
- **No `<style>` element** is left, HTML's or SVG's.
- **The allow list itself:**
  - table alignment is carried as `align`, and no `style` attribute survives;
  - an unknown element and an unknown attribute are dropped while the text stays;
  - everything markdown writes survives: `h1`–`h6`, `em`, `strong`, `s`, `del`, code with its
    language class and `tabindex`, `br`, `hr`, `blockquote`, nested lists, `ol start`, link and
    image titles, a table with alignment, `details`/`summary`, `div`, `span`, `kbd`, `sub` and `sup`.

With the allow-list pass taken out, 28 of these fail. With it in, all 46 pass.
