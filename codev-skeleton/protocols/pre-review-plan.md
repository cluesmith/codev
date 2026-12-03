## Check before you ask for review

Reviewers have most often found these gaps at this phase. Check your work against each one before `porch done`. A rule that does not apply needs no note.

1. **Every claim about existing code is verified** by reading or running it: what a function returns, where a type lives, whether an API accepts the call.
2. **Every acceptance criterion maps to a named, decisive test** and the file it lives in. Nothing in the plan is weaker than, or optional against, an approved criterion.
3. **The tests can produce the state they need** (name the harness), and cannot touch the person's live Tower, home directory or accounts.
4. **Build, packaging and CI are planned.** What gets built, copied and declared in package and lock files, and whether CI builds what the tests need.
5. **Each phase uses only what an earlier phase delivered**, and is small enough to review in one round.
6. **Every file touched is listed**, found by a repository-wide search: consumers, any mirrored or generated copy, docs.
7. **Platform work plans its platform check; anything with a cost plans its measurement** (bundle size, latency, polling rate).
8. **Multi-step writes say what is atomic** and what survives a restart.
