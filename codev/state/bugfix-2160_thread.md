# bugfix-2160 thread

## Investigate (2026-12-09)

- The failing run (Dashboard E2E on a PR branch) restored `node-cache-Linux-x64-pnpm-2ba269…`,
  saved by `refs/heads/main` at 18:32:46Z. The saver was e2e.yml's `CLI Tests (ubuntu-latest)`
  job, on the ubuntu-26.04 image, a plain `pnpm install` that built node-pty with node-gyp.
  Every other job of that push that tried to save got "Unable to reserve cache": first to
  finish wins.
- setup-node's pnpm key is `node-cache-<RUNNER_OS>-<arch>-pnpm-<lockfile hash>`: no image. pnpm's
  side-effects cache keys a build by platform, arch and Node major: no libc. So a store saved on
  26.04 hands its node-pty build to a 24.04 job, and pnpm does not rebuild.
- Debug run 48407157953 on this branch (cache hit, ubuntu-24.04): `build/Release/pty.node` is
  there, dated 18:31 (the saver's build), and needs `GLIBC_2.42`; the image has glibc 2.39.
  `require()` of it fails with ERR_DLOPEN_FAILED. node-pty's `loadNativeModule` keeps only the
  last probe's error (`prebuilds/linux-x64` missing), which is why the log read as "not built".
- Why it passed before: main's previous key (`0a4514…`) was saved 2026-12-03 by an ubuntu-24.04
  job (Artifact-Canvas Browser Tests). Daily Dashboard runs 12-04…12-09 hit it and passed, and
  26.04 jobs load a 24.04 build fine (older glibc symbols). The issue's "08:13Z run had no cache
  hit" is not so: it hit `0a4514…`.
- test.yml: the node-pty jobs (unit, integration, cli, package verify) all run on ubuntu-latest,
  never older than the saver; its ubuntu-24.04 jobs (canvas-browser, web-browser) load no
  node-pty. Not affected today; exposed when ubuntu-latest next rolls over (mixed images
  during the rollout).
- post-release-e2e: setup-node without a pnpm cache, installs from npm: not affected.
  windows.yml: its cached jobs all run on windows-latest (one image, Windows key), and node-pty
  and better-sqlite3 install from prebuilds there: not affected, and not touched (architect).

Fix direction sent to the architect: key the pnpm store by runner image (ImageOS) in every
job, through one local composite action, plus a node-pty load check after install.

## Fix (2026-12-09)

- Architect agreed in words to the wider shape: every job installs through
  `.github/actions/install-deps` (pnpm, Node 22, actions/cache of the store keyed
  `pnpm-store-<os>-<arch>-<ImageOS>-<lockfile hash>`, `pnpm install`), not only the ubuntu-24.04
  jobs, since the next ubuntu-latest rollover mixes images within one label. Plus
  `scripts/ci/check-node-pty.mjs` right after install in the jobs that load node-pty; it prints
  each build's own dlopen error (architect's request), which node-pty's loader hides.
- windows.yml and post-release-e2e untouched (architect).
- CI proof: Dashboard E2E cache miss on the new key passed (run 48408338121, node-pty built on
  24.04, store saved as `pnpm-store-Linux-X64-ubuntu24-…`). Fail-fast demo on a throwaway branch
  (run 48410987754): job failed in 39 s at the check, printing "build/Release/pty.node: … file
  too short"; branch deleted.
- Porch's local test check: run 1 failed on spec-2041-harness-checks (flake under load, passes
  alone); run 2 failed on canvas-relay "same file spelled differently", consistently on macOS:
  POSIX canonicalFilePath goes lexical for a path through a missing dir, so /var vs /private/var.
  Pre-existing, outside "CI only"; asked the architect how to proceed.
- Architect said (a), fix canonicalFilePath here, with five conditions. Done: lexical resolve,
  then realpath the deepest existing ancestor; new tests on a fresh symlinked temp dir (absent
  and present intermediate dir; 3 fail on the old code on macOS); canvas-relay.test.ts on its own
  temp dir. Only production caller: canvas-relay.ts canonicalPath (4 sites). The file-tab route
  in tower-routes.ts keeps its own inline copy of the old rule; Windows impl unchanged.
- Cache-hit Dashboard E2E passed (run 48410268036); one Playwright flake on retry
  (spec-823 N=3 attribution, route.fetch).
- Porch's third local run: all tests pass, but 7 unhandled ERR_INTERNAL_ASSERTION
  (JSStreamSocket.doWrite) from stand-in-relay.test.ts under the Mac's new Node 26.15.0 fail
  vitest's exit code. Reproduces alone. Asked the architect: rerun under nvm Node 22 or other.
- Architect routed the check to the previous Node 26.3.1 (what every suite passed on that
  morning, same module format) first on PATH, alone: build and tests passed; porch advanced to
  the PR phase. The Node 26.15.0 assertion went to the architect with its exact text.

## PR (2026-12-09)

- PR #2162. CMAP: codex APPROVE (no issues); claude APPROVE, notes: windows.yml keeps
  setup-node's image-blind key (out of scope by the architect; exposed at a windows-latest
  rollover), three store keys per lockfile now, and the "verbatim" wording for canonicalFilePath
  (fixed in 4f85bf1).
- PR checks green on 4f85bf1: separate stores per image (`ubuntu24`, `ubuntu26`, `macos26`), each
  hit, and `node-pty loads` in unit, integration, cli and both e2e CLI jobs.
- Architect review asked canonicalFilePath to try the old step first (realpath of dirname,
  basename re-attached) and go lexical only when it throws; done. Surprise worth keeping:
  fs.realpathSync('<link>/..') resolves the '..' lexically on Node 22.22 and 26.3.1 (the link's
  own parent) but follows the link on 26.15.0 (its target's parent), so the old step's answer
  depends on Node; CI (Node 22) failed a test that hard-coded the target's parent. The pin test
  now expects the old step's own answer on the running Node.
- Merged origin/main (c1076aa53); all 10 checks green on 92093b2. Owner approved the pr gate
  (decision main-189: approve and merge).
