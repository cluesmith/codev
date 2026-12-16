/**
 * Issue #2396: read a JSON-lines log that another process may still be appending to.
 *
 * Only lines ended by a newline are taken. A last line without one is still being written: it is
 * left for the next read, so a wait that reads the log tries again instead of failing on half a
 * line. A missing file holds no lines. A complete line that is not JSON throws, naming the file.
 */

import fs from 'node:fs';

export function readCompleteJsonl<T>(file: string): T[] {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
  const complete = text.slice(0, text.lastIndexOf('\n') + 1);
  return complete.split('\n').filter((line) => line.trim() !== '').map((line) => {
    try {
      return JSON.parse(line) as T;
    } catch (err) {
      throw new Error(`${file}: a complete line is not JSON (${(err as Error).message}): ${line.slice(0, 200)}`);
    }
  });
}
