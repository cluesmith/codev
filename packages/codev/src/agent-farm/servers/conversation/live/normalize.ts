/**
 * The swap's comparison (Spec 2136, R6.8): a recorded text block replaces the live card when its text,
 * normalised, starts with the card's first 200 normalised characters.
 *
 * The record holds markdown; the screen holds what Claude Code drew from it: no `**`, no backticks, no
 * fences, a table drawn with box characters, list markers and headings drawn its own way. Normalising
 * removes the difference: fence lines (with their language names) are dropped, and every run of
 * characters that is neither a letter nor a digit (whitespace, markdown markers, box drawing, table
 * pipes, punctuation) becomes one space. Both sides go through the same function, so whatever it
 * removes, it removes from both.
 */

/** How many normalised characters of the card the recorded text must start with (R6.8). */
export const SWAP_PREFIX_CHARS = 200;

const FENCE_LINE = /^\s*(?:```|~~~)/;

/** `text` normalised for the swap's comparison. */
export function normalizeForSwap(text: string): string {
  return text
    .split('\n')
    .filter(line => !FENCE_LINE.test(line))
    .join('\n')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** The part of a card's text the recorded text must start with: its first 200 normalised characters. */
export function swapKey(cardText: string): string {
  return [...normalizeForSwap(cardText)].slice(0, SWAP_PREFIX_CHARS).join('');
}

/**
 * Whether recorded text `recorded` is the card's reply: it starts with `key`. A key cut inside a word
 * (the card's last row drawn up to part of a word) still matches the whole word.
 */
export function matchesCard(recorded: string, key: string): boolean {
  if (key === '') return false;
  return normalizeForSwap(recorded).startsWith(key);
}
