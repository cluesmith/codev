/**
 * Device sign-in for `afx tower connect --headless` (Issue #2108).
 *
 * The browser flow sends the token to a callback on localhost, which a person
 * opening the link on another device never reaches. Here the CLI shows a short
 * code, the person enters it on Codev Cloud from any device, and the CLI polls
 * until the connection is approved. The answer is the same single-use
 * registration token the browser callback carries, redeemed as before.
 *
 * The contract (paths, fields, answers) was agreed with the service side; change
 * none of it without telling the architect. The device code is a secret: it is
 * sent only to the token endpoint and never printed, logged or put in an error.
 * Neither endpoint follows a redirect: one is an answer the contract does not
 * name, and following it would re-send the body somewhere else.
 */

import { logger } from '../utils/logger.js';
import { postJson } from './token-exchange.js';

/** Step 1's answer. */
export interface DeviceAuthorization {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete: string;
  /** Seconds until the code lapses. */
  expiresIn: number;
  /** Seconds between polls. */
  interval: number;
}

const TOWER_NAME_MAX = 64;
const SLOW_DOWN_MS = 5_000;

/**
 * Why no browser can be opened here, or null when one probably can: an SSH
 * session on any platform, or Linux with no display server.
 */
export function noBrowserReason(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string | null {
  if (env.SSH_CONNECTION || env.SSH_TTY) return 'this is an SSH session';
  if (platform === 'linux' && !env.DISPLAY && !env.WAYLAND_DISPLAY) return 'there is no display';
  return null;
}

/** What is wrong with a tower name by the service's rules, or null when nothing is. */
export function towerNameProblem(name: string): string | null {
  const trimmed = name.trim();
  if (!trimmed) return 'Tower name is empty.';
  if (trimmed.length > TOWER_NAME_MAX) return `Tower name is over ${TOWER_NAME_MAX} characters.`;
  return null;
}

/**
 * A `Retry-After` value in milliseconds from `now`: delay-seconds or an HTTP
 * date. Null when absent or unreadable.
 */
export function parseRetryAfter(value: string | null, now: number): number | null {
  if (value === null) return null;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  const at = Date.parse(trimmed);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}

/** The `error` field of a JSON error answer, or null when there is none. */
async function errorCode(response: Response): Promise<string | null> {
  const data = (await response.json().catch(() => null)) as { error?: unknown } | null;
  return typeof data?.error === 'string' ? data.error : null;
}

function answerLabel(status: number, code: string | null): string {
  return code ? `${status} ${code}` : String(status);
}

/**
 * Step 1: ask for a code. Resolves null when the service answers 404, meaning
 * it does not offer device sign-in; throws on any answer that stops the flow.
 */
export async function startDeviceSignIn(serverUrl: string, name: string): Promise<DeviceAuthorization | null> {
  const response = await postJson(`${serverUrl}/api/towers/register/device`, { name }, { followRedirects: false });

  if (response.status === 404) return null;
  if (response.status === 429) {
    const wait = parseRetryAfter(response.headers.get('retry-after'), Date.now());
    throw new Error(
      `${serverUrl} is limiting device sign-in requests. ` +
      (wait === null ? 'Try again later.' : `Try again in ${Math.ceil(wait / 1000)} seconds.`),
    );
  }
  if (!response.ok) {
    const code = await errorCode(response);
    if (code === 'invalid_request') {
      throw new Error(`${serverUrl} refused the tower name '${name}' (invalid_request).`);
    }
    throw new Error(`Device sign-in could not start (${answerLabel(response.status, code)}).`);
  }

  const data = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  const text = (key: string) => typeof data?.[key] === 'string' && data[key] !== '';
  const seconds = (key: string) => typeof data?.[key] === 'number' && Number.isFinite(data[key]) && (data[key] as number) > 0;
  const missing = [
    ...['deviceCode', 'userCode', 'verificationUri', 'verificationUriComplete'].filter((k) => !text(k)),
    ...['expiresIn', 'interval'].filter((k) => !seconds(k)),
  ];
  // Name the fields only: the answer carries the device code.
  if (missing.length > 0) {
    throw new Error(`Invalid device sign-in answer from ${serverUrl}: missing or bad ${missing.join(', ')}.`);
  }
  return data as unknown as DeviceAuthorization;
}

/**
 * Step 3: poll until the person approves, then resolve the registration token.
 * Throws when the connection is refused, the code lapses, or the service gives
 * an answer the contract does not name. A request that fails on the network is
 * tried again at the next interval: if its answer was a token that got lost,
 * the next answer is `expired_token`, and nothing was registered.
 */
export async function pollDeviceToken(serverUrl: string, auth: DeviceAuthorization): Promise<string> {
  const url = `${serverUrl}/api/towers/register/device/token`;
  const deadline = Date.now() + auth.expiresIn * 1000;
  const restart = "Nothing was registered: run 'afx tower connect' again.";
  let interval = auth.interval * 1000;
  let wait = interval;

  for (;;) {
    // Never past the code's lifetime
    await new Promise((resolve) => setTimeout(resolve, Math.min(wait, Math.max(0, deadline - Date.now()))));
    if (Date.now() >= deadline) {
      throw new Error(`The code lapsed before the connection was approved. ${restart}`);
    }
    wait = interval;

    let response: Response;
    try {
      response = await postJson(url, { deviceCode: auth.deviceCode }, { followRedirects: false });
    } catch (err) {
      logger.warn(`Could not reach ${serverUrl} (${(err as Error).message}). Still waiting for approval.`);
      continue;
    }

    if (response.ok) {
      const data = (await response.json().catch(() => null)) as { token?: unknown } | null;
      if (typeof data?.token !== 'string' || !data.token) {
        throw new Error(`Invalid device sign-in answer from ${serverUrl}: missing token. ${restart}`);
      }
      return data.token;
    }

    if (response.status === 429) {
      // Wait as long as asked, and never less than slow_down's longer interval
      interval += SLOW_DOWN_MS;
      wait = Math.max(parseRetryAfter(response.headers.get('retry-after'), Date.now()) ?? 0, interval);
      const next = Math.min(wait, Math.max(0, deadline - Date.now()));
      logger.info(`${serverUrl} asked to slow down: checking again in ${Math.ceil(next / 1000)} seconds.`);
      continue;
    }

    const code = response.status === 400 ? await errorCode(response) : null;
    switch (code) {
      case 'authorization_pending':
        continue;
      case 'slow_down':
        interval += SLOW_DOWN_MS;
        wait = interval;
        continue;
      case 'access_denied':
        throw new Error(`The connection was refused on the approval page. ${restart}`);
      case 'expired_token':
        throw new Error(`The code lapsed, was already used, or is unknown. ${restart}`);
      default:
        throw new Error(`Device sign-in failed (${answerLabel(response.status, code)}). ${restart}`);
    }
  }
}
