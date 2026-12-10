/**
 * An over-limit pasted image through the cloud tunnel (#2161).
 *
 * An over-limit pasted image is the one over-limit body a person produces by an ordinary action
 * (the page and the SDK now refuse it before sending; an older page, or any other client, still
 * can). It takes the tunnel's proxy path: the stand-in relay sends it down the real TunnelClient's
 * HTTP/2 session, and the client forwards it to a scratch Tower's paste-image route, which answers
 * 413 while the body is still arriving. On older Node lines an early answer to a body still
 * arriving fast is the shape that can cost the tunnel session, so: 10 in a row at 12 MiB and at
 * 40 MiB, sent fast and sent slow, then an ordinary GET and an ordinary POST on the same session;
 * and the same for an early 404 from a route that never reads the body.
 *
 * Before the fix in this file's commit, the tunnel client's local request closed under the rest
 * of the upload (Tower's refusal is complete, with `Connection: close`) and the tunnel stream
 * hung half-open for good. The fast cells and the early-404 guard run only where Node carries a
 * large body still arriving after an early answer (helpers/node-limits.ts: CI's current-Node
 * job); the slow paste cells everywhere. Set PASTE_OUT to a
 * file to have each case's numbers appended to it, with the tunnel client's local requests for a
 * stream that hangs.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import http from 'node:http';
import http2 from 'node:http2';
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TunnelClient } from '../lib/tunnel-client.js';
import { encodeReceiverAnswer } from '../peer/contract.js';
import { StandInRelay, type StandInTower } from './helpers/stand-in-relay.js';
import { startTower, encodeWorkspacePath, waitFor, type TowerHandle } from './helpers/tower-test-utils.js';
import { NODE_CARRIES_EARLY_ANSWERS } from './helpers/node-limits.js';

const MiB = 1024 * 1024;

let relay: StandInRelay;
let standIn: StandInTower;
let tower: TowerHandle;
let client: TunnelClient;
let workspace: string;
let output = '';

// The tunnel client's local requests, as it makes them (it runs in this process): what happened to
// each, for a stream that hangs.
const localRequests: string[] = [];
const realRequest = http.request;

beforeAll(async () => {
  workspace = mkdtempSync(join(tmpdir(), 'codev-2161-paste-'));
  tower = await startTower(undefined, undefined, { onOutput: (chunk) => { output += chunk; } });
  relay = new StandInRelay();
  await relay.start();
  standIn = relay.addTower({ account: relay.addAccount({ ownerId: 'usr_2161paste' }), slug: 'paste' });
  if (process.env.PASTE_OUT) (http as { request: typeof http.request }).request = ((...args: Parameters<typeof http.request>) => {
    const req = realRequest(...args);
    const events: string[] = [];
    const n = localRequests.push('') - 1;
    const note = (e: string) => { events.push(e); localRequests[n] = events.join(' '); };
    let written = 0;
    const write = req.write.bind(req);
    req.write = ((chunk: Buffer, ...rest: unknown[]) => { written += chunk?.length ?? 0; return (write as (...a: unknown[]) => boolean)(chunk, ...rest); }) as typeof req.write;
    req.on('response', (res) => { note(`response ${res.statusCode}`); res.on('end', () => note('response-end')); });
    req.on('finish', () => note(`finish(${written})`));
    req.on('error', (e: NodeJS.ErrnoException) => note(`error ${e.code}(${written})`));
    req.on('close', () => note(`close(${written})`));
    return req;
  }) as typeof http.request;
}, 60_000);

beforeEach(async () => {
  localRequests.length = 0;
  client = new TunnelClient({
    serverUrl: relay.url,
    apiKey: standIn.apiKey,
    towerId: standIn.towerId,
    localPort: tower.port,
    peer: {
      remoteMessaging: () => 'on',
      onVerifiedRequest: async () => encodeReceiverAnswer({ outcome: 'not-verified' }),
      onEntryEvent: () => {},
    },
  });
  client.connect();
  expect(await waitFor(async () => client.getState() === 'connected' && relay.session(standIn.towerId) !== null, 10_000, 10)).toBe(true);
}, 30_000);

afterEach(() => client?.disconnect());

afterAll(async () => {
  (http as { request: typeof http.request }).request = realRequest;
  await Promise.race([relay?.stop(), new Promise((resolve) => setTimeout(resolve, 2_000))]);
  await tower?.stop();
  if (workspace) rmSync(workspace, { recursive: true, force: true });
});

interface Outcome {
  status: number | null;
  /** The answer ended cleanly. */
  answered: boolean;
  /** The stream's reset code, or 'timeout' if it never closed. */
  rst: number | 'timeout' | undefined;
  ms: number;
  /** For a stream that never closed: its and its session's flow-control state then. */
  stuck?: string;
}

const piece = Buffer.alloc(64 * 1024, 0x61);
const bodies = new Map<number, Buffer>();
const bodyOf = (bytes: number): Buffer => {
  if (!bodies.has(bytes)) bodies.set(bytes, Buffer.alloc(bytes, 0x61));
  return bodies.get(bytes)!;
};

/**
 * One request down the tunnel, waiting for its stream to CLOSE. Fast sends the whole body at
 * once, paced only by flow control; slow sends 64 KiB every 5 ms.
 */
function downTunnel(headers: http2.OutgoingHttpHeaders, upload: { bytes: number; pace: 'fast' | 'slow' } | undefined, timeoutMs: number): Promise<Outcome> {
  const h2 = relay.session(standIn.towerId)!.h2;
  return new Promise((resolve) => {
    const started = Date.now();
    let status: number | null = null;
    let answered = false;
    let done = false;
    let stuck: string | undefined;
    const finish = (rst: Outcome['rst']) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ status, answered, rst, ms: Date.now() - started, ...(stuck ? { stuck } : {}) });
    };
    const stream = h2.request(headers);
    const timer = setTimeout(() => {
      const st = stream.state;
      const ss = h2.state;
      stuck = `stream {state ${st.state}, localWindow ${st.localWindowSize}, remoteWindow ${st.remoteWindowSize}, writableLength ${stream.writableLength}} session {localWindow ${ss.localWindowSize}, remoteWindow ${ss.remoteWindowSize}, outboundQueue ${ss.outboundQueueSize}}`;
      finish('timeout');
      stream.close(http2.constants.NGHTTP2_CANCEL);
    }, timeoutMs);
    stream.on('response', (h) => { status = Number(h[':status']); });
    stream.on('data', () => {});
    stream.on('end', () => { answered = true; });
    stream.on('error', () => {});
    stream.on('close', () => finish(stream.rstCode));
    if (!upload) { stream.end(); return; }
    if (upload.pace === 'fast') { stream.end(bodyOf(upload.bytes)); return; }
    let sent = 0;
    const tick = setInterval(() => {
      if (stream.closed || stream.destroyed || sent >= upload.bytes) {
        clearInterval(tick);
        if (!stream.closed && !stream.destroyed) stream.end();
        return;
      }
      sent += piece.length;
      stream.write(piece);
    }, 5);
  });
}

const describeOutcome = (o: Outcome) => `${o.status ?? 'none'}/${o.answered ? 'answered' : 'unanswered'}/rst ${o.rst}`;
function tally(outcomes: Outcome[]): string {
  const counts = new Map<string, number>();
  for (const o of outcomes) counts.set(describeOutcome(o), (counts.get(describeOutcome(o)) ?? 0) + 1);
  return [...counts].map(([what, n]) => `${what} x${n}`).join(', ');
}

/** n requests in a row, then a GET and a small paste on the same session; logged if PASTE_OUT is set. */
async function inARowThenOrdinary(label: string, path: string, upload: { bytes: number; pace: 'fast' | 'slow' }, n: number) {
  const session = relay.session(standIn.towerId);
  const pastePath = `/workspace/${encodeWorkspacePath(workspace)}/api/paste-image`;
  const outcomes: Outcome[] = [];
  for (let i = 0; i < n; i++) {
    const outcome = await downTunnel({ ':method': 'POST', ':path': path, 'content-type': 'image/png' }, upload, 20_000);
    outcomes.push(outcome);
    if (outcome.rst === 'timeout') break;
  }
  const get = await downTunnel({ ':method': 'GET', ':path': '/health' }, undefined, 10_000);
  const post = await downTunnel({ ':method': 'POST', ':path': pastePath, 'content-type': 'image/png' }, { bytes: 1024, pace: 'fast' }, 10_000);
  const sameSession = relay.session(standIn.towerId) === session;
  if (process.env.PASTE_OUT) {
    const ms = outcomes.map((o) => o.ms).sort((a, b) => a - b);
    appendFileSync(process.env.PASTE_OUT, `${process.version} ${process.platform} ${label}: ${tally(outcomes)} | ms min ${ms[0]} median ${ms[Math.floor(ms.length / 2)]} max ${ms.at(-1)} | GET ${describeOutcome(get)} | POST ${describeOutcome(post)} | same session ${sameSession} | Tower running ${tower.process.exitCode === null}\n`);
    const firstStuck = outcomes.findIndex((o) => o.rst === 'timeout');
    if (firstStuck >= 0) {
      appendFileSync(process.env.PASTE_OUT, `  stuck at #${firstStuck + 1}: ${outcomes[firstStuck].stuck}\n  local requests: ${localRequests.map((r, i) => `#${i + 1} [${r}]`).join(' ')}\n`);
    }
  }
  return { outcomes, get, post, sameSession };
}

const MiB_CASES: Array<['fast' | 'slow', number]> = [['fast', 12], ['fast', 40], ['slow', 12], ['slow', 40]];

const unless = (pace: 'fast' | 'slow') => pace === 'fast' && !NODE_CARRIES_EARLY_ANSWERS;

describe('an over-limit pasted image through the tunnel (#2161)', () => {
  for (const [pace, mib] of MiB_CASES) it.skipIf(unless(pace))(`${pace}, ${mib} MiB, 10 in a row: each refused with a whole 413 and closed, then an ordinary GET and POST on the same session`, async () => {
    const pastePath = `/workspace/${encodeWorkspacePath(workspace)}/api/paste-image`;
    const { outcomes, get, post, sameSession } = await inARowThenOrdinary(`paste-image ${pace} ${mib} MiB x10`, pastePath, { bytes: mib * MiB, pace }, 10);
    expect(outcomes.map(describeOutcome)).toEqual(Array(10).fill('413/answered/rst 0'));
    expect(describeOutcome(get)).toBe('200/answered/rst 0');
    expect(describeOutcome(post)).toBe('200/answered/rst 0');
    expect(sameSession).toBe(true);
    expect(tower.process.exitCode).toBeNull();
    expect(output).not.toMatch(/Uncaught exception|Unhandled rejection/);
  }, 300_000);

  // The 404 is kept alive and Tower drains the whole upload: it goes on arriving for seconds after
  // the answer, past the Node limit even when slow (helpers/node-limits.ts). A guard on a path the
  // fix does not change, run where Node carries it.
  for (const [pace, mib] of [['fast', 12], ['slow', 12]] as Array<['fast' | 'slow', number]>) it.skipIf(!NODE_CARRIES_EARLY_ANSWERS)(`an early 404 from a route that never reads the body, ${pace}, ${mib} MiB, 5 in a row, then an ordinary GET and POST`, async () => {
    const { outcomes, get, post, sameSession } = await inARowThenOrdinary(`early 404 ${pace} ${mib} MiB x5`, `/workspace/${encodeWorkspacePath(workspace)}/api/no-such-route`, { bytes: mib * MiB, pace }, 5);
    expect(outcomes.map(describeOutcome)).toEqual(Array(5).fill('404/answered/rst 0'));
    expect(describeOutcome(get)).toBe('200/answered/rst 0');
    expect(describeOutcome(post)).toBe('200/answered/rst 0');
    expect(sameSession).toBe(true);
  }, 300_000);
});
