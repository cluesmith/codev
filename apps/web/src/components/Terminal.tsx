import { useCallback, useEffect, useRef, useState } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebglAddon } from '@xterm/addon-webgl';
import { CanvasAddon } from '@xterm/addon-canvas';
import { WebLinksAddon } from '@xterm/addon-web-links';
import '@xterm/xterm/css/xterm.css';
import { FilePathLinkProvider, FilePathDecorationManager } from '../lib/filePathLinkProvider.js';
import { VirtualKeyboard, type ModifierState } from './VirtualKeyboard.js';
import { useMediaQuery } from '../hooks/useMediaQuery.js';
import { MOBILE_BREAKPOINT } from '../lib/constants.js';
import { uploadPasteImage, getWebKey } from '../lib/api.js';
import { pasteImageFailureNotice } from '../lib/paste-image.js';
import { ScrollController } from '../lib/scrollController.js';
import { EscapeBuffer } from '../lib/escapeBuffer.js';
import { attachImeInput, type ImeInputBridge } from '../lib/imeInput.js';
import { keepCursorLineInView } from '../lib/keyboardWindow.js';
import { handleOsc52, nativeSelectKey, paneIsSeen } from '../lib/osc52.js';
import { BackoffController, classifyUpgradeError } from '@cluesmith/codev-sdk/reconnect-policy';
import { isTerminalSizePayload, terminalWsProtocols, type TerminalSizePayload, type TerminalTakeReason } from '@cluesmith/codev-types';
import {
  BASE_FONT_SIZE,
  drawingFor,
  fitAt,
  nextSmallerFont,
  overflowAt,
  sameSize,
  type Cell,
  type Size,
  type Space,
} from '../lib/terminal-sizing.js';
import { SizeLine, type SizeLineState } from './SizeLine.js';
import { isLinkFrame, type LinkConnection, type LinkPort, type TerminalLink } from './terminalLink.js';

/**
 * Floating controls overlay for terminal windows — refresh (the program draws its
 * screen again) and scroll-to-bottom buttons. Uses onPointerDown+preventDefault to avoid
 * stealing focus from xterm (same pattern as VirtualKeyboard).
 * Spec 0364.
 */
function TerminalControls({
  fitRef,
  wsRef,
  xtermRef,
  connStatus,
  toolbarExtra,
  onReconnect,
}: {
  fitRef: React.RefObject<FitAddon | null>;
  wsRef: React.RefObject<WebSocket | null>;
  xtermRef: React.RefObject<XTerm | null>;
  connStatus: 'connected' | 'reconnecting' | 'disconnected';
  toolbarExtra?: React.ReactNode;
  onReconnect: () => void;
}) {
  const handleRefresh = (e: React.PointerEvent) => {
    e.preventDefault();
    onReconnect();
  };

  const handleScrollToBottom = (e: React.PointerEvent) => {
    e.preventDefault();
    xtermRef.current?.scrollToBottom();
  };

  return (
    <div className="terminal-controls">
      <button
        className="terminal-control-btn"
        onPointerDown={handleRefresh}
        tabIndex={-1}
        aria-label="Refresh terminal"
      >
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M13.5 2.5v4h-4" />
          <path d="M2.5 8a5.5 5.5 0 0 1 9.35-3.5L13.5 6.5" />
          <path d="M2.5 13.5v-4h4" />
          <path d="M13.5 8a5.5 5.5 0 0 1-9.35 3.5L2.5 9.5" />
        </svg>
      </button>
      <button
        className="terminal-control-btn"
        onPointerDown={handleScrollToBottom}
        tabIndex={-1}
        aria-label="Scroll to bottom"
      >
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M8 3v8" />
          <path d="M4 8l4 4 4-4" />
          <line x1="4" y1="13" x2="12" y2="13" />
        </svg>
      </button>
      <span
        className={`terminal-control-btn terminal-status-icon terminal-status-${connStatus}`}
        role="status"
        title={connStatus === 'connected' ? 'Connected' : connStatus === 'reconnecting' ? 'Reconnecting…' : 'Disconnected'}
        aria-label={connStatus === 'connected' ? 'Connected' : connStatus === 'reconnecting' ? 'Reconnecting' : 'Disconnected'}
      >
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="8" cy="8" r="4" fill="currentColor" />
        </svg>
      </span>
      {toolbarExtra && (
        <>
          <span className="toolbar-divider" />
          {toolbarExtra}
        </>
      )}
    </div>
  );
}

/** WebSocket frame prefixes matching packages/codev/src/terminal/ws-protocol.ts */
const FRAME_CONTROL = 0x00;
const FRAME_DATA = 0x01;

/**
 * xterm answers a TUI's queries through `onData`, the same event as typed
 * input: DA (`ESC[?1;2c`), CPR (`ESC[12;40R`), DECRPM (`ESC[?2004$y`).
 * Returns `data` without them. The server keeps the full table
 * (packages/codev/src/terminal/terminal-replies.ts).
 */
function stripTerminalReplies(data: string): string {
  return data
    .replace(/\x1b\[[\?>][\d;]*c/g, '')
    .replace(/\x1b\[\d+;\d+R/g, '')
    .replace(/\x1b\[\?[\d;]*\$y/g, '');
}

/**
 * Grace window after a permanent (session-unknown) close before the terminal
 * declares the session gone (#991). On a Tower restart a persistent session
 * comes back under a new id; `onPermanentClose` triggers a state re-fetch, and
 * the parent remounts this component onto the successor's `wsPath` (the effect
 * is keyed on `wsPath`). We stay in 'reconnecting' and defer the give-up
 * message for this window so a successful self-heal doesn't flash a misleading
 * "session no longer exists" line. If no successor arrives in time, we fall
 * back to the give-up message. ~4s spans several 1s state-poll cycles.
 */
const PERMANENT_RECOVERY_MS = 4000;

interface TerminalProps {
  /** WebSocket path for the terminal session, e.g. /ws/terminal/<id> */
  wsPath: string;
  /** Callback when user clicks a file path in terminal output (Spec 0092, 0101) */
  onFileOpen?: (path: string, line?: number, column?: number, terminalId?: string) => void;
  /** Whether this session is backed by a persistent shellper process (Spec 0104) */
  persistent?: boolean;
  /** Extra controls to render in the terminal toolbar (Bugfix #522) */
  toolbarExtra?: React.ReactNode;
  /**
   * Called when the socket hits a permanent (session-unknown) close — the
   * session id is gone for good (#991). The parent re-fetches workspace state
   * so a persistent session that came back under a new id (Tower restart)
   * resolves its successor, and the new `wsPath` remounts this terminal onto
   * the live session. Wired to the dashboard's state `refresh`.
   */
  onPermanentClose?: () => void;
  /**
   * Whether pasting an image uploads it and pastes its path (Issue #252). Default `true`. The
   * Machine Manager's pane (Spec 2041) turns it off: from Tower's root the upload would go to a
   * route with no workspace. Text paste is unchanged either way. Read when the terminal
   * connects, as the other handlers are: a change takes effect with the next `wsPath`.
   */
  allowImagePaste?: boolean;
  /**
   * Another view lies over this terminal (Spec 2202; the conversation view, Spec 2136 R2.6): it keeps
   * its box, stays connected and receives output, but nobody sees it, so it counts as unseen, as a
   * hidden tab does. It sends no size and takes none, to a Tower that holds sizes and to an older one
   * alike, and is not fitted as its pane changes; when the cover is lifted it reports its fit once, as
   * a tab shown again does. Default `false`.
   */
  covered?: boolean;
  /**
   * The conversation view's box borrows this terminal's connection (Spec 2141, R13.7): the terminal
   * lends it to the link, hands the link the frames that answer the box and the connection's state,
   * and connects afresh when the link asks. Giving a link to a mounted terminal, or taking it away,
   * neither remounts nor reconnects it. Without one, nothing changes.
   */
  link?: TerminalLink;
  /**
   * Put the cursor in this terminal once it opens (Spec 2225: a machine shell just opened from the
   * machine page). Read when the terminal connects, as the other handlers are. Default `false`.
   */
  autoFocus?: boolean;
}

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/bmp'];

/**
 * Try to read an image from the clipboard and upload it. Returns true if an
 * image was found and handled, false otherwise (caller should fall back to text).
 */
async function tryPasteImage(term: XTerm): Promise<boolean> {
  if (!navigator.clipboard?.read) return false;
  let imageFound = false;
  try {
    const items = await navigator.clipboard.read();
    for (const item of items) {
      const imageType = item.types.find((t) => IMAGE_TYPES.includes(t));
      if (imageType) {
        imageFound = true;
        const blob = await item.getType(imageType);
        term.write('\r\n\x1b[90m[Uploading image...]\x1b[0m');
        const { path } = await uploadPasteImage(blob);
        term.write('\r\x1b[2K');
        term.paste(path);
        return true;
      }
    }
  } catch (err) {
    if (imageFound) {
      // Upload failed after image was detected — show error and clear status
      term.write(pasteImageFailureNotice(err));
      return true; // Don't fall back to text — the user intended to paste an image
    }
    // clipboard.read() denied or unavailable — fall back to text
  }
  return false;
}

/**
 * Handle paste: try image first (via Clipboard API), fall back to text.
 * Used by both the keyboard shortcut handler and the native paste event.
 */
async function handlePaste(term: XTerm, allowImagePaste: boolean): Promise<void> {
  if (allowImagePaste && await tryPasteImage(term)) return;
  // Fall back to text paste
  try {
    const text = await navigator.clipboard?.readText();
    if (text) term.paste(text);
  } catch {
    // clipboard access denied
  }
}

/**
 * Handle a native paste event (e.g. from mobile long-press menu or context menu).
 * Checks clipboardData for image files, then falls back to text.
 */
function handleNativePaste(event: ClipboardEvent, term: XTerm, allowImagePaste: boolean): void {
  // Without image paste, xterm.js handles every native paste itself, as it does text.
  if (!allowImagePaste) return;
  const items = event.clipboardData?.items;
  if (!items) return;

  for (const item of Array.from(items)) {
    if (IMAGE_TYPES.includes(item.type)) {
      const blob = item.getAsFile();
      if (!blob) continue;
      event.preventDefault();
      // The image is this handler's: xterm.js would otherwise paste the clipboard's text too.
      event.stopPropagation();
      term.write('\r\n\x1b[90m[Uploading image...]\x1b[0m');
      uploadPasteImage(blob).then(({ path }) => {
        term.write('\r\x1b[2K');
        term.paste(path);
      }).catch((err: unknown) => {
        term.write(pasteImageFailureNotice(err));
      });
      return;
    }
  }
  // Text paste: let xterm.js handle it natively (no preventDefault)
}

/**
 * Terminal component — renders an xterm.js instance connected to the
 * node-pty backend via WebSocket using the hybrid binary protocol.
 */
export function Terminal({ wsPath, onFileOpen, persistent, toolbarExtra, onPermanentClose, allowImagePaste = true, covered = false, link, autoFocus = false }: TerminalProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  /** Issue #2253: the window over the grid, which the on-screen keyboard shortens instead of the grid. */
  const keyboardWindowRef = useRef<HTMLDivElement>(null);
  const xtermRef = useRef<XTerm | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const modifierRef = useRef<ModifierState>({ ctrl: false, cmd: false, clearCallback: null });
  const foreignInputRef = useRef<(() => void) | null>(null);
  const isMobile = useMediaQuery(`(max-width: ${MOBILE_BREAKPOINT}px)`);
  const [connStatus, setConnStatus] = useState<'connected' | 'reconnecting' | 'disconnected'>('connected');
  const reconnectRef = useRef<(() => void) | null>(null);
  // Keys typed while the socket was closed (Issue #2119), from every input path:
  // shown until the next key that does get through. Held in memory only.
  const [droppedKeys, setDroppedKeys] = useState(0);
  const droppedKeysRef = useRef(0);
  const noteKeyDropped = useCallback(() => {
    droppedKeysRef.current += 1;
    setDroppedKeys(droppedKeysRef.current);
  }, []);
  // The OSC 52 copy's note ("Copied", or why not), shown briefly (Issue #2149).
  const [clipboardNote, setClipboardNote] = useState<string | null>(null);
  const clipboardNoteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showClipboardNote = useCallback((note: string) => {
    if (clipboardNoteTimer.current) clearTimeout(clipboardNoteTimer.current);
    setClipboardNote(note);
    clipboardNoteTimer.current = setTimeout(() => { clipboardNoteTimer.current = null; setClipboardNote(null); }, note === 'Copied' ? 1500 : 6000);
  }, []);
  const noteKeyDelivered = useCallback(() => {
    if (droppedKeysRef.current === 0) return;
    droppedKeysRef.current = 0;
    setDroppedKeys(0);
  }, []);
  const handleVirtualKeySent = useCallback(() => {
    foreignInputRef.current?.();
    noteKeyDelivered();
  }, [noteKeyDelivered]);
  // Spec 2202: the line naming who set the terminal's size, when this window draws a size it
  // does not fit; null otherwise. Its button takes the size for this window.
  const [sizeLine, setSizeLine] = useState<SizeLineState | null>(null);
  const sizeLineRef = useRef<HTMLDivElement | null>(null);
  const takeSizeRef = useRef<(() => void) | null>(null);
  // Spec 2202: whether another view covers this terminal, read by the connection's handlers, and
  // what they do when that changes.
  const coveredRef = useRef(covered);
  const coverChangedRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (coveredRef.current === covered) return;
    coveredRef.current = covered;
    coverChangedRef.current?.();
  }, [covered]);
  // Spec 2141: the link the connection is lent to, read by the connection's handlers, and how a new
  // one is lent the connection there is (set by the connection's effect).
  const linkRef = useRef(link);
  const lendRef = useRef<((next: TerminalLink | undefined) => void) | null>(null);
  useEffect(() => {
    linkRef.current = link;
    lendRef.current?.(link);
  }, [link]);

  useEffect(() => {
    if (!containerRef.current) return;

    // Create xterm.js instance
    const term = new XTerm({
      cursorBlink: true,
      fontSize: BASE_FONT_SIZE,
      lineHeight: 1,
      fontFamily: 'Menlo, Monaco, "Courier New", monospace',
      customGlyphs: true,
      scrollback: 50000,
      theme: {
        background: '#1a1a1a',
        foreground: '#e0e0e0',
        cursor: '#ffffff',
      },
      allowProposedApi: true,
      // Option-drag selects with the browser on macOS while the program tracks the mouse, as
      // Shift-drag does elsewhere (Issue #2149); off by default, which left a Mac no way to.
      macOptionClickForcesSelection: true,
      // Override xterm's default OSC 8 link handler which shows a confirm()
      // dialog ("This link could potentially be dangerous"). We trust links
      // from our own terminal sessions.
      linkHandler: {
        activate: (_event: MouseEvent, uri: string) => {
          window.open(uri, '_blank', 'noopener');
        },
      },
    });
    xtermRef.current = term;

    // Fit addon for auto-sizing
    const fitAddon = new FitAddon();
    fitRef.current = fitAddon;
    term.loadAddon(fitAddon);

    // Open terminal in the container
    term.open(containerRef.current);
    if (autoFocus) term.focus();
    const stopKeepingCursorLine = keyboardWindowRef.current ? keepCursorLineInView(term, keyboardWindowRef.current) : null;

    // Try WebGL renderer for performance, fall back to canvas on failure
    // or context loss (common Chrome/macOS GPU bug with Metal backend)
    const loadCanvasFallback = () => {
      try {
        term.loadAddon(new CanvasAddon());
      } catch {
        // Default renderer will be used
      }
    };

    try {
      const webglAddon = new WebglAddon();
      webglAddon.onContextLoss(() => {
        // Save scroll position before renderer transition (Issue #630).
        // WebGL context loss resets xterm's viewport, causing scroll-to-top.
        const savedViewportY = term.buffer?.active?.viewportY ?? 0;
        const savedBaseY = term.buffer?.active?.baseY ?? 0;
        const wasAtBottom = !savedBaseY || savedViewportY >= savedBaseY;

        webglAddon.dispose();
        loadCanvasFallback();

        // Restore scroll position after switching to canvas renderer
        if (wasAtBottom) {
          term.scrollToBottom();
        } else if (savedViewportY > 0) {
          term.scrollToLine(savedViewportY);
        }
      });
      term.loadAddon(webglAddon);
    } catch {
      loadCanvasFallback();
    }

    // URL links: open in new browser tab (WebLinksAddon handles http/https only)
    const webLinksAddon = new WebLinksAddon((event, uri) => {
      event.preventDefault();
      window.open(uri, '_blank');
    });
    term.loadAddon(webLinksAddon);

    // Spec 0101: File path links — register custom ILinkProvider for Cmd/Ctrl+Click activation
    // and FilePathDecorationManager for persistent dotted underline decoration.
    // Extract terminalId from wsPath: "/base/ws/terminal/<id>" → "<id>"
    const terminalId = wsPath.split('/').pop();
    let linkProviderDisposable: { dispose(): void } | null = null;
    let decorationManager: FilePathDecorationManager | null = null;
    if (onFileOpen) {
      decorationManager = new FilePathDecorationManager(term);
      const filePathProvider = new FilePathLinkProvider(
        term,
        (filePath, line, column, tid) => {
          onFileOpen(filePath, line, column, tid);
        },
        terminalId,
        decorationManager,
      );
      linkProviderDisposable = term.registerLinkProvider(filePathProvider);
    }

    // Clipboard handling
    const isMac = navigator.platform.toUpperCase().includes('MAC');

    // A program that tracks the mouse copies its own selection with OSC 52 (Issue #2149):
    // put clipboard writes on the browser's clipboard, never answer a read (lib/osc52.ts).
    const selectKey = nativeSelectKey(navigator.platform);
    const osc52Disposable = term.parser.registerOscHandler(52, (data) => {
      const clipboard = window.isSecureContext ? navigator.clipboard : undefined;
      void handleOsc52(data, {
        // Decided now, as the sequence is parsed: a write from a pane not seen is dropped.
        seen: paneIsSeen(containerRef.current),
        writeText: clipboard?.writeText ? (text) => clipboard.writeText(text) : null,
        selectKey,
      }).then((note) => { if (note) showClipboardNote(note); });
      return true;
    });

    // Copy: Cmd+C (Mac) or Ctrl+Shift+C (Linux/Windows) copies selection.
    // If no selection, let the key event pass through (sends SIGINT on Ctrl+C).
    // Paste: Cmd+V (Mac) or Ctrl+Shift+V (Linux/Windows)
    // The mobile IME bridge, attached below once xterm's textarea exists (Issue #1883).
    let imeBridge: ImeInputBridge | null = null;
    term.attachCustomKeyEventHandler((event: KeyboardEvent) => {
      // Mobile IME keystrokes belong to the IME bridge below (Issue #1883).
      if (imeBridge?.ownsKey(event)) return false;
      if (event.type !== 'keydown') return true;

      // Shift+Enter: insert backslash + newline for line continuation
      if (event.key === 'Enter' && event.shiftKey) {
        event.preventDefault();
        term.paste('\\\n');
        return false;
      }

      const modKey = isMac ? event.metaKey : event.ctrlKey && event.shiftKey;
      if (!modKey) return true;

      if (event.key === 'c' || event.key === 'C') {
        const sel = term.getSelection();
        if (sel) {
          event.preventDefault();
          navigator.clipboard.writeText(sel).catch(() => {});
          return false;
        }
        // No selection — let it pass through (Ctrl+C → SIGINT)
        return true;
      }

      if (event.key === 'v' || event.key === 'V') {
        event.preventDefault();
        handlePaste(term, allowImagePaste);
        return false;
      }

      return true;
    });

    // Native paste event listener for mobile browsers and context-menu paste.
    // On mobile, users paste via long-press menu which fires a native paste event
    // rather than a keyboard shortcut. This also handles image paste from context menu.
    const onNativePaste = (e: Event) => handleNativePaste(e as ClipboardEvent, term, allowImagePaste);
    // Capture phase: a real paste is aimed at xterm.js's focused textarea, whose own handler stops
    // the event there, so a bubbling listener here never saw one (#2161).
    containerRef.current.addEventListener('paste', onNativePaste, true);

    // Block ESC[3J (clear scrollback) — Claude CLI sends this as part of TUI refresh,
    // which wipes scroll history and resets ydisp to 0, causing scroll-to-top.
    // ESC[2J (clear screen) is allowed through — it doesn't affect scrollback.
    // Root cause identified via scroll-trace instrumentation (Issue #627/#630).
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const core = (term as any)._core;
      const inputHandler = core?._inputHandler;
      if (inputHandler && typeof inputHandler.eraseInDisplay === 'function') {
        const origErase = inputHandler.eraseInDisplay.bind(inputHandler);
        inputHandler.eraseInDisplay = (params: { params: number[] }, t?: boolean) => {
          if (params.params[0] === 3) {
            // Block ESC[3J — preserve scrollback buffer
            return true;
          }
          return origErase(params, t);
        };
      }
    } catch {
      // Non-critical — worst case scrollback gets cleared occasionally
    }

    // Unified scroll management — replaces competing safeFit/scrollMonitor/
    // post-flush setTimeout mechanisms with a single state machine.
    // See: codev/specs/627-terminal-scroll-management-nee.md
    const scrollCtrl = new ScrollController({
      term,
      // Spec 2202: fits go through the layout below, which fits the grid to this pane only in a
      // window that holds the terminal's size (or talks to a Tower that predates holders).
      fitAddon: { fit: () => layout() },
      debug: false,
      getContainer: () => containerRef.current,
    });

    // ── Who sets the size (Spec 2202) ─────────────────────────────────────────────────────────
    // One window holds a terminal's size, or none does; Tower says which in a `size` frame before
    // every replay and on every change. A window that holds it fits the grid to its pane, as
    // before. Any other window draws the real size: shrunk to fit (down to 8 px), scrolling past
    // that, or at the normal font top-left when smaller. What this window tells Tower is always
    // what its pane would fit at the normal font, never its grid, and only while it is seen.
    // A Tower that sends no `size` before `replay-complete` predates this: `legacy`, as before.
    const sizing = {
      mode: 'unknown' as 'unknown' | 'new' | 'legacy',
      size: null as TerminalSizePayload | null,
      /** One cell at the normal font, measured whenever the font is normal. */
      baseCell: null as Cell | null,
      /** The fit last sent on this connection. */
      lastSent: null as Size | null,
      /** Whether the pane was seen at the last layout; becoming seen sends the fit again. */
      seen: false,
    };

    /**
     * One cell as the renderer draws it, from its device pixels. Not `dimensions.css.cell`, which the
     * DOM renderer rounds by the grid drawn (its whole width, over its columns): the same pane would
     * measure one column more or fewer after the grid changed (Issue #2210).
     */
    const renderCell = (): Cell | null => {
      const cell = (term as unknown as { _core?: { _renderService?: { dimensions?: { device?: { cell?: Cell } } } } })
        ._core?._renderService?.dimensions?.device?.cell;
      const dpr = window.devicePixelRatio || 1;
      return cell && cell.width > 0 && cell.height > 0 ? { width: cell.width / dpr, height: cell.height / dpr } : null;
    };
    const baseCell = (): Cell | null => {
      if (term.options.fontSize === BASE_FONT_SIZE) sizing.baseCell = renderCell() ?? sizing.baseCell;
      return sizing.baseCell;
    };
    /** The grid's space in this pane, measured as the fit addon measures it. */
    const paneSpace = (): Space | null => {
      const el = term.element;
      const parent = el?.parentElement;
      if (!el || !parent) return null;
      const parentStyle = window.getComputedStyle(parent);
      const style = window.getComputedStyle(el);
      const px = (st: CSSStyleDeclaration, prop: string) => parseInt(st.getPropertyValue(prop)) || 0;
      const scrollbar = term.options.scrollback === 0
        ? 0
        : (term as unknown as { _core?: { viewport?: { scrollBarWidth?: number } } })._core?.viewport?.scrollBarWidth ?? 0;
      return {
        width: Math.max(0, px(parentStyle, 'width')) - px(style, 'padding-left') - px(style, 'padding-right') - scrollbar,
        height: px(parentStyle, 'height') - px(style, 'padding-top') - px(style, 'padding-bottom'),
      };
    };
    /** What this pane fits at the normal font: the size it reports and takes. */
    const paneFit = (): Size | null => {
      const space = paneSpace();
      const cell = baseCell();
      return space && cell ? fitAt(space, cell) : null;
    };
    /**
     * Seen: the page is visible, the pane has a size (not a hidden tab or a collapsed pane), and
     * no other view covers it.
     */
    const isSeen = () => !coveredRef.current && !document.hidden && scrollCtrl.isContainerVisible();
    const fitsOwnPane = () => sizing.mode !== 'new' || sizing.size === null || sizing.size.holder === 'you';

    const setFont = (fontSize: number) => {
      if (term.options.fontSize !== fontSize) term.options.fontSize = fontSize;
    };
    const setScroll = (x: boolean, y: boolean) => {
      const el = containerRef.current;
      if (!el) return;
      el.style.overflowX = x ? 'auto' : 'hidden';
      el.style.overflowY = y ? 'auto' : 'hidden';
    };

    /** Draw the terminal's real size in a pane that does not hold it. */
    const drawRealSize = (real: Size) => {
      const space = paneSpace();
      const cell = baseCell();
      if (!space || !cell) {
        if (term.cols !== real.cols || term.rows !== real.rows) term.resize(real.cols, real.rows);
        return;
      }
      // The line overlays the pane's foot; draw above it when it shows.
      const lineShows = !sameSize(real, fitAt(space, cell));
      const lineHeight = lineShows ? (sizeLineRef.current?.offsetHeight || 26) : 0;
      const drawSpace = { width: space.width, height: Math.max(0, space.height - lineHeight) };
      let drawing = drawingFor(drawSpace, cell, real);
      setFont(drawing.fontSize);
      if (term.cols !== real.cols || term.rows !== real.rows) term.resize(real.cols, real.rows);
      // The renderer may round a cell up: step the font down while the grid still overflows.
      for (let step = 0; step < 3; step++) {
        const drawn = renderCell();
        if (!drawn) break;
        const next = nextSmallerFont(drawing, { width: real.cols * drawn.width, height: real.rows * drawn.height }, drawSpace);
        if (next === null) break;
        drawing = overflowAt(drawSpace, cell, real, next);
        setFont(next);
      }
      setScroll(drawing.scrollX, drawing.scrollY);
    };

    const sendSize = (type: 'resize' | 'take', fit: Size, reason?: TerminalTakeReason) => {
      const ws = wsRef.current;
      if (ws?.readyState !== WebSocket.OPEN) return;
      sendControl(ws, type, reason ? { cols: fit.cols, rows: fit.rows, reason } : { cols: fit.cols, rows: fit.rows });
      sizing.lastSent = fit;
    };

    /** Tell Tower what this pane fits: when it changed, or `force`d; never while unseen. */
    const reportFit = (force: boolean) => {
      if (sizing.mode !== 'new' || !isSeen()) return;
      const fit = paneFit();
      if (!fit || (!force && sameSize(fit, sizing.lastSent))) return;
      sendSize('resize', fit);
    };

    /** The person is using this window: it takes the size (rule 2). */
    const takeSize = (reason: TerminalTakeReason, always = false) => {
      if (sizing.mode !== 'new' || !isSeen()) return;
      const fit = paneFit();
      if (!fit) return;
      if (!always && sizing.size?.holder === 'you' && sameSize(fit, sizing.size)) return;
      sendSize('take', fit, reason);
    };
    takeSizeRef.current = () => takeSize('asked', true);

    const updateSizeLine = () => {
      const size = sizing.size;
      // The window holding the size fits its own pane; between a re-fit and Tower's answer the
      // sizes differ for a moment, which is no reason to show the line.
      const fit = sizing.mode === 'new' && size && size.holder !== 'you' && isSeen() ? paneFit() : null;
      if (!size || !fit || sameSize(fit, size)) {
        setSizeLine(null);
        return;
      }
      const by = size.holder === 'other' ? size.by ?? 'another window' : null;
      setSizeLine((prev) => (prev && prev.cols === size.cols && prev.rows === size.rows && prev.by === by
        ? prev
        : { cols: size.cols, rows: size.rows, by }));
    };

    /** The fit the scroll controller asks for: this pane's fit, or the real size drawn. */
    function layout(): void {
      if (fitsOwnPane()) {
        setFont(BASE_FONT_SIZE);
        setScroll(false, false);
        // With a Tower that says the size, the grid is the fit this window reports, measured once:
        // the fit addon's may be a column off it (see `renderCell`).
        const fit = sizing.mode === 'new' ? paneFit() : null;
        if (!fit) fitAddon.fit();
        else if (!sameSize(fit, { cols: term.cols, rows: term.rows })) term.resize(fit.cols, fit.rows);
      } else {
        drawRealSize(sizing.size!);
      }
      // Reports wait for the replay to be written (rule 8): it goes into a grid of the real size.
      if (scrollCtrl.phase === 'interactive') {
        const seen = isSeen();
        reportFit(seen && !sizing.seen);
        sizing.seen = seen;
      }
      updateSizeLine();
    }

    // Debounced fit: coalesce multiple fit() triggers into one resize event.
    // This prevents resize storms from multiple sources (initial fit, CSS
    // layout settling, ResizeObserver, visibility change, buffer flush).
    let fitTimer: ReturnType<typeof setTimeout> | null = null;
    const debouncedFit = () => {
      if (fitTimer) clearTimeout(fitTimer);
      fitTimer = setTimeout(() => {
        fitTimer = null;
        // Unseen (a hidden tab, a collapsed pane): nothing is fitted or sent; the next time it is
        // seen counts as being shown again (Spec 2202, rules 3 and 4).
        if (!isSeen()) {
          sizing.seen = false;
          updateSizeLine();
          return;
        }
        scrollCtrl.safeFit();
      }, 150);
    };

    // Covered: unseen from now on. Uncovered: seen again, so the fit is reported once, as for a
    // tab shown again; an older Tower is told the grid, which a replay may have fitted unsaid.
    coverChangedRef.current = () => {
      if (coveredRef.current) {
        sizing.seen = false;
        updateSizeLine();
        return;
      }
      if (sizing.mode === 'new') {
        debouncedFit();
        return;
      }
      if (!isSeen()) return;
      const before = { cols: term.cols, rows: term.rows };
      scrollCtrl.safeFit(); // a changed grid is sent by onResize
      const ws = wsRef.current;
      if (sameSize(before, { cols: term.cols, rows: term.rows }) && ws?.readyState === WebSocket.OPEN) {
        sendControl(ws, 'resize', { cols: term.cols, rows: term.rows });
      }
    };

    scrollCtrl.safeFit();
    // Single delayed re-fit to catch CSS layout settling
    const refitTimer1 = setTimeout(debouncedFit, 300);

    // Build WebSocket URL base
    const wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsBase = `${wsProtocol}//${window.location.host}${wsPath}`;

    // Reconnection state (Bugfix #442, #451)
    const rc = {
      lastSeq: 0,
      timer: null as ReturnType<typeof setTimeout> | null,
      disposed: false,
      initialPhase: true,
      initialBuffer: '',
      flushTimer: null as ReturnType<typeof setTimeout> | null,
      skipReplay: false,  // When true, discard replay data and just send SIGWINCH
      // #2123: whether this connection's replay paints the whole terminal (a fresh
      // attach, or what Tower's replay-complete says), and whether an earlier
      // connection of this mount has already put a screen there to clear first.
      repaint: false,
      connectedBefore: false,
      // #991: pending give-up timer for a permanent close. While it runs we sit
      // in 'reconnecting' awaiting a successor-id remount; on expiry we surface
      // the session-gone message. Cleared on remount/unmount and on successor.
      recoveryTimer: null as ReturnType<typeof setTimeout> | null,
    };
    // Shared backoff curve + give-up threshold (#961). Unified with the VSCode
    // terminal at 6 attempts (was 50) so the same "terminal stopped
    // reconnecting" state means the same thing across both surfaces.
    const MAX_ATTEMPTS = 6;
    const backoff = new BackoffController({ maxAttempts: MAX_ATTEMPTS });

    // Spec 2141: the link this connection is lent to, if any, and the connection's state for it.
    let linkConnection: LinkConnection = 'connecting';
    let lentTo: TerminalLink | null = null;
    let releaseLink: (() => void) | null = null;
    const reportToLink = (next: LinkConnection) => {
      linkConnection = next;
      lentTo?.report(next);
    };
    /** Lend the connection to `next`, taking it back from the link it was lent to. */
    const lendTo = (next: TerminalLink | undefined) => {
      if ((next ?? null) === lentTo) return;
      releaseLink?.();
      releaseLink = null;
      lentTo = next ?? null;
      if (lentTo !== null) releaseLink = lentTo.lend(linkPort, linkConnection);
    };

    const filterDA = (text: string): string => {
      text = text.replace(/\x1b\[[\?>][\d;]*c/g, '');
      text = text.replace(/\[[\?>][\d;]*c/g, '');
      return text;
    };

    // Buffer incomplete escape sequences to prevent xterm parsing errors
    // from split WebSocket frames causing scroll-to-top (Issue #630).
    const escBuf = new EscapeBuffer();

    /** Create a WebSocket connection, optionally resuming from a sequence number. */
    const connect = (resumeSeq?: number) => {
      // `kind` names this window to Tower (Spec 2202); `resume` asks for the output since a seq.
      const params = new URLSearchParams({ kind: 'dashboard' });
      if (resumeSeq !== undefined) params.set('resume', String(resumeSeq));
      const wsUrl = `${wsBase}?${params.toString()}`;
      // Request authentication (advisory GHSA-xvjp-7748-v88v): browsers cannot
      // set headers on a WebSocket, so the shared key travels as a subprotocol
      // (validated at the upgrade), alongside the marker protocol Tower echoes.
      const protocols = terminalWsProtocols(getWebKey());
      const ws = protocols ? new WebSocket(wsUrl, protocols) : new WebSocket(wsUrl);
      ws.binaryType = 'arraybuffer';
      wsRef.current = ws;
      reportToLink('connecting');

      // Reset DA filter state, escape buffer, and scroll controller for this
      // connection. On reconnection, the controller needs to return to
      // initial-load so beginReplay()/endReplay() can properly suppress fit
      // during replay. Flush escape buffer to discard stale pending bytes
      // from the previous connection (CMAP feedback, Issue #630).
      rc.initialPhase = true;
      rc.initialBuffer = '';
      if (rc.flushTimer) { clearTimeout(rc.flushTimer); rc.flushTimer = null; }
      escBuf.flush();
      scrollCtrl.reset();
      // Spec 2202: what this connection's Tower says about the size is not known yet.
      sizing.mode = 'unknown';
      sizing.size = null;
      sizing.lastSent = null;
      sizing.seen = false;
      // A connection without `resume` gets the whole terminal back (a snapshot, or every
      // ring line from an older Tower); Tower's replay-complete may say so for a resume.
      rc.repaint = resumeSeq === undefined;
      const screenHeld = rc.connectedBefore;
      rc.connectedBefore = true;

      const flushInitialBuffer = () => {
        rc.initialPhase = false;
        rc.flushTimer = null;

        // A Tower that sent no `size` before its replay ended predates size holders (Spec 2202).
        if (sizing.mode === 'unknown') sizing.mode = 'legacy';

        // Helper: send SIGWINCH to make the shell redraw at the correct size. With a Tower that
        // tells windows the size, this is this pane's fit instead, sent only while it is seen;
        // only the window holding the size changes it (Spec 2202).
        const sendResize = () => {
          if (sizing.mode === 'new') {
            reportFit(false);
            return;
          }
          if (coveredRef.current) return;
          if (wsRef.current?.readyState === WebSocket.OPEN) {
            sendControl(wsRef.current, 'resize', { cols: term.cols, rows: term.rows });
          }
        };

        if (rc.skipReplay) {
          // Discard replay data — ring buffer may contain corrupted escape sequences.
          // Just send SIGWINCH to make the running program redraw from scratch.
          rc.initialBuffer = '';
          rc.skipReplay = false;
          scrollCtrl.enterInteractive();
          sendResize();
          return;
        }
        if (rc.initialBuffer) {
          const filtered = filterDA(rc.initialBuffer);
          rc.initialBuffer = '';
          if (filtered) {
            // A repaint written over the screen an earlier connection drew shows it
            // twice (a prompt with no newline yet: `$ pack my bo$ pack my bo`, #2123).
            // Clear it first; the repaint carries the scrollback back.
            if (rc.repaint && screenHeld) term.reset();
            // Measure the container now: replay-complete can arrive before the
            // mount's settling refit has run (Issue #2119), and the replay must
            // be written at the settled width. With a Tower that says the size, the layout keeps
            // the grid at the real size, so a screen drawn at that size is not re-wrapped at
            // this pane's (Spec 2202, rule 8).
            scrollCtrl.safeFit();
            // Begin replay: suppresses fit during the large write (Bugfix #625).
            scrollCtrl.beginReplay();
            term.write(filtered, () => {
              // End replay: transitions to interactive, scrolls to bottom, triggers fit.
              scrollCtrl.endReplay();
              sendResize();
            });
          } else {
            // Filtered content was empty — go straight to interactive.
            scrollCtrl.enterInteractive();
            debouncedFit();
            sendResize();
          }
        } else {
          // No initial buffer — go straight to interactive.
          scrollCtrl.enterInteractive();
          debouncedFit();
          sendResize();
        }
      };

      ws.onopen = () => {
        // Reset reconnection counter on successful connect
        backoff.recordSuccess();
        setConnStatus('connected');
        // What this pane fits, and only while it is seen: a hidden tab reconnecting sends no
        // size (Spec 2202, rule 4). Before Spec 2202 this was the grid, which equals the fit
        // in every window that fits its own pane.
        if (isSeen()) {
          const fit = paneFit();
          if (fit) sendSize('resize', fit);
          else sendControl(ws, 'resize', { cols: term.cols, rows: term.rows });
          sizing.seen = true;
        }
        reportToLink('open');
      };

      ws.onmessage = (event) => {
        const data = new Uint8Array(event.data as ArrayBuffer);
        if (data.length === 0) return;

        const prefix = data[0];
        const payload = data.subarray(1);

        if (prefix === FRAME_DATA) {
          const text = new TextDecoder().decode(payload);
          if (rc.initialPhase) {
            rc.initialBuffer += text;
            // Fallback for a Tower that never sends `replay-complete` (older
            // than Issue #2119): the client cannot tell when its replay ends.
            if (!rc.flushTimer) {
              rc.flushTimer = setTimeout(flushInitialBuffer, 500);
            }
          } else {
            // Buffer through EscapeBuffer first (ensures complete escape
            // sequences), then strip DA responses before writing to xterm.
            const complete = escBuf.write(text);
            if (complete) {
              const filtered = filterDA(complete);
              if (filtered) term.write(filtered);
            }
          }
        } else if (prefix === FRAME_CONTROL) {
          // Parse control frames for seq updates (Bugfix #442)
          try {
            const msg = JSON.parse(new TextDecoder().decode(payload));
            if (isLinkFrame(msg)) {
              // An answer to the conversation view's box (Spec 2141): its link's, not the terminal's.
              lentTo?.receive(msg);
            } else if (msg.type === 'seq' && typeof msg.payload?.seq === 'number') {
              rc.lastSeq = msg.payload.seq;
            } else if (msg.type === 'size' && isTerminalSizePayload(msg.payload)) {
              // Spec 2202: the real size and who holds it. Before the replay ends it only says
              // what to write the replay at; after, the layout follows it.
              sizing.mode = 'new';
              sizing.size = msg.payload;
              // The grid follows at once (the scroll controller holds it during a replay write), so
              // a replay that follows is written into a grid of the real size (rule 8). Unseen, the
              // grid is set without fitting anything.
              if (isSeen()) scrollCtrl.safeFit();
              else if (!fitsOwnPane() && (term.cols !== msg.payload.cols || term.rows !== msg.payload.rows)) {
                term.resize(msg.payload.cols, msg.payload.rows);
              }
              updateSizeLine();
            } else if (msg.type === 'replay-complete' && rc.initialPhase) {
              // Tower says the replay has ended (Issue #2119): paint it now rather
              // than when the fallback timer fires. It also says whether the replay
              // repaints the terminal (Issue #2123); an older Tower leaves it out.
              if (typeof msg.payload?.repaint === 'boolean') rc.repaint = msg.payload.repaint;
              if (rc.flushTimer) { clearTimeout(rc.flushTimer); rc.flushTimer = null; }
              flushInitialBuffer();
            }
          } catch { /* ignore malformed control frames */ }
        }
      };

      ws.onclose = (event) => {
        if (rc.disposed) return;

        // Session-unknown fast-path (#971): Tower accepts a browser upgrade to a
        // gone session and immediately closes with an app-range code (4404) the
        // classifier marks 'permanent'. Don't burn the backoff budget on a dead
        // id. A transport blip is close 1006 ('transient') and still blind-
        // retries below.
        if (classifyUpgradeError({ code: event.code }) === 'permanent') {
          // #991: the old id is gone, but a persistent session that came back
          // under a new id (Tower restart) can be recovered. Ask the parent to
          // re-fetch workspace state; once the successor id appears, the new
          // `wsPath` remounts this terminal (the effect is keyed on `wsPath`),
          // tearing this instance down before the timer below fires. Stay in
          // 'reconnecting' and defer the give-up message so a successful heal
          // doesn't flash "session no longer exists".
          setConnStatus('reconnecting');
          reportToLink('waiting');
          onPermanentClose?.();
          if (!rc.recoveryTimer) {
            rc.recoveryTimer = setTimeout(() => {
              rc.recoveryTimer = null;
              if (rc.disposed) return;
              // No successor arrived in the grace window — the session really
              // is gone. Surface the give-up message and the refresh affordance.
              setConnStatus('disconnected');
              reportToLink('down');
              term.write('\r\n\x1b[31m[Codev: This terminal session no longer exists. Press the refresh button to reconnect.]\x1b[0m\r\n');
            }, PERMANENT_RECOVERY_MS);
          }
          return;
        }

        if (backoff.recordFailure() === 'give-up') {
          setConnStatus('disconnected');
          reportToLink('down');
          return;
        }

        // Start reconnection — status icon in toolbar handles visual feedback
        setConnStatus('reconnecting');
        reportToLink('waiting');

        const delay = backoff.nextDelayMs();
        rc.timer = setTimeout(() => {
          if (rc.disposed) return;
          connect(rc.lastSeq || undefined);
        }, delay);
      };

      ws.onerror = () => {
        // onerror is always followed by onclose — reconnect logic is in onclose
      };
    };

    /**
     * Connect again now, from a fresh budget of retries (#961): Refresh on a connection that is not
     * open, and the link's `reconnect` (Spec 2141). A socket still opening, or one dropped as stale,
     * is let go first, its handlers removed so that its close schedules no retry: one socket at a time.
     */
    const connectAfresh = () => {
      if (rc.disposed) return;
      const old = wsRef.current;
      if (old) {
        old.onopen = null;
        old.onmessage = null;
        old.onclose = null;
        old.onerror = null;
        if (old.readyState === WebSocket.CONNECTING || old.readyState === WebSocket.OPEN) old.close();
      }
      if (rc.timer) {
        clearTimeout(rc.timer);
        rc.timer = null;
      }
      backoff.reset();
      connect(rc.lastSeq || undefined);
    };

    // Spec 2141: the connection as lent to the conversation view's box: frames sent on it, a fresh
    // connection when the box asks for one, and the connection's state as the link last heard it.
    const linkPort: LinkPort = {
      send: (frame) => {
        const ws = wsRef.current;
        if (ws?.readyState !== WebSocket.OPEN) return false;
        sendControl(ws, frame.type, frame.payload);
        return true;
      },
      reconnect: ({ stale = false } = {}) => {
        const state = wsRef.current?.readyState;
        if (state === WebSocket.CONNECTING || (state === WebSocket.OPEN && !stale)) return;
        connectAfresh();
      },
    };

    // IME input deduplication (Issue #253, #517, #1886)
    //
    // xterm.js has several code paths (keydown, compositionend, input event)
    // that can each fire onData for one IME keystroke. Composition tracking
    // drops an exact repeat during or just after a composition, on any device
    // (desktop CJK input included).
    //
    // #517 also made the guard always on for touch devices (pointer: coarse),
    // against late duplicates from those paths. On a touch device the IME
    // bridge below now keeps soft-keyboard input away from them and sends its
    // own edits exactly. What still reaches the guard there is hardware keys,
    // paste and terminal replies, where an always-on guard only dropped real
    // repeats: a held key's auto-repeat (~30-80ms apart) and fast double
    // letters on an iPad keyboard (#1886). So it is composition-only now,
    // which on a touch device means off: the bridge shields composition
    // events, so the composition window never opens there.
    const isTouchDevice = window.matchMedia?.('(pointer: coarse)')?.matches ?? false;
    const textarea = term.textarea;
    let isComposing = false;
    let compositionEndTime = 0;
    let lastSentData = '';
    let lastSentTime = 0;

    const onCompositionStart = () => { isComposing = true; };
    const onCompositionEnd = () => {
      isComposing = false;
      compositionEndTime = Date.now();
    };

    if (textarea) {
      textarea.addEventListener('compositionstart', onCompositionStart);
      textarea.addEventListener('compositionend', onCompositionEnd);
    }

    // Mobile IME edits as replaces (Issue #1883). A soft keyboard's
    // autocomplete edits text it already committed, which xterm's textarea
    // handlers send on as appended fragments. On a touch device the bridge
    // takes IME text away from them and sends each edit as DELs plus the new
    // text instead; xterm keeps real keys and paste. Desktop is unchanged.
    let imeEditInFlight = false;
    imeBridge = isTouchDevice && textarea && containerRef.current
      ? attachImeInput(textarea, containerRef.current, (edit) => {
          const ws = wsRef.current;
          if (!ws || ws.readyState !== WebSocket.OPEN) {
            noteKeyDropped();
            return false;
          }
          imeEditInFlight = true;
          try {
            term.input(edit, true);
          } finally {
            imeEditInFlight = false;
          }
          return true;
        })
      : null;
    foreignInputRef.current = imeBridge ? () => imeBridge?.noteForeignInput() : null;

    // Send user input to the PTY (uses wsRef so it works across reconnections)
    term.onData((data) => {
      const fromIme = imeEditInFlight;

      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        // Dropped, never held for later (Issue #2119): a key replayed after the
        // reconnect would land in a screen the person never saw. A terminal reply
        // is not a key the person typed.
        if (stripTerminalReplies(data)) noteKeyDropped();
        return;
      }

      // Suppress an exact duplicate within 150ms while in or near an IME
      // composition (composing, or <150ms after). A bridge edit is exact by
      // construction and never a duplicate.
      const now = Date.now();
      const inCompositionWindow = isComposing || (now - compositionEndTime < 150);
      if (!fromIme && inCompositionWindow && data === lastSentData && now - lastSentTime < 150) {
        return;
      }
      if (!fromIme) {
        lastSentData = data;
        lastSentTime = now;
      }

      if (rc.initialPhase) {
        const filtered = stripTerminalReplies(data);
        if (!filtered) return;
        data = filtered;
      }

      // Sticky modifier handling for mobile virtual keyboard
      const mod = modifierRef.current;
      if ((mod.ctrl || mod.cmd) && data.length === 1) {
        const typed = data;
        // A soft-keyboard character the modifier swallows, or turns into a
        // control character, sits in the textarea but never reached the PTY.
        const swallowed = () => { if (fromIme) imeBridge?.noteSwallowedEdit(); };
        const charCode = data.charCodeAt(0);
        if (mod.ctrl) {
          if (charCode >= 0x61 && charCode <= 0x7a) {
            data = String.fromCharCode(charCode - 96);
          } else if (charCode >= 0x41 && charCode <= 0x5a) {
            data = String.fromCharCode(charCode - 64);
          }
          mod.ctrl = false;
          mod.cmd = false;
          mod.clearCallback?.();
        } else if (mod.cmd) {
          const key = data.toLowerCase();
          if (key === 'v') {
            navigator.clipboard?.readText().then((text) => {
              if (text) term.paste(text);
            }).catch(() => {});
            mod.ctrl = false;
            mod.cmd = false;
            mod.clearCallback?.();
            swallowed();
            return;
          }
          if (key === 'c') {
            const sel = term.getSelection();
            if (sel) navigator.clipboard?.writeText(sel).catch(() => {});
            mod.ctrl = false;
            mod.cmd = false;
            mod.clearCallback?.();
            swallowed();
            return;
          }
          mod.ctrl = false;
          mod.cmd = false;
          mod.clearCallback?.();
        }
        if (data !== typed) swallowed();
      }

      // Anything but the bridge's own edit moves the PTY line away from the
      // textarea, and any delivered key clears the dropped-keys notice. Only
      // input actually sent counts, and a terminal reply (a TUI's DA/CPR/DECRPM
      // query answered by xterm) is neither a line edit nor a key.
      if (stripTerminalReplies(data)) {
        if (!fromIme) imeBridge?.noteForeignInput();
        noteKeyDelivered();
      }
      sendData(ws, data);
    });

    // Send resize events (uses wsRef so it works across reconnections). Only to a Tower that
    // predates size holders: with one, the grid changes for reasons that are not this pane's fit
    // (the real size, the replay), and the layout reports the fit itself (Spec 2202).
    term.onResize(({ cols, rows }) => {
      if (sizing.mode === 'new' || coveredRef.current) return;
      const ws = wsRef.current;
      if (ws?.readyState === WebSocket.OPEN) {
        sendControl(ws, 'resize', { cols, rows });
      }
    });

    // Using this window takes the size (Spec 2202, rule 2): a click or tap in the terminal
    // (captured, so a click in an already-focused terminal or the start of a selection counts),
    // the terminal taking focus, or the browser window coming back with it focused.
    const onPointerDownTake = () => takeSize('focused');
    containerRef.current.addEventListener('pointerdown', onPointerDownTake, true);
    const onTextareaFocus = () => takeSize('focused');
    term.textarea?.addEventListener('focus', onTextareaFocus);
    const onWindowFocus = () => {
      if (term.textarea && document.activeElement === term.textarea) takeSize('focused');
    };
    window.addEventListener('focus', onWindowFocus);

    // Refresh button. Two modes depending on socket state:
    // - Live socket → ask Tower to make the program draw its screen again (Issue #2210), from any
    //   window: it takes no size, and what the screen showed stays in the scroll history. A Tower
    //   that predates size holders is sent this window's size instead, as before.
    // - Dropped / given-up socket → a true reconnect from a fresh backoff
    //   budget (#961). Without this, a web terminal that exhausted its 6
    //   retries could only recover via a full page reload (the recovery
    //   affordance the VSCode terminal got in #939).
    reconnectRef.current = () => {
      const ws = wsRef.current;
      if (ws?.readyState === WebSocket.OPEN) {
        if (sizing.mode === 'new') {
          sendControl(ws, 'redraw', {});
          return;
        }
        if (fitRef.current) {
          fitRef.current.fit();
        }
        if (!coveredRef.current) sendControl(ws, 'resize', { cols: term.cols, rows: term.rows });
        return;
      }
      connectAfresh();
    };

    // Lent to the link there is, and to each one given later, before the first connection opens.
    lendRef.current = lendTo;
    lendTo(linkRef.current);

    // Initial connection
    connect();

    // Handle window resize (debounced to prevent resize storms)
    const resizeObserver = new ResizeObserver(() => debouncedFit());
    resizeObserver.observe(containerRef.current);

    // Re-fit when browser tab becomes visible again; a hidden one is unseen (Spec 2202).
    const handleVisibility = () => {
      if (!document.hidden) debouncedFit();
      else sizing.seen = false;
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      rc.disposed = true;
      if (rc.timer) clearTimeout(rc.timer);
      if (rc.flushTimer) clearTimeout(rc.flushTimer);
      if (rc.recoveryTimer) clearTimeout(rc.recoveryTimer);
      clearTimeout(refitTimer1);
      if (fitTimer) clearTimeout(fitTimer);
      if (textarea) {
        textarea.removeEventListener('compositionstart', onCompositionStart);
        textarea.removeEventListener('compositionend', onCompositionEnd);
      }
      imeBridge?.dispose();
      foreignInputRef.current = null;
      scrollCtrl.dispose();
      decorationManager?.dispose();
      linkProviderDisposable?.dispose();
      osc52Disposable.dispose();
      if (clipboardNoteTimer.current) clearTimeout(clipboardNoteTimer.current);
      containerRef.current?.removeEventListener('paste', onNativePaste, true);
      resizeObserver.disconnect();
      stopKeepingCursorLine?.();
      document.removeEventListener('visibilitychange', handleVisibility);
      containerRef.current?.removeEventListener('pointerdown', onPointerDownTake, true);
      term.textarea?.removeEventListener('focus', onTextareaFocus);
      window.removeEventListener('focus', onWindowFocus);
      takeSizeRef.current = null;
      coverChangedRef.current = null;
      lendRef.current = null;
      lendTo(undefined);
      wsRef.current?.close();
      term.dispose();
      xtermRef.current = null;
      wsRef.current = null;
      fitRef.current = null;
    };
  }, [wsPath]);

  return (
    <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', position: 'relative' }}>
      {persistent === false && (
        <div style={{
          backgroundColor: '#3a2a00',
          color: '#ffcc00',
          padding: '4px 12px',
          fontSize: '12px',
          flexShrink: 0,
        }}>
          Session persistence unavailable — this terminal will not survive a restart
        </div>
      )}
      <div style={{ width: '100%', flex: 1, minHeight: 0, position: 'relative', display: 'flex', flexDirection: 'column' }}>
        <div ref={keyboardWindowRef} className="terminal-keyboard-window">
          <div
            ref={containerRef}
            className="terminal-container"
            style={{
              width: '100%',
              flex: 1,
              minHeight: 0,
              overflow: 'hidden',
              backgroundColor: '#1a1a1a',
            }}
          />
        </div>
        {sizeLine && (
          <div ref={sizeLineRef} className="terminal-size-line-wrap">
            <SizeLine state={sizeLine} onTake={() => takeSizeRef.current?.()} />
          </div>
        )}
      </div>
      {droppedKeys > 0 && (
        <div className="terminal-dropped-keys" role="status">
          {droppedKeys} {droppedKeys === 1 ? 'key' : 'keys'} not sent: disconnected
        </div>
      )}
      {clipboardNote && (
        <div className={`terminal-clipboard-note${clipboardNote === 'Copied' ? '' : ' terminal-clipboard-note--refused'}`} role="status">
          {clipboardNote}
        </div>
      )}
      <TerminalControls fitRef={fitRef} wsRef={wsRef} xtermRef={xtermRef} connStatus={connStatus} toolbarExtra={toolbarExtra} onReconnect={() => reconnectRef.current?.()} />
      {isMobile && (
        <VirtualKeyboard wsRef={wsRef} modifierRef={modifierRef} onKeySent={handleVirtualKeySent} onKeyDropped={noteKeyDropped} />
      )}
    </div>
  );
}

/** Encode and send a data frame (0x01 prefix + UTF-8 payload). */
function sendData(ws: WebSocket, data: string): void {
  const encoded = new TextEncoder().encode(data);
  const frame = new Uint8Array(1 + encoded.length);
  frame[0] = FRAME_DATA;
  frame.set(encoded, 1);
  ws.send(frame.buffer);
}

/** Encode and send a control frame (0x00 prefix + JSON payload). */
function sendControl(ws: WebSocket, type: string, payload: Record<string, unknown>): void {
  const json = JSON.stringify({ type, payload });
  const encoded = new TextEncoder().encode(json);
  const frame = new Uint8Array(1 + encoded.length);
  frame[0] = FRAME_CONTROL;
  frame.set(encoded, 1);
  ws.send(frame.buffer);
}
