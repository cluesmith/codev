# Spec 2294, iteration 1: answers to the reviews

Both reviewers asked for changes. All required points are accepted and in the revised spec. Two optional
cuts are declined, with the reason.

## Codex

| Point | Answer |
|---|---|
| 1. Resolve the open question on the first view | Done. The architect chose the terminal first (section 5). No open question remains |
| 2. Continuity when causes overlap | Done: "Changing cause" in section 1. `id` is stable while any cause holds; `why`, `action` and `since` follow the cause that names the item |
| 3. Can `messages-held` make a Machine Manager item | No. Section 1 says it counts for every cause but that one; scenario 14 tests it |
| 4. One location in the machine response | Done: `stuck` on the workspace, never repeated in its `open` document (section 7) |
| 5. SC4 depends on which view is on screen | Done: SC4 gives a time for a list on screen and one for the label on other tabs |
| 6. The workspace filter and the Machine Manager's item | Done: it shows under "All" only (section 4) |
| 7. Missing tests | Added: scenarios 8, 9, 12, 14 and 15 |
| 8. Optional: drop the conversation toggle | Declined. The architect asked for it one press away, after seeing the terminal-first question |

## Claude

| Point | Answer |
|---|---|
| 1. `since` has no mechanism, and the spec contradicts itself on memory | Accepted. Section 3 now says how it is kept: the screen's last output at the first reading, then remembered in memory per terminal and cause, dropped with either. Approach 1 and the Constraints say the same. SC16 and scenario 12 test it. The limit (a redraw before the first reading) is stated |
| 2. Causes of an exited terminal | Accepted: it can only be `messages-held` (section 1, scenario 8) |
| 3. A finished builder gives an item nobody can clear | Accepted: no item, by the rule that folds it away today (section 1, SC17). Its state word and notice are unchanged, and SC8 names the exception |
| 4. `asking` also drives expansion and order | Accepted: both stay as they are (section 6) |
| 5. The 15 s read was only an assumption | Accepted: now in section 6, with SC4 as its criterion |
| 6. A workspace with no decisions file | Accepted: no Stuck number on its own page or Cockpit entry; its items are on the landing page (section 4) |
| 7. Optional: cut the conversation view on the landing page | Declined, as Codex 8 |
| 8. The record has no workspace path | Accepted: section 7 says where a reader takes it from |
| 9. Say why an architect with a draft is excluded | Done (section 1) |
| 10. Make "one query of the message store" a criterion | Done: SC15 |

## Changed for other reasons

The architect's answers of 2026-12-14, after the first draft: Stuck is its own number beside Waiting;
"needs input" is narrowed for the state word too, which fixes #1851; and the strict proof before an ask is
taken as answered (section 1, SC14), which relies on #2290's corrected reading and so merges after it.
