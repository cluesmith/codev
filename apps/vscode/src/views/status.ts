import * as vscode from 'vscode';
import type { ConnectionManager } from '../connection-manager.js';
import { getPreflightState, onPreflightChange } from '../preflight/preflight.js';

export class StatusProvider implements vscode.TreeDataProvider<vscode.TreeItem> {
  private readonly changeEmitter = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changeEmitter.event;

  constructor(private connectionManager: ConnectionManager) {
    // Both rows are local state: the CLI row from preflight, the Tower row from the connection.
    // Nothing here asks Tower anything, so no SSE event is a reason to redraw (Issue #2036; the
    // tunnel and cron rows, the two Tower-backed ones, were removed: `afx tower status` and
    // `afx cron list` show the same).
    connectionManager.onStateChange(() => this.changeEmitter.fire());
    // The CLI row reflects preflight state, which changes independently of
    // Tower (e.g. after a recheck) — refresh on its dedicated event too.
    onPreflightChange(() => this.changeEmitter.fire());
  }

  getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(): vscode.TreeItem[] {
    const state = this.connectionManager.getState();
    // The CLI row is driven by preflight state (not the Tower connection), so it
    // renders even when Tower is offline — exactly the case where a missing /
    // outdated CLI is the likely cause. The Tower row is the connection state.
    const towerItem = new vscode.TreeItem(`Tower: ${state}`);
    if (state === 'connected') {
      towerItem.iconPath = new vscode.ThemeIcon('check', new vscode.ThemeColor('testing.iconPassed'));
    } else {
      towerItem.iconPath = new vscode.ThemeIcon('circle-slash', new vscode.ThemeColor('testing.iconFailed'));
    }
    return [this.cliRow(), towerItem];
  }

  /**
   * The "Codev CLI" row. A non-ok status sets a `codev-cli-<status>`
   * contextValue so package.json's inline `view/item/context` menu shows the
   * recheck button; `ok` carries no contextValue, so no button.
   */
  private cliRow(): vscode.TreeItem {
    const { status, cliVersion, towerStatus, runningVersion } = getPreflightState();
    const labelFor: Record<typeof status, string> = {
      ok: `Codev CLI: ${cliVersion ?? 'ready'}`,
      outdated: `Codev CLI: ${cliVersion ?? '?'} (outdated)`,
      missing: 'Codev CLI: not installed',
      pending: 'Codev CLI: checking…',
    };
    const item = new vscode.TreeItem(labelFor[status]);
    // #983: surface the running-Tower version alongside the installed CLI so a
    // divergence (upgraded CLI, un-restarted Tower) is visible proactively.
    const towerLine = towerStatus === 'stale' || towerStatus === 'too-old'
      ? `Running Tower: ${runningVersion ?? 'too old to report'} (restart to update)`
      : runningVersion
        ? `Running Tower: ${runningVersion}`
        : null;
    item.tooltip = [`Installed CLI: ${cliVersion ?? 'not found'}`, towerLine]
      .filter(Boolean)
      .join('\n');
    switch (status) {
      case 'ok':
        item.iconPath = new vscode.ThemeIcon('check', new vscode.ThemeColor('testing.iconPassed'));
        break;
      case 'outdated':
        item.iconPath = new vscode.ThemeIcon('warning', new vscode.ThemeColor('testing.iconQueued'));
        item.contextValue = 'codev-cli-outdated';
        break;
      case 'missing':
        item.iconPath = new vscode.ThemeIcon('error', new vscode.ThemeColor('testing.iconFailed'));
        item.contextValue = 'codev-cli-missing';
        break;
      case 'pending':
        item.iconPath = new vscode.ThemeIcon('sync~spin');
        break;
    }
    return item;
  }
}
