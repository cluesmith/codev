/**
 * Issue #2193: the Tower page's cloud indicator offered only Connect for a registered Tower that
 * another Tower displaced, the service refused as rate limited, or whose link flapped, and Connect
 * opened the new-registration form. It now offers Try now, which retries this registration at once
 * (the body-less `POST /api/tunnel/connect`) and says how the try ended, beside Re-register…, the new
 * registration under its own name. Runs the page's own functions from templates/tower.html.
 */

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const html = fs.readFileSync(path.resolve(import.meta.dirname, '../../../templates/tower.html'), 'utf-8');

function source(name: string): string {
  const match = html.match(new RegExp(`function ${name}\\([^)]*\\)[\\s\\S]*?\\n    \\}`));
  if (!match) throw new Error(`${name} not found in tower.html`);
  return match[0];
}

/** Render a status with the page's own function; returns the indicator's HTML. */
function render(status: Record<string, unknown>): string {
  const el = { innerHTML: '' };
  const run = new Function('el', 'status', `
    const document = { getElementById: () => el };
    let lastCloudStatus = null;
    const cloudLoading = false;
    const noteCloudStateChange = () => {};
    const isCloudServed = () => false;
    const cloudSettling = () => false;
    const formatUptime = (ms) => String(ms);
    ${source('escapeHtml')}
    ${source('cloudClock')}
    ${source('cloudFlapNote')}
    ${source('renderCloudStatus')}
    renderCloudStatus(status);
  `);
  run(el, status);
  return el.innerHTML;
}

const TRY_NOW = /<button class="cloud-btn" onclick="cloudRetry\(\)"[^>]*>Try now<\/button>/;
const RE_REGISTER = /<button class="cloud-btn" onclick="cloudConnect\(\)"[^>]*>Re-register…<\/button>/;
const CONNECT = /<button class="cloud-btn" onclick="cloudConnect\(\)"[^>]*>Connect<\/button>/;

const registered = { registered: true, uptime: null, towerName: 'scratch-2193' };

describe('issue #2193: Try now on the Tower page', () => {
  it('offers Try now and, apart from it, Re-register… to a displaced Tower', () => {
    const out = render({ ...registered, state: 'displaced', nextAttemptAt: '2026-12-10T09:15:30.000Z', notice: 'Another Tower signed in.' });
    expect(out).toMatch(TRY_NOW);
    expect(out).toMatch(RE_REGISTER);
    expect(out).not.toMatch(CONNECT);
  });

  it('offers Try now while the service refuses sign-ins as rate limited', () => {
    const out = render({ ...registered, state: 'disconnected', lastFailure: 'auth rejected: rate_limited', notice: "The service is refusing this Tower's sign-ins for now (rate limited)." });
    expect(out).toMatch(TRY_NOW);
    expect(out).toMatch(RE_REGISTER);
    expect(out).not.toMatch(CONNECT);
  });

  it('offers Try now while the link flaps', () => {
    const out = render({ ...registered, state: 'disconnected', flapping: { closes: 3, since: '2026-12-10T09:58:12.000Z' }, notice: 'The link is flapping.' });
    expect(out).toMatch(TRY_NOW);
    expect(out).toMatch(RE_REGISTER);
  });

  it('offers only Connect, the registration, to a Tower that is not registered or was deregistered', () => {
    for (const status of [
      { registered: false, state: 'disconnected', uptime: null },
      { registered: false, state: 'deregistered', uptime: null, towerName: 'scratch-2193' },
    ]) {
      const out = render(status);
      expect(out).toMatch(CONNECT);
      expect(out).not.toContain('cloudRetry()');
    }
  });
});

/** Run the page's cloudRetry against a stubbed fetch; returns what it asked and what it showed. */
async function retry(answer: { status: number; body: Record<string, unknown> | null } | Error) {
  const calls: Array<{ url: string; init: Record<string, unknown> }> = [];
  const toasts: Array<[string, string | undefined]> = [];
  let refreshed = 0;
  const run = new Function('authFetch', 'showToast', 'refresh', `
    let cloudLoading = false;
    let lastCloudStatus = null;
    const renderCloudStatus = () => {};
    async ${source('cloudRetry')}
    return cloudRetry();
  `);
  await run(
    async (url: string, init: Record<string, unknown>) => {
      calls.push({ url, init });
      if (answer instanceof Error) throw answer;
      return {
        ok: answer.status < 400,
        status: answer.status,
        json: async () => {
          if (answer.body === null) throw new SyntaxError('Unexpected token < in JSON');
          return answer.body;
        },
      };
    },
    (message: string, type?: string) => toasts.push([message, type]),
    () => { refreshed++; },
  );
  return { calls, toasts, refreshed };
}

describe('issue #2193: Try now retries this registration and says how it ended', () => {
  it('posts the body-less connect, not a registration', async () => {
    const { calls, refreshed } = await retry({ status: 200, body: { success: true, tried: true, state: 'connected' } });
    expect(calls).toEqual([{ url: './api/tunnel/connect', init: { method: 'POST' } }]);
    expect(refreshed).toBe(1);
  });

  it('says connected when the try connected', async () => {
    const { toasts } = await retry({ status: 200, body: { success: true, tried: true, state: 'connected' } });
    expect(toasts).toEqual([['Connected to Codev Cloud', 'success']]);
  });

  it('says why it is still not connected when the try was refused', async () => {
    const { toasts } = await retry({ status: 200, body: { success: true, tried: true, state: 'disconnected', lastFailure: 'auth rejected: rate_limited' } });
    expect(toasts).toEqual([['Not connected: auth rejected: rate_limited', 'error']]);
  });

  it("gives the Tower's refusal in its words", async () => {
    const { toasts } = await retry({ status: 400, body: { success: false, error: "Not registered. Run 'afx tower connect'." } });
    expect(toasts).toEqual([["Could not try again: Not registered. Run 'afx tower connect'.", 'error']]);
  });

  it('says the status when a refusal is not JSON, not a parse error', async () => {
    const { toasts } = await retry({ status: 502, body: null });
    expect(toasts).toEqual([['Could not try again: HTTP 502', 'error']]);
  });

  it('says the try could not be made when the Tower does not answer', async () => {
    const { toasts } = await retry(new Error('Failed to fetch'));
    expect(toasts).toEqual([['Could not try again: Failed to fetch', 'error']]);
  });
});
