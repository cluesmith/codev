/**
 * What the running Tower was built from, and whether that is what is installed (#2322): one read
 * and one rendering for `afx status` and `afx tower status`.
 */

import chalk from 'chalk';
import type { CodevBuild } from '@cluesmith/codev-types';
import type { TowerClient } from '@cluesmith/codev-sdk/tower-client';
import { describeBuild, notLiveWords, runningBuild } from '../../lib/build-info.js';
import { logger } from '../utils/logger.js';

export interface TowerBuildRead {
  /** The running Tower's build; null when it could not be read (`buildError` says why). */
  build: CodevBuild | null;
  /** The one line when the installed build is not live, or could not be read; null otherwise. */
  notLive: string | null;
  buildError: string | null;
}

/** Ask a running Tower for its build. */
export async function readTowerBuild(client: Pick<TowerClient, 'getVersion'>): Promise<TowerBuildRead> {
  const { ok, data, error } = await client.getVersion();
  if (!ok || data === undefined) return { build: null, notLive: null, buildError: error ?? 'Tower gave no version' };
  if (data.build !== undefined) return { build: data.build, notLive: data.notLive ?? null, buildError: null };
  // A Tower from before #2322 names no build, so it cannot be running the one this command is from.
  const build: CodevBuild = { version: data.version, commit: null, uncommitted: null, builtAt: null, unreadable: null };
  return { build, notLive: notLiveWords(build, runningBuild), buildError: null };
}

/** The `Build` line, with the not-live line under it when there is one. */
export function renderTowerBuild(read: TowerBuildRead, label: string): void {
  logger.kv(label, read.build === null ? chalk.yellow(`could not be read (${read.buildError})`) : describeBuild(read.build));
  if (read.notLive !== null) logger.warn(read.notLive);
}

/** With no Tower to ask: the build this command is from, which is the installed one. */
export function renderInstalledBuild(): void {
  logger.kv('Installed build', describeBuild(runningBuild));
}
