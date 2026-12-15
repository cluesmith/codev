// Starts one more listed workspace with one open item on the scratch Tower, once the test's own is up; stops it on SIGTERM.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const [port, farm] = process.argv.slice(2); const base = `http://localhost:${port}`;
const parent = path.join(os.homedir(), '.agent-farm', 'test-workspaces');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const root = fs.realpathSync(fs.mkdtempSync(path.join(parent, 'b2349-intruder-')));
fs.mkdirSync(path.join(root, '.codev')); fs.mkdirSync(path.join(root, 'codev/state'), { recursive: true });
fs.writeFileSync(path.join(root, '.codev/config.json'), JSON.stringify({ shell: { architect: 'bash' } }));
fs.writeFileSync(path.join(root, 'codev/state/pending-decisions.md'), '# Pending owner decisions\n\n## Open\n\n### main-9 · 2026-12-13 9:38 pm PT · Another workspace\'s item?\n\n- **Problem:** none.\n\n**Your word:** `accept` / `rework`\n');
let key; const post = (u) => fetch(base + u, { method: 'POST', headers: { 'codev-tower-key': key, 'content-type': 'application/json' }, body: JSON.stringify({ workspacePath: root }) });
const end = async () => { try { await post('/api/stop'); } catch {} fs.rmSync(root, { recursive: true, force: true }); process.exit(0); };
process.on('SIGTERM', end);
for (let i = 0; i < 300; i++) {
  try { key = fs.readFileSync(path.join(farm, 'local-key'), 'utf8').trim();
    const m = await (await fetch(base + '/api/machine', { headers: { 'codev-tower-key': key } })).json();
    if (m.workspaces.some((w) => w.path.includes('requests-e2e-') && w.openRequests?.responding > 0)) { console.log('intruder launch', (await post('/api/launch')).status); await sleep(60000); break; } } catch {}
  await sleep(200);
}
await end();
