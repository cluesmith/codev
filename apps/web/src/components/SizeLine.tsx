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

export function sizeLineText(state: SizeLineState): string {
  const size = `${state.cols}×${state.rows}`;
  return state.by ? `Sized by ${state.by} (${size})` : `This terminal is ${size}`;
}

export function SizeLine({ state, onTake }: { state: SizeLineState; onTake: () => void }) {
  return (
    <div className="terminal-size-line" role="status">
      <span className="terminal-size-line-text">{sizeLineText(state)}</span>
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
