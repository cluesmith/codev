# Spec 2492 — iteration 1 rebuttal

## Codex (REQUEST_CHANGES)

1. **Parity with `stuckRecord` overstated (harness on read-only sessions).** Agreed. The spec now says
   `terminalId` follows `stuckRecord` exactly and `harness` is a deliberate narrowing (only beside a
   `terminalId`); `stuckRecord` is not changed.
2. **Contradictory action/content states; empty label.** Agreed. `aria-controls` is rendered only when
   `expanded` is true and content is rendered; `aria-expanded` only when `expanded` is given. Keeping the two
   consistent is the host's (stated). An empty label renders no action and logs one `console.error`.
3. **Cut byte-identical.** Kept: it is the issue's own acceptance wording. Narrowed to be workable: React
   Aria's generated ids are normalized out before comparing.

## Claude (COMMENT)

1. Tab order stated two ways — fixed; the real order is written out and the browser test asserts it.
2. Harness narrowing — as Codex 1.
3. Wrapper id source — `useId()`, stated.
4. Inconsistent host states — as Codex 2; content without an action is allowed.
5. "Rows the tree renders" — defined as drawn rows; hooks called inside `TreeItemContent`'s render.
6. The way back from the content — stated as the host's (its own Close), since the section stops Escape.
7. Builder terminal ids and harness resolver not plumbed — stated in Desired State.
8. Tunnel strip near-unreachable — kept, and described as a consistency guard, not the main safeguard.
9. `LiveSession` never composed in the slot — the browser test now includes that case.
10. Two tunnel predicates — a code comment is required by the spec.

Also: the issue gained three builder timing fields mid-review (architect's instruction); added as section 1b.
