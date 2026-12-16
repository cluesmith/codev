/**
 * The routes of Tower's notifications to the person (Spec 2296); their bodies and answers are in codev-types'
 * `notifications.ts`, and what they do in `notifications.ts`.
 *
 * All are behind the local key. Sending is refused through Codev Cloud's tunnel, since only `afx` on this
 * machine sends. The other four are served through it, since the person opens the Tower page that way.
 */

import type http from 'node:http';
import type {
  NotificationChannel,
  NotificationRefusal,
  NotificationRefusalCode,
  NotificationReportRequest,
  NotificationReportResponse,
  NotificationsResponse,
  NotificationTakeRequest,
  NotificationTakeResponse,
  NotificationTargetResponse,
  NotifyRequest,
  NotifyResponse,
} from '@cluesmith/codev-types';
import { isOverTunnel, notOverTunnelMessage } from '../lib/tunnel-client.js';
import { oneLine } from '../utils/one-line.js';
import { BodyTooLargeError, parseJsonBody, refuseOversizedBody } from '../utils/server-utils.js';
import type { NotificationService } from './notifications.js';

/** Largest request body accepted: far more than the longest notification needs. */
export const MAX_NOTIFICATION_BODY_BYTES = 64 * 1024;

const REFUSAL_STATUS: Record<NotificationRefusalCode, number> = {
  invalid: 400,
  'not-allowed': 403,
  'target-off': 409,
  'item-not-open': 409,
  'item-ambiguous': 409,
  'rate-limited': 429,
};

/** The longest name kept of a browser, in characters. */
const MAX_BROWSER_NAME = 60;
/** A browser's id, as a page makes one: random, and one word in an address. */
const BROWSER_ID = /^[A-Za-z0-9-]{8,64}$/;
const CHANNELS: readonly NotificationChannel[] = ['browser-tab', 'page'];
const REPORTED: ReadonlyArray<NotificationReportRequest['state']> = ['shown', 'failed', 'pressed', 'closed'];

type Answer = NotifyResponse | NotificationsResponse | NotificationTakeResponse | NotificationTargetResponse | NotificationReportResponse;

/** A request that cannot be acted on; its message says why. */
class InvalidRequest extends Error {}

function send(res: http.ServerResponse, status: number, body: Answer | NotificationRefusal): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function refuse(res: http.ServerResponse, code: NotificationRefusalCode, message: string, retryAt?: number): void {
  send(res, REFUSAL_STATUS[code], { ok: false, code, message, ...(retryAt === undefined ? {} : { retryAt: new Date(retryAt).toISOString() }) });
}

async function readObject(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  let body: unknown;
  try {
    body = await parseJsonBody(req, MAX_NOTIFICATION_BODY_BYTES);
  } catch (err) {
    if (err instanceof BodyTooLargeError) throw err;
    throw new InvalidRequest('The request body is not JSON.');
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new InvalidRequest('The request body is not a JSON object.');
  return body as Record<string, unknown>;
}

function optionalString(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key];
  if (value !== undefined && typeof value !== 'string') throw new InvalidRequest(`\`${key}\` must be a string.`);
  return value;
}

function oneOf<T extends string>(body: Record<string, unknown>, key: string, values: readonly T[]): T {
  const value = values.find((v) => v === body[key]);
  if (value === undefined) throw new InvalidRequest(`\`${key}\` must be one of: ${values.join(', ')}.`);
  return value;
}

function browserId(value: unknown): string {
  if (typeof value !== 'string' || !BROWSER_ID.test(value)) throw new InvalidRequest("A browser's id is 8 to 64 letters, digits and dashes.");
  return value;
}

function browserName(body: Record<string, unknown>): string {
  const name = oneLine(optionalString(body, 'name') ?? '', MAX_BROWSER_NAME);
  if (name === '') throw new InvalidRequest('`name` must say which browser this is.');
  return name;
}

function notifyRequest(body: Record<string, unknown>): NotifyRequest {
  return { text: optionalString(body, 'text'), item: optionalString(body, 'item'), from: oneOf(body, 'from', ['manager', 'person'] as const) };
}

function takeRequest(body: Record<string, unknown>): NotificationTakeRequest {
  return { browser: browserId(body.browser), name: browserName(body), as: oneOf(body, 'as', CHANNELS) };
}

function reportRequest(body: Record<string, unknown>): NotificationReportRequest {
  return { browser: browserId(body.browser), state: oneOf(body, 'state', REPORTED), reason: optionalString(body, 'reason') };
}

/** Answer with `act`, turning a request it cannot read into its refusal. */
async function answering(req: http.IncomingMessage, res: http.ServerResponse, act: () => Promise<void>): Promise<void> {
  try {
    await act();
  } catch (err) {
    if (err instanceof InvalidRequest) return refuse(res, 'invalid', err.message);
    if (err instanceof BodyTooLargeError) {
      const refusal: NotificationRefusal = { ok: false, code: 'invalid', message: `The request is larger than ${MAX_NOTIFICATION_BODY_BYTES / 1024} KB.` };
      return refuseOversizedBody(req, res, { ...refusal }, REFUSAL_STATUS.invalid);
    }
    throw err;
  }
}

/** `POST /api/notifications`: send one, answered once a browser has shown it, or after 5 seconds. */
export function handleNotifyPerson(req: http.IncomingMessage, res: http.ServerResponse, service: NotificationService): Promise<void> {
  return answering(req, res, async () => {
    if (isOverTunnel(req)) return refuse(res, 'not-allowed', notOverTunnelMessage('Sending a notification'));
    const answer = await service.send(notifyRequest(await readObject(req)));
    if (answer.ok) return send(res, 200, answer);
    refuse(res, answer.code, answer.message, answer.code === 'rate-limited' ? answer.retryAt : undefined);
  });
}

/** `GET /api/notifications`: the browsers that are on, the last notifications, and how many more may be sent. */
export async function handleNotificationsStatus(res: http.ServerResponse, service: NotificationService): Promise<void> {
  send(res, 200, await service.status());
}

/** `POST /api/notifications/take`: one tab asks for everything that waits for its browser. */
export function handleNotificationsTake(req: http.IncomingMessage, res: http.ServerResponse, service: NotificationService): Promise<void> {
  return answering(req, res, async () => {
    const taken = await service.take(takeRequest(await readObject(req)));
    if (taken === null) return refuse(res, 'target-off', 'This browser does not have notifications on.');
    send(res, 200, taken);
  });
}

/** `POST /api/notifications/<id>/report`: what became of one a tab took. */
export function handleNotificationReport(req: http.IncomingMessage, res: http.ServerResponse, service: NotificationService, id: string): Promise<void> {
  return answering(req, res, async () => {
    if (!service.report(id, reportRequest(await readObject(req)))) return refuse(res, 'invalid', 'This browser was not given that notification.');
    send(res, 200, { ok: true });
  });
}

/** `PUT /api/notifications/targets/<browser id>`: turn a browser's notifications on or off. */
export function handleNotificationTarget(req: http.IncomingMessage, res: http.ServerResponse, service: NotificationService, browser: string): Promise<void> {
  return answering(req, res, async () => {
    const id = browserId(browser);
    const body = await readObject(req);
    if (typeof body.on !== 'boolean') throw new InvalidRequest('`on` must be true or false.');
    service.setTarget(id, body.on ? { on: true, name: browserName(body) } : { on: false });
    send(res, 200, { ok: true, on: body.on });
  });
}
