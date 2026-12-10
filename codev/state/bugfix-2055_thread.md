# bugfix-2055 thread

## Investigate (2026-12-09)

- The cloud's policy for a proxied Tower page (its `/t/<tower>/…` header entry, on its main since
  2026-12-02): the app-wide policy plus `blob:` for `img-src`, `media-src` and `frame-src`;
  `object-src 'none'`; no `worker-src`, so a worker falls back to `script-src` (no `blob:`).
- The stand-in (`prefix-stand-in.ts`) still modelled the earlier policy (no `blob:`, no
  `object-src`, so `default-src 'self'` governed objects). Updated to the cloud's current one;
  Spec 2045's "a Decisions image is refused under the cloud's img-src" test says it flips when the
  cloud adds `blob:`, so it flips here.
- PDF: `open.html` shows the PDF in `<embed type="application/pdf">`, which `object-src` governs:
  `'none'` refuses it whatever its URL. The `#pdf-error` div was never written to (since Spec 0095),
  and `loadMedia` calls `el.onerror()` only when the element has one: a PDF that failed to fetch
  showed nothing.
- 3D viewer, by reading (to be confirmed by running): fflate creates a `text/javascript` blob URL
  at import only to probe support, and revokes it unloaded; it constructs a `Worker` only in its
  async API (`unzip`, `inflate`, …). The 3MF loader calls `fflate.unzipSync`, so no worker is ever
  started. Textures are `blob:` images: `img-src` now allows them.

### Reproduced (scratch Tower on 14155, own state + socket dirs; stand-in with the cloud's policy)

- Image and video tabs already rendered through the stand-in (the cloud's `blob:` change did that).
- PDF tab: refused, violations `object-src ` (the empty `<embed>` itself) and `object-src blob`.
  Directly from Tower the same tab rendered.
- STL and a textured 3MF: rendered, no violation, `new Worker` never called (instrumented), the
  3MF texture's `blob:` image loaded. So part 2 needs no code and no new cloud directive: the loader
  never starts the worker the issue expected. Settled by running, not only by reading.
- Under the cloud's earlier policy (no `blob:`), a refused image said "Failed to load image. The
  file may be corrupted."; a PDF whose fetch failed showed nothing.

## Fix (2026-12-09)

- `open.html`: the PDF in an `<iframe>` (same `blob:` URL), typed `application/pdf` whatever the
  answer said, as the embed's `type` attribute did; its fetch failure now says "Failed to load
  PDF." A `securitypolicyviolation` listener matches a refusal to the viewer whose directive it is
  (`img-src`, `media-src`, `frame-src`) and whose `src` scheme it is, and says "The browser did not
  show this file."; each viewer's error handler keeps that text if the refusal came first.
- Tests: e2e `bugfix-2055-viewers-through-prefix.test.ts` (decisions config, full Chromium for its
  PDF viewer: the headless shell has none; 8 tests, 3 fail without the fix); unit
  `bugfix-2055-viewer-refused.test.ts` (4, all fail without the fix). Spec 2045's Decisions image
  test flipped to "loads", as its own comment said it would once the cloud allowed `blob:` images.

## Checks (2026-12-10)

- Machine Manager e2e suites (every file through the stand-in, its policy changed here): 81 passed,
  2 skipped (the env-gated screenshot tests). Spec 2045's flipped Decisions image test passed.
- Porch fix check under Node 26.15.0: build green, unit 13725 passed / 0 failed, 6 uncaught errors
  all from `stand-in-relay.test.ts` (#2161). Re-run with Node 26.3.1 first on PATH, as the
  architect briefed: build and tests green.
- Checked, not assumed: Playwright's headless shell has no PDF viewer (the direct-from-Tower PDF
  test drew nothing on it), so the suite pins `channel: 'chromium'`.
- Architect's load rule from 01:32Z: one heavy job at a time, only while the 1-minute load is 18
  or below; waited on it twice.

## Addition at the gate (2026-12-10, architect's brief after the cloud's real-browser trial)

- The cloud ran the first head under production's header: real Chrome desktop rendered, zero
  policy reports; Playwright's WebKit paints no PDF text with or without the policy (Safari
  unproven). Android Chrome shows no PDF in a page, and iOS Safari may show only a first page in a
  frame, so a frame alone may not reach a phone.
- Added in PDF mode: header links Open in new tab and Download, both the frame's blob (no second
  fetch, no key in a URL), shown once the fetch succeeds; the refused message points at them. The
  header's path wraps anywhere (it ran past 390 px).
- Proven through the stand-in: the new tab renders the PDF with no policy message (listener
  calibrated on the refused frame's message) and one fetch; the download is byte for byte under the
  file's name; under a refusing policy the links are there and the new tab still renders (a
  top-level navigation is no frame). 5 tests fail without the addition.
- Screenshots from an env-gated test whose workspace is invented, so the wrapped path can show.
