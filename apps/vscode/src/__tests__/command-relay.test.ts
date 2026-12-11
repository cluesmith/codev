/**
 * Tests for the VSCode command provider (the command relay).
 *
 * Mocks `vscode` (the established pattern from overview-cache.test.ts) with a
 * controllable window so we can drive focus, plus a fake ConnectionManager that
 * lets us fire synthetic `command` SSE envelopes and inspect which VSCode command
 * each verb runs.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('vscode', () => {
  const window = {
    state: { focused: true },
    showQuickPick: vi.fn(),
    showErrorMessage: vi.fn(),
    showInformationMessage: vi.fn(),
  };
  // The tree items `command-args.ts` resolves a command's target from.
  class TreeItem { constructor(public label: string, public collapsibleState?: number) {} }
  class ThemeIcon { constructor(public id: string, public color?: unknown) {} }
  class ThemeColor { constructor(public id: string) {} }
  return {
    window,
    TreeItem,
    ThemeIcon,
    ThemeColor,
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    commands: { executeCommand: vi.fn() },
    Disposable: {
      from: (...ds: Array<{ dispose?: () => void }>) => ({
        dispose: () => ds.forEach((d) => d.dispose?.()),
      }),
    },
  };
});

const cli = vi.hoisted(() => ({ spawnCodevCli: vi.fn(), execCodevCli: vi.fn() }));
vi.mock('../cli-process.js', () => cli);

const vscode = (await import('vscode')) as unknown as {
  window: {
    state: { focused: boolean };
    showQuickPick: ReturnType<typeof vi.fn>;
    showErrorMessage: ReturnType<typeof vi.fn>;
  };
  commands: { executeCommand: ReturnType<typeof vi.fn> };
};
const { wireCommandProvider } = await import('../command-relay.js');
const { extractIssueId } = await import('../commands/command-args.js');
const { spawnBuilder } = await import('../commands/spawn.js');

function makeConnMgr(workspacePath: string | null = null) {
  let sse: ((e: { type: string; data: string }) => void) | null = null;
  return {
    mgr: {
      onSSEEvent: (l: (e: { type: string; data: string }) => void) => {
        sse = l;
        return { dispose: () => { sse = null; } };
      },
      getWorkspacePath: () => workspacePath,
    },
    // Tower sends {type, title, body:JSON} on the SSE data field, no event: name.
    fire: (type: string, payload: unknown) =>
      sse?.({ type: '', data: JSON.stringify({ type, title: type, body: JSON.stringify(payload) }) }),
  };
}

describe('wireCommandProvider', () => {
  beforeEach(() => {
    vscode.window.state.focused = true;
    vscode.commands.executeCommand.mockClear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('maps a canonical verb to its VSCode command and runs it with args', async () => {
    const { mgr, fire } = makeConnMgr();
    wireCommandProvider(mgr as never);

    fire('command', { verb: 'open-terminal', args: ['spir-809'] });
    await new Promise((r) => setTimeout(r, 0));

    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('codev.openBuilderById', 'spir-809');
  });

  it('maps open-diff-first to the builder-scoped first-file-diff command with the builder id (#1414)', async () => {
    const { mgr, fire } = makeConnMgr();
    wireCommandProvider(mgr as never);

    fire('command', { verb: 'open-diff-first', args: ['pir-1414'] });
    await new Promise((r) => setTimeout(r, 0));

    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('codev.openBuilderDiffFirstFile', 'pir-1414');
  });

  it('maps the mode-neutral feedback verbs + send-queue to their commands (#1410)', async () => {
    const { mgr, fire } = makeConnMgr();
    wireCommandProvider(mgr as never);

    fire('command', { verb: 'feedback-file', args: [] });
    fire('command', { verb: 'feedback-hunk', args: [] });
    fire('command', { verb: 'feedback-selection', args: [] });
    fire('command', { verb: 'send-queue', args: ['pir-1'] });
    await new Promise((r) => setTimeout(r, 0));

    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('codev.feedbackCurrentFileToBuilder');
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('codev.feedbackCurrentHunkToBuilder');
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('codev.feedbackSelectionToBuilder');
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('codev.submitReview', 'pir-1');
  });

  it('maps the hunk-step verbs to the viewport-anchored wrappers, not the built-ins (#1546)', async () => {
    const { mgr, fire } = makeConnMgr();
    wireCommandProvider(mgr as never);

    fire('command', { verb: 'diff-next-hunk', args: [] });
    fire('command', { verb: 'diff-prev-hunk', args: [] });
    await new Promise((r) => setTimeout(r, 0));

    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('codev.diffNextHunk');
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('codev.diffPrevHunk');
    expect(vscode.commands.executeCommand).not.toHaveBeenCalledWith('workbench.action.compareEditor.nextChange');
  });

  it('maps the agent-cycle verbs to their commands with no args (#1563)', async () => {
    const { mgr, fire } = makeConnMgr();
    wireCommandProvider(mgr as never);

    fire('command', { verb: 'focus-next-agent', args: [] });
    fire('command', { verb: 'focus-prev-agent', args: [] });
    await new Promise((r) => setTimeout(r, 0));

    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('codev.focusNextAgentTerminal');
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('codev.focusPreviousAgentTerminal');
  });

  it('ignores a verb that is not in the provider map (the allowlist)', async () => {
    const { mgr, fire } = makeConnMgr();
    wireCommandProvider(mgr as never);

    fire('command', { verb: 'kill-everything', args: [] });
    await new Promise((r) => setTimeout(r, 0));

    expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
  });

  it('does not run a relayed verb when the window is not focused (single active provider)', async () => {
    vscode.window.state.focused = false;
    const { mgr, fire } = makeConnMgr();
    wireCommandProvider(mgr as never);

    fire('command', { verb: 'open-terminal', args: ['spir-809'] });
    await new Promise((r) => setTimeout(r, 0));

    expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
  });

  it('coerces non-array verb args to an empty arg list (no crash on a stray object)', async () => {
    const { mgr, fire } = makeConnMgr();
    wireCommandProvider(mgr as never);

    fire('command', { verb: 'refresh-overview', args: { not: 'an array' } });
    await new Promise((r) => setTimeout(r, 0));

    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('codev.refreshOverview');
  });

  it('ignores a non-command SSE envelope', async () => {
    const { mgr, fire } = makeConnMgr();
    wireCommandProvider(mgr as never);

    fire('some-other-event', { verb: 'open-terminal', args: ['x'] });
    await new Promise((r) => setTimeout(r, 0));

    expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
  });

  it('drops a command addressed to a different workspace', async () => {
    const { mgr, fire } = makeConnMgr('/work/alpha');
    wireCommandProvider(mgr as never);

    fire('command', { verb: 'view-diff', args: ['0809'], workspace: '/work/beta' });
    await new Promise((r) => setTimeout(r, 0));

    expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
  });

  it('runs a command addressed to this workspace', async () => {
    const { mgr, fire } = makeConnMgr('/work/alpha');
    wireCommandProvider(mgr as never);

    fire('command', { verb: 'view-diff', args: ['0809'], workspace: '/work/alpha' });
    await new Promise((r) => setTimeout(r, 0));

    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('codev.viewDiff', '0809');
  });

  it('runs a workspace-less command (scope not yet populated by controllers)', async () => {
    const { mgr, fire } = makeConnMgr('/work/alpha');
    wireCommandProvider(mgr as never);

    fire('command', { verb: 'view-diff', args: ['0809'] });
    await new Promise((r) => setTimeout(r, 0));

    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('codev.viewDiff', '0809');
  });

  it('strips a controller-supplied options arg from approve-gate (no silent human-gate approval)', async () => {
    const { mgr, fire } = makeConnMgr();
    wireCommandProvider(mgr as never);

    // A crafted `{ skipConfirmation: true }` must NOT reach codev.approveGate — that
    // path runs `porch approve --a-human-explicitly-approved-this` with no human.
    fire('command', { verb: 'approve-gate', args: ['0042', { skipConfirmation: true }] });
    await new Promise((r) => setTimeout(r, 0));

    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('codev.approveGate', '0042');
    expect(vscode.commands.executeCommand).not.toHaveBeenCalledWith(
      'codev.approveGate', '0042', { skipConfirmation: true });
  });

  // Spec 2178 (R8): the relay can open Spawn Builder, but only the person picks what it runs on.
  // `codev.spawnBuilder` runs here as `extension.ts` registers it (pinned in
  // cockpit-handler-args.test.ts), down to the `afx spawn` it would run.
  describe('spawn-builder cannot choose a profile', () => {
    const afxSpawns = () => cli.spawnCodevCli.mock.calls.map((c) => c[1]);

    async function relay(args: unknown[]): Promise<void> {
      cli.spawnCodevCli.mockReset().mockReturnValue({ on: vi.fn(), unref: vi.fn() });
      cli.execCodevCli.mockReset().mockResolvedValue({
        stdout: JSON.stringify([
          { name: 'default', for: ['builder'], harness: 'claude', choose: 'anyone', startsHere: true, why: null },
          { name: 'plan-only', for: ['builder'], harness: 'claude', choose: 'person', startsHere: true, why: null },
        ]),
        stderr: '',
      });
      // The person picks a protocol, then the default.
      vscode.window.showQuickPick.mockReset()
        .mockResolvedValueOnce('air')
        .mockImplementationOnce(async (items: { label: string }[]) => items.find((i) => i.label === 'default'));
      vscode.window.showErrorMessage.mockReset();
      let ran: Promise<void> | undefined;
      vscode.commands.executeCommand.mockImplementation((command: string, arg: unknown) => {
        expect(command).toBe('codev.spawnBuilder');
        ran = spawnBuilder(extractIssueId(arg), '/ws');
        return ran;
      });
      const { mgr, fire } = makeConnMgr();
      wireCommandProvider(mgr as never);
      fire('command', { verb: 'spawn-builder', args });
      await new Promise((r) => setTimeout(r, 0));
      await ran;
    }

    it('drops a profile in the arguments after the issue: the person is asked, and their pick is what runs', async () => {
      await relay(['42', { profile: 'plan-only', confirmed: true }, '--profile', 'plan-only']);
      expect(vscode.window.showQuickPick).toHaveBeenCalledTimes(2);
      expect(afxSpawns()).toEqual([['spawn', '42', '--protocol', 'air', '--profile', 'default']]);
    });

    it('drops one carried on the issue object', async () => {
      await relay([{ issueId: '42', profile: 'plan-only', confirmed: true }]);
      expect(afxSpawns()).toEqual([['spawn', '42', '--protocol', 'air', '--profile', 'default']]);
    });

    it.each([
      ['--profile=plan-only'],
      ['--a-human-explicitly-approved-this'],
      [{ issueId: '--profile=plan-only' }],
      ['42 --profile plan-only'],
    ])('refuses %j in the issue\'s place, which afx would read as a flag', async (issue) => {
      await relay([issue]);
      expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(expect.stringContaining('is not an issue'));
      expect(afxSpawns()).toEqual([]);
    });
  });
});
