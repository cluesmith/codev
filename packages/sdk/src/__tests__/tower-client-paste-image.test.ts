/**
 * `TowerClient.pasteImage` refuses an image over the paste limit before sending it (#2161).
 *
 * Tower's paste-image route refuses a larger body with 413 anyway; refusing it here means an
 * over-limit upload never travels, which matters through the cloud tunnel, where an over-limit
 * body still arriving fast can cost the tunnel session on older Node lines.
 */

import { describe, it, expect, vi } from 'vitest';
import { PASTE_IMAGE_MAX_BYTES, pasteImageTooLargeMessage } from '@cluesmith/codev-types';
import { TowerClient } from '../tower-client.js';
import { encodeWorkspacePath } from '../workspace.js';

const WORKSPACE = '/home/ana/work/codev';

function towerStoring(): { client: TowerClient; fetchFn: ReturnType<typeof vi.fn> } {
  const fetchFn = vi.fn(async (_url: string, _init?: RequestInit) => ({
    ok: true,
    status: 200,
    json: async () => ({ path: '/scratch/codev-paste/paste-1.png' }),
    text: async () => '{"path":"/scratch/codev-paste/paste-1.png"}',
  }) as unknown as Response);
  return { client: new TowerClient({ fetchFn: fetchFn as unknown as typeof fetch }), fetchFn };
}

describe('TowerClient.pasteImage and the paste limit', () => {
  it('makes no request for an image over the limit, and says why', async () => {
    const { client, fetchFn } = towerStoring();

    const result = await client.pasteImage(WORKSPACE, new Uint8Array(PASTE_IMAGE_MAX_BYTES + 1), 'image/png');

    expect(fetchFn).not.toHaveBeenCalled();
    expect(result.ok).toBe(false);
    expect(result.code).toBe('image-too-large');
    expect(result.error).toBe('Image too large: 10.1 MB, and the limit is 10 MB');
  });

  it('words its refusal as codev-types does, which the page and Tower use', async () => {
    const { client } = towerStoring();
    for (const bytes of [PASTE_IMAGE_MAX_BYTES + 1, 12 * 1024 * 1024, 40 * 1024 * 1024 + 123]) {
      const result = await client.pasteImage(WORKSPACE, new Uint8Array(bytes), 'image/png');
      expect(result.error).toBe(pasteImageTooLargeMessage(bytes));
    }
  });

  it('makes one request for an image exactly at the limit, carrying all of it', async () => {
    const { client, fetchFn } = towerStoring();

    const result = await client.pasteImage(WORKSPACE, new Uint8Array(PASTE_IMAGE_MAX_BYTES), 'image/png');

    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe(`http://localhost:4100/workspace/${encodeWorkspacePath(WORKSPACE)}/api/paste-image`);
    expect(init?.method).toBe('POST');
    expect((init?.body as ArrayBuffer).byteLength).toBe(PASTE_IMAGE_MAX_BYTES);
    expect(result).toEqual({ ok: true, path: '/scratch/codev-paste/paste-1.png' });
  });
});
