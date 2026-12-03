## Check before you ask for review

Reviewers have most often found these gaps at this phase. Check your work against each one before `porch done`. A rule that does not apply needs no note.

1. **Edges are defined.** Every behaviour the spec names says what happens on failure, when the other side is offline or unreachable, after a restart or reload, when two happen at once, with stale or missing data, and across mixed versions.
2. **No guarantee is stronger than its mechanism.** "Exactly once", "always", "never", "within N seconds", "read-only": each names what enforces it, or is reworded to what is true.
3. **Sections agree.** Each requirement has been read against the constraints, the acceptance criteria and the other requirements.
4. **Contracts are concrete.** Every route, command, field, state and file format the feature adds is named, with its shape and the place its definition lives.
5. **Nothing the acceptance criteria depend on is left open** or deferred to the plan.
6. **Outside limits are stated.** Minimum tool versions, platforms, content policies, and for each new surface who can reach it and what it is trusted to do.
7. **Removal, cleanup and migration say exactly what is touched**, and touch only what the feature itself created.
