# agy render-gate capture harness (#1474, #2015)

The tooling that produced the real agy fixtures in
`packages/codev/src/agent-farm/__tests__/fixtures/gate/agy-*.txt` (agy 1.1.13) and `agy15-*.txt`
(agy 1.5.20, Issue #2015), committed so that
re-measuring against a future agy starts from a script rather than from a PR description.
(Same intent as the Spec 1313 capture harness.) Almost nothing here runs in CI — the fixtures
are the committed artifact; this is how to regenerate them. The one exception is
`sanitize.py --selftest`, which `air-1474-sanitize-ordering.test.ts` runs on every build,
because its failure mode is committing someone's username.

## Requirements

- `agy` on PATH and **authenticated** — check with `agy --print "say OK"`. Unauthenticated,
  agy never reaches a composer and every capture is a sign-in screen.
- `node-pty`, resolvable from the repo: run with
  `NODE_PATH=$PWD/packages/codev/node_modules`.

## Capturing

Each state needs a **fresh** cwd, because agy's per-folder trust dialog is both the `trust`
fixture and the first thing every other state must click through.

```bash
export NODE_PATH=$PWD/packages/codev/node_modules
D=$(mktemp -d)
node codev/air-1474-captures/capture-agy.cjs idle /tmp/agy-idle.raw "$D"
```

States: `idle` · `baremarker` (shift+tab ×2 → the no-hint mode whose empty composer is a bare
`>`) · `draft` · `menu` (the slash menu, whose selection cursor is also `> ` in palette-12) ·
`trust` · `quoted` (submits a turn, so the transcript carries agy's `> <message>` echo).

The `agy-torn-echo.busy.txt` fixture is not captured directly — it is the `quoted` capture
**truncated mid-repaint**, which is the frame shape #1361 documents for the adopt seed. Cut it
at a byte offset where the composer row has not yet been repainted and the only `> ` row left
is the palette-4 turn echo.

## Sanitizing (required before committing)

```bash
python3 codev/air-1474-captures/sanitize.py /tmp/agy-idle.raw \
  packages/codev/src/agent-farm/__tests__/fixtures/gate/agy-idle.clean.txt
```

It scrubs any email-shaped string (#2015: it used to scrub one address you had to set by hand,
and checked only for that address, so forgetting to set it passed the check with the real
address in the file), the account tier agy 1.5.x prints beside it (`(Google AI <tier>)`), and
the cwd. Emails are matched only in the text between escape sequences, because agy writes the
address straight after an SGR whose final parameter the pattern would otherwise swallow.

The trust dialog wraps a long cwd onto a second line as a separate string, which the cwd
pattern cannot see. Capture `trust` in a short cwd (the 1.5.x one used a directory under the
worktree's ignored `tmp/`); the other states draw the cwd on one line.

It prints a `leaks=[]` line. A non-empty list is not merely a warning: the script refuses,
and **no output file is written at all** — every check runs before anything reaches the
filesystem, so a leaking capture cannot be sitting there for a careless `git add` to pick up.
(It did in the first version, which wrote first and checked second; PR #1491 review.)

Replacements are **same-length**, so the rendered screen is unchanged; no SGR attribute is ever
retouched, because the attributes are the measurement. A cwd shorter than the placeholder comes
back truncated (`/home/agent/p`) — that is expected and is not a leak.

Redaction covers `/tmp/…`, `/home/…` and `/Users/…`, the last so a macOS capture cannot pass
the check while carrying a username. The prefixes the scrubber rewrites and the prefixes the
leak check inspects are the same list; keep them that way if you add one.

Prove the refusal still works after touching any of it:

```bash
python3 codev/air-1474-captures/sanitize.py --selftest
```

## Geometry

Captures are 110×32, and the test replays them at the same size. Changing the geometry
invalidates the committed fixtures — the wrap points, and therefore the row indices the
cursor anchor compares against, move.

## Checking a new agy version

agy updates itself, and 1.1.x → 1.5.x moved the composer from palette to 24-bit colour. Before
adding a new colour to `AGY_PROFILE`, render every capture and compare the colour **and weight**
of the composer glyph with the slash-menu cursor, the trust option and the transcript echo. On
1.5.x the menu cursor is identical to the composer glyph (the cursor-row anchor separates it)
and the echo differs only by being bold (`notBold` separates it).

## What the fixtures encode

See the provenance table in `packages/codev/src/agent-farm/__tests__/fixtures/gate/README.md`.
The short version, 1.1.13: the marker glyph is palette-12 in every mode, the idle hint is
palette-8, typed text is default-fg, the transcript echo of a submitted turn is palette-4, and in
every settled state the cursor rests on the composer row. 1.5.20: the same shapes in 24-bit
colour (marker rgb(138,180,248) not bold, hint rgb(154,160,166)), with the echo in the marker's
colour but bold.
