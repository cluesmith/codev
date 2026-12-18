/**
 * The Machine Manager pane's entry (Spec 2041): a second build of apps/web
 * (`vite.pane.config.ts`) that Tower's landing page loads from `pane/machine-manager-pane.js`.
 * Its one global is `window.codevMachineManagerPane`; its styles are scoped to `.codev-mm-pane`,
 * beside the shared Terminal's own (`terminal.css`, xterm's).
 *
 * Spec 2045: the same global carries the Machine view (`codevMachineManagerPane.machine`, the Overview, Decisions and Workspaces tabs), styled by
 * `machine.css` under `.codev-machine`, with the Decisions tab's own card and its markdown, whose styles
 * are the shared ones (`workspace-views/styles.css`, the renderer's default theme), imported whole.
 * Every class those stylesheets style is theirs alone: none is one the Tower page uses (a test
 * checks the built stylesheet against the page).
 */

import { pageBuildWatch } from '../lib/buildReload.js';
import { followVisibleArea } from '../lib/visibleArea.js';
import { createMachineManagerPaneApi, type CodevMachineManagerPaneApi } from './paneApi.js';
import '../components/terminal.css';
import '@cluesmith/codev-artifact-canvas/default-theme.css';
import '@cluesmith/codev-workspace-views/styles.css';
import './pane.css';
import '../machine/machine.css';
import '../attention.css';

declare global {
  interface Window {
    codevMachineManagerPane?: CodevMachineManagerPaneApi;
  }
}

// Issue #2375: Tower's page loads itself again when the Tower it reconnected to runs another build. Its
// tab is remembered by the page, so a plain reload comes back to it.
window.codevMachineManagerPane = createMachineManagerPaneApi(pageBuildWatch(() => window.location.reload()));

// Issue #2253: Tower's landing page ends above the on-screen keyboard (its body's height reads the inset).
followVisibleArea();
