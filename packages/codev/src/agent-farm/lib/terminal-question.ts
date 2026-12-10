/**
 * A yes/no question asked of the person at the terminal, for commands that change something
 * only on their word (Spec 2104: `afx workspace cutover`, the trust offer).
 */

import { createInterface } from 'node:readline';

/** Whether a person can answer: stdin and stdout are both terminals. */
export function isInteractiveTerminal(): boolean {
  return process.stdin.isTTY === true && process.stdout.isTTY === true;
}

/** Asks `question` on the terminal and returns the answer as typed. */
export function askOnTerminal(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer);
    });
  });
}
