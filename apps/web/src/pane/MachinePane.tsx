/**
 * Spec 2225: the machine page's Machine Manager pane, the Machine Manager's terminal and the machine shells': the
 * Machine Manager's own page (`?pane=manager`, which its row in Workspaces opens, Issue #2376), or the left pane
 * beside the tabs (`?pane=both`).
 *
 * With no machine shell it is the Machine Manager's pane as before (Spec 2041), plus **+ Shell** in
 * its line. With one or more, a strip across the top: **Machine Manager**, each shell by name, then
 * **+ Shell**; the chosen entry's line and terminal below it. The strip comes with the first shell and
 * goes with the last. Only the chosen terminal is mounted, so one not on screen sends no size and
 * takes none (Spec 2202).
 *
 * The strip is a tab list, used as the page's tabs are: the arrow keys move between its
 * entries, Home and End to the first and last, and Enter or Space chooses. The chosen entry is
 * remembered per browser (`paneChoice.ts`), and what becomes of it as the list changes is decided
 * there too. The page can ask for the Machine Manager to be chosen (`managerRequests`, Spec 2294). The page is told whether there is a machine shell (`onShellsPresent`), to name its
 * phone switch's button.
 */

import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import type { MachineShell } from '@cluesmith/codev-types';
import type { ConversationSettingStore } from '../conversation/useConversationSetting.js';
import { focusShownTerminal } from '../lib/focusTerminal.js';
import { MachineManagerPane } from './MachineManagerPane.js';
import { machineManagerStateWord } from './machineManagerWord.js';
import type { MachineManagerStore } from './machineManagerStore.js';
import { MachineShellView } from './MachineShellView.js';
import type { MachineShellsStore } from './machineShellsStore.js';
import type { ManagerRequests } from './managerRequests.js';
import {
  afterList,
  choose,
  chosenShellId,
  dismissEnded,
  initialChoice,
  PANE_CHOICE_KEY,
  rememberedKey,
  type ClosedHere,
  type PaneChoice,
} from './paneChoice.js';

/** Where the chosen entry is remembered: the browser's storage, or none when it refuses it. */
export type ChoiceStorage = Pick<Storage, 'getItem' | 'setItem'>;

export interface MachinePaneProps {
  managerStore: MachineManagerStore;
  /** Spec 2245: the conversation view's setting, for the Machine Manager's line. */
  settingStore: ConversationSettingStore;
  shellsStore: MachineShellsStore;
  storage: ChoiceStorage | null;
  /** Told whether there is a machine shell, at first and whenever that changes. */
  onShellsPresent?: (present: boolean) => void;
  /** Spec 2294: the page's requests to show the Machine Manager. */
  managerRequests: ManagerRequests;
}

/** The title of **+ Shell**. It has no `aria-label`: its accessible name is what is seen. */
export const NEW_SHELL_TITLE = 'Open a shell on this machine';

function readRemembered(storage: ChoiceStorage | null): string | null {
  try {
    return storage?.getItem(PANE_CHOICE_KEY) ?? null;
  } catch {
    return null;
  }
}

export function MachinePane({ managerStore, settingStore, shellsStore, storage, onShellsPresent, managerRequests }: MachinePaneProps) {
  const { shells, error: readError } = useSyncExternalStore(shellsStore.subscribe, shellsStore.get);
  const managerState = useSyncExternalStore(managerStore.subscribe, managerStore.get);
  const [choice, setChoice] = useState<PaneChoice>(() => initialChoice(readRemembered(storage)));
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  // The shell just opened here, whose terminal takes the cursor once it opens.
  const [focusShellId, setFocusShellId] = useState<string | null>(null);
  // After a close here, the focus goes to the entry chosen in its place.
  const focusChosenEntry = useRef(false);
  // The last shell closed here: set before the list drops it, so its going is not taken for an end
  // whichever React renders first. Ids are never reused, so it needs no clearing.
  const closedHere = useRef<ClosedHere | null>(null);
  const baseId = useId();

  useEffect(() => {
    shellsStore.start();
    return () => shellsStore.stop();
  }, [shellsStore]);

  // The choice follows the list: a chosen shell that has gone has ended (paneChoice.ts).
  // Null at first, so a list the store already holds is followed on the first render.
  const [listSeen, setListSeen] = useState<MachineShell[] | null>(null);
  let current = choice;
  if (shells !== listSeen) {
    setListSeen(shells);
    if (shells !== null) {
      current = afterList(choice, shells, closedHere.current);
      if (current !== choice) setChoice(current);
    }
  }

  const hasShells = shells !== null && shells.length > 0;

  useEffect(() => {
    onShellsPresent?.(hasShells);
  }, [hasShells, onShellsPresent]);

  useEffect(() => {
    const key = rememberedKey(current);
    if (key === null || storage === null) return;
    try {
      storage.setItem(PANE_CHOICE_KEY, key);
    } catch {
      // Not remembered.
    }
  }, [current, storage]);

  const tabId = (shell: MachineShell | null) => `${baseId}-tab-${shell === null ? 'manager' : shell.id}`;
  const panelId = `${baseId}-panel`;
  const chosenId = chosenShellId(current);
  const chosenShell = chosenId === null ? null : shells?.find((s) => s.id === chosenId) ?? null;
  const managerChosen = current.kind === 'manager' || current.kind === 'remembered';

  useEffect(() => {
    if (!focusChosenEntry.current) return;
    focusChosenEntry.current = false;
    const id = hasShells ? tabId(chosenShell) : `${baseId}-new-shell`;
    document.getElementById(id)?.focus();
  });

  const chooseEntry = (shell: MachineShell | null) => {
    setChoice(choose(shell));
    setFocusShellId(null);
    setOpenError(null);
  };

  // Spec 2294: asked for the Machine Manager, it is chosen, and its terminal then takes the cursor. An
  // effect runs after its children's, so a terminal drawn for this is open by then.
  const paneRef = useRef<HTMLElement>(null);
  const managerAsked = useSyncExternalStore(managerRequests.subscribe, managerRequests.get);
  const managerShown = useRef(0);
  useEffect(() => {
    if (managerAsked === managerShown.current) return;
    if (current.kind !== 'manager') {
      chooseEntry(null);
      return;
    }
    managerShown.current = managerAsked;
    focusShownTerminal(paneRef.current);
  }, [managerAsked, current.kind]);

  const openShell = async () => {
    setOpening(true);
    setOpenError(null);
    const result = await shellsStore.open();
    setOpening(false);
    if (!result.ok) {
      setOpenError(result.message);
      return;
    }
    setChoice(choose(result.value));
    setFocusShellId(result.value.id);
  };

  const closeShell = (shell: MachineShell) => {
    const before = shells ?? [];
    return shellsStore.close(shell.id, shell.name, () => {
      closedHere.current = { id: shell.id, before };
      focusChosenEntry.current = true;
      setFocusShellId(null);
    });
  };

  // The strip's keys, as the page's tabs: the arrow keys move, Home and End to the ends.
  const onStripKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    const index = tabs.indexOf(event.target as HTMLButtonElement);
    if (index < 0) return;
    let next: number | null = null;
    if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
    else if (event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = tabs.length - 1;
    if (next === null) return;
    event.preventDefault();
    tabs[next].focus();
  };

  const shellButton = (
    <button
      id={`${baseId}-new-shell`}
      type="button"
      className="work-btn codev-mm-pane__new-shell"
      title={NEW_SHELL_TITLE}
      disabled={opening}
      onClick={() => { void openShell(); }}
    >
      + Shell
    </button>
  );

  // The pane's own lines: under the strip, or under the Machine Manager's line while there is none.
  // Known to have no shell, a failed read says nothing more than the page did before shells.
  const showReadError = readError !== null && (shells === null || shells.length > 0);
  const errorLines = (openError !== null || showReadError) ? (
    <>
      {openError !== null && <p className="codev-mm-pane__error" role="alert">{openError}</p>}
      {showReadError && <p className="codev-mm-pane__error" role="alert">Could not read the shells: {readError}</p>}
    </>
  ) : null;
  // The last shell ended by itself while chosen: said under the Machine Manager's line until a click or a key.
  const endedLine = current.kind === 'manager' && current.ended !== null
    ? <p className="codev-mm-pane__note" role="status">{current.ended} has ended.</p>
    : null;

  // A tab whose entry is chosen is the strip's one stop for Tab; with none chosen, the Machine Manager's.
  const selected = (shell: MachineShell | null) => (shell === null ? managerChosen : chosenShell?.id === shell.id);
  const tabStop = (shell: MachineShell | null) => selected(shell) || (shell === null && !managerChosen && chosenShell === null);
  const managerWord = managerChosen ? null : machineManagerStateWord(managerState);

  let chosenView: ReactNode;
  if (managerChosen) {
    chosenView = (
      <MachineManagerPane
        store={managerStore}
        settingStore={settingStore}
        shellButton={hasShells ? undefined : shellButton}
        notes={hasShells ? endedLine : <>{errorLines}{endedLine}</>}
        // A remembered shell, until the first list says whether it is there; a failed read shows the
        // Machine Manager's terminal at once, as the page did before shells.
        holdTerminal={current.kind === 'remembered' && readError === null}
      />
    );
  } else if (chosenShell !== null) {
    chosenView = (
      <MachineShellView
        key={chosenShell.id}
        shell={chosenShell}
        autoFocus={focusShellId === chosenShell.id}
        onClose={() => closeShell(chosenShell)}
        onSessionGone={() => shellsStore.read()}
      />
    );
  } else if (current.kind === 'ended') {
    // Ended while chosen, other shells listed: the page's own line, until another entry is chosen.
    chosenView = (
      <>
        <header className="codev-mm-pane__header">
          <p className="codev-mm-pane__status" role="status" data-state="ended">{current.name} has ended.</p>
        </header>
        <div className="codev-mm-pane__body" />
      </>
    );
  } else {
    // A shell chosen a moment before the list that names it arrives (it was just opened here).
    chosenView = <div className="codev-mm-pane__body" />;
  }

  return (
    <section
      ref={paneRef}
      className="codev-mm-pane"
      aria-label={hasShells ? 'Machine Manager and shells' : 'Machine Manager'}
      onPointerDownCapture={() => setChoice(dismissEnded)}
      onKeyDownCapture={() => setChoice(dismissEnded)}
    >
      {hasShells && (
        <div className="codev-mm-pane__strip">
          <div className="codev-mm-pane__tabs" role="tablist" aria-label="Terminals" onKeyDown={onStripKeyDown}>
            {[null, ...shells].map((shell) => (
              <button
                key={shell === null ? 'manager' : shell.id}
                id={tabId(shell)}
                type="button"
                role="tab"
                className="codev-mm-pane__tab"
                aria-selected={selected(shell)}
                aria-controls={panelId}
                tabIndex={tabStop(shell) ? 0 : -1}
                onClick={() => chooseEntry(shell)}
              >
                {shell === null ? (
                  <>
                    Machine Manager
                    {managerWord !== null && <span className="codev-mm-pane__tab-state"> {managerWord}</span>}
                  </>
                ) : (
                  <span className="codev-mm-pane__tab-name">{shell.name}</span>
                )}
              </button>
            ))}
          </div>
          {shellButton}
        </div>
      )}
      {hasShells && errorLines}
      <div
        className="codev-mm-pane__panel"
        id={panelId}
        role={hasShells ? 'tabpanel' : undefined}
        aria-labelledby={hasShells && (managerChosen || chosenShell !== null) ? tabId(managerChosen ? null : chosenShell) : undefined}
      >
        {chosenView}
      </div>
    </section>
  );
}
