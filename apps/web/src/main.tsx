import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './components/App.js';
import { reloadOnTab } from './hooks/useBuildReload.js';
import { pageBuildWatch } from './lib/buildReload.js';
import { followVisibleArea } from './lib/visibleArea.js';
// Spec 1819: MarkdownView's theme (selectors scoped to .codev-artifact-canvas*), imported
// from the entry rather than a component so component tests don't need the built CSS.
import '@cluesmith/codev-artifact-canvas/default-theme.css';
// Spec 1963: the Work and Decisions views' styles, themed by the --codev-wv-* tokens index.css maps.
import '@cluesmith/codev-workspace-views/styles.css';
import './index.css';
import './attention.css';

// Issue #2253: the page ends above the on-screen keyboard.
followVisibleArea();
// Issue #2375: the page loads itself again when the Tower it reconnected to runs another build.
pageBuildWatch(() => reloadOnTab());

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
