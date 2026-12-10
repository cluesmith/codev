/**
 * Issue #2180: the Tower page's cloud indicator names a displaced connection in words, with the
 * Tower's own remedy text, and a flapping one as flapping. Runs the page's own renderCloudStatus
 * (and escapeHtml) from templates/tower.html against a stub element.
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
    ${source('renderCloudStatus')}
    renderCloudStatus(status);
  `);
  run(el, status);
  return el.innerHTML;
}

const base = { registered: true, uptime: null, towerName: 'scratch-2180' };

describe('issue #2180: the Tower page cloud indicator', () => {
  it('says another Tower took the registration, with the remedy in its title', () => {
    const notice = "Another Tower signed in with this registration and took its place, so this Tower stopped connecting. Run 'afx tower connect' again on the Tower that should keep the registration.";
    const out = render({ ...base, state: 'displaced', notice });
    expect(out).toContain('another Tower took this registration');
    expect(out).toContain('cloud-dot--red');
    expect(out).toContain('title="Another Tower signed in with this registration and took its place, so this Tower stopped connecting. Run &#39;afx tower connect&#39; again');
    expect(out).toContain('cloudConnect()');
  });

  it('says flapping, with the words in its title, while the link flaps', () => {
    const notice = 'The link is flapping: the service closed this Tower\'s connection within 60 s of sign-in 4 times in a row over 17 s.';
    const out = render({ ...base, state: 'disconnected', flapping: { closes: 4, since: '2026-12-10T07:52:38.140Z' }, notice });
    expect(out).toContain('flapping');
    expect(out).not.toContain('disconnected');
    expect(out).toContain('title="The link is flapping');
  });

  it('still says disconnected, with an empty title, from a Tower that sends no words', () => {
    const out = render({ ...base, state: 'disconnected' });
    expect(out).toContain('disconnected');
    expect(out).toContain('title=""');
  });
});
