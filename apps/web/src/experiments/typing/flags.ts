/**
 * Experiment 2116 (instant typing): which prototype is on. EXPERIMENT CODE — not for shipping.
 *
 * Read from the page URL only, so nothing persists and the live dashboard is never affected:
 *   ?typing=a      candidate A, the local input line
 *   ?typing=b      candidate B, local echo
 *   ?typing=a,b    both
 *   &typinglab=1   expose the terminals to the measurement harness (window.__typingLab)
 */
export interface TypingFlags {
  a: boolean;
  b: boolean;
  lab: boolean;
}

export function readTypingFlags(search: string = window.location.search): TypingFlags {
  const params = new URLSearchParams(search);
  const tokens = new Set((params.get('typing') ?? '').split(/[,+\s]+/).filter(Boolean));
  return { a: tokens.has('a'), b: tokens.has('b'), lab: params.get('typinglab') === '1' };
}

export function anyTypingFlag(flags: TypingFlags): boolean {
  return flags.a || flags.b;
}
