import '@testing-library/jest-dom/vitest';

// Spec 2045: a test that runs in the node environment (`@vitest-environment node`, such as the one
// that builds the pane with Vite, whose esbuild cannot run under jsdom) has no window to stub.
if (typeof window !== 'undefined') {
  // Bugfix #472: Stub EventSource for hooks that use SSE (useSSE.ts)
  // jsdom does not provide EventSource, so we supply a minimal no-op stub.
  class EventSourceStub {
    onmessage: ((ev: MessageEvent) => void) | null = null;
    onerror: ((ev: Event) => void) | null = null;
    onopen: ((ev: Event) => void) | null = null;
    readyState = 0;
    close(): void { /* no-op */ }
  }
  Object.defineProperty(window, 'EventSource', { writable: true, configurable: true, value: EventSourceStub });

  // jsdom lays nothing out, so it has no scrollIntoView; the Machine view's landings from its Overview
  // call it (Issue #2060), and their tests spy on this one.
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};

  // Bugfix #2217: Node 26 defines a global `localStorage` that is unusable without
  // `--localstorage-file` (and warns when touched). Vitest's jsdom environment copies window keys onto
  // globalThis only when globalThis does not already own them, and `localStorage`/`sessionStorage` are
  // not in its always-copy KEYS list — so Node's global shadows jsdom's Storage and tests fail with
  // `Cannot read properties of undefined (reading 'getItem')`. The jsdom environment exposes its
  // JSDOM instance as `window.jsdom`; define the storages from that window so jsdom's implementation
  // wins. Kept a no-op when the handle is absent; `__tests__/storage-env.test.ts` pins the behavior so
  // a future vitest/jsdom change fails loudly instead of silently reintroducing the shadowing.
  const jsdomWindow = (window as unknown as { jsdom?: { window?: Window } }).jsdom?.window;
  if (jsdomWindow) {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      writable: true,
      value: jsdomWindow.localStorage,
    });
    Object.defineProperty(globalThis, 'sessionStorage', {
      configurable: true,
      writable: true,
      value: jsdomWindow.sessionStorage,
    });
  }

  // Mock window.matchMedia for components that use useMediaQuery (e.g., Terminal)
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });
}
