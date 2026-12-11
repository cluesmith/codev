# RELEASE Protocol

> **Important**: This protocol is **specific to the Codev project itself**. It lives only in `codev/protocols/` and is intentionally NOT included in `codev-skeleton/`. It serves as an example of how projects can create custom protocols tailored to their specific needs.

> **Role**: This protocol is executed by the **Architect**, not by Builders. Releases are high-level coordination tasks that should not be delegated to isolated worktrees.

The RELEASE protocol is used when preparing a new version of Codev for publication to npm.

## When to Use

Use RELEASE when:
- A set of features has been integrated and validated
- You're ready to publish a new npm package version
- The projectlist shows no work in `implementing`, `implemented`, or `committed` status

## Pre-Release Checklist

### 1. Pre-flight Checks

```bash
# Ensure everything is committed and pushed
git status
git push

# Verify no running builders
afx status

# Check for incomplete work
grep -E "status: (implementing|implemented|committed)" codev/projectlist.md
```

**Stop if**: There are uncommitted changes, running builders, or incomplete projects.

**IDE server floor:** if this release raises `engines.vscode` in `apps/vscode/package.json`, confirm `@cluesmith/codev-ide` has already published a server at that VS Code base (`npm view @cluesmith/codev-ide versions`). Raising the engine raises Tower's minimum IDE server version (`IDE_SERVER_MIN_VERSION`, tied to it by a test), and Tower refuses to start an older installed server. **Stop if** no such server is published.

### 2. Run MAINTAIN Cycle

Execute the MAINTAIN protocol to ensure:
- Dead code is removed
- Documentation is current (arch.md, lessons-learned.md)
- CLAUDE.md and AGENTS.md are in sync

```bash
# Review what MAINTAIN will do
cat codev/protocols/maintain/protocol.md
```

### 3. Run E2E Tests

The e2e suites run in CI on every PR and on `main` (CLI Tests, CLI Integration Tests, Tower Integration Tests, Artifact-Canvas Browser Tests, Package Install Verification); the old `bats tests/e2e/` directory no longer exists. Confirm the CI run on the `main` commit you are about to tag is green:

```bash
gh run list --branch main --limit 5
```

**Stop if**: Any check on that commit failed. Fix issues before proceeding.

Package Install Verification includes the pack check of the Work and Decisions views that
`@cluesmith/codev` ships for another page (`workspace-views/`, #2155): it installs the packed
tarball into an empty project that has only React, with install scripts off, type-checks a small
consumer against the folder's declarations and renders one Decisions card in jsdom. It publishes
nothing of its own. To run it by hand on the bytes about to be published (after `pnpm build`, then
`pnpm pack` in `packages/codev`, `core`, `sdk` and `types`):

```bash
cd packages/codev && node scripts/verify-workspace-views.mjs cluesmith-codev-*.tgz ../core/cluesmith-codev-core-*.tgz ../sdk/cluesmith-codev-sdk-*.tgz ../types/cluesmith-codev-types-*.tgz
```

Native Windows has no automatic CI. Dispatch the on-demand Windows workflow against that same `main` commit and wait for it (the full suites take about an hour):

```bash
gh workflow run windows.yml --ref main -f purpose='Release vX.Y.Z' -f suites=true -f install_guard=true
gh run list --workflow windows.yml --limit 1
```

**Stop if**: Any Windows job failed. Fix issues before proceeding.

**Check the conversation view against Claude Code (Spec 2136).** The view reads Claude Code's records and screen, which change with its releases. Run the contract check with the Claude Code installed on the release machine. It runs a few `haiku` turns on a scratch Tower (its own HOME, state, sockets and port, never 4100) and prints pass or fail per item. It runs the build (the reader and the Tower), so build the commit being released first; without a build, or with one older than the checkout, it stops with a line saying so:

```bash
pnpm install                 # at the repo root: a fresh checkout has no node_modules
cd packages/codev
pnpm build                   # builds the packages it depends on, then codev
claude --version
pnpm claude-contract-check
```

Keep the `contract-report.md` it writes with the release's evidence. When every item passes, the script adds the version to `src/agent-farm/servers/conversation/claude-contract-versions.ts` (unless it is there already): commit that change with the release, and the view's "Not yet checked against Claude Code <version>" note goes away for that version.

**Stop if**: Any item failed. The view would misread that Claude Code version: fix the reader (or the check, if Claude Code changed on purpose) before proceeding.

### 4. Update Version and Tag

**Normal releases — use lockstep bump.** Run `pnpm bump-version` from the repo root to set every version-aligned package (`@cluesmith/codev`, `@cluesmith/codev-core`, `@cluesmith/codev-sdk`, `@cluesmith/codev-types`, `@cluesmith/codev-artifact-canvas`, the VS Code extension, and the Stream Deck plugin) to the same version in one shot. This keeps every workspace package on the same version, preventing the class of drift bug where a release ships pointing at outdated internal dependencies and end users hit runtime API mismatches. (`@cluesmith/codev-artifact-canvas` is version-aligned for consistency but is consumed by hosts via `workspace:*` and bundled by them — **not independently npm-published in v1** per spec-945, so it appears in the bump/commit steps below but not in the `pnpm publish` step.)

For VS Code stable releases the script delegates to `scripts/bump-vscode.sh` (also exposed as `pnpm bump-vscode-version` for standalone use), which bumps the extension manifest **and** renames `## [Unreleased]` to `## [X.Y.Z] - YYYY-MM-DD` in `apps/vscode/CHANGELOG.md` so the Marketplace listing reflects the new version. No fresh `[Unreleased]` heading is inserted — the next PR with notes adds one back. Skipped for pre-release versions (vscode is skipped entirely then). Use `pnpm bump-vscode-version` directly when shipping a vscode-only patch outside the lockstep cadence.

For the Stream Deck plugin (`apps/streamdeck`), the lockstep bump rewrites both `package.json` and the Elgato manifest's four-part `Version` (`{version}.0`); like vscode, both are skipped for pre-releases (Elgato versions are numeric-only), and `apps/streamdeck/src/__tests__/version-sync.test.ts` pins the pair together. The `.sdPlugin` Marketplace bundle is packed on demand (`pnpm --filter @cluesmith/codev-streamdeck run package` → `apps/streamdeck/dist/*.streamDeckPlugin`) and is **not yet Marketplace-distributed** — the initial Elgato Maker Console submission is a tracked follow-up, and until it lands no release step uploads anything to Elgato (mirroring the artifact-canvas "version-aligned but not independently published" pattern).

The script anchors on the root `package.json`'s current version (Vue/Babel pattern) and accepts several invocation forms:

| Command | Effect |
|---|---|
| `pnpm bump-version` | **Default** — patch bump from the current root version (e.g. `3.0.2` → `3.0.3`) |
| `pnpm bump-version patch` | Same as no-arg |
| `pnpm bump-version minor` | Minor bump (e.g. `3.0.2` → `3.1.0`) |
| `pnpm bump-version major` | Major bump (e.g. `3.0.2` → `4.0.0`) |
| `pnpm bump-version 3.1.0-rc.1` | Explicit version (use for RCs; pre-release versions auto-skip `apps/vscode` because the VS Code Marketplace rejects pre-release suffixes) |

Replace `X.Y.Z` below with the version the script just wrote (it prints it as `Bumped … → X.Y.Z`).

```bash
pnpm bump-version            # or: pnpm bump-version minor / major / 3.1.0-rc.1

# Commit and tag (root package.json is the version anchor — Vue/Babel pattern)
git add package.json packages/codev/package.json packages/core/package.json packages/sdk/package.json packages/types/package.json packages/artifact-canvas/package.json apps/vscode/package.json apps/streamdeck/package.json apps/streamdeck/com.cluesmith.codev.sdPlugin/manifest.json pnpm-lock.yaml
git commit -m "Release @cluesmith/codev@X.Y.Z (Codename)"
git tag -a vX.Y.Z -m "vX.Y.Z Codename - Brief description"
git push && git push origin vX.Y.Z
```

This commit and tag go straight to the default branch: the one exception to the architect's
"don't commit to the default branch" rule. Make them only after the owner's go.

**Backport path (single-package patch on a release branch)** — use `pnpm version` directly:

```bash
cd packages/codev

# Bump version (choose one)
pnpm version patch --no-git-tag-version  # Bug fixes only
pnpm version minor --no-git-tag-version  # New features
pnpm version major --no-git-tag-version  # Breaking changes

# Commit and tag
cd ../..
git add packages/codev/package.json pnpm-lock.yaml
git commit -m "Release @cluesmith/codev@X.Y.Z (Codename)"
git tag -a vX.Y.Z -m "vX.Y.Z Codename - Brief description"
git push && git push origin vX.Y.Z
```

### 5. Write Release Notes

Create `docs/releases/vX.Y.Z-<codename>.md`, with the codename lowercased and hyphenated (`v3.3.0-luxor.md`,
`v2.0.0-hagia-sophia.md`). If the cycle kept a `docs/releases/UNRELEASED.md`, `git mv` it to that name
instead of starting from scratch:

```markdown
# vX.Y.Z Codename

Released: YYYY-MM-DD

## Summary

Brief overview of this release.

## New Features

- **0053 - Feature Name**: Description
- **0054 - Feature Name**: Description

## Improvements

- Item 1
- Item 2

## Breaking Changes

- None (or list them)

## Migration Notes

- None required (or list steps)

## Contributors

- Human + AI collaboration via Codev
```

### 6. Create GitHub Release

```bash
gh release create vX.Y.Z --title "vX.Y.Z Codename" --notes-file docs/releases/vX.Y.Z-<codename>.md
```

### 7. Publish to npm

`@cluesmith/codev` has runtime dependencies on workspace packages (`@cluesmith/codev-core`, `@cluesmith/codev-sdk`, `@cluesmith/codev-types`). Those must be on npm **before** the main package, or `npm install -g @cluesmith/codev` will fail with E404. The VS Code extension (`apps/vscode`) also imports from these packages at runtime.

Use pnpm filters to publish the workspace deps first, then the main package. `pnpm publish` is idempotent — it skips versions already on the registry, so re-running is safe.

```bash
# 1. Publish workspace dependencies (skips already-published versions)
pnpm publish --filter '@cluesmith/codev-core' --filter '@cluesmith/codev-sdk' --filter '@cluesmith/codev-types' --no-git-checks --access public              # stable → tag latest
# OR, for anything going to `next` (an RC, or a candidate with a plain version)
pnpm publish --filter '@cluesmith/codev-core' --filter '@cluesmith/codev-sdk' --filter '@cluesmith/codev-types' --no-git-checks --access public --tag next

# 2. Publish the main package with the same tag
cd packages/codev && pnpm publish --no-git-checks            # stable → tag latest
# OR
cd packages/codev && pnpm publish --tag next --no-git-checks # RC or candidate → tag next
```

**All four packages take the same tag.** A publish that names no tag makes that version the package's `latest`. So a candidate with a plain version (3.3.0, 4.0.0) published to `next` must pass `--tag next` for core, sdk and types as well as for the main package, or the three become everyone's default at once. npm also refuses to publish a prerelease version (`4.0.0-rc.1`) without `--tag`. Check after publishing, for each of the four:

```bash
npm view @cluesmith/codev dist-tags        # and -core, -sdk, -types: `latest` unchanged, `next` at the new version
```

**One-time, on the sdk's first npm publish:** enable the published-SDK canary's schedule — uncomment the `schedule:` block in `.github/workflows/sdk-canary.yml` (it ships `workflow_dispatch`-only because the canary has nothing to test against until `@cluesmith/codev-sdk` exists on the registry).

**When to bump workspace dep versions:** unnecessary if step 4 used `pnpm bump-version` (lockstep already bumped core, sdk, and types). If you took the backport path and `packages/core/src/**`, `packages/sdk/src/**`, or `packages/types/src/**` changed since the last release, bump that package's version (`pnpm --filter @cluesmith/codev-core version patch`) before publishing — otherwise the publish step will skip it (existing version) and consumers will get the old code.

**Verification:** the `Post-Release E2E Verification` GitHub Actions workflow (triggered automatically on release) installs the published tarball on macOS and Ubuntu. If it fails with E404 on a `@cluesmith/*` package, that workspace dep is missing from npm — publish it and re-run the workflow with `gh workflow run "Post-Release E2E Verification" -f version=X.Y.Z`. Windows is not part of that workflow: verify the published install there with `gh workflow run windows.yml --ref main -f purpose='Post-release vX.Y.Z' -f version=X.Y.Z`.

### 8. Post to Discussion Forum

Announce the release in GitHub Discussions (Announcements category):

```bash
gh api graphql -f query='
mutation {
  createDiscussion(input: {
    repositoryId: "R_kgDOPzIlIw",
    categoryId: "DIC_kwDOPzIlI84CwZYV",
    title: "vX.Y.Z Codename Released",
    body: "<release notes content>"
  }) {
    discussion {
      url
    }
  }
}'
```

Include: summary, new features, breaking changes, migration notes, and install command.

### 9. Update projectlist.md

Update the releases section to mark the new release and assign integrated projects:

```yaml
releases:
  - version: "vX.Y.Z"
    name: "Codename"
    status: released
    target_date: "YYYY-MM-DD"
    notes: "Brief description"
```

## Release Naming Convention

Codev releases are named after **great examples of architecture** from around the world:

One codename per minor line, taken from the release notes in `docs/releases/`. A blank cell means
the notes do not record it.

| Version | Codename | Inspiration |
|---------|----------|-------------|
| 1.0.x | Alhambra | Moorish palace complex in Granada, Spain |
| 1.1.x | Bauhaus | German art school, functional modernism |
| 1.2.x | Cordoba | Great Mosque of Cordoba, Spain |
| 1.3.x | Doric | Ancient Greek column order, simplicity |
| 1.4.x | Eichler | Joseph Eichler's mid-century modern California homes |
| 1.5.x | Florence | |
| 1.6.x | Gothic | |
| 2.0.x | Hagia Sophia | The Istanbul landmark, standing for 1,500 years |
| 2.1.x | | |
| 3.0.x | Ionic | Greek column order whose hallmark is the volute |
| 3.1.x | Jacobean | |
| 3.2.x | Karnak | |
| 3.3.x | Luxor | |
| 4.0.x | Mughal | |

Future releases continue this tradition, drawing from architectural wonders across cultures and eras.

## Semantic Versioning

- **Major** (X.0.0): Breaking changes, major new capabilities
- **Minor** (0.X.0): New features, backward compatible
- **Patch** (0.0.X): Bug fixes only

## Release Candidate (RC) Workflow

Starting with v1.7.0, minor releases use a release candidate workflow for testing before stable release.

### npm Dist-Tags

| Tag | Purpose | Install Command |
|-----|---------|-----------------|
| `latest` | Stable releases (1.6.0, 1.7.0) | `npm install @cluesmith/codev` |
| `next` | Release candidates | `npm install @cluesmith/codev@next` |

**Key behavior**: `npm install @cluesmith/codev` only installs stable versions. RCs are never installed unless explicitly requested.

### RC Publishing

```bash
# Set version to RC. bump-all.sh auto-skips apps/vscode for pre-release
# versions (VS Code Marketplace rejects semver pre-release suffixes), so
# codev, core, sdk, types, and artifact-canvas are bumped here. vscode catches up at RC → stable.
pnpm bump-version 1.7.0-rc.1

# Commit and tag (note: no apps/vscode or apps/streamdeck files — pre-releases skip both)
git add package.json packages/codev/package.json packages/core/package.json packages/sdk/package.json packages/types/package.json packages/artifact-canvas/package.json pnpm-lock.yaml
git commit -m "v1.7.0-rc.1"
git tag -a v1.7.0-rc.1 -m "v1.7.0-rc.1 - Release candidate"
git push && git push origin v1.7.0-rc.1

# Publish workspace deps first, then main package (see step 7 above for full details)
pnpm publish --filter '@cluesmith/codev-core' --filter '@cluesmith/codev-sdk' --filter '@cluesmith/codev-types' --no-git-checks --access public --tag next
cd packages/codev && pnpm publish --tag next --no-git-checks
```

### A candidate with a plain version

A release can soak on `next` under its final number (3.3.0 and 4.0.0 did): the VS Code Marketplace rejects prerelease suffixes, and the soaked bytes are then the released bytes. Bump with `pnpm bump-version` as for a normal release, publish all four packages with `--tag next` (step 7), mark the GitHub release as a pre-release, and hold the extension's Marketplace and Open VSX publish until promotion: a version can be published there only once. Promotion publishes nothing new to npm; it moves the tag and then finishes what the candidate held back:

```bash
# 1. npm: move `latest` on all four packages, then check each with `npm view <pkg> dist-tags`
for p in codev codev-core codev-sdk codev-types; do npm dist-tag add @cluesmith/$p@X.Y.Z latest; done

# 2. The extension, held at the candidate: VS Code Marketplace and Open VSX, from one packaged .vsix
#    (needs the Marketplace login or VSCE_PAT, and OVSX_PAT; the script's header says how)
sh apps/vscode/scripts/publish.sh

# 3. The GitHub release stops being a pre-release
gh release edit vX.Y.Z --prerelease=false --latest
```

Then, by PR: set the notes' `Released:` line to the release date and the promotion date (as `v3.3.0-luxor.md` has it), and do steps 8 and 9 (the announcement and `projectlist.md`), which the candidate also skipped.

### RC → Stable Promotion

When an RC is validated and ready for stable release:

```bash
# Bump to stable version (lockstep)
pnpm bump-version 1.7.0

# Follow standard release process (steps 4-9 above)
```

### Branch Strategy

```
main branch (active development)
    │
    ├── v1.6.0 ────────────────────────────────► npm @latest
    │       │
    │       └── release/1.6.x (created when 1.7.0 ships)
    │               │
    │               └── v1.6.1 (backport) ─────► npm @latest
    │
    ├── v1.7.0-rc.1 ───────────────────────────► npm @next
    ├── v1.7.0-rc.2 ───────────────────────────► npm @next
    └── v1.7.0 ────────────────────────────────► npm @latest
```

### Backporting Bug Fixes

When a bug is found in a stable release after a newer minor version ships:

```bash
# Create release branch from the stable tag (if not exists)
git checkout -b release/1.6.x v1.6.0

# Cherry-pick or implement the fix
git cherry-pick <commit-hash>

# Bump patch version
cd packages/codev
pnpm version patch --no-git-tag-version

# Commit, tag, and publish
cd ../..
git add packages/codev/package.json pnpm-lock.yaml
git commit -m "v1.6.1 - Backport: <fix description>"
git tag -a v1.6.1 -m "v1.6.1 - Backport fix"
git push origin release/1.6.x && git push origin v1.6.1

# Publish workspace deps first, then main package (see step 7 above for full details)
pnpm publish --filter '@cluesmith/codev-core' --filter '@cluesmith/codev-sdk' --filter '@cluesmith/codev-types' --no-git-checks --access public
cd packages/codev && pnpm publish --no-git-checks
```

### When to Use RCs

- **Use RCs** for minor releases (1.7.0, 1.8.0) - allows testing before stable
- **Skip RCs** for patch releases (1.6.1, 1.6.2) - bug fixes go direct to stable
- **Skip RCs** for the current release (1.6.0) - already at stable cadence
