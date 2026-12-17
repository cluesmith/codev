/**
 * The terminal socket's path for a page at `pagePath`: built from the page's directory, never
 * appended to the page's path (from `/index.html` that would give `/index.html/ws/terminal/…`).
 *
 * A module of its own (Issue #2401): the Attention tab's stuck session takes it without bringing the
 * Machine Manager's pane, and the terminal with it, into the list's first chunk.
 */
export function paneSocketPath(pagePath: string, terminalId: string): string {
  const directory = pagePath.slice(0, pagePath.lastIndexOf('/') + 1) || '/';
  return `${directory}ws/terminal/${encodeURIComponent(terminalId)}`;
}
