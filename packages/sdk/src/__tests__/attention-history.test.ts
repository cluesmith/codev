/** Spec 2303: the Attention history through the client: what it asks, and what it makes of each answer. */

import { describe, it, expect, vi } from 'vitest';
import { TowerClient } from '../tower-client.js';

function clientWith(status: number, body: string) {
  const urls: string[] = [];
  const fetchFn = vi.fn(async (url: string | URL | Request) => {
    urls.push(String(url));
    return { ok: status < 300, status, headers: new Headers(), text: async () => body } as unknown as Response;
  });
  return { client: new TowerClient({ port: 4100, getAuthKey: () => 'key', fetchFn: fetchFn as unknown as typeof fetch }), urls };
}

const ROUTE = 'http://localhost:4100/api/machine/attention-history';

describe('getAttentionHistory', () => {
  it('asks for everything with no query, and puts each part in its parameter', async () => {
    const { client, urls } = clientWith(200, JSON.stringify({ ok: true, entries: [], more: false }));
    expect(await client.getAttentionHistory()).toEqual({ kind: 'verdict', status: 200, verdict: { ok: true, entries: [], more: false } });
    await client.getAttentionHistory({ workspace: '/w/a b', id: 'web-1', since: '2026-12-01T00:00:00+02:00', limit: 50, open: true });
    expect(urls[0]).toBe(ROUTE);
    expect(Object.fromEntries(new URL(urls[1]).searchParams)).toEqual({
      workspace: '/w/a b', id: 'web-1', since: '2026-12-01T00:00:00+02:00', limit: '50', open: '1',
    });
  });

  it('keeps a refusal\'s code and message', async () => {
    const refusal = { ok: false, code: 'workspace-unknown', message: "Workspace 'x' not found." };
    const { client } = clientWith(404, JSON.stringify(refusal));
    expect(await client.getAttentionHistory({ workspace: 'x' })).toEqual({ kind: 'verdict', status: 404, verdict: refusal });
  });

  it.each([
    ['an older Tower\'s 404', 404, 'Not found'],
    ['the tunnel\'s refusal', 403, JSON.stringify({ error: 'NOT_OVER_TUNNEL', message: 'no' })],
    ['a body with no entries', 200, JSON.stringify({ ok: true })],
  ])('%s is unreadable, with its status', async (_name, status, body) => {
    const { client } = clientWith(status, body);
    expect(await client.getAttentionHistory()).toEqual({ kind: 'unreadable', status });
  });
});
