### Iteration 1 Reviews
- codex: REQUEST_CHANGES — Phase 1 is otherwise solid, but the shared item-count contract does not match the approved plan or the “latest 300 items” requirement.
- claude: APPROVE — Phase 1 is complete and faithful to the plan — setting store/route/broadcast, v26 migration with every version pin updated, the wire types with the gate's Point-3 additions, and the reporter's `record` field with a well-tested single resend; only forward-looking notes remain.

### Builder Response to Iteration 1
# Phase 1 (setting_and_wire) review, iteration 1: responses

## Codex (REQUEST_CHANGES)

1. **The item count was a per-entry upper bound, not the plan's exact count.** Taken. The shared
   rule is now `ConversationItemCounter` (`packages/types/src/conversation.ts`): exact, joining one
   message's text blocks, and its thinking blocks, across entries by `message.id`, with the same
   result whichever order entries are added in (Tower reads backward, the page forward), and a
   `peek` for the window bound. The one place it can count more than is drawn is named in its
   comment: a queued line that has left the queue. Tests: `conversation/__tests__/item-count.test.ts`
   (joining across and inside entries, order independence, peek, each entry kind).

## Claude (APPROVE), notes taken

1. **`local_command` counted with no drawable field.** Checked against this workspace's records: a
   slash command is mostly a user entry holding `<command-name>`, and its output is mostly a
   `system` `local_command` entry whose top-level `content` holds `<local-command-stdout>`, a field
   R4.2 does not pass. Raised with the architect for phase 2 (the allowlist step); the count of one
   item stands for the output item R5.14 draws.
2. **`permissionMode`, `isCompactSummary`, `isApiErrorMessage` placed on single entry types.**
   Checked against this workspace's records: `permissionMode` appears on user entries (and on the
   dropped `permission-mode` type), `isCompactSummary` on user entries, `isApiErrorMessage` on
   assistant entries; the types match.
3. **The resend on any 400, and the overall deadline.** Comment added in the script where it
   resends.


### IMPORTANT: Stateful Review Context
This is NOT the first review iteration. Previous reviewers raised concerns and the builder has responded.
Before re-raising a previous concern:
1. Check if the builder has already addressed it in code
2. If the builder disputes a concern with evidence, verify the claim against actual project files before insisting
3. Do not re-raise concerns that have been explained as false positives with valid justification
4. Check package.json and config files for version numbers before flagging missing configuration
