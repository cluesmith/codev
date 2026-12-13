// @vitest-environment jsdom
/**
 * Spec 2225: the Tower page names its phone switch's left button by what the left pane holds:
 * "Machine Manager", and "Manager and shells" while there is a machine shell. The pane says which
 * through the callback the page gives its `mount`. The template's own functions are evaluated against
 * its own markup, as `spec-2045-tower-page.test.ts` does.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const html = fs.readFileSync(path.resolve(import.meta.dirname, '../../../templates/tower.html'), 'utf-8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)![1];

function fnSource(signature: string): string {
  const escaped = signature.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = script.match(new RegExp(`(async )?function ${escaped} \\{[\\s\\S]*?\\n    \\}`));
  expect(match, signature).not.toBeNull();
  return match![0];
}

type ShellsPresent = (present: boolean) => void;

function mountedPane(): { onShellsPresent: unknown; element: unknown } {
  const seen: { onShellsPresent: unknown; element: unknown } = { onShellsPresent: undefined, element: undefined };
  (window as unknown as { codevMachineManagerPane?: unknown }).codevMachineManagerPane = {
    mount(element: unknown, onShellsPresent: unknown) {
      seen.element = element;
      seen.onShellsPresent = onShellsPresent;
    },
    update() {},
    machine: {},
  };
  const sources = ['mountMachineManagerPane()', 'nameManagerPaneSwitch(shellsPresent)', 'updateMachineManagerPane(state)'].map(fnSource);
  const page = new Function(`
    let machineManagerPaneMounted = false;
    let machineManagerState = null;
    const paneMode = () => 'both';
    function showMachineManagerPaneMissing() { throw new Error('the pane should mount'); }
    ${sources.join('\n')}
    return { mountMachineManagerPane };
  `)() as { mountMachineManagerPane(): void };
  page.mountMachineManagerPane();
  return seen;
}

describe("Spec 2225 — the phone switch's left button", () => {
  beforeEach(() => {
    document.body.innerHTML = html.match(/<body>([\s\S]*)<\/body>/)![1].replace(/<script[\s\S]*?<\/script>/g, '');
  });

  const button = () => document.getElementById('pane-switch-manager')!;

  it('is "Machine Manager" as served', () => {
    expect(button().textContent).toBe('Machine Manager');
  });

  it('the page gives the pane a callback with the element it mounts into', () => {
    const seen = mountedPane();
    expect(seen.element).toBe(document.getElementById('machine-manager-pane'));
    expect(typeof seen.onShellsPresent).toBe('function');
  });

  it('reads "Manager and shells" while there is a machine shell, and "Machine Manager" again after', () => {
    const onShellsPresent = mountedPane().onShellsPresent as ShellsPresent;
    onShellsPresent(true);
    expect(button().textContent).toBe('Manager and shells');
    onShellsPresent(false);
    expect(button().textContent).toBe('Machine Manager');
  });

  it('keeps what it controls and its pressed state', () => {
    const onShellsPresent = mountedPane().onShellsPresent as ShellsPresent;
    button().setAttribute('aria-pressed', 'true');
    onShellsPresent(true);
    expect(button().getAttribute('aria-controls')).toBe('machine-manager-column');
    expect(button().getAttribute('aria-pressed')).toBe('true');
  });
});
