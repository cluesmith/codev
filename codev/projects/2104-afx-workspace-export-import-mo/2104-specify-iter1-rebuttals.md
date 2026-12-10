# Spec 2104 — iteration 1 rebuttal

Both reviewers asked for changes (Codex and Claude, both REQUEST_CHANGES, high confidence). Every
point was checked against the code before acting. All of them were taken except Codex's first,
which is left to the owner by the architect's instruction. Changes are in commit
`[Spec 2104] Specification with multi-agent review`.

## Codex

1. **Q1 and Q2 unresolved (F2, C6 incomplete). Not changed, on instruction.** The architect told
   the builder (message, 2026-12-08) that two questions belong to the owner and that the spec must
   put them to him with options and risks, not decide them: whether Codev may set a harness's trust
   and onboarding flags, and which side is live at cutover. They are Q1 and Q2, and O1 and O2 are
   the acceptance items that close them at spec-approval. The parts of C6 and F1 that hold under
   every option are fully specified now; only the option-specific behaviour waits for the ruling.
2. **Conversation selection unsafe under lossy encoding. Taken.** Selection is now per session:
   a transcript travels only when every `cwd` it records names the same path, and that path is a
   known path or lies under the workspace. A missing, malformed or mixed `cwd` means the transcript
   is not carried (fail closed). Other folder content, such as `memory/`, travels only when the
   folder is unambiguously this workspace's. X5 and its tests now cover a same-name collision
   (`/x/a.b` vs `/x/a-b`) and a transcript with no `cwd`.
3. **Physical path (`realpath`) folders missed. Taken, by refusal.** X3 now refuses a workspace or
   worktree path whose real path differs from the path Tower stores. For every exported path,
   `encode(path)` and `encode(realpath(path))` are therefore the same folder, and the selection rule
   says so. A path rewrite onto the copy would be needed otherwise, and path rewriting is out of
   scope.
4. **Row validation contract missing. Taken.** There is a new **Row validation** section and
   criterion I2a, with tests per rule. They cover exact columns (unknown or missing columns are
   refused), types, size caps, one `workspace_path`, enums from the schema's CHECKs, agent and
   address-name grammar, `session_id` shape, `builders.worktree` containment, the
   `spawned_by_architect` reference, uniqueness, recomputed derived values, and consistency with the
   carried transcripts.
5. **Disk check trusts the manifest's size. Taken.** I6 now computes the total from the entries in
   the validation pass. A mismatch with `uncompressedBytes` is a refusal, and the computed figure is
   what gets checked against free space.
6. **"No other table is read" is wrong. Taken.** X4 now says no other table is serialized, and names
   the two reads that are not carried: `workspace_imports`, to refuse an uncut copy, and the held
   `mailbox` count, for reporting.

## Claude

1. **Builder conversation hijack through a merged folder. Taken.** I4 now refuses when a
   conversation folder it would write already exists, not only when a file in it does. The reason
   is stated: builder resume picks the newest transcript in the folder (the #1145 class). Folders
   are claimed by exclusive create, and the import record holds `conversation_folders`.
2. **A sibling architect with no carried conversation is pruned on start. Taken.** Verified at
   `siblingRegistrationIsLive` and the prune in `launchInstance`. The new C8 says such a row (a
   sibling on a harness with the session capability) is not imported, and export and import say how
   to add it again. `main` is imported with a NULL `session_id` and starts fresh. A sibling on a
   harness without the session capability (Codex) is imported and starts fresh, as Tower treats it
   today. The Assumptions, Table-by-table and Row validation sections were aligned with this.
3. **Checksums against a running export. Taken.** Checksums and `uncompressedBytes` are computed
   over the bytes actually written into the archive, so an archive is always self-consistent. A
   constraint is also added: Codev writes and reads the archive itself, not through a system `tar`.
   The dependency choice is left to the plan.
4. **`cron_tasks.last_output` outside the canary net. Taken, by cutting.** Only `task_name` and
   `enabled` travel, and the reason for dropping each other column is recorded. X8 now plants a
   canary in a `last_output` row and checks `rows.json` and `manifest.json` too.
5. **C5 and C7 unscoped after cutover. Taken.** C5 applies only while the workspace is a copy. After
   cutover, sends behave as today. C7 deletes the import's conversation folders only when removing a
   copy. Removal after cutover keeps them, since they are then the workspace's history, and names
   them in its report. Tests cover both cases.
6. **Address-name refusal vs the partial index. Taken.** The refusal covers only the archive's
   explicit `address_name`, under the Spec 1940 rules. A basename shared with another workspace is
   tolerated, as Spec 1940 tolerates it. The rule check runs again inside the row transaction rather
   than relying on the partial index.

Claude's other suggestions were taken as well:
- E2E-1 now uses a random path under a shared root, real-pathed first.
- Builders' harness is reported from what was found, not claimed.
- `@startup` tasks after cutover run at the next Tower boot, and C6 says so.
- The Scope table notes that headless connect is the most separable part if the owner wants a
  smaller project. It stays in scope, per the brief.
- A line under Design detail says its shapes are contracts, not an implementation sketch.
