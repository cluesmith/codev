// Experiment 2122: deciding what an interrupt left behind. EXPERIMENT CODE.
//
// Stopped before any output, Claude Code (2.1.339) writes no marker and puts the prompt back in its
// own input box, which is hidden behind the wrapper. The page cannot tell that from the transcript in
// time (its writes lag by up to 1.24 s, measured), so it reads what Claude Code shows: the input box
// is the last screen row that starts with the prompt sign.

const PROMPT_SIGN = '❯';

/** Whether Claude Code's input box, on these screen rows, begins with the first line of `text`. */
export function composerHolds(rows: string[], text: string): boolean {
  const row = [...rows].reverse().find((r) => r.startsWith(PROMPT_SIGN));
  if (row === undefined) return false;
  const shown = row.slice(PROMPT_SIGN.length).replace(/\s+/g, ' ').trim();
  const want = text.split('\n')[0].replace(/\s+/g, ' ').trim();
  if (!shown || !want) return false;
  // The row may be cut at the terminal's width; compare what both have, at least 8 characters
  // (or the whole line when it is shorter).
  const n = Math.min(shown.length, want.length);
  if (n < Math.min(8, want.length)) return false;
  return shown.slice(0, n) === want.slice(0, n);
}
