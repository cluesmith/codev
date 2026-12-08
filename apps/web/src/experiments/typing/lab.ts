/**
 * Experiment 2116: the hook the measurement harness reads (`?typinglab=1` only). EXPERIMENT CODE.
 *
 * It exposes each mounted terminal's xterm instance and, when B is on, its predictor, so the
 * harness can time paints in the page. It sends nothing and stores nothing.
 */
import type { Terminal as XTerm } from '@xterm/xterm';
import type { LocalEcho } from './localEcho.js';

export interface LabTerminal {
  wsPath: string;
  term: XTerm;
  echo: LocalEcho | null;
  /** Keys typed into the terminal while its socket was not open (today's silent drop). */
  droppedKeys: () => number;
}

export interface TypingLab {
  terminals: Map<string, LabTerminal>;
}

declare global {
  interface Window {
    __typingLab?: TypingLab;
  }
}

export function registerLabTerminal(entry: LabTerminal): () => void {
  const lab = (window.__typingLab ??= { terminals: new Map() });
  lab.terminals.set(entry.wsPath, entry);
  return () => {
    if (lab.terminals.get(entry.wsPath) === entry) lab.terminals.delete(entry.wsPath);
  };
}
