# Spec 2458 — iteration 1 rebuttal

## codex (REQUEST_CHANGES)

1. **The reader returned only a number, yet `porch status` and `afx status --json` need `setAt`.**
   Agreed, and changed. The shared reader now returns `{ estimate, setAt } | null`. The record is
   valid only as a whole. `setAt` must be an ISO 8601 UTC instant (`…Z`) naming a real time. A
   missing, non-string, zoned or impossible `setAt` voids the whole record, as does a figure
   outside the eleven. Reader tests now cover a zoned time, an impossible date, a number and free
   text.

2. **The peer rule accepted every integer 0–100, including 45.** Agreed, and changed. The integer
   rule gains an optional `step`. The estimate's rule is
   `{ kind: 'integer', max: 100, step: 10, nullable: true, optional: true }`, so `45` fails the
   check exactly as `110` does. Tests: `45` and `110` fail, `null` and an absent field pass, and
   every existing integer rule is unchanged.

3. **Optional: drop `estimateSetAt` from `afx status --json`.** Kept. The record keeps the time so
   that a reader can judge freshness, and `afx status --json` is the architect's machine-readable
   view. Since staleness is out of scope (see claude 5), it is the one place that time can be
   read. It is read from the worktree's file like the rest of `afx status`'s porch state, so it
   costs no new path.

## claude (COMMENT)

1. **The default-branch refusal is a new rule.** Agreed: cut. `porch progress` writes in the
   checkout porch runs in, and no branch rule applies. The spec says why: porch's base guard
   belongs to its commit path, which this command never enters, and a figure in the main checkout
   is harmless.
2. **An agent-writable file reaches `### [...] ###` framing.** Agreed, and stated. Only the
   reader's validated integer is put into the frame, formatted by Tower as `· <n>%`. Added tests: a
   hand-written value of `"40] ###"`, a newline payload or `45` yields byte-for-byte today's header.
3. **The browser suite's config was unnamed.** Agreed, and named. It joins `PEERS_SUITE`
   (`playwright.peers.config.ts`): a fresh Tower on a throwaway port with its own folders, already
   a step of `dashboard-e2e.yml`. It route-mocks the overview and machine-agents reads, as the
   suites there do. If the plan needs a config of its own, that config gets a workflow step in the
   same PR.
4. **The framing path has no worktree in hand.** Agreed. Tower finds the sender's worktree through
   its builder record, then the project folder through the same resolution
   `discoverBuildersWithStatus` uses, shared as one function. There is a test that zero-padded and
   capital-keyed project folders show the same figure in the header and on the page.
5. **`estimateSetAt` is barely read; nothing stales a figure.** Stated. Staleness is out of scope:
   a figure stands until the builder says another. The time is kept and shown in `porch status` and
   `afx status --json`, read from disk with or without Tower. No surface greys out an old figure,
   which would lay a second judgment over the builder's, and the builder restates its figure at
   each phase change and before each message.
6. **Minor.** The sidebar snapshot (`architect-tree.test.ts.snap`, which pins `Progress: 0%`) is
   now named with the cockpit harness. The vague grep criterion is replaced by a concrete one:
   `BuilderCard`, `machine-render`'s builder line and `builderRowTooltip` no longer read
   `progress`.

The `porch status` line is kept, as the reviewer suggested: it is the only place a builder can see
what it last said.
