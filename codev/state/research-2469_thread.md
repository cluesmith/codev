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
