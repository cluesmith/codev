import * as vscode from 'vscode';
import { ConnectionManager } from './connection-manager.js';
import { wireCommandProvider } from './command-relay.js';
import { fireActivity, setActivityHooks, setActivityHooksSuppressed } from './activity-hooks.js';
import { loadActivityHooks } from './load-activity-hooks.js';
import { TerminalManager, terminalSizeItemView } from './terminal-manager.js';
import { openResolvedArchitect, type ResolvableArchitect } from './open-architect.js';
import { OverviewCache } from './views/overview-data.js';
import { spawnBuilder } from './commands/spawn.js';
import { sendMessage } from './commands/send.js';
import { approveGate } from './commands/approve.js';
import { cleanupBuilder } from './commands/cleanup.js';
import { openWorktreeWindow } from './commands/open-worktree-window.js';
import { viewDiff, activateDiffView, openBuilderFileDiff, openPullRequestFileDiff } from './commands/view-diff.js';
import { navigateDiff, navigateDiffToFirst, navigateBuilderDiffToFirst, diffFirstHunk, diffStepHunk, recordDiffNavPosition, recordPullRequestNavPosition, activePullRequestDocument, openBuilderDiffLocation } from './commands/diff-nav.js';
import { PULL_REQUEST_DIFF_CONTEXT_KEY } from './diff-query.js';
import { PullRequestFileTreeItem } from './views/pull-request-file-tree-item.js';
import { activateDiffInjectCodeLens, getDiffInjectEntry, onDidChangeDiffInjectRegistry } from './diff-inject-codelens.js';
import { isStandaloneTextTab } from './diff-tab-input.js';
import { buildBuilderRangeRef, buildBuilderFileRef } from './diff-inject-ref.js';
import { resolvePressCursorRef, resolveCursorContextRef } from './commands/press-cursor-ref.js';
import { runWorktreeDev } from './commands/run-worktree-dev.js';
import { stopWorktreeDev } from './commands/stop-worktree-dev.js';
import { runWorkspaceDev, stopWorkspaceDev } from './commands/run-workspace-dev.js';
import { stopDev, restartDev, switchDevTarget } from './commands/dev-actions.js';
import { openDevUrl } from './commands/open-dev-url.js';
import { architectNameFromArg, extractBuilderId, extractIssueId, extractIssueTitle, type IssueCommandArg } from './commands/command-args.js';
import { pasteImage } from './commands/paste-image.js';
import { openWorktreeFolder } from './commands/open-worktree-folder.js';
import { runWorktreeSetup } from './commands/run-worktree-setup.js';
import { viewPlanFile, viewSpecFile, viewReviewFile } from './commands/view-artifact.js';
import { activateIssueView, viewBacklogIssue } from './commands/view-issue.js';
import { BacklogSearchPanel } from './webviews/backlog-search-panel.js';
import { searchBacklog } from './commands/search-backlog.js';
import { openIssueById } from './commands/open-issue-by-id.js';
import { openPRById } from './commands/open-pr-by-id.js';
import { connectTunnel, disconnectTunnel } from './commands/tunnel.js';
import { listCronTasks } from './commands/cron.js';
import { addReviewComment } from './commands/review.js';
import { activateGateToasts } from './notifications/gate-toast.js';
import { activateMailboxEscalationToasts } from './notifications/mailbox-escalation-toast.js';
import { composeStatusBarText, composeStatusBarTooltip, workspaceActivityBadge } from './mailbox-indicators.js';
import { activateReviewDecorations } from './review-decorations.js';
import { activateReviewComments } from './comments/plan-review.js';
import { activateBuilderReviewComments } from './comments/builder-review.js';
import { ReviewQueueStore } from './review-queue/store.js';
import { submitReview, discardReviewComments, resendReview, markReviewDelivered } from './review-queue/submit.js';
import { feedbackFile, feedbackHunk, feedbackSelection } from './review-queue/feedback.js';
import { activateOverviewNudge } from './review-queue/overview-nudge.js';
import { MarkdownPreviewProvider } from './markdown-preview/preview-provider.js';
import {
  steppedFontSize,
  resolveWriteScope,
  type FontSizeDirection,
  type ConfigScope,
} from './markdown-preview/font-size-control.js';
import {
	READING_AIDS_PLACEHOLDER,
	initialActiveRow,
	readingAidItems,
	type ReadingAidItem,
} from './markdown-preview/reading-aids.js';
import { BuilderSpawnHandler } from './builder-spawn-handler.js';
import { BuilderTerminalLinkProvider, ReconnectTerminalLinkProvider, IssueRefTerminalLinkProvider } from './terminal-link-provider.js';
import { computeBuildersToClose, roleIdsFromBuilders } from './prune-builder-terminals.js';
import { buildBuilderPickRows } from './builder-pick-rows.js';
import { readBuildersFileViewAsTree } from './builders-config.js';
import { deriveAttention, isIdleWaiting } from '@cluesmith/codev-sdk/builder-helpers';
import { BuildersProvider, runBuilderRowClick, agentTargetIsFocused, agentCycleAttemptOrder, type AgentTarget } from './views/builders.js';
import { AgentTreeHosts, agentCycleRoster } from './views/agent-tree-hosts.js';
import { CockpitProvider, COCKPIT_VIEW_ID, cockpitConnectionMode, type CockpitNode } from './views/cockpit.js';
import { DecisionsPanels } from './workspace-views/decisions-panel.js';
import { DecisionsBridge } from './workspace-views/decisions-bridge.js';
import { WorkPanels } from './workspace-views/work-panel.js';
import { DECISIONS_VIEW_TYPE, WORK_VIEW_TYPE } from './workspace-views/messages.js';
import { workspaceViewUnavailableReason } from './workspace-views/availability.js';
import { CockpitArranger } from './cockpit/arrange.js';
import { CockpitAutoArrange } from './cockpit/auto-arrange.js';
import { OverviewRefreshGate } from './views/overview-refresh-gate.js';
// Codev Tower (#1566): the cross-workspace navigation hub — its own activity-bar container.
import { TowerFleetCache } from './views/tower-cache.js';
import { TowerProvider } from './views/tower.js';
import { registerTowerCommands } from './commands/switch-workspace.js';
import { PullRequestsProvider, PullRequestTreeItem } from './views/pull-requests.js';
import { BacklogProvider } from './views/backlog.js';
import { visibleBacklogCount, formatBacklogTitle } from './views/backlog-filter.js';
import { RecentlyClosedProvider } from './views/recently-closed.js';
import { TeamProvider } from './views/team.js';
import { StatusProvider } from './views/status.js';
import { ContextualPanelProvider } from './contextual-panel/panel-provider.js';
import { formatTargetName } from './views/dev-format.js';
import { WorkspaceProvider, buildDashboardUrl } from './views/workspace.js';
import { displayArchitectName, sortArchitectsForPicker } from './views/architect-display.js';
import { validateArchitectName } from '@cluesmith/codev-sdk/architect-name';
import { VSCODE_USER_SENDER } from '@cluesmith/codev-types';
import { resolveMainArchitect, addArchitectRequestMessage, ADD_ARCHITECT_RECIPIENT } from './commands/add-architect.js';
import { pickProfile } from './commands/profile-pick.js';
import { BuilderTreeItem } from './views/builder-tree-item.js';
import { BuilderFileTreeItem } from './views/builder-file-tree-item.js';
import { BuilderDiffCache } from './views/builder-diff-cache.js';
import { BuilderFileDecorationProvider } from './views/builder-file-decoration.js';
import { BacklogGroupTreeItem, BacklogTreeItem } from './views/backlog-tree-item.js';
import { persistAreaGroupExpansion } from './views/area-group-expansion.js';
import { buildArchitectReferenceInjection } from './architect-reference-injection.js';
import { runPreflight, recheckCli, isCliReady, showPreflightFeedback, probeTowerVersion, openWalkthrough, maybeOpenWalkthrough } from './preflight/preflight.js';
import { detectIdeMode, decideActivationTier, activationPolicy, IDE_SIMULATION_ENV_VAR } from './ide-mode.js';
import { detectWorkspace, detectWorkspacePath, detectIsBuilderWorktree } from './workspace-detector.js';
import { loadWorktreeConfig, hasRunnableDevCommand } from './load-worktree-config.js';
import { issueRef } from './issue-id.js';

let connectionManager: ConnectionManager | null = null;
let terminalManager: TerminalManager | null = null;
let outputChannel: vscode.OutputChannel | null = null;
let statusBarItem: vscode.StatusBarItem | null = null;
// Always-visible chip shown only while an `afx dev` PTY is running (#921).
// Created lazily on dev start, disposed on stop — distinct from the connection
// status item above.
let devChipItem: vscode.StatusBarItem | null = null;

// globalState key gating the one-time IDE first-run surface (#1144 Part 3):
// welcome notification + walkthrough, fired only on the very first
// empty-window launch of the Codev IDE.
const IDE_FIRST_RUN_KEY = 'codev.ideFirstRunShown';

/** Map the pure `ConfigScope` onto the VS Code `ConfigurationTarget` enum (#1070). */
function configTargetFor(scope: ConfigScope): vscode.ConfigurationTarget {
	if (scope === 'workspaceFolder') {
		return vscode.ConfigurationTarget.WorkspaceFolder;
	}
	if (scope === 'workspace') {
		return vscode.ConfigurationTarget.Workspace;
	}
	return vscode.ConfigurationTarget.Global;
}

/**
 * Step `codev.markdownPreview.fontSize` one click and persist it back (#1070). Writes to the scope
 * the value already lives in (`resolveWriteScope`) so a workspace override cannot silently swallow
 * the click. The provider's `onDidChangeConfiguration` re-render reflows the open preview.
 *
 * `getConfiguration` is called without a resource, so `inspect()` never surfaces a
 * workspace-FOLDER value — the effective scopes here are global and workspace. `resolveWriteScope`
 * still handles the folder case (unit-tested) as defensive cover if a resource is ever threaded in.
 */
async function stepMarkdownPreviewFontSize(direction: FontSizeDirection): Promise<void> {
	const cfg = vscode.workspace.getConfiguration('codev.markdownPreview');
	const next = steppedFontSize(cfg.get<number>('fontSize', 0), direction);
	await cfg.update('fontSize', next, configTargetFor(resolveWriteScope(cfg.inspect('fontSize') ?? {})));
}

/**
 * "Reading Aids…" (#1802): one QuickPick with a Highlight section and a Cursor section, the
 * current choice of each checked. Picking a row writes that one setting to the scope it already
 * lives in (same rule as the font-size buttons); the provider's config listener re-renders every
 * open preview.
 */
async function pickMarkdownPreviewReadingAid(): Promise<void> {
	const cfg = vscode.workspace.getConfiguration('codev.markdownPreview');
	const rows = readingAidItems(cfg.get('hoverHighlight'), cfg.get('readingCursor'));
	type Pick = vscode.QuickPickItem & { row?: ReadingAidItem };
	const picks: Pick[] = [];
	let section: string | undefined;
	for (const row of rows) {
		if (row.section !== section) {
			section = row.section;
			picks.push({ label: row.section, kind: vscode.QuickPickItemKind.Separator });
		}
		let icon = 'blank';
		if (row.current) {
			icon = 'check';
		}
		picks.push({ label: row.label, iconPath: new vscode.ThemeIcon(icon), row });
	}
	// createQuickPick (not showQuickPick) so the list can open on the current style.
	const quickPick = vscode.window.createQuickPick<Pick>();
	quickPick.title = 'Markdown Preview Reading Aids';
	quickPick.placeholder = READING_AIDS_PLACEHOLDER;
	quickPick.items = picks;
	const start = initialActiveRow(rows);
	const startPick = picks.find((p) => p.row !== undefined && p.row === start);
	if (startPick) {
		quickPick.activeItems = [startPick];
	}
	const chosen = await new Promise<Pick | undefined>((resolve) => {
		quickPick.onDidAccept(() => {
			resolve(quickPick.selectedItems[0]);
			quickPick.hide();
		});
		quickPick.onDidHide(() => {
			resolve(undefined);
			quickPick.dispose();
		});
		quickPick.show();
	});
	if (!chosen?.row || chosen.row.current) {
		return;
	}
	const { setting, value } = chosen.row;
	await cfg.update(setting, value, configTargetFor(resolveWriteScope(cfg.inspect(setting) ?? {})));
}

export async function activate(context: vscode.ExtensionContext) {
	// Layer model (#1144): compute the activation tier before ANY side effect.
	// `onStartupFinished` fires this in every window of every install, so the
	// tier decides which side effects below may run at all. `dormant` (guest
	// mode, no codev workspace) must stay exactly as inert as if activation
	// had never fired: no Tower process, no UI mutation, no state writes.
	// Everything still *registers* (commands, providers, subscriptions) so
	// palette invocations degrade gracefully instead of erroring.
	const ideMode = detectIdeMode({
		appName: vscode.env.appName,
		isDevelopment: context.extensionMode === vscode.ExtensionMode.Development,
		simulationSeam: process.env[IDE_SIMULATION_ENV_VAR],
	});
	const tier = decideActivationTier({
		ideMode,
		hasCodevWorkspace: detectWorkspacePath() !== null,
	});
	const policy = activationPolicy(tier);
	// #1809: a builder-worktree window attaches read-only to the PARENT
	// workspace, so its overview data is the parent's builders. Surfaces that
	// summarize or act on those builders (gate toasts with their Approve button,
	// mailbox-escalation toasts, status-bar counts, the activity-bar badge) stay
	// off in such a window; the parent's own window carries them. Computed once:
	// a folder change restarts the extension host.
	const isBuilderWorktreeWindow = detectIsBuilderWorktree();

	// The two layer-model context keys (#1144). `codev.ideMode` is immutable
	// for the window's lifetime (appName can't change in-process).
	// `codev.hasWorkspace` is codev-workspace-presence: the opened folder is
	// a codev root (or the `codev.workspacePath` override points at one). It
	// gates the workspace-bound views and the viewsWelcome quadrants in
	// package.json. This deliberately deviates from the issue's literal
	// folder-presence definition (agreed at the dev-approval gate): a folder
	// window WITHOUT a codev project must not render Spawn Builder / New
	// Shell rows it can't execute — the original Part 1 bug, one level up.
	// Kept live on folder changes; tier recomputation isn't needed because
	// opening a folder from an empty window restarts the extension host
	// anyway.
	vscode.commands.executeCommand('setContext', 'codev.ideMode', ideMode);
	// `codev.isBuilderWorktree` (#1809): the window is rooted at a
	// `<root>/.builders/<id>` worktree. Codev never activates a worktree; the
	// window attaches read-only to the parent, the Agents view is gated off
	// (absent, not empty) and activity hooks are suppressed.
	const syncHasWorkspaceContext = () => {
		const isBuilderWorktree = detectIsBuilderWorktree();
		setActivityHooksSuppressed(isBuilderWorktree);
		vscode.commands.executeCommand(
			'setContext', 'codev.isBuilderWorktree', isBuilderWorktree);
		return vscode.commands.executeCommand(
			'setContext', 'codev.hasWorkspace',
			detectWorkspacePath() !== null);
	};
	context.subscriptions.push(
		vscode.workspace.onDidChangeWorkspaceFolders(syncHasWorkspaceContext));
	syncHasWorkspaceContext(); // seed initial state
	// Set last, after the two keys above: distinguishes "keys computed" from
	// "extension not activated yet". VS Code treats unset context keys as
	// false, so between workbench restore and activation the viewsWelcome
	// clauses would otherwise read `!hasWorkspace && !ideMode` as true and
	// flash "Open a folder to use Codev" inside a codev workspace for the
	// couple of seconds activation takes. Both welcome entries require
	// `codev.stateKnown`, so pre-activation the view is simply blank
	// (reads as loading) instead of asserting something false.
	vscode.commands.executeCommand('setContext', 'codev.stateKnown', true);

	// Output Channel for diagnostics
	outputChannel = vscode.window.createOutputChannel('Codev');
	context.subscriptions.push(outputChannel);

	// Connection Manager
	connectionManager = new ConnectionManager(context, outputChannel);
	context.subscriptions.push({ dispose: () => connectionManager?.dispose() });

	// Status bar
	statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
	statusBarItem.text = '$(circle-slash) Codev: Offline';
	statusBarItem.command = 'codev.reconnect';
	statusBarItem.tooltip = 'Click to reconnect to Tower';
	// Dormant windows get no status-bar item (#1144): a "Codev: Offline" chip
	// in every vanilla VS Code window is exactly the UI mutation the
	// marketplace-inertness contract forbids.
	if (policy.showStatusBar) {
		statusBarItem.show();
	}
	context.subscriptions.push(statusBarItem);

	connectionManager.onStateChange((state) => {
		if (!statusBarItem) { return; }
		// The overview refresh re-names any waiting architects once connected.
		statusBarItem.tooltip = composeStatusBarTooltip([]);
		switch (state) {
			case 'connected':
				statusBarItem.text = '$(server) Codev: Connected';
				statusBarItem.color = undefined;
				// #983: probe the running Tower's version now that we're connected.
				// Covers activation and every reconnect (incl. after a Tower restart);
				// the in-memory version only changes across a restart, which always
				// severs and re-establishes this connection.
				{
					const client = connectionManager?.getClient();
					if (client) { probeTowerVersion(client); }
				}
				break;
			case 'connecting':
				statusBarItem.text = '$(sync~spin) Codev: Connecting...';
				statusBarItem.color = undefined;
				break;
			case 'reconnecting':
				statusBarItem.text = '$(sync~spin) Codev: Reconnecting...';
				// No warning/error foreground here (#1747): those tokens pair with a
				// background and default to white, illegible on a light status bar.
				statusBarItem.color = undefined;
				break;
			case 'disconnected':
				statusBarItem.text = '$(circle-slash) Codev: Offline';
				statusBarItem.color = undefined;
				break;
		}
	});

	// OverviewCache is created before TerminalManager so it can be injected —
	// TerminalManager uses it for friendly builder tab titles (`Codev: #<id> <title>`).
	const overviewCache = new OverviewCache(connectionManager);

	// Terminal Manager
	terminalManager = new TerminalManager(connectionManager, outputChannel, context.extensionUri, overviewCache);
	context.subscriptions.push({ dispose: () => terminalManager?.dispose() });

	// Who sets the active Codev terminal's size, when this window does not (Spec 2202): the one
	// line the dashboard shows above a terminal, here as a status-bar item whose click takes the
	// size. Shown only while another window (or none) holds it and the real size differs from
	// what this panel would fit, so a window without Codev terminals never shows it.
	const terminalSizeItem = vscode.window.createStatusBarItem('codev.terminalSize', vscode.StatusBarAlignment.Right, 100);
	terminalSizeItem.name = 'Codev Terminal Size';
	terminalSizeItem.command = 'codev.useThisWindowsSize';
	context.subscriptions.push(terminalSizeItem);
	const syncTerminalSizeItem = (): void => {
		const line = terminalManager?.getActiveSizeLine() ?? null;
		if (!line) {
			terminalSizeItem.hide();
			return;
		}
		const view = terminalSizeItemView(line);
		terminalSizeItem.text = view.text;
		terminalSizeItem.tooltip = view.tooltip;
		terminalSizeItem.show();
	};
	context.subscriptions.push(terminalManager.onDidChangeSizeLine(syncTerminalSizeItem));

	// Per-builder pending review-comment queues (#1037). The watcher root is
	// this window's workspace folder — in the main checkout that covers every
	// `.builders/<id>/` queue file for cross-window sync.
	const reviewQueueStore = new ReviewQueueStore(
		vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
	);
	context.subscriptions.push(reviewQueueStore);
	// Load persisted queues so the palette Submit Review and the contextual
	// panel's Code Review body see them right after a reload, before any diff
	// is opened.
	reviewQueueStore.preloadFromDisk();

	// Drive the `codev.terminalFocused` context key so the Cmd/Ctrl+V image
	// paste binding (#736) only applies when a Codev terminal is focused —
	// it must never shadow Cmd+V anywhere else.
	const syncTerminalFocusContext = () =>
		vscode.commands.executeCommand(
			'setContext', 'codev.terminalFocused',
			terminalManager?.isCodevTerminalActive() ?? false);
	// Publish a builder-active event (for configured activity hooks) when a builder
	// terminal is focused. Same subscription as the focus context.
	const announceActiveBuilderFromTerminal = (): void => {
		const id = terminalManager?.getActiveBuilderId();
		if (id) { fireActivity(connectionManager?.getWorkspacePath() ?? null, 'builder-active', { builder: id }); }
	};
	context.subscriptions.push(
		vscode.window.onDidChangeActiveTerminal(() => {
			syncTerminalFocusContext();
			announceActiveBuilderFromTerminal();
			// A terminal the person brings forward in a focused window takes its size (Spec 2202).
			if (vscode.window.state.focused) {
				terminalManager?.takeSizeForActive('focused');
			}
			syncTerminalSizeItem();
		}));
	syncTerminalFocusContext(); // seed initial state

	// Opt-in: force a terminal repaint when the VSCode window regains focus
	// (#1052). The initial-render fix (replay buffer-and-flush) already makes
	// terminals render correctly on open, so this is OFF by default — testing
	// showed no observable refocus corruption it was needed for. It remains as an
	// escape hatch for setups that still see stale/misplaced content after
	// switching back: enabling `codev.terminal.repaintOnRefocus` sends a SIGWINCH
	// redraw (the manual-resize lever) to the terminals on refocus. Read at event
	// time so flipping the setting takes effect on the next focus change with no
	// reload; fired only on the rising edge (unfocused → focused).
	let windowFocused = vscode.window.state.focused;
	context.subscriptions.push(
		vscode.window.onDidChangeWindowState((state) => {
			if (state.focused && !windowFocused) {
				// Re-arm terminal reconnects on wake (#1681). A refocus is the
				// extension host's wake signal (the Node host has no DOM
				// online/visibility events); a slept laptop burns each adapter's
				// six-attempt reconnect budget against the suspended network stack,
				// so re-arm unconditionally here — onWake no-ops a healthy or
				// permanently-gone connection, so it needs no opt-in the way the
				// repaint below does.
				terminalManager?.rearmAllOnWake();
				// Back in this window with a Codev terminal active: it takes that terminal's size
				// (Spec 2202), before the opt-in repaint below, which only the holder sends.
				terminalManager?.takeSizeForActive('focused');
				const enabled = vscode.workspace
					.getConfiguration('codev')
					.get<boolean>('terminal.repaintOnRefocus', false);
				if (enabled) {
					terminalManager?.repaintAllOnRefocus();
				}
				// Publish a window-focus activity event so configured hooks can
				// follow the focused window.
				fireActivity(connectionManager?.getWorkspacePath() ?? null, 'window-focus');
			}
			windowFocused = state.focused;
		}));
		// NOTE: the activation-time `window-focus` publish is deferred until after the
		// initial hooks load (see `seedActivityHooks` below) — firing here would race
		// the async hook fetch and publish into an empty cache.

	// Drive the `codev.hasDevCommand` context key so the builder-row Run/Stop
	// Dev menu entries, the dev keybindings, and the workspace-dev palette
	// entries only surface when a runnable `worktree.devCommand` is configured
	// (#975). These surfaces are global (the keybindings/palette are invokable
	// regardless of whether the Builders tree has rendered), so the key is
	// refreshed by global signals — mirroring the Workspace view's own gate:
	// `onStateChange` for the initial value once Tower is reachable, plus the
	// `codev-config-updated` SSE envelope (fired by Tower's config-file
	// watcher) so the key stays live on `.codev/config(.local).json` edits
	// without a window reload. The config is the Tower-merged 5-layer view
	// (shared + project-local). Fail-safe: a disconnected/error state resolves
	// to `false` — hide, never falsely offer.
	const syncHasDevCommandContext = async () => {
		const config = await loadWorktreeConfig(connectionManager!);
		await vscode.commands.executeCommand(
			'setContext', 'codev.hasDevCommand', hasRunnableDevCommand(config));
	};
	// Cache this workspace's resolved activity hooks (Tower's 5-layer merge, incl.
	// ~/.codev and .codev/config.local.json). Refreshed by the same signals as the
	// dev-command context: Tower reachability + the config-file-change SSE — so
	// edits to .codev/config(.local).json take effect without a window reload.
	const syncActivityHooks = async () => {
		const resolved = await loadActivityHooks(connectionManager!);
		setActivityHooks(resolved?.hooks ?? []);
	};
	// Initial seed: load the hooks FIRST, then publish the activation `window-focus`
	// if this window is focused — so a reload syncs a listener without a focus bounce
	// (the cache is populated before the event fires, unlike a bare activation-time
	// publish which would race the async fetch).
	const seedActivityHooks = async () => {
		await syncActivityHooks();
		if (vscode.window.state.focused) {
			fireActivity(connectionManager?.getWorkspacePath() ?? null, 'window-focus');
		}
	};
	context.subscriptions.push(
		connectionManager.onStateChange(() => { syncHasDevCommandContext(); syncActivityHooks(); }));
	context.subscriptions.push(
		connectionManager.onSSEEvent(({ data }) => {
			try {
				if ((JSON.parse(data) as { type?: unknown }).type === 'codev-config-updated') {
					syncHasDevCommandContext();
					syncActivityHooks();
				}
			} catch {
				// benign — malformed envelope
			}
		}));
	syncHasDevCommandContext(); // seed initial state
	seedActivityHooks();

	// Update status bar with builder + needs-attention counts.
	// Two "needs me" signals: blocked (formal gate) and waiting (at a
	// prompt, turn ended, agent dead, or, with no served state, PTY silent
	// past threshold — see isIdleWaiting in @cluesmith/codev-sdk/builder-helpers).
	// Waiting also counts architects at a prompt or with their agent dead
	// (Spec 1595, deriveAttention's `architects`). Each is shown only when > 0,
	// with its own icon.
	const updateStatusBarCounts = () => {
		if (!statusBarItem || connectionManager?.getState() !== 'connected') { return; }
		if (isBuilderWorktreeWindow) { return; }
		const data = overviewCache.getData();
		if (!data) { return; }
		const builderCount = data.builders.length;
		const now = Date.now();
		const blockedCount = data.builders.filter(b => b.blocked).length;
		const waitingArchitects = deriveAttention(data, now).architects;
		const idleCount = data.builders.filter(b => isIdleWaiting(b, now)).length + waitingArchitects.length;
		// Spec 1313 Phase 8: workspace-wide held-mail count (all recipients, incl.
		// architects — the authoritative `data.heldCount`, not a per-builder sum),
		// with a warning-flavored attention state once a held row has escalated.
		// The text/fold logic is pure + unit-tested in `composeStatusBarText`.
		const heldCount = data.heldCount;
		const escalated = data.mailboxEscalated === true;
		statusBarItem.text = composeStatusBarText(builderCount, blockedCount, idleCount, heldCount, escalated);
		statusBarItem.tooltip = composeStatusBarTooltip(waitingArchitects.map(a => a.architect));
		// Amber background is the persistent, log-free attention state for the count;
		// it clears when the escalated row resolves (an overview refetch on the
		// held-state-change broadcast flips `mailboxEscalated` back to false).
		statusBarItem.backgroundColor = (heldCount > 0 && escalated)
			? new vscode.ThemeColor('statusBarItem.warningBackground')
			: undefined;
	};

	// List views show their item count in the title: "Agents (3)".
	// createTreeView (not registerTreeDataProvider) is required to get a
	// settable .title. When there's no data yet (disconnected/loading) the
	// title falls back to the plain base name — no misleading "(0)".
	let buildersView: vscode.TreeView<vscode.TreeItem> | undefined;
	let pullRequestsView: vscode.TreeView<vscode.TreeItem> | undefined;
	let backlogView: vscode.TreeView<vscode.TreeItem> | undefined;
	let recentlyClosedView: vscode.TreeView<vscode.TreeItem> | undefined;
	const readBacklogShowAll = () =>
		vscode.workspace.getConfiguration('codev').get<boolean>('backlogShowAll', false);
	const updateListViewTitles = () => {
		const data = overviewCache.getData();
		const withCount = (base: string, n: number | undefined) =>
			typeof n === 'number' ? `${base} (${n})` : base;
		if (buildersView) { buildersView.title = withCount('Agents', data?.builders.length); }
		if (pullRequestsView) { pullRequestsView.title = withCount('Pull Requests', data?.pendingPRs.length); }
		if (backlogView) {
			// Backlog title reflects the *visible* row count (mine-only vs show-all),
			// not the unfiltered spawnable total. `formatBacklogTitle` renders
			// `Backlog (V of T)` when the mine-only filter is hiding rows, so the
			// "of T" affordance signals "click the eye icon to see all".
			const { visible, total } = data
				? visibleBacklogCount(data, readBacklogShowAll())
				: { visible: undefined, total: undefined };
			backlogView.title = formatBacklogTitle(visible, total);
		}
		if (recentlyClosedView) { recentlyClosedView.title = withCount('Recently Closed', data?.recentlyClosed.length); }
	};

	// Activity-bar badge — paint the "needs me" count on the Codev icon and, with
	// the same value, on the Cockpit's (Spec 1963). Combines blocked (formal gate),
	// idle-waiting (PTY silent past threshold), held mail and waiting architects.
	// VSCode has no container-level badge API; per-view `TreeView.badge` bubbles up
	// to the activity-bar icon when the sidebar is hidden, so badging the Agents and
	// Cockpit views is how we paint the two icons. The count, and its suppression
	// (disconnected, no data, builder-worktree window #1809), is computed once in
	// the pure `workspaceActivityBadge` and assigned to every agent view.
	let agentTreeHosts: AgentTreeHosts | undefined;
	const updateActivityBadge = () => {
		agentTreeHosts?.setBadge(workspaceActivityBadge(overviewCache.getData(), {
			connected: connectionManager?.getState() === 'connected',
			builderWorktreeWindow: isBuilderWorktreeWindow,
		}));
	};

	// Close builder/dev terminal tabs when their builder disappears from the
	// overview data. Covers cleanup triggered from the VSCode "Cleanup Builder"
	// command, `afx cleanup` on the CLI, or any other removal path — otherwise
	// Tower kills the PTY but the VSCode tab lingers as a dead "Process exited"
	// entry. Uses a present→absent diff so freshly-spawned builders whose first
	// state refresh hasn't landed aren't pre-emptively closed.
	//
	// Reads from `overviewCache.getData()` — i.e. `/api/overview.builders`,
	// which is sourced from `discoverBuilders`' `readdirSync(.builders/)` scan
	// (see #883). The previous `getWorkspaceState` source was rebuilt from
	// SQLite `terminal_sessions` and got pinned open by surviving shellper
	// processes after `afx cleanup`, so the diff never saw the absence.
	let prevRoleIds: Set<string> | null = null;
	const pruneClosedBuilderTerminals = (): void => {
		const data = overviewCache.getData();
		if (!data?.builders) { return; }
		const currRoleIds = roleIdsFromBuilders(data.builders);
		for (const roleId of computeBuildersToClose(prevRoleIds, currRoleIds)) {
			terminalManager?.closeBuilderTerminal(roleId);
		}
		prevRoleIds = currRoleIds;
	};

	// Sidebar TreeViews (overviewCache created above, before TerminalManager)
	context.subscriptions.push({ dispose: () => overviewCache.dispose() });
	overviewCache.onDidChange(() => {
		updateStatusBarCounts();
		pruneClosedBuilderTerminals();
		updateListViewTitles();
		updateActivityBadge();
	});

	// Shared across the Builders tree (second-level changed files) and the
	// SCM-style file decorations so both read one TTL-guarded git result.
	const builderDiffCache = new BuilderDiffCache();
	context.subscriptions.push(
		{ dispose: () => builderDiffCache.dispose() },
		vscode.window.registerFileDecorationProvider(new BuilderFileDecorationProvider(builderDiffCache)),
	);

	// #913: the Builders view no longer persists per-group expansion (groups are
	// ephemeral nav state — default expanded each session). Delete any value left
	// by a prior install so the dead state doesn't linger; updating to `undefined`
	// removes the key and is idempotent across activations. Both axis keys are
	// cleared (#952 added the stage axis after #913 was filed). Skipped in
	// dormant windows (#1144): a window that never ran the old code has nothing
	// to clean, and dormant means no state writes at all.
	if (policy.writeCleanupState) {
		context.workspaceState.update('codev.buildersGroupExpansion', undefined);
		context.workspaceState.update('codev.buildersStageGroupExpansion', undefined);
	}

	// The machine-wide fleet cache (#1566). Created here, ahead of the Tower view
	// below, because the Cockpit reads it too: other workspaces' rows come from the
	// overviews it already fetches (Spec 1963).
	const towerCache = new TowerFleetCache(connectionManager, Date.now, (message) => outputChannel?.appendLine(message));
	context.subscriptions.push({ dispose: () => towerCache.dispose() });

	// List views use createTreeView so their title can carry a live item
	// count; the rest stay on registerTreeDataProvider.
	const buildersProvider = new BuildersProvider(overviewCache, builderDiffCache);
	buildersView = vscode.window.createTreeView('codev.agents', { treeDataProvider: buildersProvider });
	context.subscriptions.push(buildersProvider.attachView(buildersView));
	// The Codev Cockpit (Spec 1963): one tree, Tower → workspaces → architects →
	// builders. This window's workspace acts (same rows as Agents, scoped ids);
	// every other workspace navigates to its own window.
	const cockpitProvider = new CockpitProvider({
		connectionManager,
		terminalManager: terminalManager!,
		loadWorktreeConfig: () => loadWorktreeConfig(connectionManager!),
		towerCache,
		overviewCache,
		diffCache: builderDiffCache,
		builderWorktreeWindow: isBuilderWorktreeWindow,
		connection: cockpitConnectionMode(
			policy.initializeConnection,
			vscode.workspace.getConfiguration('codev').get<boolean>('autoConnect', true),
		),
	});
	const cockpitView: vscode.TreeView<CockpitNode> = vscode.window.createTreeView(COCKPIT_VIEW_ID, { treeDataProvider: cockpitProvider });
	context.subscriptions.push(cockpitProvider.attachView(cockpitView));
	// The Attention panel (Spec 1963; the Decisions panel before Spec 2209): one per window, for this window's workspace, with every Tower
	// call made here. Its serializer restores an open panel after a window reload.
	// Whether the window has a workspace is read from its folders, not from the connection manager:
	// a reload's restore reaches the serializer before `initialize()` has set the manager's workspace,
	// and a null there would close the restored panel.
	const decisionsPanels = new DecisionsPanels({
		extensionUri: context.extensionUri,
		bridge: new DecisionsBridge(connectionManager),
		unavailableReason: () => workspaceViewUnavailableReason('Attention', {
			builderWorktreeWindow: isBuilderWorktreeWindow,
			workspacePath: detectWorkspacePath(),
		}),
		log: (line) => outputChannel?.appendLine(line),
	});
	context.subscriptions.push(
		decisionsPanels,
		vscode.window.registerWebviewPanelSerializer(DECISIONS_VIEW_TYPE, decisionsPanels),
	);
	// The Work panel (Spec 1963): one per window, fed from this window's OverviewCache (the
	// sidebar's source), with each kept dashboard action mapped to its VS Code equivalent. Its
	// availability is read from the window's folders, as Decisions' is.
	const workPanels = new WorkPanels({
		extensionUri: context.extensionUri,
		overview: overviewCache,
		connection: connectionManager,
		actions: {
			openBuilder: async (builderId) => terminalManager?.openBuilderByRoleOrId(builderId, true),
			newShell: async () => vscode.commands.executeCommand('codev.newShell'),
			openFile: async (fsPath) => vscode.commands.executeCommand('vscode.open', vscode.Uri.file(fsPath)),
			warn: (message) => { void vscode.window.showWarningMessage(message); },
		},
		workspacePath: () => detectWorkspacePath(),
		unavailableReason: () => workspaceViewUnavailableReason('Work', {
			builderWorktreeWindow: isBuilderWorktreeWindow,
			workspacePath: detectWorkspacePath(),
		}),
		log: (line) => outputChannel?.appendLine(line),
	});
	context.subscriptions.push(
		workPanels,
		vscode.window.registerWebviewPanelSerializer(WORK_VIEW_TYPE, workPanels),
	);
	// The live architect roster of this window's workspace, read from Tower as `codev.openArchitectTerminal`
	// and *Arrange Cockpit* resolve it. Undefined when it cannot be read: the user is told why, or, with
	// `quiet` (the Cockpit's automatic arrange, which nobody asked for), it is only logged.
	const readArchitectRoster = async (quiet = false): Promise<ResolvableArchitect[] | undefined> => {
		const tell = (message: string) => {
			if (quiet) { outputChannel?.appendLine(`${message} (the architect was not placed)`); } else { vscode.window.showErrorMessage(message); }
		};
		const client = connectionManager?.getClient();
		const workspacePath = connectionManager?.getWorkspacePath();
		if (!client || !workspacePath || connectionManager?.getState() !== 'connected') {
			tell('Codev: Not connected to Tower');
			return undefined;
		}
		try {
			const state = await client.getWorkspaceState(workspacePath);
			// Resolve the architect list. Prefer the new `architects`
			// collection (Spec 786 Phase 5); fall back to the scalar
			// `architect` for older Tower versions.
			const architects = state?.architects ?? (state?.architect ? [state.architect] : []);
			return architects;
		} catch {
			tell('Codev: Failed to get workspace state');
			return undefined;
		}
	};
	// *Arrange Cockpit* (Spec 1963): the `main` architect | (Work over Decisions). Offered where Work and
	// Decisions are: not in a builder-worktree or no-workspace window, where the command says why.
	const arrangeUnavailableReason = () => workspaceViewUnavailableReason('Arrange Cockpit', {
		builderWorktreeWindow: isBuilderWorktreeWindow,
		workspacePath: detectWorkspacePath(),
	});
	const cockpitArranger = new CockpitArranger({
		unavailableReason: arrangeUnavailableReason,
		readArchitects: readArchitectRoster,
		// The editor-area override: this action puts the architect in the left editor group even with
		// `codev.terminalPosition: panel`.
		// Thrown, not skipped: arrange then stops and says why. (Set in activation before this; cleared
		// only on deactivate.)
		openArchitect: async (terminalId, name) => {
			if (!terminalManager) { throw new Error('the terminal manager is not running'); }
			return terminalManager.openArchitect(terminalId, name, true, 'editor');
		},
		architectTerminal: (name) => terminalManager?.getArchitectTerminal(name),
		work: workPanels,
		decisions: decisionsPanels,
		log: (line) => outputChannel?.appendLine(line),
	});
	// The first show of the Cockpit in a window session arranges it, once the first connection attempt
	// has finished (`ready()`, at the end of activation), unless `codev.cockpit.autoArrange` is off.
	const cockpitAutoArrange = new CockpitAutoArrange({
		view: cockpitView,
		offered: () => arrangeUnavailableReason() === null,
		enabled: () => vscode.workspace.getConfiguration('codev').get<boolean>('cockpit.autoArrange', true),
		arrange: () => cockpitArranger.arrange('auto'),
		globalState: context.globalState,
		disable: () => vscode.workspace.getConfiguration('codev')
			.update('cockpit.autoArrange', false, vscode.ConfigurationTarget.Global),
		log: (line) => outputChannel?.appendLine(line),
	});
	context.subscriptions.push(cockpitAutoArrange);
	// Builders accordion (#913), row-click expand, follow-reveals, the
	// builder-active hook and the badge act on whichever of the two views a row
	// belongs to. The accordion is toggled via the header button /
	// `codev.buildersAutoCollapse`; expanding one builder auto-collapses the OTHER
	// builder rows of the same view, so a reviewer can't have diffs from unrelated
	// worktrees open at once. Group headers are left alone.
	const readAccordion = () =>
		vscode.workspace.getConfiguration('codev').get<boolean>('buildersAutoCollapse', true);
	agentTreeHosts = new AgentTreeHosts([
		{ view: buildersView, rows: buildersProvider, revealWhenNoneVisible: true },
		{ view: cockpitView, rows: cockpitProvider },
	], readAccordion());
	const hosts = agentTreeHosts;
	// Publish a builder-active event when a builder row is selected in either view.
	// Builder tree items carry `builderId` (= OverviewBuilder.id); selecting a
	// builder's root node or a file row re-targets any configured hook.
	context.subscriptions.push(
		cockpitView,
		cockpitProvider,
		...hosts.wireSelection((builderId) => {
			fireActivity(connectionManager?.getWorkspacePath() ?? null, 'builder-active', { builder: builderId });
		}),
	);
	// Pull Requests (#2008): each row expands into the PR's changed files, read
	// from the main checkout after the head commit is fetched under the hidden
	// refs/codev/pr/ namespace. The PR detail (head commit) is a Tower forge read.
	const pullRequestSource = {
		repo: () => connectionManager?.getWorkspacePath() ?? undefined,
		loadPR: async (prId: string) => {
			const client = connectionManager?.getClient();
			const workspacePath = connectionManager?.getWorkspacePath();
			if (!client || !workspacePath) { return null; }
			return client.getPR(prId, workspacePath);
		},
	};
	const pullRequestsProvider = new PullRequestsProvider(overviewCache, {
		diffCache: builderDiffCache,
		...pullRequestSource,
	});
	pullRequestsView = vscode.window.createTreeView('codev.pullRequests', { treeDataProvider: pullRequestsProvider });
	const prView = pullRequestsView;
	const backlogProvider = new BacklogProvider(overviewCache, context.workspaceState);
	backlogView = vscode.window.createTreeView('codev.backlog', { treeDataProvider: backlogProvider });
	context.subscriptions.push(...persistAreaGroupExpansion(
		backlogView, BacklogGroupTreeItem, backlogProvider.expansion,
	));
	recentlyClosedView = vscode.window.createTreeView('codev.recentlyClosed', { treeDataProvider: new RecentlyClosedProvider(overviewCache) });
	// Seed the badge so it's correct immediately if overview data is already
	// cached, instead of waiting for the next onDidChange tick.
	updateActivityBadge();
	// And follow the connection: `OverviewCache` keeps its last-known data and
	// emits nothing on a disconnect, so without this both buttons would keep a
	// stale badge through a Tower outage.
	context.subscriptions.push(connectionManager.onStateChange(() => updateActivityBadge()));
	const teamProvider = new TeamProvider(connectionManager);
	// A tree view (not a bare provider registration) so the provider can skip
	// fetches while the People view (`codev.team`) is hidden (#1919).
	const teamView = vscode.window.createTreeView('codev.team', { treeDataProvider: teamProvider });
	teamProvider.attachView(teamView);
	// Spec 786 Phase 6: hold the WorkspaceProvider so commands like
	// `codev.removeArchitect` can call `.refresh()` after mutating Tower
	// state (architects added/removed don't otherwise fire an event the
	// sidebar listens for).
	const workspaceProvider = new WorkspaceProvider(connectionManager, terminalManager!);
	// Holds the CLI preflight row (#791); it self-refreshes on `onPreflightChange`.
	const statusProvider = new StatusProvider(connectionManager);
	// Contextual bottom-panel view (#1049) — the sole view in #812's codevPanel. Resolves the active
	// surface and posts a ModeDescriptor to its webview. Takes the terminal manager for the
	// builder-terminal surface (getActiveBuilderId). (#921's Codev Dev panel view was removed —
	// its status is carried by the status-bar chip below.)
	// #1809: in a builder-worktree window the panel is pinned to that worktree's own builder.
	const windowWorkspace = detectWorkspace();
	let pinnedPanelBuilderId: string | undefined;
	if (windowWorkspace?.kind === 'builder-worktree') {
		pinnedPanelBuilderId = windowWorkspace.builderId;
	}
	const contextualPanelProvider = new ContextualPanelProvider(
		context.extensionUri, terminalManager!, overviewCache, reviewQueueStore, pinnedPanelBuilderId);
	context.subscriptions.push(
		buildersView,
		pullRequestsView,
		backlogView,
		recentlyClosedView,
		vscode.window.registerTreeDataProvider('codev.workspace', workspaceProvider),
		teamView,
		teamProvider,
		vscode.window.registerTreeDataProvider('codev.status', statusProvider),
		vscode.window.registerWebviewViewProvider(
			ContextualPanelProvider.viewType,
			contextualPanelProvider,
			{ webviewOptions: { retainContextWhenHidden: true } },
		),
		{ dispose: () => contextualPanelProvider.dispose() },
	);

	// Status-bar chip for the dev surface (#921) — the always-visible "a dev is running" indicator,
	// driven off the single dev-terminal source of truth. (#1049 removed the Codev Dev panel view;
	// the chip is display-only now — there is no panel to focus.)
	const updateDevChip = (target: string | null): void => {
		if (target) {
			if (!devChipItem) {
				devChipItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 99);
				// #1049 removed the Codev Dev panel; the chip reveals the running dev PTY's terminal tab.
				devChipItem.command = 'codev.dev.reveal';
			}
			// server-process (a running dev), not zap — $(zap) reads as AI/sparkle in VSCode.
			devChipItem.text = `$(server-process) Dev: ${target}`;
			// Default foreground on purpose (#1747): `statusBarItem.prominentForeground`
			// pairs with a prominent background the API cannot set (backgroundColor
			// only honors error/warning), and light themes make it white-on-light.
			devChipItem.tooltip = `Codev dev running for ${target}. Click to show the dev terminal`;
			devChipItem.show();
		} else if (devChipItem) {
			devChipItem.dispose();
			devChipItem = null;
		}
	};
	const refreshDevSurface = (): void => {
		const builderId = terminalManager?.listDevTerminals()[0]?.builderId ?? null;
		const target = builderId ? formatTargetName(builderId) : null;
		updateDevChip(target);
		vscode.commands.executeCommand('setContext', 'codev.devRunning', target !== null);
	};
	context.subscriptions.push(
		terminalManager.onDidChangeDevTerminals(refreshDevSurface),
		{ dispose: () => { devChipItem?.dispose(); devChipItem = null; } },
	);
	refreshDevSurface(); // seed from any dev already running at activation

	// VSCode gives no control over a panel tab's position, so a freshly
	// contributed container lands last and spills into the `...` overflow.
	// Reveal it exactly once (per profile) so the user discovers the tab; the
	// globalState flag makes this a one-time nudge, not an every-launch
	// interruption. After the reveal VSCode persists the tab as shown.
	// Gated by tier (#1144): a dormant window must neither steal focus nor
	// write globalState — and must not consume the one-time flag, so the
	// nudge still fires on the user's first *codev* window.
	const PANEL_REVEALED_KEY = 'codev.panelRevealedOnce';
	if (policy.revealPanelOnce && !context.globalState.get(PANEL_REVEALED_KEY)) {
		vscode.commands.executeCommand('workbench.view.extension.codevPanel');
		context.globalState.update(PANEL_REVEALED_KEY, true);
	}

	// Builders accordion, per view (see `agentTreeHosts` above). The context key
	// drives the toggle buttons in both title bars.
	vscode.commands.executeCommand('setContext', 'codev.buildersAutoCollapse', readAccordion());
	context.subscriptions.push(
		...hosts.wireAccordion(),
		vscode.workspace.onDidChangeConfiguration((e) => {
			if (!e.affectsConfiguration('codev.buildersAutoCollapse')) { return; }
			const on = readAccordion();
			hosts.setAccordionEnabled(on);
			vscode.commands.executeCommand('setContext', 'codev.buildersAutoCollapse', on);
		}),
	);

	// Builders active-file sync (#1066): when the active editor becomes a tracked
	// builder-diff file, reveal + select its row in the Builders tree — the
	// Explorer's `explorer.autoReveal` for builder diffs. One function covers
	// every entry point that moves the diff editor without touching the sidebar:
	// keyboard navigation (#1060), clicking a file in the multi-file View Diff,
	// and the per-file diff. The `getDiffInjectEntry` gate is the no-hijack
	// guarantee: a normal source file or the diff's base/left side (not in the
	// registry) resolves to undefined, leaving the selection alone. `focus:false`
	// keeps focus in the editor — the sidebar follows, it doesn't grab.
	//
	// Fired on BOTH the active-editor change AND the diff-inject registry change,
	// because `openBuilderFileDiff` opens the diff (→ active-editor event) *before*
	// it registers the file (→ registry event). On a file's first open the
	// active-editor event sees an empty registry and bails; the registry event
	// then re-runs the reveal once the entry exists. Same dual-trigger the
	// context-key sync uses (see `activateDiffInjectCodeLens`).
	const readAutoReveal = () =>
		vscode.workspace.getConfiguration('codev').get<boolean>('buildersAutoReveal', true);
	const revealActiveBuilderFile = async (): Promise<void> => {
		if (!readAutoReveal()) { return; }
		const fsPath = vscode.window.activeTextEditor?.document.uri.fsPath;
		if (!fsPath) { return; }
		const entry = getDiffInjectEntry(fsPath);
		if (!entry) { return; }
		// Skip the reveal when the builder file is open as a normal editor tab
		// rather than in a diff. The registry is keyed by the worktree file path,
		// which a standalone open shares — gating this out keeps a plain open from
		// hijacking the sidebar selection. (Checking "plain text tab" rather than
		// "diff tab" avoids TabInputTextMultiDiff, absent from stable @types/vscode.)
		if (isStandaloneTextTab(vscode.window.tabGroups.activeTabGroup?.activeTab?.input)) { return; }
		// Reveal in every visible agent view that holds the row (the Agents view
		// alone when none is visible, as before the Cockpit). The active editor may
		// change during a lookup (rapid navigation); a slow lookup must not
		// override a newer file's reveal.
		await hosts.revealFile(entry.builderId, entry.relPath,
			() => vscode.window.activeTextEditor?.document.uri.fsPath === fsPath);
	};
	// Publish a builder-active event when a builder diff is under review, so a
	// configured hook can follow it. The diff session entry already carries the
	// builder id (`OverviewBuilder.id`) — fire it directly. Same diff-only gate as
	// the reveal above (registry entry present + not a standalone tab), so a plain
	// source file or the diff's base side doesn't re-target the hook.
	const announceActiveBuilderFromEditor = (): void => {
		const fsPath = vscode.window.activeTextEditor?.document.uri.fsPath;
		if (!fsPath) { return; }
		const entry = getDiffInjectEntry(fsPath);
		if (!entry) { return; }
		if (isStandaloneTextTab(vscode.window.tabGroups.activeTabGroup?.activeTab?.input)) { return; }
		fireActivity(connectionManager?.getWorkspacePath() ?? null, 'builder-active', { builder: entry.builderId });
	};
	context.subscriptions.push(
		vscode.window.onDidChangeActiveTextEditor(() => { revealActiveBuilderFile(); announceActiveBuilderFromEditor(); }),
		onDidChangeDiffInjectRegistry(() => { revealActiveBuilderFile(); announceActiveBuilderFromEditor(); }),
	);

	// Pull Requests active-file sync (#2008): the PR counterpart of the reveal
	// above. A PR diff is never in the diff-inject registry (it is not a builder),
	// so the active tab's `codev-diff:` URI is decoded instead. Same setting, same
	// focus:false. No builder-active event: a PR has no builder. The context key
	// scopes the next/previous-file keybindings to PR diffs too.
	const revealActivePullRequestFile = async (): Promise<void> => {
		const doc = activePullRequestDocument();
		vscode.commands.executeCommand('setContext', PULL_REQUEST_DIFF_CONTEXT_KEY, doc !== undefined);
		if (!doc || !readAutoReveal() || !prView.visible) { return; }
		const item = await pullRequestsProvider.findFileItem(doc.prId, doc.relPath);
		if (!item) { return; }
		const current = activePullRequestDocument();
		if (current?.prId !== doc.prId || current.relPath !== doc.relPath) { return; }
		try {
			await prView.reveal(item, { select: true, expand: true, focus: false });
		} catch {
			// Benign if the row is gone (the PR closed mid-reveal).
		}
	};
	revealActivePullRequestFile();
	context.subscriptions.push(
		vscode.window.onDidChangeActiveTextEditor(() => { revealActivePullRequestFile(); }),
		vscode.window.tabGroups.onDidChangeTabs(() => { revealActivePullRequestFile(); }),
	);

	// Builders file-view-as-tree: each builder's changed-files list renders
	// as a folder tree (with single-child folder chains compacted, like
	// VSCode SCM) when on, or as a flat list when off. Toggle via the
	// header button / `codev.buildersFileViewAsTree`. Same mechanics as
	// accordion above — read setting, mirror to context key, refresh
	// provider on change so the tree redraws in the new mode.
	vscode.commands.executeCommand('setContext', 'codev.buildersFileViewAsTree', readBuildersFileViewAsTree());
	context.subscriptions.push(
		vscode.workspace.onDidChangeConfiguration((e) => {
			if (!e.affectsConfiguration('codev.buildersFileViewAsTree')) { return; }
			vscode.commands.executeCommand('setContext', 'codev.buildersFileViewAsTree', readBuildersFileViewAsTree());
			// Both views render changed files (Agents and the Cockpit), and so do
			// the Pull Requests rows (#2008).
			hosts.refreshAll();
			pullRequestsProvider.refresh();
		}),
	);

	// Builders grouping axis: stage (action axis, default) vs area (domain axis).
	// Same mechanics as the file-tree toggle — read the `codev.buildersGroupBy`
	// setting, mirror to a context key so the paired title-bar commands swap
	// correctly, refresh the provider on change so the tree re-groups immediately.
	const readBuildersGroupBy = () =>
		vscode.workspace.getConfiguration('codev').get<string>('buildersGroupBy', 'stage');
	vscode.commands.executeCommand('setContext', 'codev.buildersGroupBy', readBuildersGroupBy());
	context.subscriptions.push(
		vscode.workspace.onDidChangeConfiguration((e) => {
			if (!e.affectsConfiguration('codev.buildersGroupBy')) { return; }
			vscode.commands.executeCommand('setContext', 'codev.buildersGroupBy', readBuildersGroupBy());
			buildersProvider.refresh();
		}),
	);

	// Backlog mine-only / show-all toggle. Default is `false` (mine-only)
	// so a fresh install opens to "what's on my plate". Same mechanics as
	// the two toggles above: read setting, mirror to context key so the
	// paired view-title commands swap correctly, refresh the provider on
	// change so the filter takes effect immediately. `readBacklogShowAll`
	// is hoisted above `updateListViewTitles` so the title-count helper
	// can read it on every refresh.
	vscode.commands.executeCommand('setContext', 'codev.backlogShowAll', readBacklogShowAll());
	context.subscriptions.push(
		vscode.workspace.onDidChangeConfiguration((e) => {
			if (!e.affectsConfiguration('codev.backlogShowAll')) { return; }
			vscode.commands.executeCommand('setContext', 'codev.backlogShowAll', readBacklogShowAll());
			backlogProvider.refresh();
			// Title-count depends on the showAll flag too — refresh it in lockstep
			// with the tree, otherwise the title stays stale until the next overview
			// tick rebroadcasts.
			updateListViewTitles();
		}),
	);

	// Periodic overview refresh while any overview-backed view is visible
	// (`OverviewRefreshGate`): the Codev container's list views, the Cockpit and
	// the Work panel, so with only the Cockpit or only Work visible this
	// workspace's overview stays current.
	const readOverviewRefreshSeconds = (): number => {
		const s = vscode.workspace.getConfiguration('codev').get<number>('overviewRefreshSeconds', 60);
		return typeof s === 'number' && Number.isFinite(s) && s > 0 ? s : 0;
	};
	const overviewRefreshGate = new OverviewRefreshGate(
		[buildersView, pullRequestsView, backlogView, recentlyClosedView, cockpitView, workPanels],
		readOverviewRefreshSeconds,
		() => { if (connectionManager?.getState() === 'connected') { void overviewCache.refresh(); } },
		() => { void overviewCache.refresh(); }, // resume → immediate refresh
	);
	context.subscriptions.push(
		...overviewRefreshGate.wire(),
		vscode.workspace.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration('codev.overviewRefreshSeconds')) { overviewRefreshGate.restart(); }
		}),
		overviewRefreshGate,
	);
	overviewRefreshGate.reconcile();

	// Refresh overview on connect + set team visibility
	connectionManager.onStateChange(async (state) => {
		if (state === 'connected') {
			overviewCache.refresh();
			// Check if team is enabled for this workspace
			const client = connectionManager?.getClient();
			const workspacePath = connectionManager?.getWorkspacePath();
			if (client && workspacePath) {
				const wsState = await client.getWorkspaceState(workspacePath);
				vscode.commands.executeCommand('setContext', 'codev.teamEnabled', wsState?.teamEnabled ?? false);
			}
		}
	});

	// Command registration helpers (#791). Two registrars; the one you call IS
	// the guard decision, so there's no separate list or per-call flag to keep
	// in sync:
	//   - `regCli`  — the command needs the codev CLI / Tower. When the CLI is
	//                 missing or outdated it no-ops with point-of-action feedback
	//                 (via `guard` → `showPreflightFeedback`: a modal "run setup"
	//                 toast on the first click, an ephemeral status-bar message on
	//                 later clicks) instead of failing with a misleading "not
	//                 connected to Tower" error.
	//   - `reg`     — CLI-independent command (recovery paths like reconnect /
	//                 recheck, config toggles, read-only viewers); registered
	//                 with no guard.
	// `isCliReady` is optimistic during the brief startup preflight window
	// (treats the not-yet-resolved `pending` state as ready) so healthy installs
	// are never blocked.
	const guard = <A extends unknown[], R>(handler: (...args: A) => R) =>
		(...args: A): R | undefined => {
			if (isCliReady()) { return handler(...args); }
			showPreflightFeedback();
			return undefined;
		};
	const reg = <A extends unknown[]>(id: string, handler: (...args: A) => unknown) =>
		// eslint-disable-next-line no-restricted-syntax -- this IS the reg helper (#791)
		vscode.commands.registerCommand(id, handler);
	const regCli = <A extends unknown[]>(id: string, handler: (...args: A) => unknown) =>
		// eslint-disable-next-line no-restricted-syntax -- this IS the regCli helper (#791)
		vscode.commands.registerCommand(id, guard(handler));

	// Issue 1104: write the Agents group-by axis, used by the three
	// `agentsCycleGroupFrom*` toolbar buttons (one visible at a time).
	const setGroupBy = (axis: 'stage' | 'area' | 'architect') =>
		vscode.workspace.getConfiguration('codev').update('buildersGroupBy', axis, vscode.ConfigurationTarget.Global);

	// --- Codev Tower (#1566): cross-workspace navigation hub -----------------------------------
	// A separate activity-bar container (machine-scope), distinct from the workspace-scope views
	// above. Its own cross-workspace cache fans out per-workspace overviews over the SAME shared SSE
	// (connectionManager.onSSEEvent) — no second EventSource. The container icon's badge carries the
	// machine-wide needs-attention count (only this container badges — the badge means machine-scope).
	// Registered here (after reg/regCli) so its commands route through the CLI-preflight guard.
	const towerProvider = new TowerProvider(towerCache, connectionManager);
	context.subscriptions.push(towerProvider);
	const towerView = vscode.window.createTreeView('codev.tower', {
		treeDataProvider: towerProvider,
	});
	const updateTowerBadge = (): void => {
		const count = towerCache.getAttentionCount();
		if (count > 0) {
			const noun = count === 1 ? 'workspace needs' : 'workspaces need';
			towerView.badge = { value: count, tooltip: `${count} ${noun} attention` };
		} else {
			towerView.badge = undefined;
		}
	};
	updateTowerBadge();
	registerTowerCommands(context, connectionManager, towerCache, regCli);
	context.subscriptions.push(
		towerView,
		towerCache.onDidChange(updateTowerBadge),
		reg('codev.tower.refresh', () => towerCache.refresh()),
		// The Cockpit reads both caches: this window's overview and the fleet.
		reg('codev.cockpit.refresh', () => Promise.all([overviewCache.refresh(), towerCache.refresh()])),
		// The Workspace view's *Open Web Interface* row, as an action on this window's workspace row.
		// The row's menu passes the row; the URL is always this window's workspace.
		reg('codev.cockpit.openWebInterface', async () => {
			const url = buildDashboardUrl(connectionManager!);
			if (!url) {
				vscode.window.showErrorMessage('Codev: This window has no Codev workspace, so there is no web interface to open.');
				return;
			}
			await vscode.commands.executeCommand('vscode.open', vscode.Uri.parse(url));
		}),
	);
	// Populate as soon as Tower is reachable; refreshes thereafter ride the shared SSE + poll.
	towerCache.refresh();
	// The container defaults to the secondary side bar, which VS Code keeps hidden — so a fresh user
	// wouldn't see Tower at all. Reveal it exactly once (per profile) to open the secondary side bar
	// for discovery, then respect the user's layout. Gated like the panel reveal (#1144): a dormant
	// window must not steal focus or consume the one-time flag, so the nudge still fires on the user's
	// first real Codev window.
	const TOWER_REVEALED_KEY = 'codev.towerRevealedOnce';
	if (policy.revealPanelOnce && !context.globalState.get(TOWER_REVEALED_KEY)) {
		vscode.commands.executeCommand('workbench.view.extension.codev-tower');
		context.globalState.update(TOWER_REVEALED_KEY, true);
	}
	// --- end Codev Tower ------------------------------------------------------------------------

	// Move focus to the next (+1) or previous (-1) agent terminal in the Agents-view
	// rendered order (#1563). The roster comes from the tree provider itself
	// (`agentCycleOrder`), so the cycle mirrors the sidebar exactly and stays
	// grouping-aware — no second ordering to drift. Opening focuses the terminal,
	// opening it first if it isn't already open (same as clicking the row), so the
	// roster is every live agent in the view, not just open tabs. The current
	// position is the focused agent terminal (builder id, else architect name);
	// VSCode keeps `activeTerminal` set from an editor too, so this resumes from the
	// last-focused agent. Nothing focused → start at the ends, even for a lone agent
	// (#1748). Empty roster, or a lone agent already focused → no-op with a status-bar hint.
	// Open + focus one roster entry; returns true when a terminal was actually opened.
	const openAgentTarget = async (t: AgentTarget): Promise<boolean> => {
		if (t.kind === 'builder') {
			// `quiet` (#1563): skip a stale roster row silently instead of the sticky prompt.
			return (await terminalManager?.openBuilderByRoleOrId(t.id, true, true)) !== undefined;
		}
		const opened = await vscode.commands.executeCommand<string | undefined>(
			'codev.openArchitectTerminal', t.name);
		return opened !== undefined;
	};

	const cycleAgentTerminal = async (direction: 1 | -1): Promise<void> => {
		// The Cockpit's own order while it is the visible agent view (Spec 1963); else the Agents
		// view's order, unchanged.
		const order = agentCycleRoster(
			{ visible: buildersView?.visible ?? false, agentCycleOrder: () => buildersProvider.agentCycleOrder() },
			{
				visible: cockpitView.visible,
				acting: cockpitProvider.actingScope() !== undefined,
				agentCycleOrder: () => cockpitProvider.agentCycleOrder(),
			},
		);
		// Current position = the focused agent terminal (builder id, else architect name).
		// VSCode keeps `activeTerminal` set from an editor too, so this resumes from the
		// last-focused agent; nothing focused starts at the ends.
		const activeBuilderId = terminalManager?.getActiveBuilderId() ?? null;
		let activeArchitectName: string | null = null;
		if (!activeBuilderId) {
			activeArchitectName = terminalManager?.getActiveArchitectName() ?? null;
		}
		const currentIndex = order.findIndex(
			t => agentTargetIsFocused(t, activeBuilderId, activeArchitectName));

		// Walk with wrap-around, opening the first entry that succeeds and skipping any
		// that fails so one stale agent can't wedge the cycle. Empty attempts means an
		// empty roster or a lone agent already focused -- a no-op with a status-bar hint.
		const attempts = agentCycleAttemptOrder(order, currentIndex, direction);
		if (attempts.length === 0) {
			if (order.length === 0) {
				vscode.window.setStatusBarMessage('Codev: no agent terminals', 3000);
			} else {
				vscode.window.setStatusBarMessage('Codev: no other agent terminal to cycle to', 3000);
			}
			return;
		}
		for (const target of attempts) {
			if (!(await openAgentTarget(target))) { continue; }
			// Mirror a row click: select the agent's row in the visible agent view(s)
			// so the tree highlight follows the focused terminal. `focus: false`
			// keeps the terminal focused.
			await hosts.revealAgent(target);
			return;
		}
	};

	// Commands
	context.subscriptions.push(
		reg('codev.helloWorld', () => {
			const state = connectionManager?.getState() ?? 'unknown';
			const workspace = connectionManager?.getWorkspacePath() ?? 'none';
			vscode.window.showInformationMessage(`Codev: ${state} | Workspace: ${workspace}`);
		}),
		reg('codev.openArchitectTerminal', async (architectName?: string): Promise<string | undefined> => {
			// Spec 786 Phase 6: the command accepts an optional architect name.
			// Sidebar children pass their architect name via `command.arguments`.
			//
			// Issue 1139: returns the architect name that was actually opened
			// (arg, picker choice, or the single-architect default) so callers
			// like `codev.referenceIssueInArchitect` can inject into the same
			// terminal the user picked. Every failure path (not connected,
			// picker dismissed, architect not found) returns undefined.
			const architects = await readArchitectRoster();
			if (!architects) { return undefined; }
			try {
				// Issue 841 Gap 2: when invoked with no name (keybinding Cmd/Ctrl+K A
				// or the Command Palette) and the workspace has more than one
				// architect, prompt for which to open. Single-architect workspaces
				// keep today's behaviour (open `main` directly, no picker).
				let targetName = architectName;
				if (targetName === undefined) {
					if (architects.length > 1) {
						const items = sortArchitectsForPicker(architects).map(a => {
							const item: { label: string; name: string; description?: string } = {
								label: displayArchitectName(a.name),
								name: a.name,
							};
							if (a.name === 'main') { item.description = 'default'; }
							return item;
						});
						const picked = await vscode.window.showQuickPick(items, {
							placeHolder: 'Select an architect terminal to open',
						});
						if (!picked) { return undefined; } // user dismissed the picker
						targetName = picked.name;
					} else {
						targetName = 'main';
					}
				}

				// Issue 1497: resolve by exact name and open under the resolved
				// architect's OWN name. A non-live `main` refuses with the existing
				// warning rather than substituting `architects[0]` while presenting
				// as `main` (which would cache the wrong architect under
				// `architect:main` and capture text injected at `main`).
				return await openResolvedArchitect(architects, targetName, {
					openArchitect: (terminalId, name, focus) =>
						terminalManager?.openArchitect(terminalId, name, focus) ?? Promise.resolve(),
					warn: message => { vscode.window.showWarningMessage(message); },
				});
			} catch {
				vscode.window.showErrorMessage('Codev: Failed to get workspace state');
				return undefined;
			}
		}),
		// Issue 1104: architect creation is now CONVERSATIONAL, not a direct
		// CLI/REST call. The action asks the `main` architect (the workspace
		// orchestrator) to create the new architect, so the roster stays
		// intentional — main decides whether the specialisation makes sense,
		// runs `afx workspace add-architect`, and briefs it. Letting any
		// developer create an unbriefed architect from the sidebar `+` leads to
		// architect proliferation and roster drift in main's working memory.
		//
		// Main must be active: if no main session is running there is nothing to
		// ask, so the action refuses with the CLI fallback rather than silently
		// creating one. (Power users can still bypass main via
		// `afx workspace add-architect --name <name>`.)
		regCli('codev.addArchitect', async () => {
			const client = connectionManager?.getClient();
			const workspacePath = connectionManager?.getWorkspacePath();
			if (!client || !workspacePath || connectionManager?.getState() !== 'connected') {
				vscode.window.showErrorMessage('Codev: Not connected to Tower');
				return;
			}
			// Resolve main from the live roster (the overview payload carries it
			// since Issue 1104). A present `main` is reachable by construction —
			// Tower lists only architects with a live session.
			const overview = await client.getOverview(workspacePath);
			const main = resolveMainArchitect(overview?.architects ?? []);
			if (!main) {
				await vscode.window.showInformationMessage(
					'Codev: No active main architect to ask.',
					{
						modal: true,
						detail: 'Add Architect asks the main architect to create the new architect, but no main session is running. Start the workspace with `afx workspace start`, or add one directly via `afx workspace add-architect --name <name>`.',
					},
				);
				return;
			}
			const name = await vscode.window.showInputBox({
				title: 'Add Architect',
				prompt: 'Name for the new architect (main decides whether to create it)',
				placeHolder: 'e.g. web, mobile, security',
				// Validate with the exact rule Tower enforces server-side
				// (Issue 841 — shared validator in codev-sdk). Parity with
				// `afx workspace add-architect`'s own check.
				validateInput: value => validateArchitectName(value.trim()),
			});
			if (name === undefined) { return; } // user cancelled
			const trimmed = name.trim();
			// Spec 2178 (R8): what it runs on, when there is a profile to choose.
			const pick = await pickProfile('architect', workspacePath);
			if (pick.kind === 'stop') { return; }
			try {
				// Dispatch the request to main via the `architect:main` addressing
				// form (Tower's /api/send). No tree refresh here — the roster
				// updates via the `architects-updated` SSE once main actually
				// creates the architect.
				const result = await client.sendMessage(
					ADD_ARCHITECT_RECIPIENT,
					addArchitectRequestMessage(trimmed, pick.choice),
					// The person's own request, so main reads it as theirs: a confirmed profile's
					// flag is passed on their word (Spec 2178 R3).
					{ workspace: workspacePath, from: VSCODE_USER_SENDER },
				);
				if (result.ok) {
					vscode.window.showInformationMessage(`Codev: Asked main to add a '${trimmed}' architect.`);
				} else {
					vscode.window.showErrorMessage(`Codev: ${result.error ?? `Failed to message main about '${trimmed}'.`}`);
				}
			} catch (err) {
				vscode.window.showErrorMessage(`Codev: Failed to message main about '${trimmed}': ${err instanceof Error ? err.message : String(err)}`);
			}
		}),
		// Spec 786 Phase 6: remove a sibling architect via the REST endpoint
		// from Phase 4. Wired to the right-click context menu on sibling
		// entries (`viewItem == workspace-architect-sibling`) — see
		// package.json's menus contribution. Refuses to remove `main`.
		regCli('codev.removeArchitect', async (arg: unknown) => {
			// A Workspace-view row, a Cockpit architect row (Spec 1963) or a name.
			const name = architectNameFromArg(arg);
			if (!name) {
				vscode.window.showErrorMessage('Codev: Could not determine which architect to remove.');
				return;
			}
			if (name === 'main') {
				vscode.window.showErrorMessage("Codev: Cannot remove the default 'main' architect.");
				return;
			}
			const client = connectionManager?.getClient();
			const workspacePath = connectionManager?.getWorkspacePath();
			if (!client || !workspacePath || connectionManager?.getState() !== 'connected') {
				vscode.window.showErrorMessage('Codev: Not connected to Tower');
				return;
			}
			const confirm = await vscode.window.showInformationMessage(
				`Remove architect '${name}'?`,
				{ modal: true, detail: `The terminal will be closed and the architect will be deregistered. Any in-flight builders spawned by '${name}' will fall back to 'main' for messaging.` },
				'Remove',
			);
			if (confirm !== 'Remove') { return; }
			try {
				const result = await client.removeArchitect(workspacePath, name);
				if (result.ok) {
					vscode.window.showInformationMessage(`Codev: Removed architect '${name}'.`);
					// Spec 786 Phase 6: refresh the sidebar so the removed
					// sibling disappears from the Architects tree immediately.
					// Without this, the expanded section would stay stale
					// until another SSE event happened to fire.
					workspaceProvider.refresh();
				} else {
					vscode.window.showErrorMessage(`Codev: ${result.error ?? `Failed to remove architect '${name}'.`}`);
				}
			} catch (err) {
				vscode.window.showErrorMessage(`Codev: Failed to remove architect '${name}': ${err instanceof Error ? err.message : String(err)}`);
			}
		}),
		reg('codev.openBuilderTerminal', async () => {
			const client = connectionManager?.getClient();
			const workspacePath = connectionManager?.getWorkspacePath();
			if (!client || !workspacePath || connectionManager?.getState() !== 'connected') {
				vscode.window.showErrorMessage('Codev: Not connected to Tower');
				return;
			}
			try {
				const [overview, state] = await Promise.all([
					client.getOverview(workspacePath),
					client.getWorkspaceState(workspacePath),
				]);
				const rows = buildBuilderPickRows(overview?.builders ?? [], state?.builders ?? []);
				if (rows.length === 0) {
					vscode.window.showWarningMessage('Codev: No builder terminals available');
					return;
				}
				const picked = await vscode.window.showQuickPick(rows, { placeHolder: 'Select a builder' });
				if (picked) {
					await terminalManager?.openBuilder(picked.terminalId!, picked.id, `Codev: ${picked.name}`, true);
				}
			} catch {
				vscode.window.showErrorMessage('Codev: Failed to get builders');
			}
		}),
		reg('codev.newShell', async () => {
			const client = connectionManager?.getClient();
			const workspacePath = connectionManager?.getWorkspacePath();
			if (!client || !workspacePath || connectionManager?.getState() !== 'connected') {
				vscode.window.showErrorMessage('Codev: Not connected to Tower');
				return;
			}
			try {
				const result = await client.createShellTab(workspacePath);
				if (result?.terminalId) {
					const shellNum = (terminalManager?.getTerminalCount() ?? 0) + 1;
					await terminalManager?.openShell(result.terminalId, shellNum);
				}
			} catch {
				vscode.window.showErrorMessage('Codev: Failed to create shell');
			}
		}),
		reg('codev.openBuilderById', async (arg: vscode.TreeItem | string | undefined) => {
			// Left-click on a tree item passes b.id (string) via item.command.arguments;
			// right-click context-menu invocations pass the BuilderTreeItem itself.
			const roleOrId = extractBuilderId(arg);
			if (!roleOrId) { return; }
			await terminalManager?.openBuilderByRoleOrId(roleOrId, true);
		}),
		reg('codev.openBuilderRow', async (item: unknown) => {
			// Builder-row single-click opens the terminal, and — when
			// `codev.buildersClickExpands` is on (the default) — also expands the
			// row (the file list). Expansion is via reveal(expand:true) which fires
			// onDidExpandElement — the accordion handler picks that up and collapses
			// peers when that setting is on. focus:false keeps the terminal focused,
			// not the tree. The setting is read here at click time (like
			// buildersAutoReveal) so no restart is needed; the decision core lives
			// in `runBuilderRowClick`.
			if (!(item instanceof BuilderTreeItem)) { return; }
			const clickExpands =
				vscode.workspace.getConfiguration('codev').get<boolean>('buildersClickExpands', true);
			await runBuilderRowClick(clickExpands, {
				openTerminal: () => terminalManager?.openBuilderByRoleOrId(item.builderId, true),
				// Expand in the row's own view (Agents or the Cockpit).
				expandRow: () => hosts.expandRow(item),
			});
		}),
		reg('codev.focusNextAgentTerminal', () => cycleAgentTerminal(1)),
		reg('codev.focusPreviousAgentTerminal', () => cycleAgentTerminal(-1)),
		regCli('codev.spawnBuilder', (arg: vscode.TreeItem | string | undefined) =>
			spawnBuilder(extractIssueId(arg), detectWorkspacePath())),
		reg('codev.openBacklogIssue', (arg: vscode.TreeItem | undefined) => {
			if (arg instanceof BacklogTreeItem) {
				void vscode.env.openExternal(vscode.Uri.parse(arg.issueUrl));
			}
		}),
		reg('codev.copyBacklogIssueNumber', async (arg: vscode.TreeItem | undefined) => {
			if (arg instanceof BacklogTreeItem) {
				await vscode.env.clipboard.writeText(issueRef(arg.issueId));
				vscode.window.showInformationMessage(`Codev: Copied ${issueRef(arg.issueId)}`);
			}
		}),
		reg('codev.viewBacklogIssue', (arg: vscode.TreeItem | string | undefined) =>
			viewBacklogIssue(connectionManager!, extractIssueId(arg))),
		reg('codev.openBacklogSearch', () =>
			BacklogSearchPanel.createOrShow(connectionManager!, overviewCache, context.extensionUri)),
		// The Decisions panel (Spec 1963): the palette and the Cockpit's Decisions entry. Where it is
		// not offered (a builder-worktree or no-workspace window) it says why.
		regCli('codev.openDecisions', () => decisionsPanels.show()),
		// The Work panel (Spec 1963): the palette. Where it is not offered it says why.
		regCli('codev.openWork', () => workPanels.show()),
		// *Arrange Cockpit* (Spec 1963): the palette and the Cockpit's title bar. Where it is not offered
		// it says why. A manual arrange never shows the first-auto-arrange notice.
		regCli('codev.cockpit.arrange', () => cockpitArranger.arrange()),
		reg('codev.searchBacklog', () => searchBacklog(connectionManager!, overviewCache)),
		reg('codev.openIssueById', () => openIssueById(connectionManager!, () => overviewCache.getData())),
		reg('codev.openPRById', () => openPRById(connectionManager!)),
		reg('codev.openMarkdownPreview', async () => {
			const uri = vscode.window.activeTextEditor?.document.uri;
			if (!uri) {
				vscode.window.showInformationMessage(
					'Codev: open a spec/plan/review markdown file first, then run Open Markdown Preview.',
				);
				return;
			}
			await vscode.commands.executeCommand(
				'vscode.openWith', uri, MarkdownPreviewProvider.viewType, vscode.ViewColumn.Beside,
			);
		}),
		// In-preview typography zoom (#1070). These step `codev.markdownPreview.fontSize` and write
		// it back, so the title-bar buttons and the Settings editor stay one source of truth; the
		// provider's `onDidChangeConfiguration` re-render reflows the open preview live. Surfaced as
		// `editor/title` buttons gated on `activeCustomEditorId == codev.markdownPreview` (no
		// keybindings in v1 — that key tracks the active editor, not focus, and would shadow
		// workbench zoom from the terminal/sidebar; see plan #1070).
		reg('codev.markdownPreview.increaseFontSize', () => stepMarkdownPreviewFontSize('increase')),
		reg('codev.markdownPreview.decreaseFontSize', () => stepMarkdownPreviewFontSize('decrease')),
		reg('codev.markdownPreview.resetFontSize', async () => {
			// Reset restores the documented `0` sentinel ("use the built-in default") for BOTH
			// typography knobs, so a user who tuned font size or line-height in Settings gets back to
			// baseline from the surface. Written to the scope each value currently lives in.
			const cfg = vscode.workspace.getConfiguration('codev.markdownPreview');
			await cfg.update('fontSize', 0, configTargetFor(resolveWriteScope(cfg.inspect('fontSize') ?? {})));
			await cfg.update('lineHeight', 0, configTargetFor(resolveWriteScope(cfg.inspect('lineHeight') ?? {})));
		}),
		// Reading aids (#1802): hover highlight + prose cursor, in the title-bar `…` menu.
		reg('codev.markdownPreview.readingAids', pickMarkdownPreviewReadingAid),
		regCli('codev.referenceIssueInArchitect', async (arg: IssueCommandArg) => {
			// Inline-button action on a backlog row: open + focus the architect
			// terminal, then type `#<id> "<title>" ` into its prompt without
			// submitting, so the user can keep typing their context before
			// hitting Enter. Falls back to `#<id> ` when the title isn't
			// available (e.g. row-click path that passes only the id string).
			const issueId = extractIssueId(arg);
			if (!issueId) { return; }
			const title = extractIssueTitle(arg);
			// Issue 1139: the open command resolves the target architect (arg,
			// QuickPick in multi-architect workspaces, or the 'main' default)
			// and returns the resolved name; inject into that same terminal.
			// Undefined means the open failed or the user dismissed the picker,
			// so skip the injection (a cancel is deliberate, stay silent).
			const resolvedName = await vscode.commands.executeCommand<string | undefined>('codev.openArchitectTerminal');
			if (!resolvedName) { return; }
			const ok = terminalManager?.injectArchitectText(buildArchitectReferenceInjection(issueId, title), resolvedName);
			if (!ok) {
				vscode.window.showWarningMessage('Codev: Architect terminal not available');
			}
		}),
		regCli('codev.referencePRInArchitect', async (arg: vscode.TreeItem | undefined) => {
			// Inline-button action on a PR row in the Pull Requests sidebar:
			// mirror of codev.referenceIssueInArchitect for PR rows (#1043).
			if (!(arg instanceof PullRequestTreeItem)) { return; }
			// Issue 1139: same resolved-name pass-through as
			// codev.referenceIssueInArchitect above.
			const resolvedName = await vscode.commands.executeCommand<string | undefined>('codev.openArchitectTerminal');
			if (!resolvedName) { return; }
			const ok = terminalManager?.injectArchitectText(buildArchitectReferenceInjection(arg.prId, arg.prTitle), resolvedName);
			if (!ok) {
				vscode.window.showWarningMessage('Codev: Architect terminal not available');
			}
		}),
		regCli('codev.sendMessage', () => sendMessage(connectionManager!)),
		regCli('codev.approveGate', (arg: vscode.TreeItem | string | undefined, options?: { skipConfirmation?: boolean }) =>
			approveGate(connectionManager!, overviewCache, extractBuilderId(arg), options)),
		regCli('codev.cleanupBuilder', () => cleanupBuilder(connectionManager!, overviewCache)),
		regCli('codev.openWorktreeWindow', (arg: vscode.TreeItem | string | undefined) =>
			openWorktreeWindow(connectionManager!, extractBuilderId(arg))),
		reg('codev.viewDiff', (arg: vscode.TreeItem | string | undefined) =>
			viewDiff(connectionManager!, extractBuilderId(arg))),
		// CodeLens-only inject (#789): open + focus the builder terminal, then
		// type the file/hunk reference into its prompt without submitting, so
		// the reviewer keeps typing feedback before hitting Enter. Mirrors
		// `codev.referenceIssueInArchitect`. Not declared in
		// `contributes.commands` → never appears in the Command Palette.
		reg('codev.forwardToBuilder', async (builderId: string, text: string) => {
			// openBuilderByRoleOrId resolves to the canonical id and runs the
			// no-terminal recovery flow on a miss; inject against that id so the
			// terminal lookup hits the same key that was just opened.
			const resolvedId = await terminalManager?.openBuilderByRoleOrId(builderId, true);
			if (resolvedId && !terminalManager?.injectBuilderText(resolvedId, text)) {
				vscode.window.showWarningMessage('Codev: Builder terminal not available');
			}
		}),
		// Right-click "Forward Selection to Builder" (#789): forward an arbitrary
		// selected range when symbol/file lenses aren't granular enough. Unlike
		// the CodeLens, a context-menu action works inside the multi-file View
		// Diff editor too. Scoped via the `codev.activeEditorIsBuilderFile`
		// context key. With no selection it forwards the cursor line (#1037: the
		// context menu shows this action unconditionally so the forward flow is
		// always one right-click away in comment mode; the Cmd/Ctrl+K B
		// keybinding keeps its original `editorHasSelection` guard).
		reg('codev.forwardSelectionToBuilder', async () => {
			const editor = vscode.window.activeTextEditor;
			if (!editor) { return; }
			const entry = getDiffInjectEntry(editor.document.uri.fsPath);
			if (!entry) { return; }
			const sel = editor.selection;
			let start = sel.start.line + 1;
			let end = sel.end.line + 1;
			if (sel.isEmpty) {
				start = sel.active.line + 1;
				end = start;
			} else if (sel.end.character === 0 && sel.end.line > sel.start.line) {
				// A selection ending at column 0 of a line doesn't include that line.
				end = sel.end.line;
			}
			const text = buildBuilderRangeRef(entry.relPath, start, end);
			const resolvedId = await terminalManager?.openBuilderByRoleOrId(entry.builderId, true);
			if (resolvedId && !terminalManager?.injectBuilderText(resolvedId, text)) {
				vscode.window.showWarningMessage('Codev: Builder terminal not available');
			}
		}),
		// Submit Review + Discard (#1037): flush / drop the per-builder pending
		// comment queue. Builder resolution: active diff's owner → sole pending
		// builder → QuickPick.
		// The palette invokes these with no arg (they resolve the target builder
		// themselves); the contextual panel's Code Review buttons (#1559) and the
		// deck's Send Fb key (`send-queue [builderId]`, #1410) pass an explicit id
		// string, which acts on exactly that builder's queue.
		reg('codev.submitReview', (builderId?: unknown, options?: unknown) =>
			submitReview(
				{ store: reviewQueueStore, terminalManager: terminalManager!, overviewCache },
				typeof builderId === 'string' ? builderId : undefined,
				{ pendingOnly: (options as { pendingOnly?: unknown } | undefined)?.pendingOnly === true },
			)),
		reg('codev.discardReviewComments', (builderId?: unknown) =>
			discardReviewComments(
				{ store: reviewQueueStore, terminalManager: terminalManager!, overviewCache },
				typeof builderId === 'string' ? builderId : undefined,
			)),
		// The sent-unconfirmed record's two explicit actions (#1559): re-send it to
		// the prompt, or confirm delivery and drop it.
		reg('codev.resendReview', (builderId?: unknown) =>
			resendReview(
				{ store: reviewQueueStore, terminalManager: terminalManager!, overviewCache },
				typeof builderId === 'string' ? builderId : undefined,
			)),
		reg('codev.markReviewDelivered', (builderId?: unknown) =>
			markReviewDelivered(
				{ store: reviewQueueStore, terminalManager: terminalManager!, overviewCache },
				typeof builderId === 'string' ? builderId : undefined,
			)),
		// Mode-neutral review feedback (#1410, #1552): the deck diff/scroll dials
		// press these; each opens the native comment reply box at the anchor so the
		// reviewer authors the comment, which Submit then forwards or enqueues per
		// `codev.diffCodelensMode` (see review-queue/feedback.ts). No promptless path.
		reg('codev.feedbackCurrentFileToBuilder', () => feedbackFile()),
		reg('codev.feedbackCurrentHunkToBuilder', () => feedbackHunk()),
		reg('codev.feedbackSelectionToBuilder', () => feedbackSelection()),
		// Diff codelens mode toggle (#1037): a single title-bar button per mode
		// (VS Code toolbar buttons have no pressed state — same pattern as the
		// Agents group-by cycle above); each command shows the mode clicking
		// switches TO and persists the choice per workspace.
		reg('codev.diffCodelensUseForward', () =>
			vscode.workspace.getConfiguration('codev').update('diffCodelensMode', 'forward', vscode.ConfigurationTarget.Workspace)),
		reg('codev.diffCodelensUseComment', () =>
			vscode.workspace.getConfiguration('codev').update('diffCodelensMode', 'comment', vscode.ConfigurationTarget.Workspace)),
		// Forward the whole active diff file as a reference (the Forward File action).
		reg('codev.forwardCurrentFileToBuilder', async () => {
			const editor = vscode.window.activeTextEditor;
			if (!editor) { return; }
			const entry = getDiffInjectEntry(editor.document.uri.fsPath);
			if (!entry) { return; }
			await vscode.commands.executeCommand(
				'codev.forwardToBuilder', entry.builderId, buildBuilderFileRef(entry.relPath));
		}),
		// Forward the changed hunk under the cursor (the Forward Hunk action).
		// Resolves through the shared press helper (#1534): a FRESH single-file
		// re-parse defeats the open-time snapshot staleness, and hunk-first
		// resolution keeps the tight changed range when a hunk covers the cursor,
		// degrading hunk → symbol → file only when none does — so a cursor on a
		// deletion-only change or outside any recorded range forwards the enclosing
		// symbol / whole file with an honest note, instead of the old (and, when the
		// cursor was visibly in green, misleading) error.
		reg('codev.forwardCurrentHunkToBuilder', async () => {
			const editor = vscode.window.activeTextEditor;
			if (!editor) { return; }
			const entry = getDiffInjectEntry(editor.document.uri.fsPath);
			if (!entry) { return; }
			const cursorLine = editor.selection.active.line + 1; // 1-based new-side
			const resolved = await resolvePressCursorRef(entry, editor.document.uri, cursorLine);
			if (resolved.kind === 'file') {
				vscode.window.setStatusBarMessage(
					'Codev: no changed lines at the cursor — forwarded the whole file (reopen the diff if it looks stale)', 3000);
			}
			await vscode.commands.executeCommand('codev.forwardToBuilder', entry.builderId, resolved.refText);
		}),
		// Keyboard equivalent of a codelens click (#1073): forward whatever covers
		// the cursor — the most specific enclosing symbol first, else the changed
		// hunk, else the bare file path. Bound to Cmd/Ctrl+K H; `when` scopes it to
		// builder-diff files with `editorTextFocus` (cursor only, no selection).
		// Resolution + the fresh single-file re-parse live in `resolveCursorContextRef`
		// (#1073, #1534) — SYMBOL-first (this verb forwards the most-specific enclosing
		// symbol), distinct from the deck press verbs' hunk-first `resolvePressCursorRef`.
		// Both share the fresh re-parse, so the keyboard path also resolves against live
		// hunks (it too read the stale snapshot; its file fallback merely hid it). This
		// handler reuses the shared `forwardToBuilder` inject path (no Enter, focus stays
		// on the diff editor).
		reg('codev.forwardCursorContextToBuilder', async () => {
			const editor = vscode.window.activeTextEditor;
			if (!editor) { return; }
			const entry = getDiffInjectEntry(editor.document.uri.fsPath);
			if (!entry) { return; }
			const cursorLine = editor.selection.active.line + 1; // 1-based new-side
			const resolved = await resolveCursorContextRef(entry, editor.document.uri, cursorLine);
			if (resolved.kind === 'file') {
				vscode.window.setStatusBarMessage('Codev: forwarded file path (no symbol or hunk at cursor)', 3000);
			}
			await vscode.commands.executeCommand('codev.forwardToBuilder', entry.builderId, resolved.refText);
		}),
		reg('codev.openBuilderFileDiff', async (arg: unknown) => {
			if (!(arg instanceof BuilderFileTreeItem)) { return; }
			await openBuilderFileDiff(context, {
				worktreePath: arg.worktreePath,
				baseRef: arg.baseRef,
				builderId: arg.builderId,
				plan: arg.plan,
			});
			// Seed the nav anchor so next/previous-file works even when this open
			// was a deleted/binary file (no `file:` doc → absent from the
			// diff-inject registry that navigation otherwise resolves against).
			recordDiffNavPosition(arg.builderId, arg.plan.resourcePath);
		}),
		// A Pull Requests file row (#2008): open the read-only merge-base ↔ head
		// diff and anchor next/previous-file navigation on it.
		reg('codev.openPullRequestFileDiff', async (arg: unknown) => {
			if (!(arg instanceof PullRequestFileTreeItem)) { return; }
			const { target } = arg;
			await openPullRequestFileDiff({
				repo: target.repo, prId: target.prId, baseRef: target.baseRef, headSha: target.headSha, plan: arg.plan,
			});
			recordPullRequestNavPosition(target.prId, arg.plan.resourcePath);
		}),
		// A PR row's click now expands it (#2008); the browser open is this explicit action.
		reg('codev.openPullRequestInBrowser', async (arg: unknown) => {
			if (!(arg instanceof PullRequestTreeItem)) { return; }
			if (!arg.prUrl) {
				vscode.window.setStatusBarMessage(`Codev: no browser URL on record for PR #${arg.prId}`, 4000);
				return;
			}
			await vscode.env.openExternal(vscode.Uri.parse(arg.prUrl));
		}),
		// Cross-file navigation in a builder diff review (#1060): walk the
		// builder's changed-file list top-to-bottom (next) / bottom-to-top (prev),
		// opening each file's per-file diff. CLI-independent — operates on editor
		// state + the shared diff cache, not Tower.
		// Contextual panel file refs (#1559): open a builder file at a line, in its
		// per-file diff when the file is one of the builder's changes. Internal
		// (hidden from the palette); the panel passes a validated target.
		reg('codev.openBuilderFileLocation', (target?: unknown) => {
			const t = target as { builderId?: unknown; relPath?: unknown; line?: unknown } | undefined;
			if (typeof t?.builderId !== 'string' || typeof t.relPath !== 'string') { return; }
			let line: number | undefined;
			if (typeof t.line === 'number') { line = t.line; }
			return openBuilderDiffLocation(
				{ builderId: t.builderId, relPath: t.relPath, line },
				{ context, overviewCache, diffCache: builderDiffCache },
			);
		}),
		reg('codev.diffNextFile', () =>
			navigateDiff(1, { context, overviewCache, diffCache: builderDiffCache, pullRequests: pullRequestSource })),
		reg('codev.diffPreviousFile', () =>
			navigateDiff(-1, { context, overviewCache, diffCache: builderDiffCache, pullRequests: pullRequestSource })),
		// "Reset to start" gestures (e.g. a controller dial press): jump to the
		// first file in the list / the first hunk of the active diff.
		reg('codev.diffFirstFile', () =>
			navigateDiffToFirst({ context, overviewCache, diffCache: builderDiffCache, pullRequests: pullRequestSource })),
		// Builder-id-scoped "open first file diff" (#1414): the SD+ Automatic diff
		// press relays `open-diff-first` here with the target builder id, so it lands
		// on file 1 in per-file mode (dials seeded) instead of the aggregate editor.
		reg('codev.openBuilderDiffFirstFile', (arg: vscode.TreeItem | string | undefined) =>
			navigateBuilderDiffToFirst(extractBuilderId(arg), { context, overviewCache, diffCache: builderDiffCache })),
		reg('codev.diffFirstHunk', () => diffFirstHunk()),
		// Next/previous change, continuing from the viewport when the reviewer
		// scrolled away from the cursor (#1546).
		reg('codev.diffNextHunk', () => diffStepHunk(1)),
		reg('codev.diffPrevHunk', () => diffStepHunk(-1)),
		regCli('codev.runWorktreeDev', (arg: vscode.TreeItem | string | undefined) =>
			runWorktreeDev(connectionManager!, terminalManager!, extractBuilderId(arg))),
		regCli('codev.stopWorktreeDev', () =>
			stopWorktreeDev(connectionManager!, terminalManager!)),
		regCli('codev.runWorkspaceDev', () =>
			runWorkspaceDev(connectionManager!, terminalManager!)),
		regCli('codev.stopWorkspaceDev', () =>
			stopWorkspaceDev(connectionManager!, terminalManager!)),
		regCli('codev.dev.stop', () =>
			stopDev(connectionManager!, terminalManager!)),
		regCli('codev.dev.restart', () =>
			restartDev(connectionManager!, terminalManager!)),
		regCli('codev.dev.switchTarget', () =>
			switchDevTarget(connectionManager!, terminalManager!)),
		// The dev status-bar chip's click target (#1049 removed the Codev Dev panel it used to focus).
		reg('codev.dev.reveal', () =>
			terminalManager!.revealDevTerminal()),
		// A dev-URL row passes its URL; the palette and a Cockpit row's menu pass none (or the
		// row), which `openDevUrl` resolves from the config.
		reg('codev.openDevUrl', (urlArg?: unknown) => openDevUrl(connectionManager!, urlArg)),
		reg('codev.pasteImage', () =>
			pasteImage(connectionManager!, terminalManager!)),
		reg('codev.useThisWindowsSize', () => {
			if (!terminalManager?.takeSizeForActive('asked')) {
				vscode.window.showInformationMessage('Codev: the active terminal is not a Codev terminal.');
			}
		}),
		reg('codev.refreshTeam', () => teamProvider.refresh()),
		reg('codev.openWorktreeFolder', (arg: vscode.TreeItem | string | undefined) =>
			openWorktreeFolder(connectionManager!, extractBuilderId(arg))),
		regCli('codev.runWorktreeSetup', (arg: vscode.TreeItem | string | undefined) =>
			runWorktreeSetup(connectionManager!, extractBuilderId(arg))),
		reg('codev.viewPlanFile', (arg: vscode.TreeItem | string | undefined) =>
			viewPlanFile(connectionManager!, extractBuilderId(arg))),
		reg('codev.viewSpecFile', (arg: vscode.TreeItem | string | undefined) =>
			viewSpecFile(connectionManager!, extractBuilderId(arg))),
		reg('codev.viewReviewFile', (arg: vscode.TreeItem | string | undefined) =>
			viewReviewFile(connectionManager!, extractBuilderId(arg))),
		reg('codev.refreshOverview', () => {
			// Also re-read every expanded PR's head commit on the next render (#2008).
			builderDiffCache.invalidateAllPullRequests();
			return overviewCache.refresh();
		}),
		// Focus the editor window for a workspace path (driven by a controller via the
		// command relay). `vscode.openFolder` with forceNewWindow reuses and focuses an
		// existing window for that folder rather than replacing this one; it opens a new
		// window only if the folder isn't already open.
		reg('codev.focusWorkspaceWindow', async (arg: unknown) => {
			if (typeof arg !== 'string' || !arg) { return; }
			// Only ever focus a Tower-KNOWN Codev workspace, never an arbitrary
			// controller-supplied path (which would otherwise open any folder in a new
			// window). The path originates from Tower's /api/workspaces and is echoed
			// back by the controller, so an exact match against the same list is the guard.
			const known = (await connectionManager?.getClient()?.listWorkspaces()) ?? [];
			if (!known.some((w) => w.path === arg)) { return; }
			await vscode.commands.executeCommand(
				'vscode.openFolder', vscode.Uri.file(arg), { forceNewWindow: true });
		}),
		reg('codev.enableBuildersAutoCollapse', () =>
			vscode.workspace.getConfiguration('codev').update('buildersAutoCollapse', true, vscode.ConfigurationTarget.Global)),
		reg('codev.disableBuildersAutoCollapse', () =>
			vscode.workspace.getConfiguration('codev').update('buildersAutoCollapse', false, vscode.ConfigurationTarget.Global)),
		reg('codev.enableBuildersFileTreeMode', () =>
			vscode.workspace.getConfiguration('codev').update('buildersFileViewAsTree', true, vscode.ConfigurationTarget.Global)),
		reg('codev.disableBuildersFileTreeMode', () =>
			vscode.workspace.getConfiguration('codev').update('buildersFileViewAsTree', false, vscode.ConfigurationTarget.Global)),
		reg('codev.showBacklogAll', () =>
			vscode.workspace.getConfiguration('codev').update('backlogShowAll', true, vscode.ConfigurationTarget.Global)),
		reg('codev.showBacklogMineOnly', () =>
			vscode.workspace.getConfiguration('codev').update('backlogShowAll', false, vscode.ConfigurationTarget.Global)),
		// Issue 1104: Agents group-by axis (stage | area | architect).
		//
		// VS Code's menu schema has NO `toggled`/pressed-state for toolbar
		// buttons (verified against menusExtensionPoint.ts), and a toolbar
		// action's icon comes from its command. So this is a single action
		// button: three show/hide commands (swapped by `when` on the CURRENT
		// axis), exactly one visible, and each shows the icon + title of the
		// NEXT axis (what clicking applies) — e.g. while grouped by architect
		// the button reads "Group by Stage". The CURRENT grouping is read from
		// the tree itself (group headers are stages / areas / architect names).
		// Each `*FromX` command is the button shown while grouped by X and
		// advances to the next axis. The `setGroupBy` helper is declared above
		// the push() call (a const can't live in an argument list).
		reg('codev.agentsCycleGroupFromStage', () => setGroupBy('area')),
		reg('codev.agentsCycleGroupFromArea', () => setGroupBy('architect')),
		reg('codev.agentsCycleGroupFromArchitect', () => setGroupBy('stage')),
		// Welcome-content entry point (#1144): the IDE empty-window welcome
		// links here to open the Getting Started walkthrough. Registered but
		// (like codev.forwardToBuilder) deliberately NOT declared in
		// `contributes.commands`, so it stays out of the Command Palette.
		reg('codev.openGettingStarted', () => openWalkthrough()),
		reg('codev.reconnect', () => connectionManager?.reconnect()),
		regCli('codev.connectTunnel', () => connectTunnel(connectionManager!)),
		regCli('codev.disconnectTunnel', () => disconnectTunnel(connectionManager!)),
		regCli('codev.cronTasks', () => listCronTasks(connectionManager!)),
		reg('codev.addReviewComment', () => addReviewComment(overviewCache)),
			// #791: re-verify the codev CLI after the user installs / upgrades it.
			// Unguarded — it's the recovery path. The Status-view row refreshes via
			// the preflight `onPreflightChange` event that `recheckCli` fires.
			reg('codev.recheckCli', () => recheckCli()),
	);

	// Read-only `codev-issue:` content provider backing the "View Issue"
	// backlog action — renders issue body + comments as markdown preview.
	// Reuses overviewCache's existing 60s + SSE heartbeat to passively
	// refresh open previews; no new timer.
	activateIssueView(context, connectionManager, overviewCache);

	// Read-only `codev-diff:` content provider backing the "View Diff"
	// builder action — serves base-branch blob content for the diff editor
	// without relying on the Git extension's worktree discovery.
	activateDiffView(context);

	// CodeLens "Forward to Builder" actions inside the View Diff editor (#789).
	// The backing command `codev.forwardToBuilder` is registered below and
	// deliberately NOT declared in `contributes.commands`, so it stays out of
	// the Command Palette (codelens-only entry point).
	activateDiffInjectCodeLens(context);

	// Review comment decorations
	activateReviewDecorations(context);

	// Inline plan-review comments via VSCode Comments API. Gutter "+" on
	// any line in codev/plans|specs|reviews/*.md; submit writes
	// `<!-- REVIEW(@<currentUser>): ... -->` inline (author from
	// OverviewData.currentUser, falling back to "architect"), matching the
	// format produced by `codev.addReviewComment` and review.json snippet.
	activateReviewComments(context, overviewCache);

	// Builder review comments (#1037): inline threads on builder-diff files
	// feeding the per-builder pending queue. The batched submit itself is
	// `codev.submitReview` above, surfaced in the contextual panel's Code Review
	// body (#1559).
	activateBuilderReviewComments(context, reviewQueueStore, overviewCache);
	// #1410: nudge Tower to rebuild + rebroadcast the overview on a queue mutation
	// or a feedback-mode change, so the deck's Send Fb badge + dial mode-label
	// update promptly (Tower has no watcher on the queue files / settings.json).
	context.subscriptions.push(activateOverviewNudge(reviewQueueStore, connectionManager!));

	// Codev Markdown Preview (#859): a read-only custom editor that renders a
	// spec/plan/review in the shared artifact-canvas and adds review comments
	// from the rendered surface. Opt-in via "Reopen With…" or
	// `codev.openMarkdownPreview`; `priority: "option"` keeps the default `.md`
	// editor and built-in preview untouched.
	// Held in a local so the provider itself joins `subscriptions`: on deactivate it releases the
	// canvas-view registrations of any still-open panels, which VS Code does not dispose
	// individually (spec 1401). Without that, those views linger in Tower until their lease lapses.
	const markdownPreviewProvider = new MarkdownPreviewProvider(
		context.extensionUri,
		overviewCache,
		context.globalState,
		connectionManager,
	);
	context.subscriptions.push(markdownPreviewProvider);
	context.subscriptions.push(
		vscode.window.registerCustomEditorProvider(
			MarkdownPreviewProvider.viewType,
			markdownPreviewProvider,
			{
				webviewOptions: { retainContextWhenHidden: true },
				supportsMultipleEditorsPerDocument: false,
			},
		),
	);

	// Toast on new gate-pending — surfaces blocked builders without forcing the
	// user to watch the Builders tree. Respects `codev.gateToasts.enabled`.
	// Both toast families are the parent's in a builder-worktree window (#1809).
	if (!isBuilderWorktreeWindow) {
		activateGateToasts(context, overviewCache);

		// Spec 1313 Phase 8: toast when a held message crosses the escalation age
		// (the `mailbox-escalation` SSE event). Visibility only — read/dismiss via
		// `afx inbox`. Respects `codev.mailboxEscalationToasts.enabled`.
		activateMailboxEscalationToasts(context, connectionManager, overviewCache);
	}

	// Auto-open builder terminals on Tower spawn events. Not in a builder-worktree
	// window (#1809): its workspace path is the PARENT root, so a sibling lane's
	// spawn would toast there (`notify`) or open that sibling's live terminal (`auto`).
	if (!isBuilderWorktreeWindow) {
		const builderSpawnHandler = new BuilderSpawnHandler(connectionManager, terminalManager, outputChannel);
		context.subscriptions.push(
			connectionManager.onSSEEvent(({ type, data }) => builderSpawnHandler.handle(type, data)),
		);
	}

	// VSCode as the command provider for Tower's command relay: run canonical
	// verbs sent by a controller (the focused window self-gates).
	context.subscriptions.push(wireCommandProvider(connectionManager));

	// Make builder names clickable in any terminal output
	context.subscriptions.push(
		vscode.window.registerTerminalLinkProvider(
			new BuilderTerminalLinkProvider(terminalManager),
		),
	);

	// Make the give-up message's reconnect affordance clickable (#939)
	context.subscriptions.push(
		vscode.window.registerTerminalLinkProvider(
			new ReconnectTerminalLinkProvider(terminalManager),
		),
	);

	// Make #N / PR #N references clickable in any terminal output (#1412)
	context.subscriptions.push(
		vscode.window.registerTerminalLinkProvider(
			new IssueRefTerminalLinkProvider(connectionManager),
		),
	);

	// IDE empty-window surface (#1144 Part 3). Runtime code by hard
	// constraint: extension-contributed configurationDefaults register
	// asynchronously and race whatever renders at startup, so nothing
	// first-launch-visible may ride on them. In the IDE fork this surface is
	// the product's ONLY first-run UX (core onboarding is removed there).
	if (policy.focusCodevContainer) {
		vscode.commands.executeCommand('workbench.view.extension.codev');
	}
	if (policy.ideFirstRun && !context.globalState.get(IDE_FIRST_RUN_KEY)) {
		context.globalState.update(IDE_FIRST_RUN_KEY, true);
		vscode.window.showInformationMessage(
			'Welcome to Codev. Open a project to spawn your first builder, or start with the CLI setup guide.',
			'Get Started',
		).then((choice) => {
			if (choice === 'Get Started') {
				openWalkthrough();
			}
		});
		// The CLI-preflight walkthrough IS the first-run path. Routed through
		// the same once-per-workspace gate the preflight uses, so a `missing`
		// preflight result landing later can't open it a second time.
		maybeOpenWalkthrough(context);
	}

	// CLI preflight (#791): verify the codev CLI is installed and >= this
	// extension's version. Fire-and-forget so activation isn't blocked — the
	// probe self-bounds at the `codev.cliVersionTimeoutMs` budget (#1024) and
	// caches its result for the session. Uses
	// detectWorkspacePath() directly (connectionManager.getWorkspacePath() isn't
	// populated until initialize() resolves, which may wait on Tower auto-start).
	// Skipped in dormant windows (#1144): the probe spawns a child process and
	// on a missing CLI opens the walkthrough — a focus steal in a window that
	// has nothing to do with Codev.
	if (policy.runPreflight) {
		runPreflight(context, detectWorkspacePath(), outputChannel);
	}

	// Connect. THE headline inertness gate (#1144): initialize() connects to
	// Tower and auto-starts it even when no codev workspace is detected, so a
	// dormant window must never reach it.
	if (policy.initializeConnection) {
		try {
			await connectionManager.initialize();
		} finally {
			// The Cockpit's first-show arrange waits for this attempt, so it can resolve the architect.
			cockpitAutoArrange.ready();
		}
	} else {
		cockpitAutoArrange.ready();
	}
}

export function deactivate() {
	terminalManager?.dispose();
	terminalManager = null;
	connectionManager?.dispose();
	connectionManager = null;
	outputChannel = null;
	statusBarItem = null;
}
