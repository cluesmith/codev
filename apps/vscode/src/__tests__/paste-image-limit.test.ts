/**
 * Codev: Paste Image into Terminal and the paste limit (#2161).
 *
 * The command runs with the real SDK `TowerClient` over a stubbed `fetch`, so what is checked is
 * what a person reads in the terminal and whether anything left for Tower: an image over the limit
 * is refused before sending, with codev-types' message standing alone; one at the limit is sent
 * once and its path pasted.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PASTE_IMAGE_MAX_BYTES, pasteImageTooLargeMessage } from '@cluesmith/codev-types';
import { TowerClient } from '@cluesmith/codev-sdk/tower-client';

const clipboard = vi.hoisted(() => ({ bytes: new Uint8Array(0) }));

vi.mock('vscode', () => ({
  window: {
    showWarningMessage: vi.fn(),
    showInformationMessage: vi.fn(),
    showErrorMessage: vi.fn(),
  },
}));

vi.mock('../clipboard-image.js', () => ({
  readClipboardImage: vi.fn(async () => ({ kind: 'image', bytes: clipboard.bytes, mime: 'image/png' })),
}));

import { pasteImage } from '../commands/paste-image.js';
import type { ConnectionManager } from '../connection-manager.js';
import type { TerminalManager } from '../terminal-manager.js';

const STORED = '/scratch/codev-paste/paste-1.png';

function setup() {
  const fetchFn = vi.fn(async (_url: string, _init?: RequestInit) => ({
    ok: true,
    status: 200,
    json: async () => ({ path: STORED }),
    text: async () => JSON.stringify({ path: STORED }),
  }) as unknown as Response);
  const client = new TowerClient({ fetchFn: fetchFn as unknown as typeof fetch });
  const pty = { writeNotice: vi.fn(), handleInput: vi.fn() };
  const connection = {
    getClient: () => client,
    getState: () => 'connected',
    getWorkspacePath: () => '/home/ana/work/codev',
  } as unknown as ConnectionManager;
  const terminals = { getActiveManagedPty: () => pty } as unknown as TerminalManager;
  return { fetchFn, pty, run: () => pasteImage(connection, terminals) };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('Codev: Paste Image into Terminal and the paste limit', () => {
  it('an image over the limit: no request, and the terminal shows why', async () => {
    clipboard.bytes = new Uint8Array(PASTE_IMAGE_MAX_BYTES + 1);
    const { fetchFn, pty, run } = setup();

    await run();

    expect(fetchFn).not.toHaveBeenCalled();
    expect(pty.handleInput).not.toHaveBeenCalled();
    const shown = pty.writeNotice.mock.calls.map(([text]) => text as string);
    expect(shown.at(-1)).toBe(`\r\x1b[2K\x1b[31m[${pasteImageTooLargeMessage(PASTE_IMAGE_MAX_BYTES + 1)}]\x1b[0m\r\n`);
    expect(shown.at(-1)).toContain('[Image too large: 10.1 MB, and the limit is 10 MB]');
    expect(shown.join('')).not.toContain('undefined');
    expect(shown.join('')).not.toContain('Image upload failed');
  });

  it('an image at the limit: sent once, whole, and its path pasted', async () => {
    clipboard.bytes = new Uint8Array(PASTE_IMAGE_MAX_BYTES);
    const { fetchFn, pty, run } = setup();

    await run();

    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toContain('/api/paste-image');
    expect((init?.body as Uint8Array).byteLength).toBe(PASTE_IMAGE_MAX_BYTES);
    expect(pty.handleInput).toHaveBeenCalledWith(STORED);
    expect(pty.writeNotice.mock.calls.map(([text]) => text as string).join('')).not.toContain('Image too large');
  });
});
