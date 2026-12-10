/**
 * Cloud Tower Registration Commands (Spec 0097 Phase 5)
 *
 * Implements `afx tower connect`, `afx tower connect --reauth`,
 * `afx tower disconnect`, and cloud status display for `afx tower status`.
 */

import http from 'node:http';
import { hostname } from 'node:os';
import { logger, fatal } from '../utils/logger.js';
import { openBrowser } from '../utils/shell.js';
import {
  readCloudConfig,
  writeCloudConfig,
  deleteCloudConfig,
  maskApiKey,
  getOrCreateMachineId,
  DEFAULT_CLOUD_URL,
  type CloudConfig,
} from '../lib/cloud-config.js';
import { redeemToken, type RedeemResult } from '../lib/token-exchange.js';
import { noBrowserReason, towerNameProblem, startDeviceSignIn, pollDeviceToken } from '../lib/device-sign-in.js';
import { getTowerClient, type TowerTunnelStatus } from '../lib/tower-client.js';
import { prompt, confirm } from '../../lib/cli-prompts.js';
import type { TimeReporting } from '@cluesmith/codev-types';
import { isSecureCloudTransport } from '../peer/contract.js';
import { HUMAN_APPROVAL_FLAG } from '../peer/switch.js';
import {
  ALLOW_COORDINATOR_OPTION,
  DENY_COORDINATOR_OPTION,
  coordinatorAtConnect,
  processConsentIO,
  readListingAtConnect,
  type ConnectConsentDeps,
} from './coordinator-consent.js';

const CODEVOS_URL = process.env.CODEVOS_URL || DEFAULT_CLOUD_URL;
const CALLBACK_TIMEOUT_MS = 120_000; // 2 minutes

/**
 * Get a persistent machine ID (UUID).
 * Delegates to cloud-config's getOrCreateMachineId() which reads or generates
 * a UUID stored at ~/.agent-farm/machine-id.
 */
function getMachineId(): string {
  return getOrCreateMachineId();
}

/**
 * Signal the running tower daemon to connect/disconnect the tunnel.
 */
async function signalTower(endpoint: 'connect' | 'disconnect', port?: number): Promise<void> {
  const client = getTowerClient(port);
  await client.signalTunnel(endpoint);
}

/**
 * Get tunnel status from the running tower daemon.
 */
export async function getTunnelStatus(port?: number): Promise<TowerTunnelStatus | null> {
  const client = getTowerClient(port);
  return client.getTunnelStatus();
}

export interface TowerRegisterOptions {
  reauth?: boolean;
  /** Take the name over from a disconnected tower of the same user (Issue #1871). */
  claim?: boolean;
  serviceUrl?: string;
  port?: number;
  /**
   * true: device sign-in, a code entered on any device (Issue #2108). false: the
   * browser flow. Unset: device sign-in when no browser can be opened here.
   */
  headless?: boolean;
  /** The tower name to register; skips the name prompt. */
  name?: string;
  /**
   * `--allow-coordinator` (Spec 2125): allow the account's coordinator without asking. A human's
   * answer, so it needs `humanApproved` too.
   */
  allowCoordinator?: boolean;
  /** `--deny-coordinator` (Spec 2125): say no to the account's coordinator without asking. */
  denyCoordinator?: boolean;
  /** `--a-human-explicitly-approved-this`. */
  humanApproved?: boolean;
}

/**
 * The server URL a connect uses: a trailing slash dropped, and `http:` turned into `https:` unless
 * the host is loopback, by the rule the peer calls use (`isSecureCloudTransport`: `localhost`,
 * `127.0.0.0/8`, `::1`). HTTP POST requests are downgraded to GET by 301 redirects, so a
 * plain-HTTP cloud anywhere else would fail; a loopback one is a local server (a test's).
 */
export function connectServerUrl(rawUrl: string): string {
  const trimmed = rawUrl.replace(/\/+$/, '');
  if (!/^http:\/\//i.test(trimmed)) return trimmed;
  let loopback = false;
  try {
    loopback = isSecureCloudTransport(new URL(trimmed));
  } catch {
    loopback = false;
  }
  return loopback ? trimmed : trimmed.replace(/^http:\/\//i, 'https://');
}

/**
 * Register this tower with codevos.ai.
 *
 * Flow:
 * 1. Check existing registration
 * 2. Get a registration token: by device sign-in (--headless, or when no browser
 *    can be opened here), else by the browser flow: an ephemeral callback server,
 *    the browser opened on the registration page, and a 2 minute wait for the
 *    callback before falling back to a pasted token
 * 3. Resolve the tower name (--name, the saved one on --reauth, else a prompt);
 *    device sign-in needs it before step 2
 * 4. Exchange token for API key
 * 5. Write cloud-config.json
 * 6. Signal tower daemon if running
 * 7. The coordinator question (Spec 2125 section 5), when the account names a coordinator
 *
 * Returns the exit status: non-zero only when the coordinator step says so (the connection itself
 * stands). `consent` replaces the terminal, the running Tower and the listing in tests.
 */
export async function towerRegister(
  options: TowerRegisterOptions = {},
  consent: Partial<ConnectConsentDeps> = {},
): Promise<number> {
  // Spec 2125: both answers at once, or a yes without the human's flag, are refused before sign-in.
  if (options.allowCoordinator && options.denyCoordinator) {
    fatal(`Choose one: ${ALLOW_COORDINATOR_OPTION} or ${DENY_COORDINATOR_OPTION}, not both.`);
  }
  if (options.allowCoordinator && options.humanApproved !== true) {
    fatal(
      `Allowing the account's coordinator is a human's decision. A human runs: afx tower connect ${ALLOW_COORDINATOR_OPTION} ${HUMAN_APPROVAL_FLAG}`,
    );
  }

  const existing = readCloudConfig();

  if (options.name !== undefined) {
    const problem = towerNameProblem(options.name);
    if (problem) fatal(`${problem} Pass a name of 1 to 64 characters to --name.`);
  }

  // Check existing registration (a deregistered one is dead — nothing to confirm)
  if (existing && !options.reauth && !existing.deregistered_at) {
    const proceed = await confirm(
      `This tower is already registered as '${existing.tower_name}'. Re-register?`,
      false,
    );
    if (!proceed) {
      logger.info('Registration cancelled.');
      logger.info("To try this registration's connection again at once instead: afx tower connect --retry");
      return 0;
    }
  }

  logger.header('Tower Registration');

  // Resolve service URL: CLI --service flag > CODEVOS_URL env var > existing config > default
  const rawUrl = options.serviceUrl || process.env.CODEVOS_URL || existing?.server_url || DEFAULT_CLOUD_URL;
  const serverUrl = connectServerUrl(rawUrl);

  const noBrowser = options.headless === undefined ? noBrowserReason() : null;
  let towerName: string | null = null;
  let token: string | null = null;
  let pasteAtOnce = false;

  if (options.headless ?? (noBrowser !== null)) {
    if (noBrowser) {
      logger.info(`No browser can be opened here (${noBrowser}): signing in with a code. Use --no-headless for the browser flow.`);
    }
    towerName = await resolveTowerName(options, existing);
    const problem = towerNameProblem(towerName);
    if (problem) fatal(problem);

    token = await signInWithCode(serverUrl, towerName);
    if (!token && options.headless) {
      fatal(`${serverUrl} does not offer device sign-in yet. Run 'afx tower connect' without --headless for the browser flow: ` +
        'open the link it prints on any device, and if the page it ends on does not load, ' +
        'paste the token from that page\'s address bar at the prompt.');
    }
    if (!token) {
      logger.warn(`${serverUrl} does not offer device sign-in yet: using the browser flow. ` +
        'Open the link below on any device; if the page it ends on does not load, ' +
        'paste the token from that page\'s address bar at the prompt.');
      pasteAtOnce = true;
    }
  }

  token ??= await browserSignIn(serverUrl, options.reauth, pasteAtOnce);
  towerName ??= await resolveTowerName(options, existing);

  // Exchange token for API key
  logger.info('Exchanging token...');

  let registered: RedeemResult;
  try {
    registered = await redeemToken(serverUrl, token, towerName, getMachineId(), { claimSlug: options.claim });
  } catch (err) {
    fatal(`Token exchange failed: ${(err as Error).message}`);
  }
  const { towerId, apiKey, slug, name } = registered;

  // Write config: the cloud's slug is the routing identity, not the typed name (Issue #1871)
  const config: CloudConfig = {
    tower_id: towerId,
    tower_name: slug,
    display_name: name,
    api_key: apiKey,
    server_url: serverUrl,
  };
  writeCloudConfig(config);

  // Signal tower daemon if running
  await signalTower('connect', options.port);

  // Print success
  const accessUrl = `${serverUrl}/t/${slug}/`;
  logger.blank();
  logger.success(`Tower '${slug}' registered successfully.`);
  if (slug !== towerName) {
    logger.info(`Registered as '${slug}': '${towerName}' was taken or is not a valid tower name.` +
      (options.claim ? '' : " Re-run with --claim to take the name back from a disconnected tower you own."));
  }
  logger.kv('Tower ID', towerId);
  logger.kv('API Key', maskApiKey(apiKey));
  logger.kv('Access URL', accessUrl);

  logger.blank();
  return coordinatorAtConnect(
    {
      registration: { serverUrl, towerId },
      towerName: slug,
      allowCoordinator: options.allowCoordinator,
      denyCoordinator: options.denyCoordinator,
    },
    {
      io: consent.io ?? processConsentIO(),
      out: consent.out ?? {
        success: (m) => logger.success(m),
        info: (m) => logger.info(m),
        warn: (m) => logger.warn(m),
        error: (m) => logger.error(m),
        line: (t) => console.log(t),
      },
      client: consent.client ?? getTowerClient(options.port),
      readListing: consent.readListing ?? (() => readListingAtConnect({ serverUrl, towerId, apiKey })),
      ...(consent.clock === undefined ? {} : { clock: consent.clock }),
    },
  );
}

/**
 * The name to register: the saved one on --reauth, else --name, else a prompt
 * defaulting to the hostname.
 */
async function resolveTowerName(options: TowerRegisterOptions, existing: CloudConfig | null): Promise<string> {
  if (options.reauth && existing) {
    const saved = existing.display_name ?? existing.tower_name;
    logger.kv('Tower name', saved);
    return saved;
  }
  if (options.name !== undefined) return options.name.trim();
  const defaultName = hostname().toLowerCase().replace(/[^a-z0-9-]/g, '-');
  return (await prompt('Tower name', defaultName)) || defaultName;
}

/**
 * Device sign-in (Issue #2108): show a code to enter on any device and poll
 * until it is approved. Resolves the registration token, or null when the
 * service does not offer device sign-in.
 */
async function signInWithCode(serverUrl: string, towerName: string): Promise<string | null> {
  try {
    const auth = await startDeviceSignIn(serverUrl, towerName);
    if (!auth) return null;
    logger.info(`Open ${auth.verificationUri} on any device and enter the code: ${auth.userCode}`);
    logger.info(`Or open: ${auth.verificationUriComplete}`);
    logger.info('Waiting for approval...');
    return await pollDeviceToken(serverUrl, auth);
  } catch (err) {
    fatal((err as Error).message);
  }
}

/**
 * The browser flow: open the registration page and take the token from its
 * callback, or from a paste. The paste prompt comes after a 2 minute wait for
 * the callback, or at once when the browser is probably on another device.
 */
async function browserSignIn(serverUrl: string, reauth: boolean | undefined, pasteAtOnce: boolean): Promise<string> {
  const callbackServer = await startCallbackServer();
  const callbackUrl = `http://localhost:${callbackServer.port}/callback`;

  const callbackParam = `callback=${encodeURIComponent(callbackUrl)}`;
  const browserUrl = reauth
    ? `${serverUrl}/towers/register?reauth=true&${callbackParam}`
    : `${serverUrl}/towers/register?${callbackParam}`;

  logger.info('Opening browser for authentication...');
  logger.kv('URL', browserUrl);

  try {
    await openBrowser(browserUrl);
  } catch {
    logger.warn('Could not open browser automatically.');
    logger.info(`Open this URL manually: ${browserUrl}`);
  }

  if (pasteAtOnce) {
    // Whichever comes first: the callback, or the pasted token.
    const settled = new AbortController();
    const pasted = prompt('Paste registration token from browser', undefined, { signal: settled.signal });
    const called = callbackServer.waitForToken(CALLBACK_TIMEOUT_MS, settled.signal);
    let token: string;
    try {
      token = await Promise.race([pasted, called.then((t) => t ?? pasted)]);
    } finally {
      settled.abort();
    }
    if (!token) fatal('No token provided. Registration cancelled.');
    return token;
  }

  logger.info('Waiting for authentication (2 minute timeout)...');

  // Wait for callback or timeout
  let token = await callbackServer.waitForToken(CALLBACK_TIMEOUT_MS);

  if (!token) {
    // Fallback: manual token paste
    logger.warn('Browser callback timed out.');
    token = await prompt('Paste registration token from browser');

    if (!token) {
      fatal('No token provided. Registration cancelled.');
    }
  }
  return token;
}

/**
 * Issue #2193: `afx tower connect --retry`. The running Tower tries its cloud connection again at
 * once with the registration it has, keeping its waits; nothing is registered afresh and nothing is
 * asked. Says how the try ended. Returns the exit status: 1 when the Tower is still not connected.
 */
export async function towerRetry(options: { port?: number } = {}): Promise<number> {
  const config = readCloudConfig();
  if (!config) {
    fatal("This Tower is not registered with Codev Cloud, so there is no connection to try again. Run 'afx tower connect' to register it.");
  }
  if (config.deregistered_at) {
    fatal(`Codev Cloud no longer knows this Tower (deregistered ${config.deregistered_at}), so there is no connection to try again. Run 'afx tower connect' to register it again.`);
  }

  const result = await getTowerClient(options.port).retryTunnel();
  if (!result.ok) {
    if (result.status === 0 && result.connectionRefused) {
      fatal(`No Tower answered (${result.error}). A Tower connects with its registration when it starts: 'afx tower start'.`);
    }
    if (result.status === 0) {
      fatal(`The Tower did not answer in time (${result.error}); 'afx tower status' shows how its connection stands.`);
    }
    fatal(result.error ?? `The Tower refused to try again (HTTP ${result.status}).`);
  }

  const answer = result.data!;
  if (answer.state === 'connected') {
    logger.success(answer.tried === false ? 'Already connected to Codev Cloud.' : 'Connected to Codev Cloud.');
    return 0;
  }
  if (answer.state === 'connecting') {
    logger.info("Still signing in to Codev Cloud; 'afx tower status' shows how it ends.");
    return 0;
  }
  logger.warn(`Not connected to Codev Cloud: ${answer.lastFailure ?? answer.state}.`);
  if (answer.notice) logger.warn(answer.notice);
  if (answer.nextAttemptAt) logger.kv('Next attempt', new Date(answer.nextAttemptAt).toLocaleTimeString());
  return 1;
}

/**
 * Deregister this tower from codevos.ai.
 */
export async function towerDeregister(options: { port?: number } = {}): Promise<void> {
  const config = readCloudConfig();

  if (!config) {
    fatal('Tower is not registered. Nothing to deregister.');
  }

  // Call server to deregister
  try {
    const response = await fetch(
      `${config.server_url}/api/towers/${config.tower_id}`,
      {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${config.api_key}`,
        },
        signal: AbortSignal.timeout(30_000),
      },
    );

    if (!response.ok && response.status !== 404) {
      const text = await response.text().catch(() => '');
      logger.warn(`Server deregistration returned ${response.status}: ${text || response.statusText}`);
    }
  } catch (err) {
    logger.warn(`Could not reach codevos.ai: ${(err as Error).message}. Removing local config anyway.`);
  }

  // Delete local config
  deleteCloudConfig();

  // Signal tower daemon to disconnect
  await signalTower('disconnect', options.port);

  logger.blank();
  logger.success('Tower deregistered successfully.');
}

/**
 * Display cloud connection status.
 */
export async function towerCloudStatus(port?: number): Promise<void> {
  const config = readCloudConfig();

  if (!config) {
    logger.blank();
    logger.info('Cloud Registration: not registered. Run \'afx tower connect\' to connect to codevos.ai.');
    return;
  }

  logger.blank();
  logger.header('Cloud Connection');
  logger.kv('Registration', config.deregistered_at ? `deregistered (${config.deregistered_at})` : 'registered');
  logger.kv('Tower Slug', config.tower_name);
  if (config.display_name) logger.kv('Display Name', config.display_name);
  logger.kv('Tower ID', config.tower_id);
  logger.kv('Server', config.server_url);
  logger.kv('API Key', maskApiKey(config.api_key));

  if (config.deregistered_at) {
    // Issue #1871: the cloud rejected this key after it had connected.
    logger.warn('Codev Cloud no longer knows this tower (deleted there, or its key replaced by a newer registration).');
    logger.info("Credentials are kept in cloud-config.json. Run 'afx tower connect' to register again.");
    return;
  }

  // Try to get live tunnel status from daemon
  const status = await getTunnelStatus(port);

  if (status) {
    logger.kv('Connection', status.state);
    if (status.lastFailure) {
      logger.kv('Last failure', status.lastFailure);
    }
    // Issue #2180: displaced, rate limited or flapping, in words with the remedy.
    if (status.notice) {
      logger.warn(status.notice);
    }
    if (status.uptime !== null) {
      logger.kv('Uptime', formatUptime(status.uptime));
    }
    if (status.accessUrl) {
      logger.kv('Access URL', status.accessUrl);
    }
  } else {
    logger.kv('Connection', 'unknown (tower not running)');
    logger.kv('Access URL', `${config.server_url}/t/${config.tower_name}/`);
  }
}

/**
 * Issue #2113: while this Tower reports the owner's time to Codev Cloud, say so: when it last sent,
 * how many blocks are still owed, and why it is not sending, when it is not. Nothing while it is off.
 */
export function renderTimeReporting(reporting: TimeReporting | null | undefined): void {
  if (!reporting) return;
  const when = (iso: string) => new Date(iso).toLocaleString();
  logger.blank();
  logger.header('Time Reporting');
  logger.kv('Reporting', 'on: your time per workspace is sent to Codev Cloud (tower.reportTime)');
  logger.kv('Last sent', reporting.lastSentAt === null ? 'nothing sent yet' : when(reporting.lastSentAt));
  logger.kv('Still owed', reporting.owedBlocks === null ? 'not known' : `${reporting.owedBlocks} block${reporting.owedBlocks === 1 ? '' : 's'}`);
  if (reporting.problem !== null) logger.kv('Note', reporting.problem);
  if (reporting.nextTryAt !== null) logger.kv('Next try', when(reporting.nextTryAt));
}

/**
 * Format uptime in milliseconds to a human-readable string.
 */
function formatUptime(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  const hours = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  return `${hours}h ${mins}m`;
}

// ============================================================================
// Internal: Callback server helper
// ============================================================================

interface CallbackServer {
  port: number;
  /** The callback's token; null on timeout or once `signal` aborts. Closes the server. */
  waitForToken(timeoutMs: number, signal?: AbortSignal): Promise<string | null>;
  close(): void;
}

function startCallbackServer(): Promise<CallbackServer> {
  return new Promise((resolve) => {
    let tokenResolve: ((token: string | null) => void) | null = null;

    const server = http.createServer((req, res) => {
      const url = new URL(req.url || '/', `http://localhost`);

      if (url.pathname === '/callback') {
        const token = url.searchParams.get('token');
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html><body><h1>Registration received!</h1><p>You can close this tab.</p></body></html>');

        if (token && tokenResolve) {
          const r = tokenResolve;
          tokenResolve = null;
          r(token);
        }
      } else {
        res.writeHead(404);
        res.end();
      }
    });

    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };

      resolve({
        port: addr.port,
        waitForToken(timeoutMs: number, signal?: AbortSignal): Promise<string | null> {
          return new Promise((r) => {
            let done = false;
            const finish = (token: string | null) => {
              if (done) return;
              done = true;
              tokenResolve = null;
              clearTimeout(timer);
              signal?.removeEventListener('abort', abandon);
              server.close();
              r(token);
            };
            const abandon = () => finish(null);
            const timer = setTimeout(abandon, timeoutMs);
            signal?.addEventListener('abort', abandon, { once: true });
            tokenResolve = finish;
          });
        },
        close() {
          server.close();
        },
      });
    });
  });
}
