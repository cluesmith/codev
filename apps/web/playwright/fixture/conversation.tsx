/**
 * The conversation view over the stub Tower (Spec 2136, plan phases 6 and 7): the real view for the
 * conversation chosen by `?id=`, read through the page's stream manager from the stub's stream
 * (`stub-tower.ts`), in the dashboard's own stylesheet, filling the page.
 *
 * For the driver: `window.__cvHeld()` is the uuids of the entries the page holds, and
 * `body[data-cv-entries]` how many; `body[data-cv-record-found]` whether the session's record has been
 * found (`true`, `false`, or absent before Tower said); `body[data-cv-open-terminal]` counts the switches to the terminal
 * (Open terminal, or the header's switch: this page has no terminal to switch to);
 * `body[data-cv-handed-back]` is why the view gave the tab back, if it did.
 */
import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import '../../src/index.css';
import ConversationView from '../../src/conversation/ConversationView.js';
import { conversationStreams } from '../../src/conversation/streams.js';
import type { TabMode } from '../../src/conversation/storage.js';

const id = new URLSearchParams(window.location.search).get('id') ?? '';

function onSwitch(mode: TabMode): void {
  if (mode !== 'terminal') return;
  document.body.dataset.cvOpenTerminal = String(Number(document.body.dataset.cvOpenTerminal ?? '0') + 1);
}

function onHandedBack(reason: string): void {
  document.body.dataset.cvHandedBack = reason;
}

const turnOff = { run: () => {}, writing: false, error: null };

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
    <main className="cv-fixture" style={{ height: '100vh' }}>
      <ConversationView
        terminalId={id}
        pane="right"
        shown
        mode="conversation"
        onSwitch={onSwitch}
        onHandedBack={onHandedBack}
        turnOff={turnOff}
      />
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<FixtureView />);
