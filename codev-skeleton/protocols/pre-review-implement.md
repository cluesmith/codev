## Check before you ask for review

Reviewers have most often found these gaps at this phase. Check your work against each one before `porch done`. A rule that does not apply needs no note.

1. **A failed or timed-out read never looks like an empty or zero result.** Say that it could not be read.
2. **Never report success for an action whose result was not checked.**
3. **Count what happened, not what was attempted.**
4. **Two code paths that answer the same question share one function**, or a test proves they agree.
5. **Compare things by their key** (commit hash, workspace key, id), never by object identity or path text.
6. **At start-up and teardown, await what must finish first**, and clean up what you started when a later step fails.
7. **Cached or remembered state is cleared or marked stale** when the identity it belongs to changes.
8. **On every platform you support, check links, process trees and timeouts.**
9. **Every new error path has a named test** that exercises that path, not a neighbour of it.
10. **Every consumer of a renamed or changed thing is updated**, including any mirrored or generated copy.
