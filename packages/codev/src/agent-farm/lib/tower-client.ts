/**
 * Tower API Client — the CLI's composition of `@cluesmith/codev-sdk`.
 *
 * The sdk client is environment-agnostic and defaults to NO auth (issue
 * #1189); this wrapper is where the CLI's Node entitlements are injected:
 * the disk-backed local key (issuing it if missing, via codev-core) and the
 * `BRIDGE_TOWER_HOST` environment override. Every CLI/Tower call site
 * constructs through this module, so their behavior is identical to the
 * pre-split client. Import path preserved for existing consumers.
 */

import {
  TowerClient as SdkTowerClient,
  type TowerClientOptions,
  type TowerRequestResult,
} from '@cluesmith/codev-sdk/tower-client';
import { DEFAULT_TOWER_PORT } from '@cluesmith/codev-sdk/constants';
import { ensureLocalKey } from '@cluesmith/codev-core/auth';
import { assertTunnelMutationAllowedUnderTest } from '../../lib/test-env.js';
import { describeTowerPort, resolveTowerPort, type ResolvedTowerPort } from './tower-port.js';

/** Set once a note about a Tower that did not answer has been written, so it is written once. */
let unansweredNoteWritten = false;

export class TowerClient extends SdkTowerClient {
  private readonly targetsDefaultTowerPort: boolean;
  /** The port this client talks to, and why (Spec 2041): an option, `CODEV_TOWER_PORT`, or the default. */
  readonly towerPort: ResolvedTowerPort;

  constructor(portOrOptions?: number | TowerClientOptions) {
    let options: TowerClientOptions;
    if (typeof portOrOptions === 'number') {
      options = { port: portOrOptions };
    } else {
      options = portOrOptions ?? {};
    }
    // Resolved here, when the client is made: never at import (Spec 2041).
    const towerPort = resolveTowerPort(options.port);
    super({
      getAuthKey: ensureLocalKey,
      host: process.env.BRIDGE_TOWER_HOST,
      ...options,
      port: towerPort.port,
    });
    this.towerPort = towerPort;
    this.targetsDefaultTowerPort = towerPort.port === DEFAULT_TOWER_PORT;
  }

  /**
   * #1515: every CLI/Tower call funnels through here, which makes it the one
   * place that can stop a test run from driving tunnel connect/disconnect
   * against the developer's live Tower.
   */
  override async request<T>(
    path: string,
    options: RequestInit = {},
    timeoutMs?: number,
  ): Promise<TowerRequestResult<T>> {
    assertTunnelMutationAllowedUnderTest(path, this.targetsDefaultTowerPort);
    const result = await super.request<T>(path, options, timeoutMs);
    if (!result.ok && result.status === 0) this.noteUnanswered(result.error ?? 'no answer');
    return result;
  }

  /**
   * Spec 2041: when the port came from `CODEV_TOWER_PORT` and nothing answered there, say
   * which port and why on stderr, once, before the command's own message. The command then
   * fails as it would for any Tower that is not running; it never tries the default port.
   */
  private noteUnanswered(error: string): void {
    if (this.towerPort.source !== 'env' || unansweredNoteWritten) return;
    unansweredNoteWritten = true;
    process.stderr.write(`Tower on ${describeTowerPort(this.towerPort)} did not answer (${error}). `
      + `afx does not try ${DEFAULT_TOWER_PORT} instead; pass --port to choose another Tower.\n`);
  }
}

export {
  type TowerClientOptions,
  type TowerWorkspace,
  type TowerWorkspaceStatus,
  type TowerHealth,
  type TowerHealthProbe,
  type TowerTunnelStatus,
  type TowerTunnelRetry,
  type TowerStatus,
  type TowerTerminal,
  type TerminalType,
  type HuskCandidate,
  type HuskPreview,
  type HuskSweepResult,
} from '@cluesmith/codev-sdk/tower-client';

export { encodeWorkspacePath, decodeWorkspacePath } from '@cluesmith/codev-sdk/workspace';
export { DEFAULT_TOWER_PORT } from '@cluesmith/codev-sdk/constants';
export { AGENT_FARM_DIR } from '@cluesmith/codev-core/constants';

// ── Default client ─────────────────────────────────────────────

let defaultClient: TowerClient | null = null;

/**
 * A client for `port` when one is given: a new one each call, as before Spec 2041. With no
 * port, a client for the port {@link resolveTowerPort} chooses now (`CODEV_TOWER_PORT`, else
 * the default), kept and reused while that choice is the same.
 */
export function getTowerClient(port?: number): TowerClient {
  if (port !== undefined) return new TowerClient({ port });
  const wanted = resolveTowerPort();
  if (!defaultClient || defaultClient.towerPort.port !== wanted.port || defaultClient.towerPort.source !== wanted.source) {
    defaultClient = new TowerClient();
  }
  return defaultClient;
}
