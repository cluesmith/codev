/**
 * Who a terminal window is, in a few words (Spec 2202): the label Tower shows for the window that
 * holds a terminal's size ("Sized by Chrome on iPhone") and lists in `GET /api/terminals/:id/viewers`.
 *
 * Labels are picked from a fixed list, never copied from the User-Agent, so nothing a client sends
 * reaches the log or another window's screen as text.
 */

import type { TerminalViewerKind } from '@cluesmith/codev-types';

const KINDS: readonly TerminalViewerKind[] = ['dashboard', 'vscode', 'attach', 'other'];

/**
 * The kind a terminal WebSocket says it is (`?kind=`), or, without one, a browser (it sends an
 * `Origin` header on every WebSocket upgrade, which Node's `ws` client never does) counts as the
 * dashboard and anything else as `other`. `attach` is never taken from a socket: `afx attach` is
 * not connected through Tower's WebSocket.
 */
export function viewerKindFromSocket(kindParam: string | null, origin: string | undefined): TerminalViewerKind {
  if (kindParam === 'dashboard' || kindParam === 'vscode') return kindParam;
  return origin ? 'dashboard' : 'other';
}

/** Whether `value` names a viewer kind. */
export function isViewerKind(value: unknown): value is TerminalViewerKind {
  return typeof value === 'string' && (KINDS as readonly string[]).includes(value);
}

// Order matters: Edge and Opera also say "Chrome", Chrome also says "Safari", iOS browsers say "Safari".
const BROWSERS: ReadonlyArray<[RegExp, string]> = [
  [/\bEdg(?:e|A|iOS)?\//, 'Edge'],
  [/\b(?:OPR|Opera)\//, 'Opera'],
  [/\b(?:Firefox|FxiOS)\//, 'Firefox'],
  [/\b(?:HeadlessChrome|Chrome|CriOS|Chromium)\//, 'Chrome'],
  [/\bSafari\//, 'Safari'],
];

const SYSTEMS: ReadonlyArray<[RegExp, string]> = [
  [/\biPhone\b/, 'iPhone'],
  [/\biPad\b/, 'iPad'],
  [/\bAndroid\b/, 'Android'],
  [/\bCrOS\b/, 'ChromeOS'],
  [/\bMac OS X\b|\bMacintosh\b/, 'macOS'],
  [/\bWindows\b/, 'Windows'],
  [/\bLinux\b/, 'Linux'],
];

const MAX_UA_SCAN = 512;

function pick(table: ReadonlyArray<[RegExp, string]>, text: string): string | null {
  for (const [pattern, name] of table) if (pattern.test(text)) return name;
  return null;
}

/** The label for a window of `kind` with `userAgent` ("Chrome on macOS", "VS Code", "Window"). */
export function viewerLabel(kind: TerminalViewerKind, userAgent: string | undefined): string {
  if (kind === 'vscode') return 'VS Code';
  if (kind === 'attach') return 'afx attach';
  if (kind === 'other') return 'Window';
  const ua = (userAgent ?? '').slice(0, MAX_UA_SCAN);
  const browser = pick(BROWSERS, ua);
  const system = pick(SYSTEMS, ua);
  if (browser && system) return `${browser} on ${system}`;
  return browser ?? 'Browser';
}
