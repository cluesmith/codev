/**
 * Spec 2136, phase 1: the conversation view's setting (R2.3, R13.5), its store and its route.
 * Driven directly with an in-memory global.db built from the shipped schema.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import http from 'node:http';
import { Readable } from 'node:stream';
import Database from 'better-sqlite3';
import { GLOBAL_SCHEMA } from '../../../db/schema.js';
import {
  CONVERSATION_VIEW_SETTING_CHANGED,
  ConversationViewSettingStore,
  handleConversationViewSetting,
  isConversationViewOn,
  parseSettingBody,
} from '../setting.js';

const NOW = 1_800_000_000_000;

let db: Database.Database;
let setting: ConversationViewSettingStore;

beforeEach(() => {
  db = new Database(':memory:');
  db.exec(GLOBAL_SCHEMA);
  setting = new ConversationViewSettingStore(() => db, () => NOW);
});

function rows(): unknown[] {
  return db.prepare('SELECT key, value, updated_at FROM owner_settings').all();
}

function makeReq(method: string, body?: string): http.IncomingMessage {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(body)]) as unknown as http.IncomingMessage;
  req.method = method;
  req.url = '/api/conversation-view/setting';
  req.headers = { host: 'localhost:4100' };
  return req;
}

interface Captured { status: number; headers: Record<string, string>; body: unknown }

async function call(method: string, body?: string, store: ConversationViewSettingStore = setting) {
  const broadcastNotification = vi.fn();
  const log = vi.fn();
  const captured: Captured = { status: 0, headers: {}, body: undefined };
  const res = {
    writeHead: vi.fn((status: number, headers: Record<string, string> = {}) => {
      captured.status = status;
      captured.headers = headers;
    }),
    // An oversized body is refused by `refuseOversizedBody`, which writes its answer, then ends.
    write: vi.fn((data: string) => {
      captured.body = JSON.parse(data);
      return true;
    }),
    end: vi.fn((data?: string) => {
      if (data !== undefined) captured.body = JSON.parse(data);
    }),
  } as unknown as http.ServerResponse;
  await handleConversationViewSetting(makeReq(method, body), res, { broadcastNotification, log, setting: store });
  return { ...captured, broadcastNotification, log };
}

describe('ConversationViewSettingStore', () => {
  it('reads off when there is no row, and writes nothing to do so', () => {
    expect(setting.get()).toBe('off');
    expect(rows()).toEqual([]);
  });

  it('writes one row on a change, and keeps the value in memory', () => {
    expect(setting.set('on')).toBe(true);
    expect(rows()).toEqual([{ key: 'conversation-view', value: 'on', updated_at: NOW }]);
    expect(setting.get()).toBe('on');
    expect(setting.set('off')).toBe(true);
    expect(rows()).toEqual([{ key: 'conversation-view', value: 'off', updated_at: NOW }]);
    expect(new ConversationViewSettingStore(() => db).get()).toBe('off');
  });

  it('reads a value another store wrote', () => {
    new ConversationViewSettingStore(() => db).set('on');
    expect(setting.get()).toBe('on');
  });

  it('writes nothing and raises nothing when set to the value it holds', () => {
    const changed = vi.fn();
    setting.on(CONVERSATION_VIEW_SETTING_CHANGED, changed);
    expect(setting.set('off')).toBe(false);
    expect(rows()).toEqual([]);
    setting.set('on');
    expect(setting.set('on')).toBe(false);
    expect(changed.mock.calls).toEqual([['on']]);
  });

  it('refuses to read a row it did not write, rather than reading it as off', () => {
    db.prepare("INSERT INTO owner_settings (key, value, updated_at) VALUES ('conversation-view', 'maybe', 1)").run();
    expect(() => setting.get()).toThrow(/unknown conversation-view value/);
  });

  it('throws when the table cannot be read', () => {
    db.exec('DROP TABLE owner_settings');
    expect(() => setting.get()).toThrow();
  });
});

describe('isConversationViewOn', () => {
  it('follows the setting', () => {
    const log = vi.fn();
    expect(isConversationViewOn(log, setting)).toBe(false);
    setting.set('on');
    expect(isConversationViewOn(log, setting)).toBe(true);
    expect(log).not.toHaveBeenCalled();
  });

  it('treats an unreadable setting as off, and says so', () => {
    db.exec('DROP TABLE owner_settings');
    const log = vi.fn();
    expect(isConversationViewOn(log, setting)).toBe(false);
    expect(log).toHaveBeenCalledWith('WARN', expect.stringContaining('could not be read'));
    expect(isConversationViewOn(log, setting)).toBe(false);
    expect(log).toHaveBeenCalledTimes(1);
  });
});

describe('parseSettingBody', () => {
  it.each([
    [{ conversationView: 'on' }, { conversationView: 'on' }],
    [{ conversationView: 'off' }, { conversationView: 'off' }],
  ])('accepts %j', (body, expected) => {
    expect(parseSettingBody(body)).toEqual(expected);
  });

  it.each([
    ['another value', { conversationView: 'yes' }],
    ['a boolean', { conversationView: true }],
    ['an extra key', { conversationView: 'on', other: 1 }],
    ['no key', {}],
    ['an array', [{ conversationView: 'on' }]],
    ['null', null],
    ['a string', 'on'],
  ])('refuses %s', (_label, body) => {
    expect(parseSettingBody(body)).toBeNull();
  });
});

describe('handleConversationViewSetting', () => {
  it('GET answers off with no row', async () => {
    const res = await call('GET');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ conversationView: 'off' });
  });

  it('PUT on writes, answers and broadcasts once; PUT off does the same', async () => {
    const on = await call('PUT', JSON.stringify({ conversationView: 'on' }));
    expect(on.status).toBe(200);
    expect(on.body).toEqual({ conversationView: 'on' });
    expect(on.broadcastNotification).toHaveBeenCalledTimes(1);
    const [notification] = on.broadcastNotification.mock.calls[0];
    expect(notification).toMatchObject({ type: 'conversation-view-setting' });
    expect(JSON.parse(notification.body)).toEqual({ conversationView: 'on' });
    expect((await call('GET')).body).toEqual({ conversationView: 'on' });

    const off = await call('PUT', JSON.stringify({ conversationView: 'off' }));
    expect(off.body).toEqual({ conversationView: 'off' });
    expect(JSON.parse(off.broadcastNotification.mock.calls[0][0].body)).toEqual({ conversationView: 'off' });
  });

  it('PUT of the value already held answers it and broadcasts nothing', async () => {
    const res = await call('PUT', JSON.stringify({ conversationView: 'off' }));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ conversationView: 'off' });
    expect(res.broadcastNotification).not.toHaveBeenCalled();
  });

  it.each([
    ['no body', undefined, 'INVALID_JSON'],
    ['invalid JSON', '{on', 'INVALID_JSON'],
    ['another value', JSON.stringify({ conversationView: 'auto' }), 'INVALID_SETTING'],
    ['an extra key', JSON.stringify({ conversationView: 'on', scope: 'all' }), 'INVALID_SETTING'],
  ])('PUT with %s is a 400 that changes nothing', async (_label, body, code) => {
    const res = await call('PUT', body);
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: code });
    expect(res.broadcastNotification).not.toHaveBeenCalled();
    expect(rows()).toEqual([]);
  });

  it('PUT with a body over 1 KB is a 413', async () => {
    const res = await call('PUT', JSON.stringify({ conversationView: 'on', pad: 'x'.repeat(2048) }));
    expect(res.status).toBe(413);
    expect(res.headers).toMatchObject({ Connection: 'close' });
    expect(res.body).toEqual({ error: 'BODY_TOO_LARGE' });
    expect(rows()).toEqual([]);
  });

  it.each([['POST'], ['DELETE'], ['PATCH']])('%s is a 405 naming GET and PUT', async (method) => {
    const res = await call(method, JSON.stringify({ conversationView: 'on' }));
    expect(res.status).toBe(405);
    expect(res.headers).toMatchObject({ Allow: 'GET, PUT' });
    expect(rows()).toEqual([]);
  });

  it('GET of an unreadable setting is a 500, never off', async () => {
    db.exec('DROP TABLE owner_settings');
    const res = await call('GET');
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'SETTING_UNREADABLE' });
    expect(res.log).toHaveBeenCalledWith('ERROR', expect.stringContaining('could not be read'));
  });

  it('PUT that cannot be written is a 500 and broadcasts nothing', async () => {
    setting.get();
    db.exec('DROP TABLE owner_settings');
    const res = await call('PUT', JSON.stringify({ conversationView: 'on' }));
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'SETTING_UNWRITABLE' });
    expect(res.broadcastNotification).not.toHaveBeenCalled();
    expect(setting.get()).toBe('off');
  });
});
