/**
 * `machineManager.attentionChanges` in the machine config, for a reader that asks every few seconds (Spec
 * 2296): the files are read again only when the date or size of one has changed.
 */

import { configFilesStamp, loadMachineConfig, machineConfigFiles } from '../../../lib/config.js';

/** Whether the Machine Manager is to be told of changes, or why that cannot be read. */
export type AttentionChangesSetting = { on: boolean } | { error: string };

/** What the reader reads, so a test can count it. */
export interface AttentionChangesSettingDeps {
  /** The config files as they are on disk. Throws when one cannot be looked at. */
  stamp(): string;
  /** The setting, from the files. Throws when the config cannot be read or a value in it is wrong. */
  load(): boolean;
}

const MACHINE_CONFIG: AttentionChangesSettingDeps = {
  stamp: () => configFilesStamp(machineConfigFiles()),
  load: () => loadMachineConfig().machineManager?.attentionChanges !== false,
};

export class AttentionChangesSettingReader {
  private last: { stamp: string; setting: AttentionChangesSetting } | null = null;

  constructor(private readonly deps: AttentionChangesSettingDeps = MACHINE_CONFIG) {}

  read(): AttentionChangesSetting {
    try {
      const stamp = this.deps.stamp();
      if (this.last?.stamp === stamp) return this.last.setting;
      this.last = { stamp, setting: this.load() };
      return this.last.setting;
    } catch (err) {
      this.last = null;
      return { error: (err as Error).message };
    }
  }

  private load(): AttentionChangesSetting {
    try {
      return { on: this.deps.load() };
    } catch (err) {
      return { error: (err as Error).message };
    }
  }
}
