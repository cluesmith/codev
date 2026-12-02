# Plan 2041 — iteration 1 rebuttal

Codex asked for changes and claude commented. Every point was checked against the code. All are
accepted but one, which is accepted in part. Phase 7 is split in two, so the plan now has 11
phases: pull request 1 is phases 1–8, pull request 2 is phases 9–11.

## Codex (REQUEST_CHANGES)

1. **Wrong type files.** Confirmed: `DbTerminalSession` is in `servers/tower-types.ts`, and
   `TerminalType` is in `packages/sdk/src/tower-client.ts`. Phase 1 now names both, plus the
   mailbox row type.
2. **Asset pipeline.** Confirmed: `copy-dashboard` runs `rm -rf dashboard-dist && cp -r
   ../../apps/web/dist dashboard-dist`. The pane is now built into `apps/web/dist/pane/` by a
   second Vite build after the dashboard's, without emptying `dist`, so `copy-dashboard` carries
   it. The `npm pack` assertion in `dashboard-terminals.test.ts` covers it.
3. **Two-pull-request workflow.** Accepted in part. Cutting a second branch is what the builder
   role prescribes for sequential pull requests (`git fetch origin main && git checkout -b
   <next-branch> origin/main`); it is not a second builder, and no `afx spawn` is involved.
   `porch done --pr` and `--merged` record pull request 1 without advancing a phase, so porch
   stays in implement through phases 9–11, and its review phase and `pr` gate cover pull
   request 2.
   What changed: the branch is now cut from `main` after pull request 1 merges, as the role says,
   no longer stacked on its head. If phase 8 ends before that merge, the architect decides
   whether to wait or stack. Pull request 1's merge is the human's decision, relayed by the
   architect.
4. **The purge route trusted call order.** Accepted. The route checks for itself that the
   directory is gone and that the workspace is not running, and refuses otherwise. It has its
   own test.
5. **Phase 7 too large.** Accepted. It is split into 7, workspace setup, and 8, workspace
   removal with the purge route and the documentation.
6. **Machine-only configuration precedence untested.** Accepted. Phase 3 adds
   `spec-2041-site-manager-config.test.ts`: the fallback chains, and project and workspace-local
   config that change nothing.

## Claude (COMMENT)

1. **`workspaceTerminals` feeds `getAllKnownWorkspacePaths`.** Confirmed
   (`tower-instances.ts:269-274`). The Site Manager's live handle is held in `site-manager.ts`,
   never in that map. Phase 3 asserts this, phase 5's live-session lookup reads the handle, and a
   risk row was added.
2. **Spec test 8 unassigned.** Accepted. A Windows-gated test covers the home directory, spawn and
   reconnect in phase 3, and `/api/site` volumes in phase 6.
3. **Shipped skill hashes.** Confirmed. Phase 8 regenerates `lib/shipped-skill-hashes.ts`.
4. **Pane packaging.** Same as codex 2. `packages/codev/package.json` and
   `apps/web/package.json` are named.
5. **Phase 1 blast radius.** Accepted. The compiler-forced sites are listed, and
   `db/consolidate.ts` is dropped from the audit (it reads neither table).
6. **Peer seam and the second conformance suite.** Confirmed (`peer/sender.ts:331,600`,
   `peer/receiver.ts:190`). The new kind is refused explicitly at both seams, with a test. Both
   `address-conformance.test.ts` files get rows.
7. **Async-only harness checks with an explicit root/env.** Accepted (`doctor()` is async at
   line 1298). The module is async only and takes `{ root, env }`. Doctor passes its workspace
   root and dotenv env and keeps the #1323 guard, so its output stays byte-identical. Paths are
   corrected: doctor is `packages/codev/src/commands/doctor.ts`. A path convention for bare
   `commands/` and similar paths is stated at the top.
8. **Readiness sampling seam.** Accepted. The decisions table names it: `classifyBuffer` on the
   terminal's screen mirror, every 1 s after launch, then every 5 s once *not ready*, stopping
   once running.
9. **Role resolution.** Accepted. A dedicated two-step resolver replaces
   `resolveCodevFile(homedir)`, and no Site Manager path calls `findWorkspaceRoot()`.
10. **Pane missing.** Accepted. `/pane/` returns 404. The page then says the pane is not built
    and names `afx manager attach`, and the right pane works fully, with a Playwright case.
