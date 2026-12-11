/**
 * Spec 786 Phase 6: unit tests for `TerminalManager`'s per-name terminal-slot
 * keying.
 *
 * Constructing a full `TerminalManager` requires a `vscode.OutputChannel`,
 * `vscode.Uri`, `ConnectionManager`, and `OverviewCache` — heavyweight deps
 * that would force broad vscode-API mocking. Instead, this test file
 * verifies the keying invariants at the source level:
 *
 *   1. `openArchitect` keys terminals by `architect:${architectName}` (not the
 *      pre-786 singleton `'architect'` key).
 *   2. `injectArchitectText` looks up the same key.
 *   3. Both methods default `architectName` to `'main'` so existing no-arg
 *      callers (e.g. `codev.referenceIssueInArchitect`) keep targeting `main`.
 *
 * The integration behavior (open `main` then `ob-refine` → two separate
 * VSCode terminals) is exercised by the verify-phase manual round-trip.
 * These sentinel tests catch any regression that re-introduces the singleton
 * key without requiring a full vscode harness.
 */

import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Spec 2202's behavioural tests below construct a TerminalManager; the source-level tests
// above them never touch the module, so this mock does not affect them.
const vscodeMock = vi.hoisted(() => {
  class FakeEventEmitter<T> {
    private listeners: Array<(e: T) => void> = [];
    readonly event = (listener: (e: T) => void): { dispose: () => void } => {
      this.listeners.push(listener);
      return { dispose: () => { this.listeners = this.listeners.filter((l) => l !== listener); } };
    };
    fire = (e: T): void => { this.listeners.forEach((l) => l(e)); };
    dispose = (): void => { this.listeners = []; };
  }
  return {
    EventEmitter: FakeEventEmitter,
    Uri: { joinPath: (...parts: unknown[]) => ({ parts }) },
    window: { activeTerminal: undefined as unknown },
  };
});
vi.mock('vscode', () => vscodeMock);

const TM_SRC = readFileSync(
  resolve(__dirname, '../terminal-manager.ts'),
  'utf8',
);
const EXT_SRC = readFileSync(resolve(__dirname, '../extension.ts'), 'utf8');
const PKG = JSON.parse(readFileSync(resolve(__dirname, '../../package.json'), 'utf8'));

describe('Spec 786 Phase 6 — TerminalManager per-name keying', () => {
  it('openArchitect builds map key as `architect:${architectName}`', () => {
    // The keying scheme is critical: pre-786 used the literal `'architect'`
    // singleton, conflating all architects into one terminal slot.
    expect(TM_SRC).toMatch(/openArchitect\([^)]*architectName[^)]*\)/);
    expect(TM_SRC).toMatch(/const key = `architect:\$\{architectName\}`/);
  });

  it('injectArchitectText also keys by `architect:${architectName}`', () => {
    // Symmetric with openArchitect — same key shape so a `main` terminal
    // opened by openArchitect can be injected to by injectArchitectText.
    expect(TM_SRC).toMatch(/injectArchitectText\([^)]*architectName[^)]*\)/);
    // The key construction inside injectArchitectText.
    const injectBody = TM_SRC.split('injectArchitectText')[1] ?? '';
    expect(injectBody).toMatch(/const key = `architect:\$\{architectName\}`/);
  });

  it("both methods default architectName to 'main' for backward compat", () => {
    // Existing no-arg callers like codev.referenceIssueInArchitect MUST keep
    // targeting `main` — Phase 6 plan pin.
    expect(TM_SRC).toMatch(/openArchitect\(terminalId: string,\s*architectName: string = 'main'/);
    expect(TM_SRC).toMatch(/injectArchitectText\(text: string,\s*architectName: string = 'main'/);
  });

  it('no longer uses the pre-786 singleton `terminals.get(\'architect\')` lookup', () => {
    // The singleton key was the root cause of the "all architects share one
    // terminal" bug. Regression guard: if a future refactor brings the
    // literal back, this test fails.
    expect(TM_SRC).not.toMatch(/terminals\.get\(['"]architect['"]\)/);
  });

  it('architect label distinguishes main from siblings', () => {
    // UX detail: a sibling's VSCode terminal title includes its name so the
    // user can tell `main` from `ob-refine` in the terminal-list dropdown.
    expect(TM_SRC).toMatch(/Codev: Architect \(\$\{architectName\}\)/);
  });
});

describe('PIR #982 — actionable recovery for a missing terminal', () => {
  // Behavioral coverage of the retry/resolve itself lives in
  // terminal-resolve.test.ts (the vscode-free helper). These source-level
  // guards cover the vscode-side wiring that the heavy TerminalManager harness
  // makes impractical to exercise behaviorally.

  it('delegates the resolve to the bounded-retry helper', () => {
    expect(TM_SRC).toMatch(/import \{[^}]*\bresolveBuilderTerminal\b[^}]*\} from '\.\/terminal-resolve\.js'/);
    expect(TM_SRC).toMatch(/await resolveBuilderTerminal\(/);
  });

  it('no longer dead-ends on the bare "No active terminal" warning', () => {
    // The old unactionable toast must be gone — replaced by the recovery prompt.
    expect(TM_SRC).not.toMatch(/No active terminal for/);
  });

  const recoveryBody = TM_SRC.split('promptNoTerminalRecovery')[2] ?? '';

  it('routes a missing terminal to the recovery prompt', () => {
    expect(TM_SRC).toMatch(/outcome\.kind === 'missing'/);
    expect(TM_SRC).toMatch(/this\.promptNoTerminalRecovery\(/);
  });

  it('offers Retry and Recover Builders actions', () => {
    expect(recoveryBody).toMatch(/showWarningMessage\(/);
    expect(recoveryBody).toMatch(/const RETRY = 'Retry'/);
    expect(recoveryBody).toMatch(/const RECOVER = 'Recover Builders'/);
  });

  it('Retry re-attempts the open; Recover runs `afx workspace recover` at the main checkout root', () => {
    expect(recoveryBody).toMatch(/choice === RETRY[\s\S]*openBuilderByRoleOrId\(roleOrId, focus\)/);
    // cwd must be the main checkout root, not the raw workspace path — a
    // worktree-rooted window would otherwise run afx in the wrong dir (#982).
    expect(recoveryBody).toMatch(/cwd: mainCheckoutRoot\(workspacePath\)/);
    expect(recoveryBody).toMatch(/sendText\('afx workspace recover'\)/);
  });
});

describe('#804 — builder/shell terminals do not force-create a second editor group', () => {
  // The else-branch of openTerminal's location resolution (builder + shell
  // types) must attach to ViewColumn.Two ONLY when a second tab group already
  // exists, else fall back to ViewColumn.One — otherwise VS Code spawns a new
  // group on demand, reshaping a single-column user's layout. Source-level per
  // this file's harness rationale (constructing TerminalManager needs heavy
  // vscode mocking).
  // Scope the extraction to openTerminal's body first: other methods
  // (e.g. getActiveArchitectName, #1563) also compare `type === 'architect'`,
  // so splitting the whole file on that literal would grab the wrong region.
  const openTerminalSrc = TM_SRC.split('private async openTerminal')[1] ?? '';
  const elseBranch =
    openTerminalSrc.split("type === 'architect'")[1]?.split('createTerminal')[0] ?? '';

  it('gates the second-group target on existing tab groups', () => {
    expect(elseBranch).toMatch(/vscode\.window\.tabGroups\.all\.length >= 2/);
  });

  it('uses ViewColumn.Two when a second group exists, ViewColumn.One otherwise', () => {
    expect(elseBranch).toMatch(/location = \{ viewColumn: vscode\.ViewColumn\.Two \}/);
    expect(elseBranch).toMatch(/location = \{ viewColumn: vscode\.ViewColumn\.One \}/);
  });

  it('no longer unconditionally targets ViewColumn.Two for builder/shell terminals', () => {
    // Regression guard: the pre-#804 code set `location = { viewColumn:
    // vscode.ViewColumn.Two }` with no surrounding group-count check. The fix
    // must keep that assignment behind the `hasSecondGroup` conditional.
    expect(elseBranch).toMatch(/const hasSecondGroup = vscode\.window\.tabGroups\.all\.length >= 2/);
    expect(elseBranch).toMatch(/if \(hasSecondGroup\)/);
  });
});

describe('#921 — dev surface refresh on manual terminal close', () => {
  // Regression guard: a dev terminal closed via the generic onDidCloseTerminal
  // path (tab ✕ / process exit) must clear devStartedAt AND re-fire
  // onDidChangeDevTerminals, or the chip / Codev Dev tab / devRunning
  // context strand as "running". The explicit close paths fired the event; the
  // generic path previously only unmapped. Source-level per this file's harness
  // rationale (constructing TerminalManager needs heavy vscode mocking).
  const closeHandler = TM_SRC.split('onDidCloseTerminal((t)')[1]?.split('terminal.show')[0] ?? '';

  it('clears devStartedAt for a dev terminal closed via the generic path', () => {
    expect(closeHandler).toMatch(/mapKey\.startsWith\(['"]dev-['"]\)/);
    expect(closeHandler).toMatch(/devStartedAt\.delete\(/);
  });

  it('re-fires the dev-terminal change event from the generic close path', () => {
    expect(closeHandler).toMatch(/_onDidChangeDevTerminals\.fire\(\)/);
  });
});

describe('PIR #1052 — repaint all terminals on window refocus', () => {
  // Source-level guard (heavy TerminalManager harness avoided, per this file's
  // rationale): repaintAllOnRefocus must fan a forceRepaint out to every managed
  // pty so a window-refocus SIGWINCH recovers each corrupted pane. Behavioral
  // coverage of forceRepaint itself lives in terminal-adapter.test.ts; the
  // window-state rising-edge wiring is exercised at the dev-approval gate.
  const repaintBody = TM_SRC.split('repaintAllOnRefocus()')[1]?.split('buildWsUrl')[0] ?? '';

  it('iterates every managed terminal', () => {
    expect(TM_SRC).toMatch(/repaintAllOnRefocus\(\): void/);
    expect(repaintBody).toMatch(/for \(const entry of this\.terminals\.values\(\)\)/);
  });

  it('calls forceRepaint on each managed pty', () => {
    expect(repaintBody).toMatch(/entry\.pty\.forceRepaint\(\)/);
  });
});

describe('#1180 — terminal cap is a configurable setting, not a static constant', () => {
  // The pre-#1180 static `MAX_TERMINALS = 10` silently punished multi-architect
  // workspaces (each architect consumes a slot). The cap is now the
  // `codev.maxTerminals` setting (default 25). Source-level guards per this
  // file's harness rationale (constructing TerminalManager needs heavy vscode
  // mocking); the config schema itself is asserted in package.json below.
  const openBody = TM_SRC.split('private async openTerminal')[1] ?? '';

  it('reads the cap from the codev.maxTerminals setting', () => {
    expect(openBody).toMatch(
      /getConfiguration\('codev'\)[\s\S]*\.get<number>\('maxTerminals', DEFAULT_MAX_TERMINALS\)/,
    );
  });

  it('enforces the configured value (not a hardcoded 10)', () => {
    expect(openBody).toMatch(/if \(this\.terminals\.size >= maxTerminals\)/);
  });

  it('toast points users at the setting they can raise', () => {
    expect(openBody).toMatch(/raise codev\.maxTerminals/);
  });

  it('no longer defines the pre-#1180 static MAX_TERMINALS = 10 constant', () => {
    // Regression guard: the fix must replace the constant, not shadow it.
    expect(TM_SRC).not.toMatch(/const MAX_TERMINALS = 10/);
    expect(TM_SRC).toMatch(/const DEFAULT_MAX_TERMINALS = 25/);
  });
});

describe('#1681 — re-arm terminal reconnects on wake', () => {
  // Source-level guards (heavy TerminalManager / extension harness avoided, per
  // this file's rationale): the wake path is thin glue. Its behavior is unit-
  // tested at the adapter (terminal-adapter.test.ts: onWake, the give-up split,
  // the honest banner) and confirmed by a physical sleep→wake round-trip. These
  // guards pin the wiring so deleting the manager fan-out, the liveness-probe
  // injection, or the extension focus-handler call is caught (CMAP #1682).
  const rearmBody = TM_SRC.split('rearmAllOnWake(): void')[1]?.split('buildWsUrl')[0] ?? '';
  const EXT_SRC = readFileSync(resolve(__dirname, '../extension.ts'), 'utf8');

  it('fans onWake out to every managed terminal', () => {
    expect(TM_SRC).toMatch(/rearmAllOnWake\(\): void/);
    expect(rearmBody).toMatch(/for \(const entry of this\.terminals\.values\(\)\)/);
    expect(rearmBody).toMatch(/entry\.pty\.onWake\(\)/);
  });

  it('injects the liveness probe into every adapter it constructs', () => {
    expect(TM_SRC).toMatch(/new CodevPseudoterminal\(/);
    expect(TM_SRC).toMatch(/\(\) => this\.probeTowerHealth\(\)/);
    expect(TM_SRC).toMatch(/private async probeTowerHealth\(\): Promise<boolean \| null>/);
    // #1977: the cheap liveness route, not `/health` and its process census.
    expect(TM_SRC).toMatch(/getClient\(\)[\s\S]*return client\.isRunning\(\);/);
  });

  it('extension calls rearmAllOnWake on the window-focus rising edge', () => {
    // The rising-edge block runs when `state.focused && !windowFocused`; the
    // re-arm must fire there, unconditionally (not behind repaintOnRefocus).
    const focusBlock =
      EXT_SRC.split('state.focused && !windowFocused')[1]
        ?.split('windowFocused = state.focused')[0] ?? '';
    expect(focusBlock).toMatch(/terminalManager\?\.rearmAllOnWake\(\)/);
  });
});

describe('#1180 — package.json exposes codev.maxTerminals', () => {
  const PKG = JSON.parse(
    readFileSync(resolve(__dirname, '../../package.json'), 'utf8'),
  );
  const prop =
    PKG.contributes?.configuration?.properties?.['codev.maxTerminals'];

  it('declares the setting with the documented default/min/max', () => {
    expect(prop).toBeDefined();
    expect(prop.type).toBe('number');
    expect(prop.default).toBe(25);
    expect(prop.minimum).toBe(5);
    expect(prop.maximum).toBe(100);
  });
});

describe('Spec 2202 — the active Codev terminal takes its size; the status bar names the holder', () => {
  type Line = { cols: number; rows: number; by: string | null } | null;

  async function makeManager() {
    const { TerminalManager } = await import('../terminal-manager.js');
    const tm = new TerminalManager(
      {} as never,
      { appendLine: () => {} } as never,
      {} as never,
      { getData: () => null } as never,
    );
    const add = (key: string, line: Line) => {
      const terminal = { name: key };
      const pty = { takeSize: vi.fn(), sizeLine: () => line };
      (tm as unknown as { terminals: Map<string, unknown> }).terminals.set(key, { terminal, pty, type: 'builder', id: key });
      return { terminal, pty };
    };
    return { tm, add };
  }

  it('takes the size for the active Codev terminal only', async () => {
    const { tm, add } = await makeManager();
    const a = add('builder-a', null);
    const b = add('builder-b', null);
    vscodeMock.window.activeTerminal = b.terminal;

    expect(tm.takeSizeForActive('focused')).toBe(true);
    expect(b.pty.takeSize).toHaveBeenCalledWith('focused');
    expect(a.pty.takeSize).not.toHaveBeenCalled();

    vscodeMock.window.activeTerminal = { name: 'a plain shell' };
    expect(tm.takeSizeForActive('asked')).toBe(false);
    expect(b.pty.takeSize).toHaveBeenCalledTimes(1);
  });

  it('reads the status line of the active Codev terminal, or none', async () => {
    const { tm, add } = await makeManager();
    const line = { cols: 80, rows: 30, by: 'Chrome on macOS' };
    const a = add('builder-a', line);
    add('builder-b', null);

    vscodeMock.window.activeTerminal = a.terminal;
    expect(tm.getActiveSizeLine()).toEqual(line);

    vscodeMock.window.activeTerminal = undefined;
    expect(tm.getActiveSizeLine()).toBeNull();
  });

  it('words the status-bar item as the dashboard words its line', async () => {
    const { terminalSizeItemView } = await import('../terminal-manager.js');
    expect(terminalSizeItemView({ cols: 47, rows: 53, by: 'Chrome on iPhone' })).toEqual({
      text: '$(screen-normal) Sized by Chrome on iPhone (47×53)',
      tooltip: "Chrome on iPhone sets this terminal's size (47×53). Click to use this window's size.",
    });
    expect(terminalSizeItemView({ cols: 80, rows: 30, by: null }).text).toBe('$(screen-normal) This terminal is 80×30');
  });

  it('relays every terminal\'s line changes to its own event', () => {
    const openTerminalSrc = TM_SRC.split('private async openTerminal')[1] ?? '';
    expect(openTerminalSrc).toMatch(/pty\.onDidChangeSizeLine\(\(\) => this\._onDidChangeSizeLine\.fire\(\)\)/);
  });

  it('takes on becoming the active terminal only while VS Code is focused', () => {
    const handler = EXT_SRC.split('vscode.window.onDidChangeActiveTerminal(')[1]?.split('}));')[0] ?? '';
    expect(handler).toMatch(/if \(vscode\.window\.state\.focused\) \{\s*terminalManager\?\.takeSizeForActive\('focused'\);/);
    expect(handler).toMatch(/syncTerminalSizeItem\(\)/);
  });

  it('takes on VS Code regaining focus, before the holder-only refocus repaint', () => {
    const handler = EXT_SRC.split('vscode.window.onDidChangeWindowState(')[1]?.split('}));')[0] ?? '';
    const take = handler.indexOf("takeSizeForActive('focused')");
    const repaint = handler.indexOf('repaintAllOnRefocus()');
    expect(handler).toMatch(/if \(state\.focused && !windowFocused\)/);
    expect(take).toBeGreaterThan(-1);
    expect(repaint).toBeGreaterThan(take);
  });

  it('registers Use This Window\'s Size, contributes it, and makes it the status-bar item\'s click', () => {
    expect(EXT_SRC).toMatch(/reg\('codev\.useThisWindowsSize', \(\) => \{\s*if \(!terminalManager\?\.takeSizeForActive\('asked'\)\)/);
    expect(EXT_SRC).toMatch(/terminalSizeItem\.command = 'codev\.useThisWindowsSize'/);
    expect(EXT_SRC).toMatch(/terminalManager\.onDidChangeSizeLine\(syncTerminalSizeItem\)/);
    const commands = PKG.contributes.commands as Array<{ command: string; title: string }>;
    expect(commands).toContainEqual({ command: 'codev.useThisWindowsSize', title: "Codev: Use This Window's Size" });
    const palette = PKG.contributes.menus.commandPalette as Array<{ command: string; when?: string }>;
    expect(palette).toContainEqual({ command: 'codev.useThisWindowsSize', when: 'codev.terminalFocused' });
  });
});
