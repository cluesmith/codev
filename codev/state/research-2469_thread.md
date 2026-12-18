# research-2469 thread — Conventional component library for Codev's pages

## Scope (2026-12-18)

- Read issue #2469 and surveyed the repo's UI surfaces and build contracts to ensure the research brief points all three investigators at ground truth without pre-baking the winner:
  - `packages/codev/templates/tower.html` (116 KB standalone HTML/CSS/JS template for Tower `/`, embedding `dashboard-dist/pane/` built via `apps/web/vite.pane.config.ts`) plus `open.html` and `3d-viewer.html`.
  - `apps/web/` (React 19 + Vite workspace dashboard, Machine view, and Machine Manager pane; notably `apps/web/package.json` already lists `react-aria-components@1.23.0` and `lucide-react@1.86.0`, plus `@axe-core/playwright@4.14.1` in devDependencies — investigators must check actual source usage).
  - `packages/workspace-views/` and its standalone external-host build (`packages/codev/scripts/build-workspace-views.mjs`, `workspace-views-folder.mjs`, `docs/workspace-views.md`, `workspace-views-folder.test.ts`): bundles all non-React deps into `@cluesmith/codev/workspace-views/`, enforces `--codev-wv-*` token inline defaults via regex linter, scopes zero-specificity base resets with `:where(...)`, requires SSR import-safety, and enforces a 512 MB declaration-bundler heap cap (`BUILD_HEAP_BUDGET_MB`).
  - `packages/artifact-canvas/` (embeddable React 18/19 markdown review surface with `--codev-ac-*` CSS tokens).
  - `apps/vscode/` (native VS Code TreeViews/QuickPicks/Menus vs bundled React webviews via `esbuild.webview.cjs`).
- Wrote research brief at `codev/research/component-library-brief.md` covering all five deliverables and constraints from #2469 (phone-width first, ≥ 44 px touch targets, dark theme + external host embedding requirements, citations + candid uncertainty, phone-readable synthesis length, single recommendation + 1-PR first step + what not to do).
- Advancing Scope via `porch done 2469` and requesting `scope-approval` from the architect.


## Investigate (2026-12-18)

- Owner approved `scope-approval` on item `main-407` at 19:19 UTC (relayed by architect `main`); ran `porch approve 2469 scope-approval --a-human-explicitly-approved-this`.
- All three investigation lanes ran independently (`gemini`, `codex`, `claude`):
  - Note on `claude` lane: on the initial `--prompt-file` call, `consult`'s reviewer role caused `claude` to critique the brief itself rather than answering Parts 1–5. To ensure a genuine, uncontaminated 3-way investigation, sibling outputs were temporarily moved out of the workspace while `claude` re-ran with an explicit instruction to execute the approved brief's 5-part investigation, then restored.
- All three models independently converged on **React Aria Components (`react-aria-components@1.23.0`, Apache-2.0, already installed in `apps/web/package.json`) + subpath-imported `lucide-react` (`1.86.0`, ISC)** wrapped in a thin Codev CSS-token layer, rejecting Mantine / Radix Themes (which collide with `paneBundle.test.ts`, VS Code unlayered host CSS in `workspace-views-theme.test.ts`, `verify-workspace-views.mjs` `localStorage` tripwires, and `workspace-views`'s `react: ^19.0.0` peer floor vs Mantine 9's `19.2+`) and rejecting Base UI / Radix Primitives (neither ships a `Tree`/`treegrid`, forcing two headless libraries alongside `MachineTreeView.tsx`).

## Synthesize & Critique (2026-12-18)

- Synthesized findings into `codev/research/component-library.md` (recommendation-first, phone-friendly layout without wide 4-column tables, ~2,200 words) after cross-checking repo files and official release docs (`Sheet` confirmed in `react-aria-components` v1.22.0; `UNSTABLE_Toast` confirmed prefixed).
- Dispatched all three adversarial critique lanes in parallel (`gemini`, `codex`, `claude` → `codev/research/component-library-critique-{gemini,codex,claude}.md`). Every lane ran and completed.
- Substantive corrections incorporated from the 3-way critique:
  1. **Rescoped PR #1 from `TabBar.tsx` to `RemoveArchitectModal` (`App.tsx:578-603`)**: All three critics independently caught that `TabBar.tsx` is coupled to `App.tsx`'s persistent `display: none` mounting of `xterm.js` terminals and drafts (`#205`, Spec `1819`, `#2409`), shares `.tab` CSS with `ArchitectTabStrip.tsx`, and hits WAI-ARIA `aria-required-children` vs `nested-interactive` constraints on closable tabs inside `role="tablist"`. `RemoveArchitectModal` has none of those traps and proves `Button` + focus-trapped `AlertDialog` + `ResizeObserver` + ≥ 44×44 px phone targets + `@axe-core/playwright` in one clean PR, while `TabBar` + `ArchitectTabStrip` move together to PR #3.
  2. **Factual & citation fixes**: Corrected React Aria `<Button>` count (`11` `<Button>` call sites across 3 files; `32` total React Aria JSX elements), corrected Shadow DOM rationale (CSS custom properties *do* inherit across Shadow DOM; Web Components are skipped to avoid a second runtime/focus/overlay model), removed `MachineParts.tsx:87` spacer (`#2376` intentional non-workspace alignment) and dead `#share-btn` CSS from unequal-affordance defects, fixed `App.tsx:578-603` line range, and noted `ConversationControl.tsx:181-204`'s existing keyboard/ARIA attributes vs touch-only discoverability gap.
  3. **Architectural & phone safeguards**: Added `xterm.js` pointer-down focus preservation for floating terminal controls (`Terminal.tsx`, `ConversationControl.tsx`), preserved inline per-conversation view filters (`Fold`, `Also show`) for `?fullscreen=1` and Tower-pane sessions where `TabBar` is absent, documented the `UNSAFE_PortalProvider` clipping vs `:root` `--codev-wv-*` token inheritance tradeoff for external hosts, required an explicit gzip byte budget alongside the 512 MB `.d.ts` heap check in `build-workspace-views.mjs` (PR #2), and switched Tower's Settings trigger to a compact header button/`Sheet` so `#2060`'s 360 px 4-tab bar does not wrap.
- Advancing to `research-complete` gate via `porch done 2469`.


## PR (2026-12-18)

- Owner approved `research-complete` on item `main-411` at 22:06 UTC 18 Dec (relayed by architect `main`); ran `porch approve 2469 research-complete --a-human-explicitly-approved-this`.
- Moved the six raw consultation transcripts (`2469-{investigate,critique}-{gemini,codex,claude}.txt`) into `codev/projects/2469-research-a-conventional-compon/` so they are preserved by `afx cleanup`'s keep-list without cluttering `codev/research/` on `main`.
- Opening PR for `codev/research/component-library.md` (plus brief, thread, and porch `status.yaml`), recording it with `porch done 2469 --pr <N> --branch builder/research-2469`, and stopping before merge per architect instructions.
