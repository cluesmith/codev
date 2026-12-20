/**
 * Issue #2492: the Workspaces tree (`MachineTreeSection`) as a host embeds it, with or without the host's
 * agent hooks. `?hooks=` chooses:
 *
 * - absent or `none`: neither hook, as Codev's own page draws the tree;
 * - `toggle`: an action on every architect and builder row ("Open <name>") that opens content under it,
 *   the open state the host's (this page's), and the content focusable: an input and a button;
 * - `live`: the same action, opening the agent's live session (`LiveSession`, the real `AgentPane` over
 *   the fake PTY socket at `ws/terminal/term-<name>` under this page's directory, the stub Tower's
 *   setting off) under the row.
 *
 * A button before the tree and one after it give Tab somewhere to come from and go to. Tests read each
 * terminal's record from `window.__ptys`.
 */
import { useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import '../../src/index.css';
import '../../src/components/terminal.css';
import '../../src/machine/machine.css';
import { ConversationSettingStore } from '../../src/conversation/useConversationSetting.js';
import { fetchConversationSetting } from '../../src/conversation/api.js';
import { buildMachineTree, machineRowKey } from '../../src/machine/machineTree.js';
import { createExpansionMemory, MACHINE_EXPANSION_STORAGE_KEY } from '../../src/machine/machineExpansion.js';
import { MachineTreeSection, type MachineAgentRowRef } from '../../src/machine/MachineTreeView.js';
import { LiveSession } from '../../src/machine/StuckSession.js';
import { agentsReport, ago, architect, builder, NOW, served, workspace } from '../../__tests__/machine/fixtures.js';
import { installFakePty } from './fake-pty-socket.js';

installFakePty({ replayComplete: true, sizes: true });

const hooks = new URLSearchParams(window.location.search).get('hooks') ?? 'none';
if (!['none', 'toggle', 'live'].includes(hooks)) throw new Error(`machine-tree fixture: unknown hooks=${hooks}`);

const PATH = '/Users/dev/alpha';
const report = agentsReport([
  workspace('alpha', {
    architects: [architect('main', { agentState: served('working'), lastDataAt: ago(5_000) })],
    builders: [
      builder('aspir-2045', { agentState: served('idle'), estimate: 70 }),
      builder('air-2044'),
    ],
  }),
]);
const tree = buildMachineTree({ agents: report, openDecisions: new Map(), now: NOW });

// The workspace and its architect open, as a person would have left them.
const opened = new Map([[MACHINE_EXPANSION_STORAGE_KEY, JSON.stringify({
  [machineRowKey.workspace(PATH)]: true,
  [machineRowKey.architect(PATH, 'main')]: true,
})]]);
const memory = createExpansionMemory({ getItem: (key) => opened.get(key) ?? null, setItem: (key, value) => { opened.set(key, value); } });

// This page's directory is the workspace's base: the stub Tower answers its setting there, off.
const BASE = './';
const settingStore = new ConversationSettingStore({ read: () => fetchConversationSetting(BASE) });

function nameOf(agent: MachineAgentRowRef): string {
  return agent.kind === 'builder' ? agent.node.id : agent.node.name ?? 'no architect';
}

function Content({ agent }: { agent: MachineAgentRowRef }): ReactNode {
  const name = nameOf(agent);
  if (hooks === 'live') {
    return (
      <LiveSession
        session={{ terminalId: `term-${name}`, tabId: null, harness: 'claude', name: `Session of ${name}` }}
        id={`session-${name}`}
        base={BASE}
        settingStore={settingStore}
        active
        onGone={() => {}}
      />
    );
  }
  return (
    <div className="fixture-content">
      <input aria-label={`Note for ${name}`} />
      <button type="button">Inside {name}</button>
    </div>
  );
}

function Page() {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const toggle = (key: string) => setOpen((now) => {
    const next = new Set(now);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  });
  const withHooks = hooks !== 'none';
  return (
    <div className="codev-machine" style={{ height: '100vh', overflowY: 'auto' }}>
      <button type="button">Before the tree</button>
      <MachineTreeSection
        tree={tree}
        problemText={null}
        firstReadFailed={false}
        showReading={false}
        ide={report.ide}
        memory={memory}
        onOpenIde={() => {}}
        agentAction={withHooks ? (agent) => ({
          label: `Open ${nameOf(agent)}`,
          content: open.has(agent.key) ? 'Close' : 'Open',
          expanded: open.has(agent.key),
          onPress: () => toggle(agent.key),
        }) : undefined}
        agentContent={withHooks ? (agent) => (open.has(agent.key) ? <Content agent={agent} /> : null) : undefined}
      />
      <button type="button">After the tree</button>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<Page />);
