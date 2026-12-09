/**
 * Spec 2104 (C6): runs `afx workspace cutover` on the pseudo-terminal spec-2104-cutover.test.ts
 * opens, with its real terminal check and question. Tower is stubbed: its address book lists
 * `<workspace>` as a copy, and a cutover request is written to `<marker>` instead of being sent.
 *
 * Usage: node --import tsx cutover-pty-driver.ts <workspace> <marker>
 */

import { writeFileSync } from 'node:fs';
import { workspaceCutover } from '../../commands/workspace-cutover.js';

const [workspace, marker] = process.argv.slice(2);
if (!workspace || !marker) throw new Error('usage: cutover-pty-driver.ts <workspace> <marker>');
const source = { towerId: 'tower-0001', towerSlug: 'studio-mac', hostname: 'studio.example.invalid' };

try {
  await workspaceCutover({ workspace }, {
    addressBook: async () => ({
      workspaces: [{ path: workspace, running: true, addressName: 'copied', agents: [], copyOf: { ...source, exportedAt: '2026-12-01T10:00:00.000Z' } }],
    }),
    cutover: async (request) => {
      writeFileSync(marker, JSON.stringify(request));
      return { ok: true, workspacePath: request.workspacePath, cutoverAt: '2026-12-08T09:30:00.000Z', source, messagesQueued: 1 };
    },
  });
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}
