# Research: A Conventional Component Library for Codev's Pages (#2469)

**Method**: 3-way independent investigation and 3-way adversarial critique across **Gemini**, **Codex** (`gpt-5.6-sol`), and **Claude** (`claude-opus-5`), verified against repository source and official library documentation. Research only — no pages or dependencies changed.

---

## Recommendation (TL;DR)

**Standardize on `react-aria-components` (`1.23.0`, Apache-2.0, already installed in `apps/web/package.json`) + subpath-imported `lucide-react` (`1.86.0`, ISC)** behind a thin, Codev-owned CSS-token component kit (`Button`, `IconButton`, `AlertDialog`/`Dialog`, `Sheet`, `Tabs`, `Disclosure`, `Popover`/`Menu`, `Switch`, `Select`, `SearchField`, `ToastRegion`).

React Aria solves keyboard, focus, press, and overlay behavior without breaking Codev's strict host-embedding and CSP gates, **but ships zero visual CSS**. To cure the owner's actual pain points on a phone, pair it with:
1. **`@media (any-pointer: coarse)` ≥ 44×44 px touch targets** (deleting three rules that currently *shrink* controls on phones) and `16px` minimum input text.
2. **Four semantic button weights** (`primary`, `secondary`, `ghost`, `danger`) with equal-row action parity.
3. **One Settings surface per web app** for persistent preferences, keeping live per-conversation filters inline.
4. **PR #1 (one small PR, zero new dependencies)**: Create `apps/web/src/ui/` (`Button.tsx`, `AlertDialog.tsx`, `ui.css`) on installed `react-aria-components@1.23.0`, migrate `RemoveArchitectModal` (`apps/web/src/components/App.tsx:578-603`), delete the three phone-shrink rules, and enforce ≥ 44×44 px `boundingBox()` + `@axe-core/playwright` checks at `390×844`.

---

## 1. The Present Stack, Read From the Code

Codev spans five UI regimes and **~9,900 lines of hand-written CSS** across six custom-property vocabularies (`--bg-*`/`--text-*` in dashboard, `tower.html`'s `:root` palette, `--machine-*`, `--codev-wv-*`, `--codev-canvas-*`/`--codev-ac-*`, and `--vscode-*`):

- **Tower page & viewers (`packages/codev/templates/`)**: `tower.html` (2,979 lines, ~932 lines inline CSS) is a **hybrid** — its outer shell, `#cloud-status`, `#connect-dialog`, `#toast-container`, `.machine-tabs`, and `#peers-container` are vanilla HTML/JS, **but 3 of 4 tabs (`Overview`, `Attention`, `Workspaces`), the Machine Manager pane, and notifications mount React 19 roots** from `dashboard-dist/pane/machine-manager-pane.{js,css}` (`apps/web/vite.pane.config.ts`, single IIFE). `open.html` (1,948 lines; misses `<meta name="viewport">`, unlike `3d-viewer.html:5`) and `3d-viewer.html` (892 lines, Three.js) are vanilla `afx open` viewers.
- **Workspace Dashboard, Machine & Pane (`apps/web/`)**: React `19.2.5`, Vite `6`, plain CSS (`index.css` 1,848 lines — the only `*`/`:root` reset; `machine.css` 1,320; `conversation.css` 1,096; `pane.css` 487; `terminal.css` 393). `apps/web/package.json:28,31,36` **already pins `react-aria-components@1.23.0`, `lucide-react@1.86.0`, and `@axe-core/playwright@^4.14.1`** (`codev/specs/2045-tower-page-redesign-the-right-.md:580-595`), yet **only 3 files** import React Aria (`MachineTreeView.tsx`, `MachineParts.tsx`, `MachineShellView.tsx`: 11 `<Button>` sites, 32 total React Aria JSX elements) and **3 files** import 4 Lucide icons via subpaths.
- **Shared embeddable views (`packages/workspace-views/`, `packages/artifact-canvas/`)**: `workspace-views` (`react: ^19.0.0` peer, `styles.css` 1,712 lines, **zero UI dependencies** — `History.tsx:23` hand-copies Lucide's chevron SVG) ships internally and as `@cluesmith/codev/workspace-views/` (`docs/workspace-views.md`) for external products (Codev Cloud). `artifact-canvas` (`react: ^18 || ^19` peer, `tsdown` CJS+ESM, `default-theme.css` 789 lines) renders specs/plans/reviews.
- **VS Code extension (`apps/vscode/`)**: Native sidebar `TreeView`s, 267 commands, QuickPicks, and 26 `codev.*` settings in `package.json`, plus 4 webviews — `work` and `decisions` (`esbuild.webview.cjs`, mapping 35 `--codev-wv-*` tokens to `--vscode-*` in `vscode-theme.css` under nonce CSP in `panel-template.ts:39-46`), and `markdown-preview` + `contextual-panel` (`esbuild.js`).

### Hand-Built Control Counts (Shipped Production Source, Excluding Tests)
- **Buttons**: **~128 native `<button>` + 11 React Aria `<Button>`** across ~22 CSS classes (`.btn`, `.cloud-btn`, `.work-btn`, `.builder-row-open`, `.team-refresh-btn`, `.terminal-control-btn`, `.cv-control`, `.codev-machine-button`, `.decisions-submit-btn`, `.cp-button`, etc.).
- **Tabs & Switches**: **4 `tablist`s + 3 segmented bars**. `MachinePane` and `tower.html` hand-roll arrow keys; `TabBar.tsx` and `ArchitectTabStrip.tsx` lack arrow keys and nest `<span role="button">×</span>` inside `<button role="tab">` (`axe` `nested-interactive` defect).
- **Cards**: **~12 templates** across table rows (`.builder-row`), flex rows (`.pr-row`, `.attention-row`, `.peer-row`), `<article>` cards (`.decisions-card`, `.cv-item`), grid cards, and DOM marker cards.
- **Folds & Trees**: **~14 folds + 2 trees** across 4 patterns — `<details>` (4), `<button aria-expanded>` (10), non-keyboard `<h3/span onClick>` (`AnalyticsView.tsx:261`, `WorkFilePanel.tsx:80`), 1 React Aria `Tree` vs 1 hand-rolled `<div role="tree">` (`FileTree.tsx:279`).
- **Toasts & Notices**: **4 toast mechanisms** (`tower.html:1385` `#toast-container` with no `aria-live` or dismiss, `WaitedMessage.tsx`, `open.html` `.notification`, `Terminal.tsx` pills) + ~10 inline banner/alert styles.
- **Forms**: **~26 controls** — 10 `<input>` (`FileTree.tsx:254` uses a `200ms` blur-timeout autocomplete), 8 `<textarea>`, 6 `<select>`, 1 checkbox group, 1 radio group; **zero** `role="switch"`, `role="menu"`, or `role="combobox"`.
- **Dialogs & Popovers**: **5 modals, 4–5 popovers, 3 inline confirms, 2 `confirm()`** (`tower.html:2021` `cloudDisconnect`, `open.html:1466`). Custom modals (`#connect-dialog`, `RemoveArchitectModal` at `App.tsx:578-603`) lack focus traps; non-portaled popovers clip under `overflow: hidden` (`index.css:66`, `tower.html:48`).

### Owner Pain Points Verified in Code
1. **Unequal button affordances**: `Work` tab mixes explicit `Open` buttons (`BuilderCard.tsx:102`) with buttonless, keyboard-unreachable `<div className="ofs-row" onClick>` rows (`OpenFilesShellsSection.tsx:29-39`) and buttonless builder rows (`NeedsAttentionList.tsx:225-260`); `Refresh` buttons vary across `WorkView`, `AnalyticsView`, and `TeamView`. *(By contrast, `MachineParts.tsx:75-90`'s spacer is intentional per `#2376` because the Machine Manager has no workspace IDE, and `tower.html:442` `#share-btn` is dead CSS.)*
2. **Scattered settings (11+ locations, zero Settings surfaces)**: Workspace-wide *"Turn off the conversation view"* in `ConversationControl.tsx:181-236` has keyboard/ARIA attributes (`aria-label`, `Shift+F10`), **but on a touch phone it shows no visible label and requires an undiscoverable 500 ms long-press**. Browser `NotifyLine.tsx` sits at the foot of Tower's `Attention` tab, `#cloud-status` in `<header>`, peer switches at the bottom of `Machine`, and `TipBanner` has no UI restore.
3. **Responsive CSS *shrinks* controls on phones**: `index.css:541-550` shrinks primary nav `.tab` to `11px` (~26 px tall, ~16 px `×` close) at `≤768px`; `tower.html:765-775` shrinks `.machine-tab` to ~36 px at `≤480px`; `terminal.css:211-220` sets `min-height: 36px` / `30px` under *"Touch-sized on a phone"*; `.codev-machine-chevron` is `22×22 px` (`machine.css:57`). Existing 44 px rules (`workspace-views/src/styles.css:1284,1419`, `conversation.css:1044`) were patched piecemeal.

---

## 2. Candidate Libraries

### 1. React Aria Components (`1.23.0`) + Codev Token CSS *(Recommended)*
- **License & Liveness**: **Apache-2.0**, Adobe React Spectrum team ([GitHub](https://github.com/adobe/react-spectrum), [npmjs](https://www.npmjs.com/package/react-aria-components)); monthly releases through Dec 2026 (`v1.22.0` Oct 2026, `v1.23.0` Dec 2026: [Releases](https://react-aria.adobe.com/releases/)). `lucide-react` is **ISC** (`plans/2045:46`).
- **Ready-Made Coverage**: `Button`, `ToggleButton`, `Tabs`, `Tree` (`treegrid`), `Disclosure`, `Modal`, `Dialog`, **`Sheet`** (shipped in v1.22: [Sheet docs](https://react-aria.adobe.com/Sheet)), `Popover`, `Menu`, `Switch`, `Select`, `ComboBox`, `Checkbox`, `RadioGroup`, `SearchField`, `UNSTABLE_Toast` ([Toast docs](https://react-aria.adobe.com/Toast)). Requires Codev CSS across ~10 widget families + `<article>` Card.
- **Theming & Embedding**: **Ships zero CSS and needs no `<Provider>`**. Styles via `[data-hovered]`, `[data-pressed]`, `[data-selected]`, `[data-focus-visible]` against existing CSS variables. Proven against `paneBundle.test.ts` and VS Code / Cloud CSPs.
- **Phone, Touch & A11y**: Tested across iOS VoiceOver, TalkBack, NVDA, JAWS; `usePress` fixes iOS Safari button-focus and scroll-cancel bugs (`MachineShellView.tsx:118`, [Button docs](https://react-aria.adobe.com/Button)). **Ships no 44 px default** — enforced via Codev CSS (WCAG AAA 2.5.5 / Apple HIG 44×44 px vs WCAG AA 2.5.8 24×24 px: [W3C 2.5.5](https://www.w3.org/WAI/WCAG22/Understanding/target-size-enhanced)).
- **Bundle & Build**: 0 new dependencies in `apps/web`. Repo-measured (`codev/plans/2045-tower-page-redesign-the-right-.md:42-50`): `Tree` ≈ **47.9 KB gz**, 4 Lucide icons ≈ **2.0 KB gz**, pane `191.8 → ~320 KB gz`; supports React `^16.8..\|^19`. **Unmeasured risk**: adding React Aria inside `packages/workspace-views` must verify gzip byte growth, `tsdown` `.d.ts` heap (`< 512 MB`, `workspace-views-folder.mjs:140`), and `verify-workspace-views.mjs` (`skipLibCheck: false, types: []`).

### 2. Base UI (`@base-ui/react`) or Radix Primitives (`radix-ui`) — Headless Challengers
- **License & Liveness**: **MIT** — [Base UI](https://base-ui.com/) `1.x` ([GitHub](https://github.com/mui/base-ui)) by MUI + former Radix/Floating UI authors (active); [Radix Primitives](https://www.radix-ui.com/primitives) ([GitHub](https://github.com/radix-ui/primitives)) by WorkOS (mature, slower cadence).
- **Fit & Why It Loses**: Clean `data-*` headless model (~12–28 KB gz estimated `[unmeasured]`), zero CSS leakage. However, **neither ships a `Tree`/`treegrid`**, so `MachineTreeView.tsx` must keep `react-aria-components` installed anyway — leaving two headless libraries and the exact same custom CSS authoring cost.

### 3. Mantine v9 (`@mantine/core`) or Radix Themes (`@radix-ui/themes`) — Styled Toolkits
- **License & Liveness**: **MIT** — [Mantine](https://mantine.dev/) `9.x` (monthly releases: [Changelog](https://mantine.dev/changelog/all-releases/)); [Radix Themes](https://www.radix-ui.com/themes/docs/components) `3.3.0` ([Releases](https://github.com/radix-ui/themes/releases)).
- **Fit & Why It Fails Shared Views**: Mantine offers rich out-of-box UI (`Drawer`, `Switch`, `Notifications`, `Card`; sub-44 px defaults `sm`=36 px, `md`=42 px), while Radix Themes lacks `Accordion`, `Toast`, and `Sheet`. Both **fail three enforced Codev gates**:
  1. `paneBundle.test.ts:185` rejects `:root`, `@layer mantine`, and bare element selectors in `machine-manager-pane.css`.
  2. `workspace-views-theme.test.ts:180` enforces unlayered rules because VS Code webviews inject unlayered host defaults that beat `@layer` ([Mantine Provider](https://mantine.dev/theming/mantine-provider/)).
  3. `verify-workspace-views.mjs:125` tripwires `localStorage` (used by Mantine's default color-scheme manager), every root needs `<MantineProvider>`/`<Theme>`, and **Mantine 9.0 requires React `19.2+`** ([Mantine 9.0](https://mantine.dev/changelog/9-0-0/)), narrowing `workspace-views`'s `react: ^19.0.0` peer contract. Using Mantine on the dashboard alone creates a split design system.

---

## 3. What Moving Costs

- **Token ownership & CSS cost**: Headless adoption means Codev authors ~10 widget stylesheets. Do **not** create a 7th token namespace: style shared widgets with `--codev-wv-*` (with single inline fallbacks per `workspace-views-folder.mjs:50-63`), mapped in `vscode-theme.css` (`workspace-views-theme.test.ts:38`) and defined in `machine.css`/`pane.css` (`paneBundle.test.ts:201-208`). Keep `packages/artifact-canvas` (`react: ^18 || ^19`) dependency-free on CSS tokens.
- **`tower.html`, viewers & VS Code**: **19 test files** reference `templates/tower.html` (~15 read its markup/JS, regex-extracting functions via `new Function()`), and `pane-assets.test.ts:332` returns HTTP 401 for any `/pane/` file beyond `machine-manager-pane.{js,css}`. Grow the existing React pane island incrementally while **preserving `#machine-hatch`** (Spec 2045 R19b). Skip Web Components (custom properties inherit across Shadow DOM per [MDN](https://developer.mozilla.org/en-US/docs/Web/CSS/Guides/Cascading_variables/Using_custom_properties), but custom elements add a second runtime and focus/overlay model). Keep `open.html`/`3d-viewer.html` vanilla (add `<meta name="viewport">`, `aria-label`s, shared `.btn`/44 px CSS to `open.html`). Keep VS Code sidebar `TreeView`s and `⌘,` Settings native; `work`/`decisions` webviews upgrade automatically via `workspace-views`.
- **External embedding hosts (`@cluesmith/codev/workspace-views/*`)**: Non-overlay widgets (`Button`, `Disclosure`, inputs) require **zero host API changes**, though bundled chunk bytes grow — enforce a **gzip byte budget** alongside `BUILD_HEAP_BUDGET_MB = 512`, export narrow Codev prop types (never raw React Aria generics), and preserve the `/render only in a browser/` SSR error (`verify-workspace-views.mjs:111`). For portaled overlays (`UNSAFE_PortalProvider`: [docs](https://react-aria.adobe.com/PortalProvider)), portaling inside `.work-view` risks clipping under host `overflow: hidden` (and fails standalone `DecisionCard`), whereas portaling to `document.body` escapes clipping **only if `--codev-wv-*` tokens live on `:root`** (as in `default-theme.css`) — document `:root` token placement or an optional `portalContainer` prop for external hosts before shipping overlays in `workspace-views`.
- **Tests**: Role queries lead CSS selectors ~2:1 (`1,187` vs `607`) in Vitest, and `MachineTreeView.test.tsx` already runs React Aria without polyfills. Overlays need a 5-line `ResizeObserver` stub in `apps/web/__tests__/setup.ts`, `packages/workspace-views/src/__tests__/setup.ts`, and `verify-workspace-views.mjs:119`. Keep literal root classes (`.work-view`, `.decisions-view`, `.decisions-card`, `.decisions-held`, `.cv-view`), `"Attention"` substrings (`spec-2209-names.test.ts:206-207`), and `#507` emoji tab icons (`TabBar.test.tsx:179-188`). Expand `@axe-core/playwright` beyond `.cv-view` (the only surface checked today).

---

## 4. Conventions to Adopt

1. **Settings vs Live View Controls**:
   - **Workspace Dashboard (`apps/web`)**: Add a **Settings** gear tab/sheet for persistent settings (workspace conversation-view on/off, default fold, tip-banner restore, pane layout). **Keep live per-conversation controls (`Fold`, `Also show`, history clear, tab recovery) reachable inline in `AgentPane`/`ConversationView`**, which also mounts without `TabBar` in `?fullscreen=1` (`App.tsx:183-192`) and Tower's pane (`AgentPane.tsx:18-21`).
   - **Tower (`/`)**: Open a **Settings `Sheet`/panel** from a compact header button (avoiding a 5th `.machine-tab` that wraps Tower's 360 px 4-tab bar from `#2060`), grouping Cloud connect/disconnect, `NotifyLine`, peer/coordinator switches, and pane layout while keeping header status visible.
   - **VS Code (`apps/vscode`)**: Keep settings in native `⌘,`.
2. **Four Button Weights & Host-Aware Parity**: `primary` (≤1 per bar/card/dialog), `secondary`, `ghost`, `danger`. Give `OpenFilesShellsSection.tsx` and `NeedsAttentionList.tsx` focusable action buttons matching `BuilderCard.tsx` (adding optional `openArchitect?` to `WorkViewHost`). Per `docs/workspace-views.md:63-66` and `#2344`/`#2376`, **omit** unsupported/inapplicable actions; **disable with a reason** temporarily unavailable ones.
3. **Icon-Only Labels & `xterm.js` Focus Safety**: Icon-only buttons require `aria-label`, subpath Lucide SVGs, ≥ 44×44 px coarse targets, and touch/focus-accessible labels (labelled tabs keep `#507` emoji). Floating terminal buttons (`Terminal.tsx:33-90`, `ConversationControl.tsx:120-123`) **must prevent focus steal on press** so tapping them on a phone never blurs `xterm.js` or hides the keyboard.
4. **Dialogs vs Inline Confirms**: Replace `confirm()` (`tower.html:2021`, `open.html:1466`) and untrapped modals (`App.tsx:578`, `#connect-dialog`) with focus-trapped `AlertDialog`/`Dialog`; keep one `<InlineConfirm>` only for reversible row-local stops.
5. **Folds, Portals & Toasts**: Use `Disclosure` for UI folds (`<details>` only in user markdown), `Tree` for `FileTree.tsx`, collision-flipped portals for menus, inline `role="alert"` for errors, and one polite, dismissible `ToastRegion` above `env(safe-area-inset-bottom)` (isolating `UNSTABLE_Toast` in one module).
6. **≥ 44×44 px Coarse Hit Targets & 16 px Inputs**: Delete phone-shrink rules (`index.css:546`, `tower.html:772`, `terminal.css:211`), enforce `@media (any-pointer: coarse)` ≥ 44×44 px hit areas (using padding/overflow menus so 360 px rows do not overflow) and `font-size: max(1rem, 16px)` on inputs/textareas/selects to stop iOS Safari auto-zoom, checked via Playwright `boundingBox()` at `390×844`.

---

## 5. Final Recommendation, Disagreements & First PR

### Preserved Model Disagreements & Critique Revisions
- **`apps/web` vs `packages/workspace-views` first**: *Codex* favored starting in `workspace-views` (`DecisionCard.tsx`) to test the 512 MB `.d.ts` heap cap immediately; *Claude and Gemini* favored `apps/web` first (zero dependency/host churn). Critique synthesis: keep PR #1 isolated to `apps/web`, and require PR #2 to pass an explicit `build-workspace-views.mjs` gzip + `< 512 MB` heap gate before committing shared views.
- **Why 3-way critique moved PR #1 from `TabBar.tsx` to `RemoveArchitectModal`**: All three critics flagged that `App.tsx:300-330,378-380` keeps inactive `xterm.js` terminals mounted via `display: none` (`#205`, Spec `1819`, `#2409`) and `<TabList>` forbids non-`<Tab>` children (`aria-required-children`) while `role="tab"` forbids focusable `<button>` children (`nested-interactive`). `TabBar` + `ArchitectTabStrip` therefore belong together in PR #3 using an `axe`-verified external-close wrapper that preserves persistent panel mounting.
- **Sheet & Toast maturity**: *Codex* and Adobe's [v1.22 release notes](https://react-aria.adobe.com/releases/) resolved *Claude/Gemini*'s offline uncertainty: `Sheet` is stable in `1.23.0`, while `UNSTABLE_Toast` needs a single-file internal wrapper.

### First Step (PR #1 — Single Pull Request)
- **Scope (`apps/web` only, zero `package.json` edits)**: Build `apps/web/src/ui/` (`Button.tsx`, `AlertDialog.tsx`, `ui.css`) on installed `react-aria-components@1.23.0` (`primary`/`secondary`/`ghost`/`danger` + `@media (any-pointer: coarse)` ≥ 44×44 px); migrate `RemoveArchitectModal` (`App.tsx:578-603`) + add `ResizeObserver` stub in `apps/web/__tests__/setup.ts`; delete the three phone-shrink rules (`index.css:546-549`, `terminal.css:211-220`, `tower.html:772-775`).
- **Verification**: `vitest`/`tsc` and `codev` contract tests pass; Playwright at `390×844` verifies **≥ 44×44 px** `boundingBox()` on modal and tab controls, focus trap + `Escape` focus restore on `role="alertdialog"`, and **zero** `@axe-core/playwright` violations.

### What NOT to Do
- **Do not** adopt Mantine, Radix Themes, Tailwind preflight, or CSS-in-JS in shared/pane views, weaken `paneBundle.test.ts` / `workspace-views-*.test.ts` / `verify-workspace-views.mjs`, or add a third `/pane/` asset.
- **Do not** export raw React Aria types from `workspace-views`, require a host `<Provider>`, unmount `xterm.js` tabs, let floating terminal buttons steal focus from `xterm.js`, rewrite `tower.html`/`open.html` in React, or replace native VS Code `TreeView`s/Settings with webviews.
