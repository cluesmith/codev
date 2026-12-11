/**
 * The one line a terminal window shows when it draws a size it does not fit (Spec 2202): who
 * set the size, and a button to use this window's size instead. Shown only when the terminal's
 * real size differs from what this window's space would fit. Labels are plain text from Tower's
 * fixed list.
 */

export interface SizeLineState {
  cols: number;
  rows: number;
  /** Another window's label when it holds the size; null when nobody does, or this window does. */
  by: string | null;
}

/** The line's words in two parts: who set the size, which may be cut short, and the size, which never is. */
export function sizeLineParts(state: SizeLineState): { who: string; size: string } {
  const size = `${state.cols}×${state.rows}`;
  return state.by ? { who: `Sized by ${state.by}`, size: `(${size})` } : { who: 'This terminal is', size };
}

export function SizeLine({ state, onTake }: { state: SizeLineState; onTake: () => void }) {
  const { who, size } = sizeLineParts(state);
  return (
    <div className="terminal-size-line" role="status">
      {/* On a narrow screen the label is cut short and the size stays whole. */}
      <span className="terminal-size-line-text">
        <span className="terminal-size-line-who">{who}</span> <span className="terminal-size-line-size">{size}</span>
      </span>
      <span className="terminal-size-line-sep" aria-hidden="true">·</span>
      <button
        type="button"
        className="terminal-size-line-btn"
        // Pointer-down, not click: the terminal keeps the focus (as the toolbar's buttons do).
        onPointerDown={(e) => { e.preventDefault(); onTake(); }}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onTake(); } }}
      >
        Use this window's size
      </button>
    </div>
  );
}
