# Rebuttal: PR review, iteration 1 (Spec 2141, PR #2242)

Codex: REQUEST_CHANGES. Claude: APPROVE. Neither names a code defect. Codex's three points are all things
that must happen before the merge. The architect ruled on 2026-12-12 that this PR comes first, before
them. Claude's small points are fixed in place.

## Codex (REQUEST_CHANGES)

1. **The stand-in pass and a full real Claude Code run are not done.** True, and planned. The architect
   ruled (2026-12-12T18:33Z): "PR first, without the third real run … The stand-in pass and the one real
   run come after the PR is up and before any merge." The review records this under Follow-up Items, and
   SC2.7/SC2.8 stay unchecked until then. Nothing changed in this round; the work follows the PR.
2. **The iPhone keyboard test is not done.** True, and planned. The plan makes it the owner's test before
   the merge, on a scratch Tower the architect arranges. It is listed in Follow-up Items.
3. **CI was still running.** The runs were on 2215aaa74 when the PR opened. Their results are written into
   the PR body's Testing section as they finish. CI also runs again on each later head before the merge.

## Claude (APPROVE)

1. **Merge preconditions outstanding.** As Codex 1–3 above.
2. **`session-submit.ts` header overstates Stop.** Correct. The view's Stop is a `holdSessionToRead`
   `'operator'` hold: it waits at most `waitMs` and answers `busy`, and it never passes a `'line'`. Only
   `--interrupt`, a ceiling writer, can pass one. **Changed:** the header now says so.
3. **`useMemo` for `TerminalLink` in `AgentPane.tsx`.** Correct. The link's identity keys the line channel,
   and React treats a memo as a hint. **Changed:** the link is kept in `useState` together with its
   terminal id, and is replaced during render when the id changes. The same object is used in the render
   that replaces it.
4. **A slash command with arguments.** Correct: the real runs typed slash commands at the terminal, never
   through the page. **Changed (scope):** a page-sent `/command args` line is added to the stand-in pass and
   the real run before the merge, recorded in the review's Follow-up Items. The code is unchanged until
   that run shows a need.
5. **Untrimmed trailing newlines, the `@`-word space, the redundant ` `.** The reviewer asked for no
   action. The typed-limit test and the 0.8 s write bound cover the extra byte.
