/**
 * An architect's or builder's tab (Spec 2136, R2.1, R2.4–R2.7): its terminal, and for a Claude Code
 * agent whose tab the person has flipped (Issue #2226), the conversation view as an overlay over the
 * whole terminal area. The terminal stays mounted and connected under the view, so switching either
 * way is immediate (R2.6). Under the view it is a window nobody sees, which imposes
 * no size on the agent's terminal; shown, it says once what it fits, and Tower applies that unless
 * another window holds the size (Spec 2202). In Conversation mode the terminal is blurred and takes no
 * keys.
 *
 * The per-tab choice is remembered per device under
 * `codev.conversationView.v1.tab:<tower path>|<workspace>|<tab id>` (R2.5). The view is loaded with
 * `React.lazy` the first time it is shown, so a page with the setting off never fetches it, and stays
 * mounted while the setting is on, so it keeps its scroll position.
 *
 * Every agent tab renders through this component, whatever its harness, so the terminal is never
 * remounted when Tower's identification of it arrives or changes; only the tab of a harness the view
 * reads (the types package's table, Spec 2410 R2) gets the Conversation control, the one icon that flips the tab (Issue #2226). It lies over both views, in one
 * place, at the right end of the terminal's own controls. The Machine Manager's pane on Tower's landing
 * page renders its terminal through it too, as the tab `machine-manager` (Spec 2245). So does a stuck
 * agent's session opened there (Spec 2294), which is another workspace's than the page's: it is given
 * that workspace's base, shows its terminal first whatever is remembered, and remembers no choice.
 *
 * A session the view cannot read (R11.2) hands the tab to its terminal with a banner over the
 * terminal's top saying why, and "Try the conversation view again" (R10.6).
 *
 * The view's box sends on the terminal's own connection (Spec 2141, R13.7): while the view is mounted,
 * for a harness whose view takes input, the terminal lends its connection to one link per terminal,
 * which the view's line channel uses. Lent
 * or taken back, the terminal is neither remounted nor reconnected. A tab that was never turned to its
 * conversation lends nothing: its terminal gets what a bare one gets.
 */

import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { conversationHarness } from '@cluesmith/codev-types';
import { MisfitBanner } from '../conversation/cards/MisfitBanner.js';
import type { HandedBack, MisfitDetail } from '../conversation/ConversationView.js';
import { readTabMode, workspacePlace, writeTabMode, type TabMode } from '../conversation/storage.js';
import type { PaneId } from '../conversation/streams.js';
import type { ConversationSetting } from '../conversation/useConversationSetting.js';
import { ConversationControl } from './ConversationControl.js';
import { Terminal } from './Terminal.js';
import { TerminalLink } from './terminalLink.js';

const ConversationView = lazy(() => import('../conversation/ConversationView.js'));

export interface AgentPaneProps {
  /** The dashboard's tab id (the per-tab key's last part) and its terminal. */
  tabId: string;
  terminalId: string;
  /** The harness Tower identifies the agent as running (`claude`, `codex`, `agy`), or null/absent. */
  harness?: string | null;
  pane: PaneId;
  /** The tab is the one in view in its pane. */
  active: boolean;
  setting: ConversationSetting;
  wsPath: string;
  onFileOpen?: (path: string, line?: number, column?: number, terminalId?: string) => void;
  persistent?: boolean;
  toolbarExtra?: ReactNode;
  onPermanentClose?: () => void;
  /** The terminal's image paste, passed on only when set. */
  allowImagePaste?: boolean;
  /**
   * Spec 2294: the agent's workspace (`./workspace/<enc>/`), for a page that is not that workspace's own.
   * Its conversation is read there, and its pictures go there, from the terminal and the box alike (Issue
   * #2401); the tab starts on its terminal, and a choice made here is not remembered.
   */
  workspaceBase?: string;
  /** The terminal takes the cursor as it opens; passed on only when set. */
  autoFocus?: boolean;
  /**
   * Issue #2354: the view this page opens the tab on, in place of the one remembered (a fullscreen
   * page's `view=conversation`). It is never written: what is remembered stays the ordinary layouts'.
   * Where the conversation view is not offered the tab shows its terminal, and opens on this view once it
   * is (the setting off when the page loads, then turned on: Issue #2371); the setting turned off while
   * the pane is open drops it, and the person's own flip replaces it. Read when the pane mounts: a later
   * value is not applied.
   */
  opensOn?: TabMode;
}

export function AgentPane({
  tabId,
  terminalId,
  harness,
  pane,
  active,
  setting,
  wsPath,
  onFileOpen,
  persistent,
  toolbarExtra,
  onPermanentClose,
  allowImagePaste,
  workspaceBase,
  autoFocus,
  opensOn,
}: AgentPaneProps) {
  const remembered = workspaceBase === undefined;
  const place = useMemo(() => workspacePlace(), []);
  const [chosen, setChosen] = useState<TabMode>(() => (remembered ? readTabMode(place.towerPath, place.workspace, tabId) : 'terminal'));
  const [opening, setOpening] = useState(opensOn);
  const mode = opening ?? chosen;
  const choose = useCallback((next: TabMode) => {
    setChosen(next);
    if (remembered) writeTabMode(place.towerPath, place.workspace, tabId, next);
  }, [place, tabId, remembered]);
  const setMode = useCallback((next: TabMode) => {
    setOpening(undefined);
    choose(next);
  }, [choose]);

  // Turned off for every agent, every tab is its terminal again: the flip that turns it back on, on one
  // tab, then changes no other (Issue #2226). The page's own opening view is dropped, not written, when
  // the setting is turned off while the pane is open; off since the pane opened, it is kept for the
  // setting turned on (Issue #2371).
  const seenOn = useRef(false);
  useEffect(() => {
    if (setting.value === 'on') seenOn.current = true;
    if (setting.value !== 'off') return;
    if (seenOn.current) setOpening(undefined);
    if (chosen === 'conversation') choose('terminal');
  }, [setting.value, chosen, choose]);

  // Handed back to the terminal by the view (not offered, or a record it cannot read); asked again when
  // the setting, the harness or the terminal changes, or the person asks.
  const [handedBack, setHandedBack] = useState<HandedBack | null>(null);
  const [misfit, setMisfit] = useState<MisfitDetail | null>(null);
  const [bannerShown, setBannerShown] = useState(false);
  useEffect(() => {
    setHandedBack(null);
    setBannerShown(false);
  }, [setting.value, harness, terminalId]);
  const onHandedBack = useCallback((reason: HandedBack, detail: MisfitDetail | null) => {
    setHandedBack(reason);
    setMisfit(detail);
    setBannerShown(reason === 'misfit');
  }, []);
  const tryAgain = useCallback(() => {
    setHandedBack(null);
    setBannerShown(false);
  }, []);
  // Asking for the conversation asks again for one the view handed back.
  const switchTo = useCallback((next: TabMode) => {
    if (next === 'conversation') tryAgain();
    setMode(next);
  }, [setMode, tryAgain]);

  // The harness's row in the types package's table: null for one the view does not read.
  const row = conversationHarness(harness);
  const readable = row !== null;
  const input = row?.capabilities.input === true;
  // Off and not to be changed here (no `set`, Issue #2404), the setting gives the tab no control.
  const control = readable && setting.status !== 'loading' && (setting.set !== undefined || setting.value !== 'off');
  const offered = readable && setting.value === 'on' && handedBack === null;
  // One link per terminal: a new terminal (a session that came back under a new id) gets a new one.
  // Kept in state, not a memo: the line channel is keyed on this object, so a new one would drop a line
  // in flight, and React may discard a memo whenever it likes. A new id replaces it during render.
  const [linkFor, setLinkFor] = useState(() => ({ terminalId, link: new TerminalLink() }));
  let link = linkFor.link;
  if (linkFor.terminalId !== terminalId) {
    const next = { terminalId, link: new TerminalLink() };
    setLinkFor(next);
    link = next.link;
  }
  const conversation = offered && mode === 'conversation';
  // R2.6 as amended at review (2026-12-10): a terminal the view covers imposes no size, and nor does
  // one the view is about to cover, while the setting is first read; otherwise a page reading the
  // conversation would size it once on arrival. Shown, the terminal says once what it fits (`Terminal`).
  // It needs `harness` at the first render, which `/api/state` gives with the tab for an agent Tower has
  // identified. A tab whose harness Tower names only later (an agent just started) sizes its terminal
  // once when it mounts, as before; an unknown harness is not held, or a terminal Tower never identifies
  // would never be sized.
  const sizeless = conversation || (readable && setting.status === 'loading' && mode === 'conversation' && handedBack === null);
  // Loaded the first time it is shown; unmounted when the view is no longer offered.
  const [wanted, setWanted] = useState(false);
  useEffect(() => {
    if (conversation) setWanted(true);
    else if (!offered) setWanted(false);
  }, [conversation, offered]);
  const viewMounted = offered && (wanted || conversation);

  return (
    <div className={`agent-pane${control ? ' agent-pane-with-control' : ''}`} data-mode={conversation ? 'conversation' : 'terminal'}>
      {control && (
        <ConversationControl setting={setting} mode={mode} showing={conversation} onSwitch={switchTo} handedBack={handedBack} />
      )}
      <div className={`agent-pane-terminal${conversation ? ' agent-pane-terminal-covered' : ''}`} inert={conversation}>
        <Terminal
          wsPath={wsPath}
          // Only when set, so an uncovered terminal gets the props a bare Terminal gets (off means today).
          covered={sizeless || undefined}
          onFileOpen={onFileOpen}
          persistent={persistent}
          toolbarExtra={toolbarExtra}
          onPermanentClose={onPermanentClose}
          link={viewMounted && input ? link : undefined}
          // Only when set, so an agent tab's terminal gets exactly the props it gets without it.
          {...(allowImagePaste === undefined ? {} : { allowImagePaste })}
          {...(workspaceBase === undefined ? {} : { uploadBase: workspaceBase })}
          {...(autoFocus === undefined ? {} : { autoFocus })}
        />
      </div>
      {row !== null && bannerShown && handedBack === 'misfit' && (
        <MisfitBanner misfit={misfit} program={row.name} onTryAgain={tryAgain} onDismiss={() => setBannerShown(false)} />
      )}
      {viewMounted && row !== null && (
        <div className={`agent-pane-view${conversation ? '' : ' agent-pane-view-hidden'}`} inert={!conversation}>
          <Suspense fallback={<div className="agent-pane-loading" role="status">Loading the conversation…</div>}>
            <ConversationView
              terminalId={terminalId}
              tabId={tabId}
              pane={pane}
              shown={active && conversation}
              terminalShown={active && !conversation}
              onSwitch={switchTo}
              onHandedBack={onHandedBack}
              link={input ? link : undefined}
              workspaceBase={workspaceBase}
              harness={row.id}
            />
          </Suspense>
        </div>
      )}
    </div>
  );
}
