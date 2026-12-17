/**
 * Spec 2136, plan phase 7: the page's calls to Tower for the view: relative to the page, with the key in
 * a header, and every answer that is not what was asked for an error, never a value (R2.7, R3.6).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CONVERSATION_WINDOW_ITEMS } from '@cluesmith/codev-types';
import {
  conversationStreamUrl,
  fetchConversationSetting,
  fetchEarlier,
  putConversationSetting,
  settingOf,
} from '../../src/conversation/api.js';

let fetchMock: ReturnType<typeof vi.fn>;

function answer(status: number, body: unknown): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  (window as unknown as { __CODEV_TOWER_KEY__?: string }).__CODEV_TOWER_KEY__ = 'key-2';
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete (window as unknown as { __CODEV_TOWER_KEY__?: string }).__CODEV_TOWER_KEY__;
});

describe('the setting', () => {
  it('is read relative to the page, with the key', async () => {
    fetchMock.mockResolvedValueOnce(answer(200, { conversationView: 'on' }));
    expect(await fetchConversationSetting()).toBe('on');
    expect(fetchMock).toHaveBeenCalledWith('./api/conversation-view/setting', { headers: { 'codev-tower-key': 'key-2' } });
  });

  it("is read from another base when given one, a workspace's on a page that reads one workspace", async () => {
    fetchMock.mockResolvedValueOnce(answer(200, { conversationView: 'off' }));
    expect(await fetchConversationSetting('https://cloud.example.com/t/one/workspace/abc/')).toBe('off');
    expect(fetchMock).toHaveBeenCalledWith('https://cloud.example.com/t/one/workspace/abc/api/conversation-view/setting', { headers: { 'codev-tower-key': 'key-2' } });
  });

  it('its parser takes a setting and nothing else', () => {
    expect(settingOf({ conversationView: 'on' })).toBe('on');
    expect(settingOf({ conversationView: 'off' })).toBe('off');
    for (const body of [null, 'on', {}, { conversationView: 'maybe' }]) expect(settingOf(body)).toBeNull();
  });

  it('a refusal or an answer that is not a setting is an error', async () => {
    fetchMock.mockResolvedValueOnce(answer(503, {}));
    await expect(fetchConversationSetting()).rejects.toThrow('Reading the conversation view setting: Tower answered 503');
    fetchMock.mockResolvedValueOnce(answer(200, { conversationView: 'maybe' }));
    await expect(fetchConversationSetting()).rejects.toThrow("Tower's answer is not a setting");
    fetchMock.mockResolvedValueOnce(answer(200, null));
    await expect(fetchConversationSetting()).rejects.toThrow("Tower's answer is not a setting");
  });

  it('is written as exactly its body, and the value Tower answers with is the result', async () => {
    fetchMock.mockResolvedValueOnce(answer(200, { conversationView: 'off' }));
    expect(await putConversationSetting('off')).toBe('off');
    expect(fetchMock).toHaveBeenCalledWith('./api/conversation-view/setting', {
      method: 'PUT',
      headers: { 'codev-tower-key': 'key-2', 'Content-Type': 'application/json' },
      body: '{"conversationView":"off"}',
    });
  });

  it('a write Tower refused is an error naming the change', async () => {
    fetchMock.mockResolvedValueOnce(answer(400, { error: 'conversationView must be on or off' }));
    await expect(putConversationSetting('on')).rejects.toThrow('Turning the conversation view on: Tower answered 400');
  });
});

describe('a page back ("Show earlier")', () => {
  it('asks for one window before the cursor and returns the page', async () => {
    const page = { entries: [], cursor: 'p0', hasEarlier: false };
    fetchMock.mockResolvedValueOnce(answer(200, page));
    expect(await fetchEarlier('a/b', 'p 4')).toEqual({ kind: 'page', page });
    expect(fetchMock.mock.calls[0][0]).toBe(`./api/conversation/a%2Fb/entries?before=p%204&limit=${CONVERSATION_WINDOW_ITEMS}`);
  });

  it('409 is a stale cursor; any other refusal or a body that is not a page is an error', async () => {
    fetchMock.mockResolvedValueOnce(answer(409, { error: 'cursor-stale' }));
    expect(await fetchEarlier('t', 'p4')).toEqual({ kind: 'stale' });
    fetchMock.mockResolvedValueOnce(answer(500, {}));
    await expect(fetchEarlier('t', 'p4')).rejects.toThrow('Reading earlier entries: Tower answered 500');
    fetchMock.mockResolvedValueOnce(answer(200, { entries: 'none' }));
    await expect(fetchEarlier('t', 'p4')).rejects.toThrow("Reading earlier entries: Tower's answer is not a page");
  });
});

describe('the stream URL', () => {
  it('is relative to the page, with the cursor when resuming', () => {
    expect(conversationStreamUrl('t 1', null)).toBe('./api/conversation/t%201/stream');
    expect(conversationStreamUrl('t 1', 'c/9')).toBe('./api/conversation/t%201/stream?after=c%2F9');
  });

  it("is under the workspace's base, on a page that is not its own (Spec 2294)", () => {
    expect(conversationStreamUrl('t 1', null, './workspace/L1dz/')).toBe('./workspace/L1dz/api/conversation/t%201/stream');
    expect(conversationStreamUrl('t 1', 'c/9', './workspace/L1dz/')).toBe('./workspace/L1dz/api/conversation/t%201/stream?after=c%2F9');
  });
});
