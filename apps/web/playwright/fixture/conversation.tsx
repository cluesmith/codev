/**
 * The conversation view's drawing over the stub Tower (Spec 2136, plan phase 6): the conversation
 * chosen by `?id=`, read from the stub's stream (`stub-tower.ts`), held in the page's `EntryLog`
 * and drawn by the real list and controls, in the dashboard's own stylesheet.
 *
 * This page reads the stream with a plain `EventSource`, only so the drawing can be exercised before
 * the view's own stream manager exists (plan phase 7, which mounts the view here instead).
 *
 * `body[data-cv-entries]` is how many entries the page holds, so the driver knows when a window or
 * an append has arrived; `body[data-cv-open-terminal]` counts the presses of Open terminal (this
 * page has no terminal to switch to).
 */
import { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { ConversationEntry, ConversationStreamEvent } from '@cluesmith/codev-types';
import '../../src/index.css';
import { ConversationControls, ConversationList } from '../../src/conversation/ConversationList.js';
import { buildConversation, EntryLog } from '../../src/conversation/model/items.js';
import { useConversationPrefs } from '../../src/conversation/usePrefs.js';

const id = new URLSearchParams(window.location.search).get('id') ?? '';

function openTerminal(): void {
  document.body.dataset.cvOpenTerminal = String(Number(document.body.dataset.cvOpenTerminal ?? '0') + 1);
}

function FixtureView() {
  const prefs = useConversationPrefs();
  const [log] = useState(() => new EntryLog());
  const [entries, setEntries] = useState<readonly ConversationEntry[]>([]);
  const model = useMemo(() => buildConversation(entries), [entries]);

  useEffect(() => {
    const source = new EventSource(`api/conversation/${encodeURIComponent(id)}/stream`);
    source.onmessage = message => {
      const event = JSON.parse(message.data as string) as ConversationStreamEvent;
      if (event.type === 'entries') {
        if (event.initial) log.clear();
        log.append(event.entries);
        setEntries(log.entries);
      } else if (event.type === 'reset') {
        log.clear();
        setEntries(log.entries);
      }
    };
    return () => source.close();
  }, [log]);

  useEffect(() => {
    document.body.dataset.cvEntries = String(entries.length);
  }, [entries]);

  return (
    <main className="cv-fixture" style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <ConversationControls prefs={prefs} />
      <div className="cv-scroll">
        <ConversationList model={model} newSession={null} prefs={prefs} openTerminal={openTerminal} />
      </div>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<FixtureView />);
