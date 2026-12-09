# Spec 2104 — review (PR #2133), iteration 1: responses

Codex asked for changes (high confidence) and Claude approved (medium) with non-blocking
findings. Every point was checked against the code. Codex's one code point was taken, and so were
Claude's two findings that called for code. Nothing was rebutted.

## Codex (REQUEST_CHANGES)

1. **A lost answer settled by any `ROW_EXISTS`. Taken** (1c340b7bd). The probe after a lost answer
   took any row for the path as proof that this import's write had landed. Something else
   registering the path between the first dry run and the probe would have been reported as a
   complete import, with no import record, copy label, cron hold, imported agent rows or first
   messages. Now:
   - Tower's dry-run answers carry `imported`: the import record it holds for the path, with its
     archive hash, or null (`ImportRecordHeld` in `codev-types`).
   - Rows and record are written in one transaction, so a record carrying this import's hash is the
     proof the write landed.
   - Rows without that record mean the import is not complete, and nothing is removed, since those
     rows may point at the files. The message says how to check (`afx workspace list`) and how to
     remove it (`afx workspace remove`).
   - No rows mean nothing was written, and the files go, as before.

   Tests: the write never reaches Tower, and another write registers the path before the probe
   (`spec-2104-import.test.ts`); the route's dry run reports no record for rows that no import
   wrote, and the import's own hash after a real import (`spec-2104-import-route.test.ts`).
2. **CI not complete at review time. N/A** for a code change. The PR is reported ready only when
   every `gh pr checks` entry is green and the Windows run on the head after the Windows fixes has
   finished.

## Claude (APPROVE), findings acted on

- **Import did not re-check a carried transcript's `cwd`. Taken** (4a1511217). After extraction,
  and before any row is written, import applies export's own rule to each conversation folder
  (`conversationFolderContentRefusal`, beside export's selection). Four refusal tests each fail
  with the rule switched off, and one test shows a subfolder session travelling.
- **`answerCutover` shadowed `body`. Taken.**
- **`.envrc`, encoded names over 200 characters, the workspace root's mode**: recorded under the
  review's Follow-up Items. `.envrc` is outside the spec's `.env` / `.env.*` rule, which a test
  pins. The other two fail toward carrying less, or are cosmetic.

## Found while verifying

The import e2e and import-route e2e tests had pinned output from before A2: the dry run's `tower`
field, and the Tower line import prints first. Porch's checks run unit tests only, so nothing ran
them until the PR's CI. Both are fixed in 4a1511217. All three import e2e files pass, each run on
its own.
