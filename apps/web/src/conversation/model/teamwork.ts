/**
 * The teamwork word on the state line while the agent works (Spec 2136, R7.1): "Coordinating · 12 s".
 *
 * One word per turn, chosen from the turn's start and the agent's id, so every page shows the same
 * word and it does not change while the turn lasts.
 */

/** R7.1's list: the owner's eight, then twelve more. None offensive, none that reads as an error. */
export const TEAMWORK_WORDS: readonly string[] = [
  'Coordinating',
  'Concurring',
  'Aligning',
  'Storming',
  'Norming',
  'Forming',
  'Performing',
  'Cooperating',
  'Collaborating',
  'Conferring',
  'Syncing',
  'Convening',
  'Harmonising',
  'Teaming up',
  'Huddling',
  'Rallying',
  'Pairing',
  'Partnering',
  'Liaising',
  'Brainstorming',
];

/** FNV-1a, 32 bits, over the string's UTF-16 code units: the same on every page. */
function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

/** The word for an agent's turn, from the agent's id and the turn's start (epoch ms). */
export function teamworkWord(agentId: string, turnStartMs: number): string {
  return TEAMWORK_WORDS[fnv1a(`${agentId}\u0000${turnStartMs}`) % TEAMWORK_WORDS.length];
}
