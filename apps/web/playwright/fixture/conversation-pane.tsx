/**
 * The dashboard's two panes over the stub Tower (Spec 2136, plan phase 7): agent tabs left and right,
 * each the real `AgentPane` (its real Terminal over the fake PTY socket, and the conversation view for
 * a Claude Code agent), and shells as bare Terminals, as App.tsx draws them. The setting is the real
 * hook's, read from the stub and kept current by its event stream.
 *
 * `?tabs=` is a JSON list of `{ id, terminalId, harness, kind, pane }`; each pane has a tab list, every
 * tab stays mounted and the one selected is shown (App.tsx's persistent tabs). A tab's area is
 * `[data-tab-id="<id>"]`; its terminal's socket path is `/ws/terminal/<terminalId>`.
 *
 * As the dashboard does, the page follows the on-screen keyboard (Issue #2253): it ends above it.
 *
 * With `codev.fixture.settingReadOnly` set in the page's storage, the panes' setting comes from a store
 * made without a write (Issue #2404), as a host that may read it and not change it gives one, kept
 * current by the same event stream.
 */
import { useCallback, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../../src/index.css';
import { AgentPane } from '../../src/components/AgentPane.js';
import { Terminal } from '../../src/components/Terminal.js';
import { fetchConversationSetting } from '../../src/conversation/api.js';
import {
  ConversationSettingStore,
  useConversationSetting,
  useConversationSettingFrom,
  type ConversationSetting,
} from '../../src/conversation/useConversationSetting.js';
import { useSSE, type SSEFrameInfo } from '../../src/hooks/useSSE.js';
import { followVisibleArea } from '../../src/lib/visibleArea.js';
import { installFakePty } from './fake-pty-socket.js';

export interface FixtureTab {
  id: string;
  terminalId: string;
  harness: string | null;
  kind: 'agent' | 'shell';
  pane: 'left' | 'right';
}

installFakePty({ replayComplete: true, sizes: true });
followVisibleArea();

const tabs = JSON.parse(new URLSearchParams(window.location.search).get('tabs') ?? '[]') as FixtureTab[];

function Pane({ pane, setting }: { pane: 'left' | 'right'; setting: ConversationSetting }) {
  const mine = tabs.filter(tab => tab.pane === pane);
  const [active, setActive] = useState(mine[0]?.id ?? null);
  // A phone has one pane.
  if (mine.length === 0 && window.innerWidth <= 768) return null;
  return (
    <section aria-label={`${pane} pane`} style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', borderLeft: pane === 'right' ? '1px solid var(--border-color)' : undefined }}>
      <div role="tablist" aria-label={`${pane} tabs`} style={{ display: 'flex', flexWrap: 'wrap', gap: 4, padding: 4 }}>
        {mine.map(tab => (
          <button key={tab.id} type="button" role="tab" aria-selected={tab.id === active} onClick={() => setActive(tab.id)}>
            {tab.id}
          </button>
        ))}
      </div>
      <div style={{ position: 'relative', flex: 1, minHeight: 0 }}>
        {mine.map(tab => {
          const wsPath = `/ws/terminal/${encodeURIComponent(tab.terminalId)}`;
          const shown = tab.id === active;
          return (
            <div key={tab.id} data-tab-id={tab.id} className="terminal-tab-pane" style={{ display: shown ? undefined : 'none' }}>
              {tab.kind === 'shell'
                ? <Terminal wsPath={wsPath} />
                : (
                  <AgentPane
                    tabId={tab.id}
                    terminalId={tab.terminalId}
                    harness={tab.harness}
                    pane={pane}
                    active={shown}
                    setting={setting}
                    wsPath={wsPath}
                  />
                )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function ChangeablePanes() {
  return <FixturePanes setting={useConversationSetting()} />;
}

const readOnlyStore = new ConversationSettingStore({ read: fetchConversationSetting });

function ReadOnlyPanes() {
  const setting = useConversationSettingFrom(readOnlyStore);
  useSSE(useCallback((payload?: unknown, info?: SSEFrameInfo) => readOnlyStore.onEvent(payload, info), []));
  return <FixturePanes setting={setting} />;
}

function FixturePanes({ setting }: { setting: ConversationSetting }) {
  return (
    <main style={{ display: 'flex', height: 'calc(100% - var(--keyboard-inset, 0px))' }}>
      <Pane pane="left" setting={setting} />
      <Pane pane="right" setting={setting} />
    </main>
  );
}

const readOnly = window.localStorage.getItem('codev.fixture.settingReadOnly') === '1';
createRoot(document.getElementById('root')!).render(readOnly ? <ReadOnlyPanes /> : <ChangeablePanes />);
