# #2462 PR review, round 1

- **Codex — dashboard workflow (REQUEST_CHANGES).** Accepted the evidence requirement but not the interim dispatch target. The architect instructed one dispatch *on the gate head*. Porch has not established that head; another review iteration and the gate record can move it. The local isolated Playwright run is separate evidence, not a substitute. After Porch establishes the gate, dispatch once on that head and provide the run link with the gate evidence (and on the PR without changing its head).
- **Claude — missing answer number and stale CLI wording (APPROVE).** Addressed. The item/request command now asks for a missing number directly; list hints distinguish follow-up news and mention both tracked topic types.
- **Claude — message length.** The same follow-up metadata and reply bounds stay in force; the composed inbox message is below the ceiling. Added a boundary test for maximal multibyte text and dense reply quoting so a future limits change cannot silently break it.
- **Claude — refusal logging.** Follow-up news uses the existing answer refuser, without logging post text.
- **Claude — History wording.** Both protocol copies now distinguish workspace page History (items and requests) from ended follow-ups in CLI history. No new page History kind was required by the issue.
- **Claude — workspace key comparison.** The due sweep now explicitly compares both sources through the existing workspace-key function.
