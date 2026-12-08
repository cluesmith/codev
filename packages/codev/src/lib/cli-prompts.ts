/**
 * CLI prompt utilities
 * Extracted from init.ts and adopt.ts to eliminate duplication
 * (Maintenance Run 0004)
 */

import * as readline from 'node:readline';

/**
 * A readline interface on the terminal. Ctrl-C at its prompt ends the process
 * as Ctrl-C does anywhere else: left to itself, readline only closes, and the
 * command carries on (or exits 0) as if nobody had asked it to stop.
 */
function terminalInterface(): readline.Interface {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  rl.on('SIGINT', () => {
    rl.close();
    process.kill(process.pid, 'SIGINT');
  });
  return rl;
}

/**
 * Prompt user for text input
 * @param question - The question to display
 * @param defaultValue - Optional default value shown in brackets
 * @param options.signal - Withdraws the question: the prompt closes and resolves ''
 * @returns The user's input or the default value
 */
export async function prompt(
  question: string,
  defaultValue?: string,
  options: { signal?: AbortSignal } = {},
): Promise<string> {
  const rl = terminalInterface();

  return new Promise((resolve) => {
    const promptText = defaultValue ? `${question} [${defaultValue}]: ` : `${question}: `;
    const withdraw = () => {
      rl.close();
      process.stdout.write('\n');
      resolve('');
    };
    options.signal?.addEventListener('abort', withdraw, { once: true });
    rl.question(promptText, (answer) => {
      options.signal?.removeEventListener('abort', withdraw);
      rl.close();
      resolve(answer.trim() || defaultValue || '');
    });
  });
}

/**
 * Prompt for yes/no confirmation
 * @param question - The question to display
 * @param defaultYes - Whether 'yes' is the default (true) or 'no' is (false)
 * @returns true if user confirmed, false otherwise
 */
export async function confirm(question: string, defaultYes = true): Promise<boolean> {
  const rl = terminalInterface();

  return new Promise((resolve) => {
    const hint = defaultYes ? '[Y/n]' : '[y/N]';
    rl.question(`${question} ${hint}: `, (answer) => {
      rl.close();
      const normalized = answer.trim().toLowerCase();
      if (normalized === '') {
        resolve(defaultYes);
      } else {
        resolve(normalized === 'y' || normalized === 'yes');
      }
    });
  });
}
