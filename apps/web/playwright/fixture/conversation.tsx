/**
 * The conversation view over the stub Tower (Spec 2136, plan phases 6 and 7): the real view for the
 * conversation chosen by `?id=`, read through the page's stream manager from the stub's stream
 * (`stub-tower.ts`), in the dashboard's own stylesheet, filling the page.
 *
 * For the driver: `window.__cvHeld()` is the uuids of the entries the page holds, and
 * `body[data-cv-entries]` how many; `body[data-cv-record-found]` whether the session's record has been
 * found (`true`, `false`, or absent before Tower said); `body[data-cv-open-terminal]` counts the switches to the terminal
 * (Open terminal, or the Conversation control: this page has no terminal to switch to);
 * `body[data-cv-handed-back]` is why the view gave the tab back, if it did.
 *
 * As the dashboard does, the page follows the on-screen keyboard (Issue #2253): it ends above it.
 *
 * Spec 2410: `?harness=` names the agent's harness (Claude Code's view when absent).
 */
import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import '../../src/index.css';
import { ConversationControl } from '../../src/components/ConversationControl.js';
import ConversationView from '../../src/conversation/ConversationView.js';
import { conversationStreams } from '../../src/conversation/streams.js';
import type { TabMode } from '../../src/conversation/storage.js';
import type { ConversationSetting } from '../../src/conversation/useConversationSetting.js';
import { followVisibleArea } from '../../src/lib/visibleArea.js';

const id = new URLSearchParams(window.location.search).get('id') ?? '';
const harness = new URLSearchParams(window.location.search).get('harness') ?? undefined;

function onSwitch(mode: TabMode): void {
  if (mode !== 'terminal') return;
  document.body.dataset.cvOpenTerminal = String(Number(document.body.dataset.cvOpenTerminal ?? '0') + 1);
}

function onHandedBack(reason: string): void {
  document.body.dataset.cvHandedBack = reason;
}

const setting: ConversationSetting = { value: 'on', status: 'ready', writing: false, error: null, set: async () => true, retry: () => {} };

function FixtureView() {
  useEffect(() => {
    const streams = conversationStreams();
    const feed = streams.acquire(id);
    const publish = () => {
      const entries = feed.snapshot().entries;
      document.body.dataset.cvEntries = String(entries.length);
      const found = feed.snapshot().recordFound;
      if (found === null) delete document.body.dataset.cvRecordFound;
      else document.body.dataset.cvRecordFound = String(found);
      (window as unknown as { __cvHeld: () => string[] }).__cvHeld = () => feed.snapshot().entries.map(entry => entry.uuid);
    };
    publish();
    const unsubscribe = feed.subscribe(publish);
    return () => {
      unsubscribe();
      streams.release(feed);
    };
  }, []);

  return (
    <main className="cv-fixture agent-pane" style={{ height: 'calc(100% - var(--keyboard-inset, 0px))' }}>
      <ConversationControl setting={setting} mode="conversation" showing onSwitch={onSwitch} handedBack={null} />
      <ConversationView
        terminalId={id}
        tabId={id}
        pane="right"
        shown
        terminalShown={false}
        onSwitch={onSwitch}
        onHandedBack={onHandedBack}
        harness={harness}
      />
    </main>
  );
}

followVisibleArea();
createRoot(document.getElementById('root')!).render(<FixtureView />);
