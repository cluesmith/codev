/**
 * Cloud Config Management (Spec 0097 Phase 1)
 *
 * Reads, writes, and validates ~/.agent-farm/cloud-config.json
 * for tower registration with codevos.ai.
 */

import {
  readFileSync,
  writeFileSync,
  unlinkSync,
  existsSync,
  mkdirSync,
  chmodSync,
  statSync,
} from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { AGENT_FARM_DIR } from './tower-client.js';

export const DEFAULT_CLOUD_URL = 'https://cloud.codevos.ai';
const CLOUD_CONFIG_FILENAME = 'cloud-config.json';
const MACHINE_ID_FILENAME = 'machine-id';

/**
 * Cloud configuration stored after tower registration with codevos.ai.
 */
export interface CloudConfig {
  tower_id: string;
  /** The cloud's slug: the routing identity in `/t/<slug>/` (Issue #1871). */
  tower_name: string;
  api_key: string;
  server_url: string;
  /** The cloud's display name, when it differs or is known (Issue #1871). */
  display_name?: string;
  /**
   * When the cloud rejected this registration's key after it had connected
   * (deleted in the cloud, or replaced by a newer registration). The tunnel
   * stays down; the credentials are kept for inspection (Issue #1871).
   */
  deregistered_at?: string;
}

const REQUIRED_FIELDS: (keyof CloudConfig)[] = [
  'tower_id',
  'tower_name',
  'api_key',
  'server_url',
];

/**
 * Returns the path to ~/.agent-farm/cloud-config.json
 */
export function getCloudConfigPath(): string {
  return resolve(AGENT_FARM_DIR, CLOUD_CONFIG_FILENAME);
}

/**
 * Read and validate the cloud config file.
 *
 * - Returns null if the file does not exist.
 * - Throws if the file contains invalid JSON.
 * - Returns null (with console.warn) if required fields are missing.
 */
export function readCloudConfig(): CloudConfig | null {
  const configPath = getCloudConfigPath();

  if (!existsSync(configPath)) {
    return null;
  }

  const raw = readFileSync(configPath, 'utf-8');

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(
      `Cloud config at ${configPath} contains invalid JSON. Delete it and re-register with 'afx tower connect'.`
    );
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(
      `Cloud config at ${configPath} contains invalid JSON. Expected an object.`
    );
  }

  const config = parsed as Record<string, unknown>;

  const missing = REQUIRED_FIELDS.filter(
    (field) => typeof config[field] !== 'string' || config[field] === ''
  );

  if (missing.length > 0) {
    console.warn(
      `Cloud config at ${configPath} is missing required fields: ${missing.join(', ')}. ` +
        `Tower will operate in local-only mode. Fix with 'afx tower connect'.`
    );
    return null;
  }

  const result: CloudConfig = {
    tower_id: config.tower_id as string,
    tower_name: config.tower_name as string,
    api_key: config.api_key as string,
    server_url: config.server_url as string,
  };
  if (typeof config.display_name === 'string' && config.display_name) {
    result.display_name = config.display_name;
  }
  if (typeof config.deregistered_at === 'string' && config.deregistered_at) {
    result.deregistered_at = config.deregistered_at;
  }
  return result;
}

/** The two fields of a registration that name a Tower to another machine (Spec 2104). */
export interface SourceIdentity {
  towerId: string;
  towerSlug: string;
}

/**
 * The Tower identity `afx workspace export` records as the archive's source (Spec 2104):
 * `tower_id` and `tower_name` (the slug) from `<stateDir>/cloud-config.json`, and nothing
 * else. Null when the file is absent, deregistered, or missing a field `readCloudConfig`
 * requires (Tower then runs local-only, so it is not connected under that registration).
 *
 * Narrow on purpose: the key, server URL and every other field are never returned, logged
 * or put in an error, and `stateDir` is passed in so tests use a scratch directory. A file
 * that is not a JSON object throws, naming the path, as `readCloudConfig` does.
 */
export function readSourceIdentity(stateDir: string): SourceIdentity | null {
  const configPath = resolve(stateDir, CLOUD_CONFIG_FILENAME);
  let raw: string;
  try {
    raw = readFileSync(configPath, 'utf-8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error(`Cloud config at ${configPath} could not be read (${(err as NodeJS.ErrnoException).code ?? 'unknown error'}).`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = undefined;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`Cloud config at ${configPath} is not a JSON object. Delete it and re-register with 'afx tower connect'.`);
  }

  const config = parsed as Record<string, unknown>;
  const registered = REQUIRED_FIELDS.every((field) => typeof config[field] === 'string' && config[field] !== '');
  if (!registered) return null;
  if (typeof config.deregistered_at === 'string' && config.deregistered_at !== '') return null;
  return { towerId: config.tower_id as string, towerSlug: config.tower_name as string };
}

/**
 * Write cloud config to disk with 0600 permissions.
 * Creates the parent directory if needed.
 */
export function writeCloudConfig(config: CloudConfig): void {
  if (!existsSync(AGENT_FARM_DIR)) {
    mkdirSync(AGENT_FARM_DIR, { recursive: true, mode: 0o700 });
  }

  const configPath = getCloudConfigPath();
  const json = JSON.stringify(config, null, 2) + '\n';
  writeFileSync(configPath, json, { mode: 0o600 });
  // Enforce 0600 even if the file already existed with different permissions
  chmodSync(configPath, 0o600);
}

/**
 * Merge `patch` into the stored config, but only while it still holds
 * `apiKey` — a tunnel acting on what the cloud told it must never overwrite a
 * registration written since that tunnel started (Issue #1871). Returns
 * whether the config was updated.
 */
export function updateCloudConfig(apiKey: string, patch: Partial<CloudConfig>): boolean {
  const current = readCloudConfig();
  if (!current || current.api_key !== apiKey) return false;
  writeCloudConfig({ ...current, ...patch });
  return true;
}

/**
 * Delete the cloud config file. No-op if it doesn't exist.
 */
export function deleteCloudConfig(): void {
  const configPath = getCloudConfigPath();
  if (existsSync(configPath)) {
    unlinkSync(configPath);
  }
}

/**
 * Returns true if a valid cloud config exists.
 */
export function isRegistered(): boolean {
  return readCloudConfig() !== null;
}

/**
 * Returns the path to ~/.agent-farm/machine-id
 */
export function getMachineIdPath(): string {
  return resolve(AGENT_FARM_DIR, MACHINE_ID_FILENAME);
}

const UUID_V4_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/**
 * Get or create a persistent machine ID (UUID v4).
 *
 * Reads from ~/.agent-farm/machine-id if it exists and contains a valid UUID v4.
 * Otherwise generates a new UUID, persists it, and returns it.
 * Enforces 0600 permissions on the file.
 * This ID survives tower deregistration and re-registration.
 */
export function getOrCreateMachineId(): string {
  const machineIdPath = getMachineIdPath();

  if (existsSync(machineIdPath)) {
    const id = readFileSync(machineIdPath, 'utf-8').trim();
    if (id && UUID_V4_REGEX.test(id)) {
      // Enforce 0600 permissions on existing file
      const mode = statSync(machineIdPath).mode & 0o777;
      if (mode !== 0o600) {
        chmodSync(machineIdPath, 0o600);
      }
      return id;
    }
  }

  const id = randomUUID();

  if (!existsSync(AGENT_FARM_DIR)) {
    mkdirSync(AGENT_FARM_DIR, { recursive: true, mode: 0o700 });
  }

  writeFileSync(machineIdPath, id + '\n', { mode: 0o600 });
  return id;
}

/**
 * Mask an API key for logging, showing only the prefix and last 4 chars.
 * Example: "ctk_AbCdEfGhIjKl1234" → "ctk_****1234"
 */
export function maskApiKey(key: string): string {
  const prefixEnd = key.indexOf('_');
  if (prefixEnd === -1 || key.length < prefixEnd + 5) {
    // No prefix or too short — just show last 4
    if (key.length <= 4) return '****';
    return '****' + key.slice(-4);
  }
  const prefix = key.slice(0, prefixEnd + 1); // e.g. "ctk_"
  const last4 = key.slice(-4);
  return `${prefix}****${last4}`;
}
