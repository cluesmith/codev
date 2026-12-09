# air-2155 thread: the Work and Decisions views, built into @cluesmith/codev for another page

## 2026-12-09, implement

- Read the owner's ruling (issue comment, 19:01 UTC): the views ship INSIDE `@cluesmith/codev` as a
  built folder `workspace-views/`, no new package, no exports map, React optional peers. It replaces
  items 1, 2 and 4 of the body; 3, 5, 6, 7 stand.
- Architect (main) agreed `decisionsApi` goes on the workspace state beside `decisionsEnabled` AND on
  `MachineDecisionsReport` beside `generatedAt`, from one constant (`DECISIONS_API` in codev-types).
  Kept `config-error` for a retired `af-config.json`; the docs say an aggregating host treats
  `not-found`, `config-error` and `workspace-stopped` (bugfix-2156) as nothing to show.
- Checked the architect's version facts against the tags before documenting them: the image route
  first shipped in 3.3.8 (read and rule in 3.3.5), and the machine-wide read was
  `/api/site/decisions` in 4.0.0, renamed to `/api/machine/decisions` by #2126 for 4.0.1. Told main.
- Build: `packages/codev/scripts/build-workspace-views.mjs` runs tsdown (added as a codev devDep,
  already in the lockfile via artifact-canvas) with packages/workspace-views as its cwd. Surprise:
  rolldown-plugin-dts cannot follow codev-types' `export { type X } from` lists (MISSING_EXPORT), so
  the declaration build maps `@cluesmith/codev-types` to `packages/types/src/api.ts` via tsconfig
  `paths` (every type the views name lives there; one named elsewhere fails the build loudly).
  The import scan uses `ts.preProcessFile`, because the bundled markdown-it carries
  `require('markdown-it')` in its doc comments.
- `styles.css` = the markdown renderer's stylesheet + the views', the order the dashboard imports
  them; `default-theme.css` is generated from the inline defaults in the views' styles (one source,
  35 tokens). One canvas variable (`--codev-canvas-column-height`) is set at run time by the full
  canvas, never mounted by the views; the coverage test names that exemption.
- Pack check `scripts/verify-workspace-views.mjs`: 4 tarballs + React into an empty project with
  `--ignore-scripts`, tsc on a consumer (with a `@ts-expect-error` proving the types are not `any`),
  render one card in jsdom with fetch/XHR/WebSocket/EventSource/storage/cookie tripwires. 12 s
  locally. Wired into CI's Package Install Verification job and the release protocol's step 3.
- Size: the folder is 8 files, ~443 KB unpacked, ~130 KB gzipped, in a 6.07 MB tarball.
- Rendering a page that uses only the built folder (esbuild bundle, Chromium) showed serif text: the
  dashboard's PAGE gives the views their base font, 13px, colour and a `*` reset. The shipped
  `styles.css` now carries that base, scoped to the views' four root classes at zero specificity
  (`:where`), values from the views' own token defaults. The dashboard's source styles are untouched.
  After it, the standalone page matches the dashboard's Decisions tab.
- Item 7 evidence: dashboard (apps/web/dist) and VS Code webview bundles built from the base sources
  and from this branch are byte-identical (sha256 per file); the Decisions tab screenshot before and
  after is byte-identical; the Playwright decisions suite passed 18/18 on a scratch Tower (port 14155,
  throwaway state and socket dirs).
- Tarball: 5,942,397 → 6,074,640 bytes (+132,243, +2.2%); the folder is 444 KB unpacked.
- PR #2159 opened; merged main first (bugfix-2156 had not landed yet; only wording overlapped in
  tower-routes). CMAP: codex APPROVE; claude COMMENT with one real gap: the shipped base set text
  colour but no surface, so on a light host page the text outside the cards was near-invisible. My own
  standalone check had painted a dark body and missed it. Fixed (base paints `--codev-wv-bg`; checked
  on a white page), plus: container height documented, `host.js` exports `DECISIONS_API` (a literal,
  test-held to codev-types'), the consumer names all six route types, a failed pack check keeps its
  project. The trailing blank line in test.yml it flagged is already on main; left alone.
- Re-ran the item-7 bundle comparison after the merge: dashboard and webview bundles from this branch
  are byte-identical to ones built from merged main's versions of the four source files I touch.
- Windows run on the merge head: 1 of 13,814 unit tests failed, `update.test.ts > review-shape notice
  (#2152) > names a local copy that still reviews every plan phase…`. The cause was on main (from PR #2154,
  air-2152): `review-shape-audit.ts` built the notice's path with `path.relative`, which gives
  backslashes on Windows. The architect ruled it goes in this PR as an adjacent fix; it now uses the
  repo's `hostPaths().toForwardSlashes`, as `templates.ts` does.
- Architect's integration review, one finding: the README calls refusal codes an open set, but the
  types `host.js` gave a host made `code` the closed union, so a host's "exhaustive" switch would break
  on a newer Tower (bugfix-2156 adds `workspace-stopped`). `host.ts` now exports host-facing
  `DecisionsReadResponse` / `DecisionsRuleResponse`, derived from Tower's types with `Extract` for the
  success shape and with `code: DecisionsRefusalCode | (string & {})`. Tower's union stays closed. I also
  opened `DecisionRulingResult.code`: the host builds that from a Tower reply, and the views never read
  `code`, so a closed one would only make a host cast. The pack check's consumer assigns an unknown
  code. A type test in workspace-views fails `check-types` if either opening is lost; checked by
  closing it again (1 error). Dashboard and webview bundles are still byte-identical.
- Architect agreed in words that `DecisionRulingResult.code` stays open too.
- A host tried the branch in a server-rendering React framework: mounted in the browser it works, but
  rendering a card on the server threw a bare `ReferenceError: DOMParser is not defined` from
  `decisionsHtml()`. Worse than the error: DOMPurify returns its input unsanitized where it has no
  DOM, so a fix that only skipped DOMParser would have rendered raw markdown HTML. `decisionsHtml` now
  throws one error first thing when `DOMParser` is missing: the views render only in a browser and
  must be mounted on the client. There is no fallback. A test renders a card with `renderToString` and no
  DOMParser; with the guard removed it gets the bare TypeError instead, so it fails. The README has
  a "Browser only" section with the mount-after-hydration pattern. The pack check imports both
  entries in plain Node with no DOM, then checks that a server render gives that error.
- Bundles: the guard does change the dashboard and webview JS. A build with only the guard removed
  is byte-identical to merged main's, so the guard is the whole difference. Re-ran the Playwright
  decisions suite on a scratch Tower against the guarded bundle.
