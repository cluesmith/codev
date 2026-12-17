/**
 * Spec 2136, phase 3: the conversation stream and entries routes on a scratch Tower (own HOME, state,
 * sockets and port; never the machine's own Tower). No real harness runs.
 *
 * One workspace's architects and builder are echo stubs that its `.codev/config.json` names as Claude
 * Code (`shell.architectHarness` and `shell.builderHarness`, the third tier of the mailbox's
 * identification, since a stub's command names no harness): `main`, a second architect added through
 * the API, and a builder terminal registered through `POST /api/terminals`, whose session comes from
 * its `.builder-session-id`. Beside them a shell, a second workspace configured for codex (whose view is read
 * since Spec 2410) and a third with a builder terminal running a stub named `agy` (a harness the view does
 * not read, identified by its command). Records
 * are invented and written under the scratch HOME's `.claude/projects/`; the architects' sessions are
 * reported through the lifecycle route with their launch identity, as the reporter does.
 *
 * Asserts SC1.4 (Tower half, with Spec 2410's Codex architect served) through `/api/state` and `hello`, `/api/state`'s harness with the setting
 * off (R2.4) and SC1.1's stream with it off, SC1.5 over the raw bytes of the stream and of every entries page, 409 for a stale cursor,
 * `reset` on truncation, session following within 2 s, and `resizeCount` served and unmoved by a stream.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ConversationEntriesPage, ConversationStreamEvent } from '@cluesmith/codev-types';
import { encodeClaudeProjectDir } from '../utils/claude-session-discovery.js';
import {
  cleanupAllTerminals,
  cleanupTestWorkspace,
  createShellTerminal,
  createTestWorkspace,
  encodeWorkspacePath,
  startTower,
  waitFor,
  type TowerHandle,
} from './helpers/tower-test-utils.js';

const MARKER_SESSION = 'f1e2d3c4-2136-4a5b-8c7d-0000000005c1';
const SECOND_SESSION = '7c0ffee0-2136-4a5b-8c7d-000000000002';
const NEXT_SESSION = '7c0ffee0-2136-4a5b-8c7d-000000000003';
const BUILDER_SESSION = '7c0ffee0-2136-4a5b-8c7d-0000000000b1';
const VERSION = '2.1.340';
const MARKER_FIXTURE = join(__dirname, '..', 'servers', 'conversation', '__tests__', 'fixtures', 'marker-record.jsonl');

const at = '2026-12-09T00:00:00.000Z';
const prompt = (n: number | string) => ({ type: 'user', uuid: `p-${n}`, timestamp: at, version: VERSION, message: { role: 'user', content: `Prompt ${n}` } });
const lines = (...entries: object[]) => entries.map(entry => `${JSON.stringify(entry)}\n`).join('');

interface StateAgent { name?: string; id?: string; terminalId?: string; harness?: string | null }
interface WorkspaceStateBody { architects: StateAgent[]; builders: StateAgent[]; utils: StateAgent[] }

describe('Spec 2136: the conversation stream (scratch Tower)', () => {
  let tower: TowerHandle;
  let home: string;
  let base: string;
  let claudeWs: string;
  let codexWs: string;
  let agyWs: string;
  let builderCwd: string;
  let mainTerminal: string;
  let secondTerminal: string;
  let builderTerminal: string;
  let shellTerminal: string;
  let codexTerminal: string;
  let agyTerminal: string;
  const controllers: AbortController[] = [];
  let towerLog = '';

  const wsBase = (ws: string): string => `${base}/workspace/${encodeWorkspacePath(ws)}`;
  const projectDir = (cwd: string): string => join(home, '.claude', 'projects', encodeClaudeProjectDir(cwd));

  function writeRecord(cwd: string, sessionId: string, text: string): string {
    mkdirSync(projectDir(cwd), { recursive: true });
    const path = join(projectDir(cwd), `${sessionId}.jsonl`);
    writeFileSync(path, text);
    return path;
  }

  /** A workspace whose architects run `<ws>/start-agent.sh`, an echo line, named as `harness`. */
  function stubWorkspace(harness: string): string {
    const ws = realpathSync(createTestWorkspace());
    const wrapper = join(ws, 'start-agent.sh');
    writeFileSync(wrapper, '#!/bin/sh\nstty raw -echo 2>/dev/null\nexec cat\n', { mode: 0o755 });
    writeFileSync(join(ws, '.codev', 'config.json'), JSON.stringify({
      shell: { architect: wrapper, architectHarness: harness, builder: 'bash', builderHarness: harness, shell: 'bash' },
    }));
    return ws;
  }

  async function activate(ws: string): Promise<void> {
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const res = await fetch(`${base}/api/workspaces/${encodeWorkspacePath(ws)}/activate`, { method: 'POST' });
      if (res.ok) return;
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    throw new Error(`could not activate ${ws}\nTower log (tail):\n${towerLog.slice(-3000)}`);
  }

  async function state(ws: string): Promise<WorkspaceStateBody> {
    const res = await fetch(`${wsBase(ws)}/api/state`);
    expect(res.ok).toBe(true);
    return (await res.json()) as WorkspaceStateBody;
  }

  async function setSetting(value: 'on' | 'off'): Promise<void> {
    const res = await fetch(`${base}/api/conversation-view/setting`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationView: value }),
    });
    expect(res.status).toBe(200);
  }

  async function reportSession(ws: string, name: string, sessionId: string, record: string): Promise<void> {
    const res = await fetch(`${base}/api/agent-lifecycle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agent: { kind: 'architect', workspacePath: ws, name }, sessionId, event: 'session-started', at: Date.now(), record }),
    });
    expect(res.status).toBe(204);
  }

  /** Open a stream and read it as the page does, keeping every byte. */
  async function openStream(ws: string, terminalId: string, after?: string) {
    const controller = new AbortController();
    controllers.push(controller);
    const query = after === undefined ? '' : `?after=${encodeURIComponent(after)}`;
    const res = await fetch(`${wsBase(ws)}/api/conversation/${terminalId}/stream${query}`, { signal: controller.signal });
    const stream = { status: res.status, raw: '', events: [] as ConversationStreamEvent[], ended: false, close: () => controller.abort() };
    if (res.body === null || res.status !== 200) {
      stream.ended = true;
      return stream;
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    void (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          const text = decoder.decode(value, { stream: true });
          stream.raw += text;
          buffer += text;
          for (let split = buffer.indexOf('\n\n'); split !== -1; split = buffer.indexOf('\n\n')) {
            const data = buffer.slice(0, split).split('\n').find(line => line.startsWith('data: '));
            buffer = buffer.slice(split + 2);
            if (data !== undefined) stream.events.push(JSON.parse(data.slice('data: '.length)) as ConversationStreamEvent);
          }
        }
      } catch {
        // aborted
      } finally {
        stream.ended = true;
      }
    })();
    return stream;
  }

  async function eventOf(stream: { events: ConversationStreamEvent[] }, match: (event: ConversationStreamEvent) => boolean, timeoutMs = 5000): Promise<ConversationStreamEvent> {
    let found: ConversationStreamEvent | undefined;
    const ok = await waitFor(async () => {
      found = stream.events.find(match);
      return found !== undefined;
    }, timeoutMs);
    if (!ok) throw new Error(`no matching event; got ${JSON.stringify(stream.events.map(event => event.type))}\nTower log (tail):\n${towerLog.slice(-3000)}`);
    return found!;
  }

  async function terminalInfo(terminalId: string): Promise<{ resizeCount: number; cols: number; rows: number }> {
    const res = await fetch(`${base}/api/terminals/${terminalId}`);
    expect(res.ok).toBe(true);
    return (await res.json()) as { resizeCount: number; cols: number; rows: number };
  }

  beforeAll(async () => {
    home = mkdtempSync(join(tmpdir(), 'spec-2136-stream-home-'));
    // Claude Code's directory is the scratch HOME's, whatever the environment running the tests names.
    // And Codex's (Spec 2410): its home is the scratch HOME's `.codex`.
    tower = await startTower(undefined, { HOME: home, CLAUDE_CONFIG_DIR: '', CODEX_HOME: '' }, { onOutput: chunk => { towerLog += chunk; } });
    base = `http://localhost:${tower.port}`;

    claudeWs = stubWorkspace('claude');
    codexWs = stubWorkspace('codex');
    agyWs = stubWorkspace('claude');
    await activate(claudeWs);
    await activate(codexWs);
    await activate(agyWs);

    const added = await fetch(`${base}/api/workspaces/${encodeWorkspacePath(claudeWs)}/architects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'second' }),
    });
    expect(added.ok).toBe(true);

    builderCwd = join(claudeWs, '.builders', 'spir-77');
    mkdirSync(builderCwd, { recursive: true });
    writeFileSync(join(builderCwd, '.builder-session-id'), `${BUILDER_SESSION}\n`);
    const builder = await fetch(`${base}/api/terminals`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        command: 'sh', args: ['-c', 'stty raw -echo 2>/dev/null; exec cat'], cwd: builderCwd, cols: 100, rows: 30,
        workspacePath: claudeWs, type: 'builder', roleId: 'spir-77', persistent: true,
      }),
    });
    expect(builder.status).toBe(201);
    builderTerminal = ((await builder.json()) as { id: string }).id;
    shellTerminal = (await createShellTerminal(tower.port, claudeWs)).terminalId;
    // Tower identifies a terminal's harness by its command first: a stub named `agy` is agy's.
    const agyCwd = join(agyWs, '.builders', 'agy-1');
    mkdirSync(agyCwd, { recursive: true });
    const agyStub = join(agyWs, 'agy');
    writeFileSync(agyStub, '#!/bin/sh\nstty raw -echo 2>/dev/null\nexec cat\n', { mode: 0o755 });
    const agyBuilder = await fetch(`${base}/api/terminals`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        command: agyStub, args: [], cwd: agyCwd, cols: 100, rows: 30, workspacePath: agyWs, type: 'builder', roleId: 'agy-1', persistent: true,
      }),
    });
    expect(agyBuilder.status).toBe(201);
    agyTerminal = ((await agyBuilder.json()) as { id: string }).id;

    const ready = await waitFor(async () => {
      const claude = await state(claudeWs);
      const codex = await state(codexWs);
      const agy = await state(agyWs);
      return claude.architects.length === 2 && codex.architects.length === 1 && agy.architects.length === 1;
    }, 30_000);
    if (!ready) throw new Error(`architects never came up.\nTower log (tail):\n${towerLog.slice(-4000)}`);
    const claude = await state(claudeWs);
    mainTerminal = claude.architects.find(a => a.name === 'main')!.terminalId!;
    secondTerminal = claude.architects.find(a => a.name === 'second')!.terminalId!;
    codexTerminal = (await state(codexWs)).architects[0].terminalId!;

    // The records: main's is the marker fixture; second's and the builder's are short.
    mkdirSync(projectDir(claudeWs), { recursive: true });
    copyFileSync(MARKER_FIXTURE, join(projectDir(claudeWs), `${MARKER_SESSION}.jsonl`));
    writeRecord(claudeWs, SECOND_SESSION, lines(prompt('second-1')));
    writeRecord(builderCwd, BUILDER_SESSION, lines(prompt('b-1'), prompt('b-2')));
  }, 120_000);

  afterAll(async () => {
    for (const controller of controllers) controller.abort();
    for (const ws of [claudeWs, codexWs, agyWs]) {
      if (ws) await fetch(`${base}/api/workspaces/${encodeWorkspacePath(ws)}/deactivate`, { method: 'POST' }).catch(() => {});
    }
    if (tower) {
      await cleanupAllTerminals(tower.port);
      await tower.stop();
    }
    for (const ws of [claudeWs, codexWs, agyWs]) if (ws) cleanupTestWorkspace(ws);
    if (home) rmSync(home, { recursive: true, force: true });
  });

  it('with the setting off, /api/state names each agent\'s harness (R2.4) and a stream says setting-off (SC1.1)', async () => {
    // Served with the setting off too (the architect's ruling of 2026-12-09, 12:21 UTC, over plan
    // point 3): the page offers "Turn on" only on Claude Code tabs.
    const claude = await state(claudeWs);
    expect(claude.architects.map(a => [a.name, a.harness]).sort()).toEqual([['main', 'claude'], ['second', 'claude']]);
    expect(claude.builders.map(b => [b.id, b.harness])).toEqual([['spir-77', 'claude']]);
    for (const shell of claude.utils) expect(shell).not.toHaveProperty('harness');
    expect((await state(codexWs)).architects.map(a => a.harness)).toEqual(['codex']);
    expect((await state(agyWs)).builders.map(b => [b.id, b.harness])).toEqual([['agy-1', 'agy']]);
    const stream = await openStream(claudeWs, mainTerminal);
    expect(await eventOf(stream, event => event.type === 'hello')).toEqual({
      type: 'hello', protocol: 1, supported: false, reason: 'setting-off', verified: false,
    });
    expect(await waitFor(async () => stream.ended, 5000)).toBe(true);
  });

  it('with it on, names Claude Code and Codex architects and builders, and the other harness (SC1.4; Spec 2410, R2.4)', async () => {
    await setSetting('on');
    const claude = await state(claudeWs);
    expect(claude.architects.map(a => [a.name, a.harness]).sort()).toEqual([['main', 'claude'], ['second', 'claude']]);
    expect(claude.builders.map(b => [b.id, b.harness])).toEqual([['spir-77', 'claude']]);
    for (const shell of claude.utils) expect(shell).not.toHaveProperty('harness');
    expect((await state(codexWs)).architects.map(a => a.harness)).toEqual(['codex']);
    expect((await state(agyWs)).builders.map(b => [b.id, b.harness])).toEqual([['agy-1', 'agy']]);

    const shell = await openStream(claudeWs, shellTerminal);
    expect(await eventOf(shell, event => event.type === 'hello')).toMatchObject({ supported: false, reason: 'not-an-agent' });
    // Spec 2410: a Codex architect is served; with no report yet, its session is not known.
    const codex = await openStream(codexWs, codexTerminal);
    expect(await eventOf(codex, event => event.type === 'hello')).toMatchObject({
      supported: true, agent: { kind: 'architect', id: 'main' },
    });
    expect(await eventOf(codex, event => event.type === 'session')).toMatchObject({ sessionId: null, recordFound: false });
    codex.close();
    const agy = await openStream(agyWs, agyTerminal);
    expect(await eventOf(agy, event => event.type === 'hello')).toMatchObject({
      supported: false, reason: 'not-claude-code', agent: { kind: 'builder', id: 'agy-1' },
    });
    // A terminal of another workspace, asked for under this one's base; and an id that is not one.
    expect((await openStream(codexWs, mainTerminal)).status).toBe(404);
    expect((await openStream(claudeWs, '%E0')).status).toBe(400);
  });

  it('streams and pages the marker record with nothing beyond the allowlist in any byte (SC1.5)', async () => {
    await reportSession(claudeWs, 'main', MARKER_SESSION, join(projectDir(claudeWs), `${MARKER_SESSION}.jsonl`));
    const stream = await openStream(claudeWs, mainTerminal);
    expect(await eventOf(stream, event => event.type === 'hello')).toMatchObject({ supported: true, agent: { kind: 'architect', id: 'main' } });
    expect(await eventOf(stream, event => event.type === 'session')).toMatchObject({ sessionId: MARKER_SESSION, recordFound: true });
    const window = await eventOf(stream, event => event.type === 'entries' && event.initial) as Extract<ConversationStreamEvent, { type: 'entries' }>;

    let sent = stream.raw;
    let cursor = window.earliest!;
    let hasEarlier = window.hasEarlier;
    while (hasEarlier) {
      const res = await fetch(`${wsBase(claudeWs)}/api/conversation/${mainTerminal}/entries?before=${encodeURIComponent(cursor)}`);
      expect(res.status).toBe(200);
      const raw = await res.text();
      sent += raw;
      const got = JSON.parse(raw) as ConversationEntriesPage;
      cursor = got.cursor;
      hasEarlier = got.hasEarlier;
    }
    const fixture = readFileSync(MARKER_FIXTURE, 'utf8');
    expect(sent.match(/XDROP-[A-Za-z0-9_-]*/g)).toBeNull();
    for (const marker of new Set(fixture.match(/XKEEP-[A-Za-z0-9_-]+/g))) expect(sent).toContain(marker);
    stream.close();
  });

  it('streams the second architect\'s and the builder\'s sessions', async () => {
    await reportSession(claudeWs, 'second', SECOND_SESSION, join(projectDir(claudeWs), `${SECOND_SESSION}.jsonl`));
    const second = await openStream(claudeWs, secondTerminal);
    expect(await eventOf(second, event => event.type === 'hello')).toMatchObject({ supported: true, agent: { kind: 'architect', id: 'second' }, version: VERSION });
    const secondWindow = await eventOf(second, event => event.type === 'entries');
    expect((secondWindow as { entries: Array<{ uuid: string }> }).entries.map(e => e.uuid)).toEqual(['p-second-1']);
    second.close();

    // No report for the builder: its session is the one its launch loop pinned.
    const builder = await openStream(claudeWs, builderTerminal);
    expect(await eventOf(builder, event => event.type === 'hello')).toMatchObject({ supported: true, agent: { kind: 'builder', id: 'spir-77' } });
    expect(await eventOf(builder, event => event.type === 'session')).toMatchObject({ sessionId: BUILDER_SESSION, recordFound: true });
    builder.close();
  });

  it('answers 409 for a stale cursor, and reset with a new window for a truncated record (SC1.17)', async () => {
    const stream = await openStream(claudeWs, builderTerminal);
    const window = await eventOf(stream, event => event.type === 'entries' && event.initial) as Extract<ConversationStreamEvent, { type: 'entries' }>;
    const stale = Buffer.from(JSON.stringify({ v: 1, s: NEXT_SESSION, d: '1', i: '1', o: 0 })).toString('base64url');
    const res = await fetch(`${wsBase(claudeWs)}/api/conversation/${builderTerminal}/entries?before=${stale}`);
    expect(res.status).toBe(409);

    writeFileSync(join(projectDir(builderCwd), `${BUILDER_SESSION}.jsonl`), lines(prompt('b-1')));
    expect(await eventOf(stream, event => event.type === 'reset')).toEqual({ type: 'reset', sessionId: BUILDER_SESSION, reason: 'shrunk' });
    const afterReset = (): ConversationStreamEvent[] => stream.events.slice(stream.events.findIndex(event => event.type === 'reset') + 1);
    expect(await waitFor(async () => afterReset().some(event => event.type === 'entries'), 5000)).toBe(true);
    const fresh = afterReset().find(event => event.type === 'entries');
    expect(fresh).toMatchObject({ initial: true });
    expect((fresh as { entries: Array<{ uuid: string }> }).entries.map(e => e.uuid)).toEqual(['p-b-1']);
    expect(window.entries.map(e => e.uuid)).toEqual(['p-b-1', 'p-b-2']);
    stream.close();
  });

  it('follows a new session within 2 s of its session-started report (SC1.9\'s mechanism)', async () => {
    const stream = await openStream(claudeWs, secondTerminal);
    await eventOf(stream, event => event.type === 'entries');
    const record = writeRecord(claudeWs, NEXT_SESSION, lines(prompt('next-1')));
    const started = Date.now();
    await reportSession(claudeWs, 'second', NEXT_SESSION, record);
    expect(await eventOf(stream, event => event.type === 'session' && event.sessionId === NEXT_SESSION, 2000)).toMatchObject({ recordFound: true });
    const window = await eventOf(stream, event => event.type === 'entries' && event.sessionId === NEXT_SESSION, 2000);
    expect(Date.now() - started).toBeLessThan(2000);
    expect((window as { entries: Array<{ uuid: string }> }).entries.map(e => e.uuid)).toEqual(['p-next-1']);

    appendFileSync(record, lines(prompt('next-2')));
    const tail = await eventOf(stream, event => event.type === 'entries' && !event.initial && event.sessionId === NEXT_SESSION);
    expect((tail as { entries: Array<{ uuid: string }> }).entries.map(e => e.uuid)).toEqual(['p-next-2']);
    stream.close();
  });

  it('serves resizeCount, which a stream does not move', async () => {
    const before = await terminalInfo(builderTerminal);
    expect(typeof before.resizeCount).toBe('number');
    const stream = await openStream(claudeWs, builderTerminal);
    await eventOf(stream, event => event.type === 'entries');
    stream.close();
    expect((await terminalInfo(builderTerminal)).resizeCount).toBe(before.resizeCount);
  });
});
