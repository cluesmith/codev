/**
 * Experiment 2122: where the chat routes are, seen from the page. EXPERIMENT CODE.
 *
 * The routes live at the Tower's root (`/api/experiments/chat/…`). The page is served at
 * `<prefix>/workspace/<id>/`, where the prefix is empty when the Tower is opened directly and
 * `/t/<name>` through Codev Cloud. Resolving from the page's own path makes both work, as the
 * dashboard's terminal socket does (`getTerminalWsPath`).
 */
export function towerRoot(pathname: string): string {
  const m = pathname.match(/^(.*)\/workspace\/[^/]+\/?$/);
  return m ? m[1] : pathname.replace(/\/+$/, '');
}

export function chatApiPath(pathname: string, terminalId: string, action: 'stream' | 'answer'): string {
  return `${towerRoot(pathname)}/api/experiments/chat/${encodeURIComponent(terminalId)}/${action}`;
}
