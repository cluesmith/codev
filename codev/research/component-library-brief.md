# Research Brief: A Conventional Component Library for Codev's Pages

**Source issue**: [#2469](https://github.com/cluesmith/codev/issues/2469)
**Protocol**: RESEARCH (Scope → 3-way Investigate → Synthesize → 3-way Critique)
**Brief path**: `codev/research/component-library-brief.md`
**Final report target**: `codev/research/component-library.md`

---

## 1. Research Question & Motivation

Codev's web and embedded UI pages currently rely heavily on hand-built controls and ad-hoc layout patterns. The owner — who uses these pages **primarily from a phone** — finds the controls unconventional and inconsistent:
- Buttons appear for some items/actions and not for their equals.
- Settings and toggles are scattered across headers, inline bars, and panels rather than gathered in one conventional place (such as a Settings tab).
- Controls, dialogs, folds, forms, and feedback elements behave and look different across surfaces.

**Core question**: *Which conventional, established, permissively licensed widget/component library should Codev adopt in place of hand-built controls across its pages and embeddable views — what conventions should accompany it, what does migrating cost (including for external embedding hosts and browser tests), and what is a single-PR first step?*

**Hard boundary**: This project is **research only**. No dependency may be added and no page, stylesheet, build script, or test may be modified.

---

## 2. Codebase Grounding (Read from Code — Do Not Assume)

Investigators **must inspect the repository directly** rather than guessing the stack. Codev's UI spans multiple distinct technical surfaces and build pipelines:

1. **Tower page & standalone HTML templates (`packages/codev/templates/`)**:
   - `packages/codev/templates/tower.html` (Tower landing/hub page served at `/`), plus `open.html` and `3d-viewer.html` (`afx open` viewers).
   - Check how `tower.html` is authored (markup, inline CSS/JS, DOM manipulation) and how it mounts the Machine Manager pane built from `apps/web/vite.pane.config.ts` (`dashboard-dist/pane/`).
2. **Workspace dashboard, Machine view, and Machine Manager pane (`apps/web/`)**:
   - Read `apps/web/package.json` (note React version, bundler, test runners, and **any UI, icon, or accessibility libraries already installed** — verify in `apps/web/src/` whether and where they are actually imported!).
   - Inspect `apps/web/src/index.css`, `apps/web/src/components/`, `apps/web/src/machine/`, `apps/web/src/conversation/`, and `apps/web/src/pane/`.
3. **Shared embeddable views (`packages/workspace-views/` and `packages/artifact-canvas/`)**:
   - `packages/workspace-views/` (`WorkView`, `DecisionsView` / Attention, `DecisionCard`, `RequestCard`, `StuckCard`, `src/styles.css`, `src/host.ts`).
   - **Critical embedding contract**: Read `docs/workspace-views.md`, `packages/codev/scripts/build-workspace-views.mjs`, `packages/codev/scripts/workspace-views-folder.mjs`, and `packages/codev/src/__tests__/workspace-views-folder.test.ts`. Note how `@cluesmith/codev` ships `workspace-views/` as a standalone ESM + `.d.ts` + CSS folder imported by external host products (e.g., Codev Cloud), including:
     - Allowed runtime/type imports (`isAllowedImport`: only relative chunks and `react` / `react-dom` `^19`; everything else is bundled in).
     - CSS custom property enforcement (`viewTokenDefaults`: every `--codev-wv-*` variable must carry one consistent inline fallback; zero-specificity `:where(...)` root reset so styles do not leak into host pages).
     - SSR import-safety (importing in Node/SSR without a DOM must not throw; rendering on the server throws cleanly).
     - Declaration bundler heap cap (`BUILD_HEAP_BUDGET_MB = 512` in `build-workspace-views.mjs`, added after issue #2332).
   - `packages/artifact-canvas/` (`package.json`, `src/`, `tsdown.config.mjs`, `--codev-ac-*` theme CSS).
4. **VS Code extension (`apps/vscode/`)**:
   - Distinguish **native VS Code UI** (Activity Bar TreeViews, QuickPicks, context menus, command palette entries in `apps/vscode/package.json` and `apps/vscode/src/`) from **Webview panels/editors** (`apps/vscode/esbuild.webview.cjs`, `apps/vscode/src/workspace-views/`, markdown preview custom editor, CSP and `--vscode-*` CSS token mapping).
5. **UI & template test suites**:
   - Playwright suites (`apps/web/playwright/`, `packages/artifact-canvas/playwright/`, `packages/codev/playwright.config.*` / e2e tests, including `@axe-core/playwright` if used).
   - Vitest + Testing Library (`jsdom`) suites in `apps/web/__tests__/`, `packages/workspace-views/src/__tests__/`, `packages/artifact-canvas/src/`.
   - Source/markup inspection tests in `packages/codev/src/__tests__/` and `packages/codev/src/agent-farm/__tests__/` (e.g., `spec-2209-names.test.ts`, `workspace-views-folder.test.ts`, `*tower*.test.ts` regex/DOM-stub tests).

---

## 3. Required Deliverables in Each Investigation Report

Structure your findings to answer all five parts requested in [#2469](https://github.com/cluesmith/codev/issues/2469):

### Part 1: The Present Stack, As It Is
- For each UI surface (Tower page `tower.html` + `open.html`, workspace dashboard & Machine/pane in `apps/web`, shared packages `workspace-views` & `artifact-canvas`, VS Code sidebar & webviews in `apps/vscode`):
  - Rendering stack, build tool, and styling approach.
  - Any widget/accessibility primitives already in `package.json` and their real usage footprint in source.
  - Where hand-built controls live and **approximate counts** (citing directories/files and counting method) across: **buttons, tabs, cards, folds/disclosures, toasts/banners, forms (inputs/textareas/selects/checkboxes/toggles), and dialogs/modals/popovers**.
  - Concrete examples from the code of the inconsistencies the owner described (unequal button affordances, scattered settings, sub-44 px touch targets).

### Part 2: Two or Three Candidate Libraries
Select **2 or 3** established, actively maintained, permissively licensed (MIT / Apache-2.0 / BSD) component/widget libraries suited to Codev's stack. Do **not** pad with strawman options; compare genuine contenders (e.g., styled vs headless+styled-layer vs CSS-variable-driven component systems). For **each** candidate, evaluate:
1. **Ready-made components**: What comes out of the box for Codev's control inventory (buttons, tabs, cards, folds/accordions, toasts, forms/settings controls, dialogs/drawers/sheets) vs what still requires custom wrappers.
2. **Theming & host embedding**: Dark-theme support (Codev's pages are dark by default) and compatibility with CSS custom properties (`--codev-wv-*`, `--vscode-*`), shadow/root scoping, zero global CSS leakage into host apps, and CSP (no blocked inline styles/scripts in VS Code webviews or strict host CSPs).
3. **Phone-width & touch behavior**: Responsiveness at 320–430 px viewports; touch target sizing (**≥ 44×44 px** minimum) — whether 44 px targets are built-in, configurable via density/size tokens, or require manual CSS overrides; mobile-friendly overlays (sheets/drawers vs desktop-only hover/popovers).
4. **Accessibility record**: WAI-ARIA compliance, keyboard navigation, focus trapping/restoration, screen-reader track record, and compatibility with automated `axe-core` checks.
5. **Bundle & build cost**: Estimated or measured JS + CSS size impact (minified & gzipped), tree-shaking behavior, React 19 compatibility, and impact on `@cluesmith/codev/workspace-views/` standalone bundling (all non-React deps bundled in, `.d.ts` rollup staying well under the 512 MB heap cap, SSR import-safety).
6. **Liveness**: Maintainer/organization backing, recent version & release cadence, ecosystem adoption, and React 19 peer-dependency status.
7. **Evidence & uncertainty**: Cite documentation URLs, package metadata, changelogs, or measurements. If your sandbox lacks live web access, state clearly which version/date your figures come from and flag any unverified numbers rather than guessing.

### Part 3: What Moving Costs
For each candidate:
- **Incrementality**: Can migration happen one control or one view at a time alongside existing `.css` files without reset/specificity wars?
- **Scope of rewrite**: What happens to non-React surfaces (`packages/codev/templates/tower.html`, `open.html`) — keep vanilla with shared CSS tokens, port `tower.html` to the `apps/web` React build, or use web components? What stays native in `apps/vscode` (TreeViews/QuickPicks) vs benefits automatically via embedded `workspace-views`?
- **Impact on embedding hosts**: What changes or breaks for external consumers importing `@cluesmith/codev/workspace-views/*` (and `apps/vscode` webviews), and **what an embedding host would concretely have to do** (extra CSS file? provider wrapper? portal root? token mapping? CSP rules? build-script adjustments to `workspace-views-folder.mjs`?).
- **Impact on tests**: What breaks or changes in Playwright e2e tests, Testing Library (`jsdom`) unit tests (e.g., pointer events, portals, `ResizeObserver`, ARIA role queries vs CSS class selectors), and source-scraping unit tests (`spec-2209-names.test.ts`, `workspace-views-folder.test.ts`, `tower.html` tests).

### Part 4: Conventions to Adopt With the Library
Propose a short, concrete set of UI conventions that directly cure the owner's pain points, naming **which page(s)/view(s)** each applies to:
- **Settings consolidation**: Where scattered controls/toggles currently live on each page and how a conventional Settings tab/panel should gather them.
- **Button hierarchy & parity**: One visual style per semantic weight (e.g., primary, secondary, subtle/ghost, destructive; icon-only rules + labels) and consistent action parity across equal items.
- **Forms, folds, toasts, and dialogs**: Standardizing confirmation/input dialogs (replacing `window.confirm`/`prompt` or custom inline boxes where inappropriate), disclosure/fold patterns, toast/error placement, and ≥ 44 px touch targets on mobile.

### Part 5: One Recommendation
- **Single recommended library** (with clear rationale over the runners-up).
- **First step small enough for one pull request**: Specific package(s), component(s)/view, and acceptance check for PR #1.
- **What NOT to do**: Explicit anti-patterns and scope traps to avoid.

---

## 4. Out of Scope

- Making any code, CSS, config, or `package.json` edits in the repository during this project.
- Replacing VS Code's native sidebar `TreeView` / Command Palette architecture with full-custom webviews (document the boundary clearly, do not propose fighting VS Code's native sidebar idioms).
- Native mobile frameworks (React Native / Expo, covered separately in `codev/research/mobile/`), other than mobile web browser ergonomics at phone width.

---

## 5. Acceptance Criteria for the Final Synthesis (`codev/research/component-library.md`)

- [ ] **Phone-readable length**: Standalone synthesis is concise and scannable on a phone screen (~1,500–2,500 words; compact tables and short paragraphs, shorter than any sprawling dump and far shorter than the sum of the 3 investigations).
- [ ] **Code-verified stack audit**: Accurately covers `tower.html` (and `open.html`), `apps/web` (dashboard, Machine view, Machine Manager pane, and existing `react-aria-components` / `lucide-react` presence), `packages/workspace-views` (including the `@cluesmith/codev/workspace-views/` standalone build & token contract), `packages/artifact-canvas`, and `apps/vscode` (native views vs webviews), with control counts grounded in actual files.
- [ ] **2–3 serious candidates compared fairly**: Permissive license verified, dark theming + host embedding analyzed, ≥ 44 px phone/touch ergonomics addressed, accessibility record, bundle/build heap impact, and project liveness cited with sources and candid uncertainty notes.
- [ ] **Migration & host cost answered**: Explains incremental rollout, the `tower.html` vs React question, exact actions required by an external host embedding `workspace-views`, and browser/unit test suite impact.
- [ ] **Actionable conventions list**: Names each convention (Settings tab, button semantics/parity, dialogs/forms/folds/touch targets) alongside the exact Codev page(s) it applies to.
- [ ] **One clear recommendation + 1-PR first step + "what not to do"**.
- [ ] **Triangulated & honest**: Organized by topic (not by model), preserves genuine disagreements across Gemini, Codex, and Claude (and records if any lane skipped), and survives the 3-way adversarial critique phase.
