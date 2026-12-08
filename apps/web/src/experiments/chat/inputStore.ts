// Experiment 2122: copied unchanged from the typing experiment's branch (builder/experiment-2116,
// apps/web/src/experiments/typing/inputStore.ts) for the chat wrapper's input box (history and draft).
/**
 * Experiment 2116, candidate A: the input line's history and draft, kept on the device.
 * EXPERIMENT CODE — the write-up (codev/experiments/2116-instant-typing/notes.md) is the deliverable.
 *
 * What is kept, where, for how long:
 *   - `localStorage["codev.typing.v1:<key>"]`, one JSON record per terminal tab:
 *     `{ history: [{ t, text }], draft: { t, text } | null }`.
 *   - `<key>` is the page path (Tower + workspace) plus the tab id (`architect`, a builder's tab,
 *     a shell's tab): stable across a Tower restart, where a terminal's id is not.
 *   - History: at most HISTORY_MAX entries, each at most ENTRY_MAX_CHARS; entries older than
 *     HISTORY_TTL_MS are dropped when read. Consecutive duplicates are kept once.
 *   - Draft: whatever is in the box, saved as it changes, dropped after DRAFT_TTL_MS.
 *   - Not kept in history: a line that starts with a space (the shell's `ignorespace`
 *     convention), and a line that looks like a credential (see `looksSecret`). The draft is kept
 *     whatever it holds until it is sent or cleared, since losing a half-typed line is the failure
 *     this exists to prevent.
 *   - Cleared by: the box's "Clear history" control (this tab), `clearAllTypingStores()` (every
 *     tab on this origin), or the browser's site-data clearing.
 */

const PREFIX = 'codev.chat2122.v1:';
export const HISTORY_MAX = 200;
export const ENTRY_MAX_CHARS = 8000;
export const HISTORY_TTL_MS = 30 * 24 * 3600 * 1000;
export const DRAFT_TTL_MS = 7 * 24 * 3600 * 1000;

export interface StoredEntry {
  t: number;
  text: string;
}

interface Record_ {
  history: StoredEntry[];
  draft: StoredEntry | null;
}

/** Common credential shapes: API keys, tokens, private keys. A guard, not a guarantee. */
const SECRET_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{16,}/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bxox[abpr]-[A-Za-z0-9-]{10,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(password|passwd|token|secret)\s*[=:]\s*\S+/i,
];

export function looksSecret(text: string): boolean {
  return SECRET_PATTERNS.some((re) => re.test(text));
}

export function keepInHistory(text: string): boolean {
  return text.trim() !== '' && !text.startsWith(' ') && !looksSecret(text);
}

function read(key: string): Record_ {
  try {
    const raw = localStorage.getItem(PREFIX + key);
    if (!raw) return { history: [], draft: null };
    const parsed = JSON.parse(raw) as Partial<Record_>;
    const now = Date.now();
    const history = Array.isArray(parsed.history)
      ? parsed.history.filter((e) => typeof e?.text === 'string' && typeof e?.t === 'number' && now - e.t < HISTORY_TTL_MS)
      : [];
    const draft = parsed.draft && typeof parsed.draft.text === 'string' && now - parsed.draft.t < DRAFT_TTL_MS
      ? parsed.draft
      : null;
    return { history, draft };
  } catch {
    return { history: [], draft: null };
  }
}

function write(key: string, rec: Record_): void {
  try {
    if (rec.history.length === 0 && !rec.draft) localStorage.removeItem(PREFIX + key);
    else localStorage.setItem(PREFIX + key, JSON.stringify(rec));
  } catch {
    // Storage full or unavailable: the box still works, it just forgets.
  }
}

export class InputStore {
  constructor(private readonly key: string) {}

  history(): string[] {
    return read(this.key).history.map((e) => e.text);
  }

  draft(): string {
    return read(this.key).draft?.text ?? '';
  }

  saveDraft(text: string): void {
    const rec = read(this.key);
    rec.draft = text ? { t: Date.now(), text } : null;
    write(this.key, rec);
  }

  /** Record a sent line (if it may be kept) and clear the draft. */
  recordSent(text: string): void {
    const rec = read(this.key);
    rec.draft = null;
    if (keepInHistory(text)) {
      const clipped = text.slice(0, ENTRY_MAX_CHARS);
      if (rec.history[rec.history.length - 1]?.text !== clipped) rec.history.push({ t: Date.now(), text: clipped });
      if (rec.history.length > HISTORY_MAX) rec.history = rec.history.slice(-HISTORY_MAX);
    }
    write(this.key, rec);
  }

  clear(): void {
    write(this.key, { history: [], draft: null });
  }
}

/** Remove every input-line record on this origin. */
export function clearAllTypingStores(): number {
  let n = 0;
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k?.startsWith(PREFIX)) {
        localStorage.removeItem(k);
        n++;
      }
    }
  } catch {
    // unavailable
  }
  return n;
}
