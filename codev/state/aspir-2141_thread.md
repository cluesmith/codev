# aspir-2141: conversation view, step 2 (type and answer from the page)

## 2026-12-11: specify

- The architect's brief: the spec file is a short statement that this is step 2 of approved Spec 2136,
  with any change to it flagged at the top; then the plan; then **hold** for the owner's word on the plan.
  First thing to ship: the box, working end to end at phone width. R9 (asks) after. Nothing that runs a
  real Claude Code starts before the architect's word on exact commands, model, directories and cost.
- Read: Spec 2136 and its review, step 1's code, the per-terminal lock, the render gate, the size holder
  (Spec 2202), #2146's dialog guard, the lifecycle reporter.
- Found while reading, now in the spec:
  - Issue 2141's own comment (typing must not take the terminal's size) is answered by the approved
    transport: `line` and `key` are control frames, and only data frames, `resize` and `take` reach the
    size holder. SC2.17 asserts it.
  - R8.6's single look at Claude Code's box can land inside a redraw (about 40% of PTY pieces end in
    one): C1 makes it look between redraws, for up to a second.
  - Stop must not write Esc into the account dialog (#2146): C2. A second Esc at an idle Claude Code
    opens its rewind list, unseen: C3.
  - Under the view, a terminal connection that gave up after six tries has no way back on a phone (its
    Refresh button is covered). Spec detail 2.
  - Claude Code records a long delivered message inside `<pasted_content>` tags. R8.6 writes every long
    or multi-line line as a paste, so a long dictated prompt may reach the model as pasted text. To be
    measured (open question 2).
