# air-2322: the installed build and the running Tower show their commit

**Issue #2322.** The stamp (`dist/build-stamp.json`, #2118) already records it; this work shows it.

## Decisions

- **`--version` stays bare.** Readers found: the VS Code extension's preflight (`codev --version`, parsed
  as semver, including copies already installed), `scripts/windows-install-guard-check.mjs`,
  `scripts/local-install.sh`, doctor's fallback, the cockpit harness and the CLI tests. The detail goes to
  `codev doctor` (the installed build) and `afx status` / `afx tower status` (the running one).
- **Tower decides "installed but not live"**, by reading the stamp in the folder it was started from at each
  `GET /api/version`. One answer, shown by both status commands. A Tower from before this change names no
  build, so the CLI says the line itself: it cannot be running the build the command is from.
- **A failed read is not a difference.** Mid-install the files are gone or half written; the line then says it
  could not tell.
- **`uncommitted` is a new stamp field.** The tree id alone cannot say it without git. It counts tracked
  changes anywhere but `codev/`, and new files only where a build reads (`packages`, `apps`, `scripts`,
  `codev-skeleton`): a checkout with a stray file at its root would otherwise always read as changed.
- **Pages:** the commit goes beside the version in the three places that show it (dashboard header, Overview's
  Codev figure, the Machine tab's Codev fact). The phone layout has no header version, so nothing is added there.
