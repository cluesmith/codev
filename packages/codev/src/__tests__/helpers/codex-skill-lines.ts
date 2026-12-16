/**
 * Where a Codex copy of a Codev skill may differ from its Claude twin (issue #2419).
 *
 * The two copies are otherwise byte-identical. Where a skill shows what to type to use a
 * skill, Claude Code takes `/name` and Codex takes `$name`: Codex has no slash command
 * for a skill. On exactly the lines listed here, the Codex copy says `$name`. `/clear` is
 * the same in both harnesses, so it never appears here. Each line is keyed by its file's
 * path inside the skills folder.
 *
 * A `$name` must never go inside a double-quoted `afx send` argument: the shell expands it
 * and the line arrives empty.
 */
export const CODEX_ONLY_LINES: Readonly<Record<string, readonly string[]>> = {
  'arch-init/SKILL.md': [
    '              packaged:  $arch-save  ─────────────────┤  stops monitors, saves, clears,',
    '**`$arch-save` packages this whole loop**, and is the preferred path when the',
    '(`$arch-save file and spawn that issue`), which it writes into the banner as a',
  ],
  'arch-save/SKILL.md': [
    'description: Save an architect\'s state, clear its context, and re-init automatically — the packaged save→clear→re-init refresh cycle. Use when the owner directs a context refresh, or says "$arch-save", "save and clear", "refresh your context". Runs on the owner\'s direction; an architect does not invoke it autonomously mid-task. Counterpart to /arch-init, which recovers the state this writes.',
    '$arch-save                                  save, clear, re-init, then wait',
    '$arch-save file and spawn that issue        … and start on that first, unprompted',
    '$arch-save main file and spawn that issue   explicit name, then the next task',
    'relocated from "press `/clear`" to "invoke `$arch-save`", not removed. If the owner tells',
    'So `$arch-save` and `$arch-save main` behave exactly as they always have. The one',
    '(`$arch-save main main is stalled, look at it`) to disambiguate.',
    '- **No referents → no gloss.** `$arch-save review PR #1712` needs nothing; write the line',
  ],
  'porch/SKILL.md': [
    'The phase is marked `skipped` with the reason (keep it to one short line) and drops out of the plan; `porch status` keeps listing it, with the reason, after implement. Skipping the last unsettled phase advances to review. Completed phases cannot be skipped — use `porch rollback <id> implement` to redo implementation. If the skip crosses a context-refresh boundary, porch says so: run `$builder-refresh`, then `porch next`.',
  ],
};

/** A skill named the Codex way, `$name`; its name is the capture. */
export const CODEX_SKILL_MENTION = /\$([a-z][a-z0-9-]*)/g;

/**
 * A Codex copy of a skill file put back into its Claude form: on each listed line, every
 * `$name` becomes `/name`. Every other line is left as it is. So the result equals the
 * Claude copy only when the two differ on the listed lines alone, and only in that way.
 * Throws when a listed line does not appear exactly once, so a stale entry cannot pass.
 */
export function claudeFormOfCodexSkill(relativeFile: string, codexText: string): string {
  const listed = CODEX_ONLY_LINES[relativeFile] ?? [];
  const lines = codexText.split('\n');
  // A CRLF checkout (core.autocrlf on Windows) keeps the `\r`; only the comparison drops it.
  const bare = (line: string) => line.replace(/\r$/, '');
  for (const line of listed) {
    const found = lines.filter((candidate) => bare(candidate) === line).length;
    if (found !== 1) {
      throw new Error(`${relativeFile}: the listed Codex line appears ${found} times, not once: ${line}`);
    }
  }
  return lines
    .map((line) => (listed.includes(bare(line)) ? line.replace(CODEX_SKILL_MENTION, '/$1') : line))
    .join('\n');
}
