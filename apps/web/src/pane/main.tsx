/**
 * The Site Manager pane's entry (Spec 2041): a second build of apps/web
 * (`vite.pane.config.ts`) that Tower's landing page loads from `pane/site-manager-pane.js`.
 * Its one global is `window.codevSiteManagerPane`; its styles are scoped to `.codev-sm-pane`,
 * beside the shared Terminal's own (`terminal.css`, xterm's).
 */

import { createSiteManagerPaneApi, type CodevSiteManagerPaneApi } from './paneApi.js';
import '../components/terminal.css';
import './pane.css';

declare global {
  interface Window {
    codevSiteManagerPane?: CodevSiteManagerPaneApi;
  }
}

window.codevSiteManagerPane = createSiteManagerPaneApi();
