# Spec 2303: answers to the spec's reviews (iteration 1)

Codex: REQUEST_CHANGES. Claude: COMMENT. Every point is taken but one, which the architect had already decided.

## Codex

1. **A ruling the database refused can be lost.** Right. Added to "What is not captured": if `main` moves the item
   before the next read that could store it, the ruling is gone and its closing line is what is kept. No retry in
   memory: it would cover only the time until Tower's next read, for a database that is refusing writes, and
   would add a second store to keep right.
2. **Removal's precedence.** Fixed. The table now says the first row that applies wins, its rows no longer
   overlap, and one sentence gives the case: ruled on the page, workspace removed before `main` moved the item, is
   listed by its word. The plan's rule is the same.
3. **No size limit, and an archive of at most 64 MiB.** Right, and nothing said so. An export whose rows are over
   the archive's limit because of the log is refused before anything is written. The new option
   `--no-attention-history` exports without it, and `history --json` takes it separately. Nothing is lost: an
   export never deletes the source.
4. **How, in the spec.** The table definitions and the migration's number moved to the plan. The route, the entry,
   the export file and the archive part stay: each is a contract other programs read.

## Claude

1. **One read records nothing.** Added to "What is not captured", and the success criterion now says two reads, a
   second or more apart.
2. **A question under the heading "rulings".** Text with no word in it is now called a comment wherever it is
   printed. The field keeps its name, since the existing contract calls the same text `currentRuling`, and its
   description says that `word` is null for a comment, which may be a question.
3. **Two error shapes.** The spec now says which: the tunnel's 403 has the body every such refusal has. The one
   program that reads this route never comes through the tunnel, so it never meets that body.
4. **`removed:<id>`.** Named: a new UUID, and why it is no path on any platform.
5. **Carrying the log on export.** Kept. The issue asks for it, and the architect accepted on 14 December that an
   older Codev refuses such an archive. The cost the review names is now avoidable: `--no-attention-history` makes
   an archive an older Codev takes. It is an option to leave the log out, not one to put it in, because a log
   left behind without a word is the worse surprise of the two.
6. **`show` cannot reach a stopped workspace.** Right, and a removed one has no folder to run it in at all. Added
   `afx attention show <id> --workspace <name>`, which reads the log alone.
7. **`--since` and the 1,000; the answer's size.** Both said now.

The two tests it asks for are in the plan: one read records nothing, and the removed key survives a second removal
of the path together with the Windows path step.

The review notes that code exists already. It does: work was written ahead on the architect's word while pushing
was on hold, and none of it is committed. These reviews changed it.
