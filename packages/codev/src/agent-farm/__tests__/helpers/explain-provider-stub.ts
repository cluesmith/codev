/**
 * Spec 2289: the one provider any test of explaining a command asks: a chat-completions endpoint on
 * `127.0.0.1` and a free port. It keeps every request it is sent and answers as the test says. No test
 * asks a real provider.
 */

import http from 'node:http';
import type { AddressInfo } from 'node:net';

export interface StubRequest {
  method: string;
  path: string;
  headers: http.IncomingHttpHeaders;
  /** The body as sent. */
  text: string;
}

/** How the stub answers one request; a promise holds the request until the test lets it go. */
export type StubReply = (request: StubRequest, res: http.ServerResponse) => void | Promise<void>;

export interface ExplainProviderStub {
  /** The endpoint to configure. */
  endpoint: string;
  requests: StubRequest[];
  /** How the next requests are answered. At first: {@link answers} with "It lists files.". */
  reply: StubReply;
  close(): Promise<void>;
}

/** A chat-completions answer. */
export function answers(content: string, finish: string | null = 'stop'): StubReply {
  return sendsJson(200, {
    id: 'stub',
    object: 'chat.completion',
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: finish }],
  });
}

export function sendsJson(status: number, body: unknown, headers: Record<string, string> = {}): StubReply {
  return sends(status, JSON.stringify(body), { 'Content-Type': 'application/json', ...headers });
}

export function sends(status: number, body: string, headers: Record<string, string> = {}): StubReply {
  return (_request, res) => {
    res.writeHead(status, headers);
    res.end(body);
  };
}

/** A refusal that repeats the key and the question, as a careless provider's might. */
export function echoes(status: number): StubReply {
  return (request, res) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'X-Echo': request.headers.authorization ?? '' });
    res.end(JSON.stringify({ error: { message: `refused ${request.headers.authorization}: ${request.text}` } }));
  };
}

/** Never answers. */
export const hangs: StubReply = () => {};

/** Sends the headers and half a body, then nothing. */
export const stallsHalfway: StubReply = (_request, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.write('{"choices":[{"message":{"content":"It li');
};

/** Holds each request until `release` is called, then answers as `then` does. */
export function holds(then: StubReply = answers('It lists files.')): { reply: StubReply; release: () => void } {
  let release = (): void => {};
  const released = new Promise<void>(resolve => { release = resolve; });
  return {
    reply: async (request, res) => {
      await released;
      await then(request, res);
    },
    release,
  };
}

export async function startExplainProviderStub(): Promise<ExplainProviderStub> {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const request: StubRequest = {
        method: req.method ?? '',
        path: req.url ?? '',
        headers: req.headers,
        text: Buffer.concat(chunks).toString('utf8'),
      };
      stub.requests.push(request);
      void stub.reply(request, res);
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as AddressInfo;
  const stub: ExplainProviderStub = {
    endpoint: `http://127.0.0.1:${port}/v1/chat/completions`,
    requests: [],
    reply: answers('It lists files.'),
    close: () => new Promise((resolve, reject) => {
      server.close(err => (err ? reject(err) : resolve()));
      server.closeAllConnections();
    }),
  };
  return stub;
}
