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
    ${source('cloudClock')}
    ${source('cloudFlapNote')}
    ${source('renderCloudStatus')}
    renderCloudStatus(status);
  `);
  run(el, status);
  return el.innerHTML;
}

const base = { registered: true, uptime: null, towerName: 'scratch-2180' };

describe('issue #2180: the Tower page cloud indicator', () => {
  it('says another Tower took the registration and when this one tries again, with the remedy in its title', () => {
    const notice = "Another Tower signed in with this registration and took its place. This Tower tries again at 09:15 (in 15 min). To end it, connect one of them afresh ('afx tower connect' there) so each has its own registration, or stop the other Tower.";
    const nextAttemptAt = '2026-12-10T09:15:30.000Z';
    const at = new Date(nextAttemptAt);
    const clock = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
    const out = render({ ...base, state: 'displaced', nextAttemptAt, notice });
    expect(out).toContain(`another Tower took this registration; tries again at ${clock}`);
    expect(out).toContain('cloud-dot--red');
    expect(out).toContain('title="Another Tower signed in with this registration and took its place. This Tower tries again at 09:15 (in 15 min). To end it, connect one of them afresh');
    expect(out).toContain('cloudConnect()');
  });

  it('says only that another Tower took the registration when no retry time is served', () => {
    const out = render({ ...base, state: 'displaced', notice: 'Another Tower signed in with this registration.' });
    expect(out).toMatch(/another Tower took this registration\s*<button/);
    expect(out).not.toContain('tries again');
  });

  it('says flapping, with the words in its title, while the link flaps', () => {
    const notice = 'The link is flapping: the service closed this Tower\'s connection within 60 s of sign-in 4 times in a row over 17 s.';
    const out = render({ ...base, state: 'disconnected', flapping: { closes: 4, since: '2026-12-10T07:52:38.140Z' }, notice });
    expect(out).toContain(`flapping: dropped 4 times since ${clock('2026-12-10T07:52:38.140Z')}`);
    expect(out).not.toContain('disconnected');
    expect(out).toContain('title="The link is flapping');
  });

  /** `HH:MM` on this test's clock, as the page shows a time on the viewer's. */
  const clock = (iso: string) => {
    const at = new Date(iso);
    return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
  };
  const flapNotice = "The link is flapping: the service closed this Tower's connection within 60 s of sign-in 3 times in a row over 2 min, so it retries on a growing back-off; connected again for now.";
  const flapping = { closes: 3, since: '2026-12-10T09:58:12.000Z' };

  it('says connected with the flap on record, not plain green, while the link is up and flapping', () => {
    const out = render({ ...base, state: 'connected', uptime: 12_000, flapping, notice: flapNotice });
    expect(out).toContain('scratch-2180');
    expect(out).toContain(`<span class="cloud-flap">flapping: dropped 3 times since ${clock(flapping.since)}</span>`);
    expect(out).toContain('cloud-dot--yellow');
    expect(out).not.toContain('cloud-dot--green');
    expect(out).toContain('title="The link is flapping: the service closed this Tower&#39;s connection');
    expect(out).toContain('cloudDisconnect()');
  });

  it('says connecting with the flap on record while it signs in again', () => {
    const out = render({ ...base, state: 'connecting', flapping, notice: flapNotice });
    expect(out).toContain(`connecting... flapping: dropped 3 times since ${clock(flapping.since)}`);
    expect(out).toContain('title="The link is flapping');
  });

  it('stays plain green, with no title, while connected with nothing on record', () => {
    const out = render({ ...base, state: 'connected', uptime: 12_000, flapping: null, notice: null });
    expect(out).toContain('cloud-dot--green');
    expect(out).not.toContain('flapping');
    expect(out).not.toContain('title="null"');
    expect(out).toMatch(/<span class="cloud-status">/);
  });

  it('still says disconnected, with an empty title, from a Tower that sends no words', () => {
    const out = render({ ...base, state: 'disconnected' });
    expect(out).toContain('disconnected');
    expect(out).toContain('title=""');
  });
});
