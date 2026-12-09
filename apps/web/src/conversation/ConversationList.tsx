/**
 * The conversation in one column (Spec 2136, R5.12, R5.13, R5.3, R14.1): every item left-aligned in
 * a `log` region, and the two controls the view's menu will hold (phase 7): the fold control
 * (Default / Expand all / Collapse all) and Hide messages.
 */

import { useMemo } from 'react';
import { FOLD_POSITIONS, type FoldPosition } from './model/fold.js';
import { layoutConversation, type ConversationModel } from './model/items.js';
import { FoldContext } from './Foldable.js';
import { OpenTerminalContext } from './OpenTerminal.js';
import { ConversationRowView } from './items/Row.js';
import { ReturnedView } from './items/Other.js';
import type { ConversationPrefs } from './usePrefs.js';
import './conversation.css';

const POSITION_LABEL: Record<FoldPosition, string> = {
  default: 'Default',
  expanded: 'Expand all',
  collapsed: 'Collapse all',
};

/** The fold control's three positions and Hide messages. */
export function ConversationControls({ prefs }: { prefs: ConversationPrefs }) {
  return (
    <div className="cv-controls">
      <div className="cv-fold-control" role="group" aria-label="Open or close items">
        {FOLD_POSITIONS.map(position => (
          <button
            key={position}
            type="button"
            className="cv-control"
            aria-pressed={prefs.fold.position === position}
            onClick={() => prefs.setFoldPosition(position)}
          >
            {POSITION_LABEL[position]}
          </button>
        ))}
      </div>
      <button
        type="button"
        className="cv-control"
        aria-pressed={prefs.hideMessages}
        onClick={() => prefs.setHideMessages(!prefs.hideMessages)}
      >
        Hide messages
      </button>
    </div>
  );
}

export interface ConversationListProps {
  model: ConversationModel;
  /** The session the items belong to, when it replaced an earlier one in this view (R3.2). */
  newSession: string | null;
  prefs: ConversationPrefs;
  /** Switches this tab to its terminal: Open terminal beside what only the terminal has (R4.3, R4.4). */
  openTerminal: () => void;
}

export function ConversationList({ model, newSession, prefs, openTerminal }: ConversationListProps) {
  const { rows } = useMemo(
    () => layoutConversation(model.items, { hideMessages: prefs.hideMessages, newSession }),
    [model.items, prefs.hideMessages, newSession],
  );
  const fold = useMemo(() => ({ fold: prefs.fold, toggleItem: prefs.toggleItem }), [prefs.fold, prefs.toggleItem]);
  return (
    <OpenTerminalContext.Provider value={openTerminal}>
      <FoldContext.Provider value={fold}>
        <div className="cv-list" role="log" aria-live="polite" aria-label="Conversation">
          {rows.map(row => <ConversationRowView key={row.id} row={row} />)}
          {model.returnedToTerminal !== null && <ReturnedView returned={model.returnedToTerminal} />}
        </div>
      </FoldContext.Provider>
    </OpenTerminalContext.Provider>
  );
}
