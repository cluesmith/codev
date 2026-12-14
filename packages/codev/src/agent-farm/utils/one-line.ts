import { normalizeRemoteBody } from '../peer/contract.js';

/**
 * `text` on one line for a person or an agent to read (Spec 2296): line breaks and runs of white space
 * become one space, control and invisible characters go, and past `max` characters it is cut, ending in
 * `…`. The cut never splits a character.
 */
export function oneLine(text: string, max: number): string {
  const line = normalizeRemoteBody(text).replace(/\s+/g, ' ').trim();
  const characters = [...line];
  return characters.length <= max ? line : `${characters.slice(0, max - 1).join('').trimEnd()}…`;
}
