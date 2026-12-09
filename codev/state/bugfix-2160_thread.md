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
  windows.yml: no pnpm cache, Windows key: not affected and not touched (architect).

Fix direction sent to the architect: key the pnpm store by runner image (ImageOS) in every
job, through one local composite action, plus a node-pty load check after install.
