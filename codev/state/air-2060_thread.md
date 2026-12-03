# air-2060 — the Tower page's Site tab, split into Overview · Decisions · Teams · Machine

Builder log for issue #2060 (AIR). Base: PR #2059 (Spec 2045) merged as bbc7432ea.

## Decisions taken

- **One React root, two portals.** The Site view mounts once, on Overview's panel, and draws the
  Decisions list and the Teams tree into their own tabs' panels through portals. One set of reads,
  one clock, one expansion memory; no second mount, no hand-off between views. `mount(panels, host)`
  replaces `mount(element, host)`; the page and the bundle ship together, so nothing else calls it.
- **The page tells the view which tab is shown** (`input.tab`, beside `shown`). The decisions read
  runs while Overview or Decisions is shown (R4 kept, widened to the two tabs that show decisions);
  `/api/site` keeps its 10 s poll on every view tab and Machine (stopped teams' decision counts come
  from it, and so does the Overview's machine line).
- **Tab counts go page-ward through the host** (`host.showTabCounts`), so tower.html draws its own
  tab labels; a label is redrawn only when its count changes, so a focused tab keeps focus.
- **The Teams tab's id stays `workspaces`** (labels only, per the owner's ruling); a remembered
  `home` or `site` reads as Overview; a remembered tab still wins (architect, 20:54).
- **The noun is two constants** (`siteNoun.ts`, `SITE_NOUN` in tower.html) with a test that they
  agree (architect: no hand-off).
- **Landing from the Overview**: a decision row opens that item, scrolls it to the top and focuses
  its chevron; a tree target opens its ancestors (and itself, if it has rows under it) for that visit
  only — never written to the remembered expansion — then scrolls to and focuses the row. React
  Aria renders tree rows a commit after the tree, so the focus waits on a MutationObserver. A filter
  that hides the target is cleared; one that shows it stays. The visit ends when another tab is
  selected.
- **The escape hatch stays on Overview**; Decisions and Teams then say why and that Overview lists
  the teams; the tab counts are cleared.
- **People rename** (owner ruling main-102): dashboard tab label and heading, its loading line, VS
  Code view name and command title, the `team` command's warning that names the tab, and the docs
  that name the tab. Ids, types, routes, the `team` command and the component names are unchanged.

## Surprises

- This Mac's `node` is 26 under every Homebrew alias; Node 26's own `localStorage` shadows jsdom's,
  so `apps/web` tests that read the key fail locally. `NODE_OPTIONS=--no-experimental-webstorage`
  restores jsdom's. CI runs Node 22, where none of this applies.
- `getByRole('region', { name: 'Decisions' })` matches by substring; the Overview's block
  ("Decisions · 3 open") and the Decisions tab's list would both match. The e2e scopes it to the
  Decisions tab's panel and matches exactly.

- The new "no sideways scroll at 360 px on any tab" check found the Machine tab 55 px too wide
  there (its five-column team table). That predates this change; fixed in place: below 480 px each
  Machine table row stacks its cells, each after its column's name (`data-label`).
- Spec 2045's live-update test scrolled the old Site tab 180 px and held `scrollTop` across an
  update. On the Teams tab the tree starts at the panel's top, so 180 px lands among rows that
  reorder, and Chrome's scroll anchoring moves `scrollTop` to keep the reader's place (with
  `overflow-anchor: none` it stays at 180, so neither the page nor the view resets it). The test
  now scrolls within the tree's header, as the old layout did.
- The main-config browser suites (`dashboard-bugs`, `tower-integration`, `team-tab`, …) cannot run
  from a builder worktree: their global setup activates the checkout they run from, and Tower
  refuses to activate a builder worktree. They run in the Dashboard E2E workflow (schedule or
  dispatch), which I dispatched on this branch. The Site Manager suites (60) and the Decisions
  suite (14) pass locally on their isolated Towers.

## CMAP (PR #2062)

- **codex: REQUEST_CHANGES.** The issue says every Overview heading and row is an ordinary link; I had
  built buttons (and a unit test asserting no links, meant to keep the Dashboard and IDE icons off
  Overview). Fixed: headings, rows and "Machine details" are `<a href="#site-tab-panel-<tab>">`,
  following one switches tabs in place (the address is unchanged); the tests now assert links only,
  each to one of the page's tabs, in order, no button.
- **claude: COMMENT.** (1) A real bug: under a filter that hides every stopped team, the "N stopped"
  line neither cleared the filter nor showed the group, because `siteRowPlace` placed the stopped
  group even when it was empty (and so not drawn). Fixed there: the group is a row only while it holds
  a team; e2e case added. (2) Moving among the three view tabs restarted `/api/site`'s poll with a read
  each time, where the one Site tab did not: fixed in `tower.html` (the poll runs on among them), with
  the read-count test extended. (3) A comment on why the Overview and the Decisions label count from
  the read, not the ruled overlay. Its other points (the Teams/People naming, the size) are the
  owner's and architect's rulings.

## Left for #2061

The Teams tab header (`.codev-site-workspaces__header`: heading, spacer, filter) and the workspace
row's icon area are unchanged in shape, so an Add / Stop button slots in beside them.
