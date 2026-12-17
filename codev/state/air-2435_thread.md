# air-2435 thread

## 2026-12-17: implement

Issue #2435: the `decisions` read between Towers also carries each item's `kind`, `recommended` and `impact`.

- Rules: the three fields are `optional` in `PEER_READ_RULES` (as #2191's `needsInput`), so a page from a
  Tower without them still checks. The asker's check already drops a field it does not know, and has since
  the reads arrived (Spec 2125), so an older Tower takes a newer page and drops the three. No protocol version
  change. Both directions have a test; the older reader is the real `validateReadPage` loaded with the rules
  less the three fields (`vi.doMock` of codev-types).
- `recommended`: the parser marks the first option recommended on every kind, so an information item's
  `seen` would read as recommended. The projection gives it only on the kinds the Decisions tab badges one on
  (`decision`, `operational`); a test holds that to the tab's own `recommends()`.
- `impact`: the first unfenced `- **Impact:**` bullet of `bodyMarkdown` (and its continuation lines), as plain
  text (`servers/decisions/impact.ts`), cut to its own bound of 500 code points.
- `afx machine attention` prints `recommended:` and `impact:` lines under each item, with or without `--tower`.
- Fixtures: the long-item fixture now carries an Impact at the bound, so the existing paging tests run with it.
- Not run: a trial Tower. The two-Tower e2e (`peer-reads.e2e.test.ts`) is updated to assert the printed lines.

## 2026-12-17: PR

- PR #2436 open. Porch's checks: build and the whole codev unit suite pass (the first run failed once on
  `skill-refresh.test.ts`: the afx skill edit needed `generate-skill-hashes`, now committed).
- Ran `peer-reads.e2e.test.ts` (14/14) and `peer-coordinator-walkthrough.e2e.test.ts` (8/8), two built
  Towers on the stand-in relay: the CLI prints `recommended:` and `impact:` under the item from another Tower.
- CMAP not run: quota is the priority, and the codex lane is not launched here without a word. Will run on request.

## 2026-12-17: consultation (codex and gemini lanes, on the architect's word; no claude lane)

- Both REQUEST_CHANGES, the same real fault: `impactText` took every indented line after the Impact bullet,
  so a nested list item, an indented sibling bullet, an indented reference definition or a 4+-space fence could
  cross inside `impact`; and the inline-link regex stopped at the first `)`, leaving part of an address (balanced
  parentheses, `<…>` destinations, titles, brackets or an image inside the words).
- Fixed: the Impact ends at any line that starts another block; link destinations are scanned as CommonMark reads
  them; brackets go after the addresses. Gemini's minor point fixed too: a recommended word with nothing left once
  cleaned reads null, and the renderer never prints an empty one.
- Both answered no on the second question: ESC, CSI, OSC, C1 and the bidi controls are removed by the projection
  (both paths, the local one included) and refused by the asker. A test now shows it, and the refusal of a forged page.

## 2026-12-17: approved

- Main merged in (no conflicts) and skill hashes regenerated; gate head 00220b5, all 11 CI checks green on the
  first run. The owner approved PR #2436 on that head through the Attention page; the architect relayed it, and I
  recorded the gate with `porch approve`. Next: porch's final record, `codev check pr` CLEAR, merge.
