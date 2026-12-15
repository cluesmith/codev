// Usage: node offline.mjs <worktree> <label>. A scratch Tower on 14191; main is `cat`.
import { spawn } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { createRequire } from 'node:module';
const [wt, label] = process.argv.slice(2);
const pkg = path.join(wt, 'packages/codev');
const { chromium } = createRequire(path.join(pkg, 'package.json'))('@playwright/test');
const port = 14191, base = `http://localhost:${port}`;
const scratch = fs.mkdtempSync(path.join(import.meta.dirname, 'run-'));
const dirs = Object.fromEntries(['farm', 'sock', 'usage'].map((d) => [d, path.join(scratch, d)]));
// Unix socket paths are short: keep the socket dir short.
dirs.sock = fs.mkdtempSync('/tmp/b2349-');
for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
const tower = spawn('node', ['dist/agent-farm/servers/tower-server.js', String(port)], { cwd: pkg, stdio: ['ignore', fs.openSync(path.join(scratch, 'tower.log'), 'w'), 'inherit'],
  env: { ...process.env, CODEV_AGENT_FARM_DIR: dirs.farm, SHELLPER_SOCKET_DIR: dirs.sock, CODEV_TOWER_MACHINE_MANAGER: 'off', CODEV_TOWER_USAGE_HOME: dirs.usage, CODEV_TEST_ISOLATION: '1' } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let browser, key, ws;
const api = async (method, url, body) => { const r = await fetch(url, { method, headers: { 'codev-tower-key': key, 'content-type': 'application/json' }, body: body && JSON.stringify(body) }); return { status: r.status, text: await r.text() }; };
try {
  for (let i = 0; ; i++) { try { await fetch(base); break; } catch { if (i > 100) throw new Error('no tower'); await sleep(200); } }
  key = fs.readFileSync(path.join(dirs.farm, 'local-key'), 'utf8').trim();
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'b2349-ws-')));
  fs.mkdirSync(path.join(root, '.codev')); fs.mkdirSync(path.join(root, 'codev/state'), { recursive: true });
  fs.writeFileSync(path.join(root, '.codev/config.json'), JSON.stringify({ shell: { architect: 'cat' } }));
  fs.writeFileSync(path.join(root, 'codev/state/pending-decisions.md'), '# Pending owner decisions\n\n## Open\n\n### main-3 · 2026-12-13 9:38 pm PT · Merge the onboarding scan fix?\n\n- **Problem:** the scan skipped accounts.\n\n**Your word:** `accept` / `rework`\n');
  ws = { root, url: `${base}/workspace/${Buffer.from(root).toString('base64url')}/` };
  browser = await chromium.launch();
  for (const [name, viewport] of [['phone', { width: 390, height: 844 }], ['desktop', { width: 1440, height: 900 }]]) {
    console.log(name, 'launch', (await api('POST', `${base}/api/launch`, { workspacePath: root })).status);
    console.log(name, 'shell', (await api('POST', `${ws.url}api/tabs/shell`, {})).status);
    console.log(name, 'close main', (await api('DELETE', `${ws.url}api/tabs/architect`)).status);
    const page = await browser.newPage({ viewport });
    await page.goto(ws.url);
    const tab = page.getByRole('tab', { name: /Attention/ });
    await tab.click();
    const show = async (when) => {
      const seen = await page.evaluate(() => ({
        selectedTabs: [...document.querySelectorAll('[role=tab][aria-selected=true]')].map((t) => t.textContent),
        attentionVisible: !!document.querySelector('.decisions-view')?.getClientRects().length,
        contentText: (document.querySelector('.tab-content, .mobile-content')?.innerText ?? '').replace(/\s+/g, ' ').slice(0, 90),
      }));
      console.log(`[${label}] ${name} ${when}: ${JSON.stringify(seen)}`);
      await page.screenshot({ path: path.join(import.meta.dirname, 'shots', `${label}-${name}-${when}.png`) });
    };
    await sleep(1500); await show('main-offline');
    await api('POST', `${base}/api/launch`, { workspacePath: root });
    await tab.click(); // the test's click, before the page's 1 s poll sees main
    await show('just-started');
    await sleep(4000); await show('4s-later');
    await page.close();
    await api('POST', `${base}/api/stop`, { workspacePath: root });
  }
  fs.rmSync(root, { recursive: true, force: true });
} finally {
  if (ws) await api('POST', `${base}/api/stop`, { workspacePath: ws.root }).catch(() => {});
  await browser?.close(); tower.kill('SIGTERM'); await sleep(1500);
  fs.rmSync(dirs.sock, { recursive: true, force: true });
}
