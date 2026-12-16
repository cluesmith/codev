/**
 * Spec 2296: whether a trial Tower tells its Machine Manager of changes on the Attention page, in the machine
 * config of its scratch HOME. The suites that count what their Machine Manager receives turn it off before
 * the Tower starts, so no message of changes is among it. Replaces the whole file.
 */

import fs from 'node:fs';
import path from 'node:path';

export function writeAttentionChangesConfig(home: string, on: boolean): void {
  const config = path.join(home, '.codev', 'config.json');
  fs.mkdirSync(path.dirname(config), { recursive: true });
  fs.writeFileSync(config, JSON.stringify({ machineManager: { attentionChanges: on } }));
}
