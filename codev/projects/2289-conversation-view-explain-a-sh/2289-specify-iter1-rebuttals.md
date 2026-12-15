# Specify, round 1: answers to the reviews

Codex: COMMENT. Claude: REQUEST_CHANGES. Every point is answered; one suggestion (codex's cut) is declined.

## Claude, must fix

1. **`finish_reason` (R3.3).** Agreed, changed. A given value must be `"stop"`; absent or `null` is
   accepted. R3.3 says what is lost there (Tower cannot tell that an answer was cut). The sentence in
   Assumptions moved to References. SC10 now asks the documentation to recommend
   `reasoningEffort: "none"` for Inkling 2 Mini, with the reason.
2. **`PowerShell` and `Monitor` uncited.** Agreed, cited: Claude Code's tools reference, read today
   (`tool_input.command`, "with the same fields as the Bash tool"; Monitor's `command`, or `ws` "in place
   of `command`"). The rule stays by name, not by "has a string `command`": other tools use the word for
   something else (an editor's `view`), and would be offered a button that sends nonsense. R6.1 says what
   happens to a later shell tool: no button until it is named.
3. **Where the button stands for those two.** Agreed, stated in R6.1: they are drawn as today, the button
   stands under their Input, and what is sent is `command` alone.
4. **Direction of the shared table (R5.2).** Agreed, stated. The box keeps exactly its ten; the three new
   shapes are Tower's and apply to commands only. R5.2 says why the ten are not enough
   (`OPENAI_API_KEY=` is not one of them), and SC8 requires the box's own tests to pass unchanged.

## Claude, comments

- **Body cap.** Stated: 128 KB, answered `COMMAND_TOO_LONG`, with why a larger body can only be too long.
- **R1.3 departs from the sibling validator.** Said so in R1.3.
- **A typo in the block's name.** R1.1 now says it is not guarded, and the documentation covers it.
  Refusing unknown keys under `tower` would change its other settings, so that is left alone.
- **Re-asking a refusal that will repeat.** Deliberate; R6.2 now says why.
- **`BUSY`.** Kept. R4.3 now says what it buys: a ceiling on cost against a loop by mistake, not a guard
  against a person holding Tower's key.

## Codex

- **The framework cache's config.** Agreed, and it was worse than a wording gap. The cache is chosen by a
  project's `framework.source`, so reading the block as `tower`'s other settings are read would have let
  a repository supply it after all, against R1.2's own reason. The block is now read from
  `~/.codev/config.json` alone, and SC3 tests the cache and both project files.
- **Order of refusals.** Stated after R2.2's table.
- **Byte limits, and the encoded body.** Stated (R3.3, R2.2).
- **Literal values.** R5.2 now defines a secret name and a literal value exactly: quoting, white space,
  mixed references, option forms, percent-encoding. A name must *end* in the word, which keeps the rule
  simple and lets `MAX_TOKENS=…` and `--password-file …` through.
- **What is shared.** As Claude's 4.
- **Cut: live configuration.** Declined. Reading the file at each use holds nothing in memory, so it is
  less state than reading it once, and it spares a Tower restart, which interrupts every workspace on
  the machine. R1.5 now says nothing is remembered.
