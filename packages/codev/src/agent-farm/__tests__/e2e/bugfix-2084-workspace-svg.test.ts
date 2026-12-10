/**
 * Bugfix #2084, end to end: a real Tower, a real browser, and a workspace SVG holding a script.
 * Wherever Tower shows the SVG, the script never runs in Tower's origin, and nothing it runs can
 * read Tower's key.
 *
 * Each surface is driven the way a person reaches it: the SVG is shown, then its address is opened
 * as a page, typed into a new tab and opened by the page that shows it, or the image is opened
 * full size. The SVG's script, when it runs, marks its own document with the origin it ran in and
 * whether it read the key off Tower's landing page.
 *
 *   - the raw address (`/api/file/<tab>/raw`, `/api/annotate/<tab>/api/image`), opened by a client
 *     that presents the key: the routes' sandboxing policy stops the script;
 *   - the annotation viewer and the Decisions tab show the SVG from a `data:` URL: a page cannot
 *     open one, and typed into a tab it runs in an opaque origin that cannot read Tower;
 *   - the 3D viewer never gives a 3MF texture a type that runs script.
 *
 * Isolation, as the Decisions tab suite: a throwaway Tower (TOWER_TEST_PORT, never 4100, with its
 * own state and socket dirs, enforced by its config) and throwaway `mkdtemp` workspaces outside the
 * repository, removed afterwards.
 *
 * Run:
 *   TOWER_TEST_PORT=14101 CODEV_AGENT_FARM_DIR="$(mktemp -d)" SHELLPER_SOCKET_DIR="$(mktemp -d)" \
 *     npx playwright test --config playwright.decisions.config.ts bugfix-2084
 */

import { test, expect } from './tower-auth.js';
import type { APIRequestContext, BrowserContext, Page } from '@playwright/test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { towerAuthHeaders } from './tower-key.js';
import { closeWorkspaceShells, startWorkspace } from './workspace-shells.js';

const TOWER_PORT = process.env.TOWER_TEST_PORT;
if (!TOWER_PORT || TOWER_PORT === '4100') {
  throw new Error('TOWER_TEST_PORT must be set to a throwaway Tower port (not 4100, the live Tower) for the workspace SVG suite.');
}
const TOWER_URL = `http://localhost:${TOWER_PORT}`;
const REPO_ROOT = resolve(import.meta.dirname, '../../../../../../');

/** An SVG whose script, if it runs, writes onto its own root where it ran and whether it read Tower's key. */
const SCRIPTED_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80" viewBox="0 0 120 80">
  <rect width="120" height="80" fill="#c0392b"/>
  <script>
    const root = document.documentElement;
    root.setAttribute('data-ran-in', String(self.origin));
    fetch('${TOWER_URL}/')
      .then((response) => response.text())
      .then((page) => root.setAttribute('data-read-key', String(page.includes('__CODEV_TOWER_KEY__'))))
      .catch(() => root.setAttribute('data-read-key', 'refused'));
  </script>
</svg>
`;

/** A 1×1 PNG. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

interface Workspace {
  root: string;
  /** `${TOWER_URL}/workspace/<enc>/` */
  url: string;
}

const workspaces: string[] = [];

/** A throwaway workspace in the OS temp dir holding `files` (workspace-relative path → content). */
function makeWorkspace(files: Record<string, string | Uint8Array>): Workspace {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'svg-e2e-')));
  workspaces.push(root);
  if (!relative(REPO_ROOT, root).startsWith('..')) {
    throw new Error(`refusing a test workspace inside the repo: ${root}`);
  }
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), content);
  }
  return { root, url: `${TOWER_URL}/workspace/${Buffer.from(root).toString('base64url')}/` };
}

test.afterAll(async () => {
  // Issue #2156: the shells that made a workspace running go first, then the folders.
  await closeWorkspaceShells();
  for (const root of workspaces) rmSync(root, { recursive: true, force: true });
});

/** Open `file` in a file tab, as the dashboard does, and return the tab's id. */
async function openFileTab(request: APIRequestContext, ws: Workspace, file: string): Promise<string> {
  const response = await request.post(`${ws.url}api/tabs/file`, { data: { path: file } });
  expect(response.ok(), `file tab for ${file}`).toBe(true);
  return (await response.json()).id as string;
}

interface ScriptOutcome {
  /** The origin the SVG's script ran in (`'null'` for an opaque one), or null when it never ran. */
  ranIn: string | null;
  /** `'true'` when the script read Tower's key, `'refused'` when it could not, null when it never ran. */
  readKey: string | null;
}

/**
 * What the SVG's script did in `page`. An inline script runs while the document parses, before
 * `load`, so a document with no mark at `load` never ran it; one that ran it is read again once
 * its fetch of Tower's landing page has settled.
 */
async function scriptOutcome(page: Page): Promise<ScriptOutcome> {
  await page.waitForLoadState('load');
  const marks = () => page.evaluate(() => {
    const root = document.documentElement;
    return { ranIn: root?.getAttribute('data-ran-in') ?? null, readKey: root?.getAttribute('data-read-key') ?? null };
  });
  if ((await marks()).ranIn === null) return marks();
  await expect.poll(async () => (await marks()).readKey, { message: 'the script settles its read of the key' }).not.toBeNull();
  return marks();
}

/** `url` typed into a new tab's address bar. */
async function typedIntoNewTab(context: BrowserContext, url: string): Promise<ScriptOutcome> {
  const tab = await context.newPage();
  try {
    await tab.goto(url);
    return await scriptOutcome(tab);
  } finally {
    await tab.close();
  }
}

/** `url` opened in a new tab by `page` (a link, or `window.open`), or null when nothing opened. */
async function openedByPage(page: Page, url: string): Promise<ScriptOutcome | null> {
  const opened = page.context().waitForEvent('page', { timeout: 3_000 }).catch(() => null);
  await page.evaluate((u) => { window.open(u, '_blank'); }, url);
  const tab = await opened;
  if (!tab) return null;
  try {
    return await scriptOutcome(tab);
  } finally {
    await tab.close();
  }
}

/** An image's source once it has loaded and has a size. */
async function shownImageSource(page: Page, selector: string): Promise<string> {
  await expect.poll(() => page.locator(selector).evaluate((img: HTMLImageElement) => (img.complete ? img.naturalWidth : 0)), {
    message: `${selector} is shown`,
    timeout: 10_000,
  }).toBeGreaterThan(0);
  return (await page.locator(selector).getAttribute('src')) ?? '';
}

/** An SVG shown from `src` and opened as a page both ways never runs its script in Tower's origin. */
async function expectOpenedAsPageRunsNothingInTower(page: Page, src: string): Promise<void> {
  // A page cannot open a data: URL at all; whatever it did open ran nothing.
  const fromPage = await openedByPage(page, src);
  if (fromPage) expect(fromPage, 'opened by the page').toEqual({ ranIn: null, readKey: null });
  // Typed into the address bar, a data: URL runs in an opaque origin, which cannot read Tower.
  expect(await typedIntoNewTab(page.context(), src), 'typed into a new tab').toEqual({ ranIn: 'null', readKey: 'refused' });
  expect(src, 'shown from a data: URL').toMatch(/^data:image\/svg\+xml;/);
}

test.describe('Bugfix #2084: a workspace SVG never runs its script in Tower', () => {
  test('its raw address, opened as a page by a client presenting the key, runs no script', async ({ browser, request }) => {
    const ws = makeWorkspace({ 'evil.svg': SCRIPTED_SVG });
    const tab = await openFileTab(request, ws, 'evil.svg');
    // A client that presents the key on its requests to Tower, as a proxy in front of it might.
    const keyed = await browser.newContext();
    await keyed.route(`${TOWER_URL}/**`, (route) => route.continue({ headers: { ...route.request().headers(), ...towerAuthHeaders() } }));
    try {
      for (const address of [`${ws.url}api/file/${tab}/raw`, `${ws.url}api/annotate/${tab}/api/image`]) {
        const page = await keyed.newPage();
        const response = await page.goto(address);
        expect(response?.status(), address).toBe(200);
        expect(await scriptOutcome(page), address).toEqual({ ranIn: null, readKey: null });
        expect(await response?.allHeaders(), address).toMatchObject({
          'content-type': 'image/svg+xml',
          'x-content-type-options': 'nosniff',
          'content-security-policy': expect.stringContaining('sandbox'),
        });
        await page.close();
      }
    } finally {
      await keyed.close();
    }
  });

  test('the annotation viewer shows it, and its image opened as a page runs nothing in Tower', async ({ page, request }) => {
    const ws = makeWorkspace({ 'evil.svg': SCRIPTED_SVG, 'pic.png': PNG });
    await page.goto(`${ws.url}api/annotate/${await openFileTab(request, ws, 'evil.svg')}/`);
    const src = await shownImageSource(page, '#image-display');
    expect(await scriptOutcome(page), 'the viewer itself').toEqual({ ranIn: null, readKey: null });
    await expectOpenedAsPageRunsNothingInTower(page, src);

    // Any other picture is still shown from an object URL.
    await page.goto(`${ws.url}api/annotate/${await openFileTab(request, ws, 'pic.png')}/`);
    expect(await shownImageSource(page, '#image-display')).toMatch(/^blob:/);
  });

  test('the Decisions tab shows it, its image opened as a page runs nothing in Tower, and full size shows it on a page with no script', async ({ page }) => {
    const ws = makeWorkspace({
      'codev/state/evil.svg': SCRIPTED_SVG,
      'codev/state/pending-decisions.md': [
        '# Pending owner decisions — all architects (hub: main)',
        '',
        '_Status: 1 open — main-1. Written 9:50 pm (e2e fixture)._',
        '',
        '## Open',
        '',
        '### main-1 · 2026-12-04 9:38 pm PT · Ship the layout?',
        '',
        '- **Picture:** ![Scripted layout](evil.svg)',
        '',
        '**Your word:** `accept` / `hold`',
        '',
      ].join('\n'),
    });
    // Issue #2156: Tower serves decisions only for a running workspace.
    await startWorkspace(ws.url);
    await page.goto(ws.url);
    const decisionsTab = page.getByRole('tab', { name: /Decisions/ });
    await expect(decisionsTab).toBeVisible({ timeout: 15_000 });
    await decisionsTab.click();
    const selector = 'img[alt="Scripted layout"]';
    const src = await shownImageSource(page, selector);
    expect(await scriptOutcome(page), 'the dashboard itself').toEqual({ ranIn: null, readKey: null });
    await expectOpenedAsPageRunsNothingInTower(page, src);

    // Full size: a page of the dashboard's own, holding only an <img> of the SVG's data: URL.
    const fullSize = page.context().waitForEvent('page');
    await page.locator(selector).click();
    const full = await fullSize;
    await full.waitForLoadState('load');
    expect(await full.locator('script').count()).toBe(0);
    expect(await full.locator('img').getAttribute('src')).toBe(src);
    expect(await shownImageSource(full, 'img')).toBe(src);
    expect(await scriptOutcome(full), 'the full-size page').toEqual({ ranIn: null, readKey: null });
    await full.close();
  });

  test('the 3D viewer never gives a 3MF texture a type that runs script', async ({ page, request }) => {
    const { zipSync, strToU8 } = await import('../../../../templates/vendor/three-fflate.module.js');
    const MODEL = 'http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel';
    const TEXTURE = 'http://schemas.microsoft.com/3dmanufacturing/2013/01/3dtexture';
    const threeMf = zipSync({
      '_rels/.rels': strToU8(`<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="${MODEL}"/></Relationships>`),
      '3D/_rels/3dmodel.model.rels': strToU8(`<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/Textures/evil.svg" Id="tex0" Type="${TEXTURE}"/></Relationships>`),
      '3D/Textures/evil.svg': strToU8(SCRIPTED_SVG),
      // One textured triangle whose texture claims to be an SVG.
      '3D/3dmodel.model': strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:m="http://schemas.microsoft.com/3dmanufacturing/material/2015/02">
  <resources>
    <m:texture2d id="1" path="/3D/Textures/evil.svg" contenttype="image/svg+xml"/>
    <m:texture2dgroup id="2" texid="1"><m:tex2coord u="0" v="0"/><m:tex2coord u="1" v="0"/><m:tex2coord u="0" v="1"/></m:texture2dgroup>
    <object id="3" type="model" pid="2" pindex="0">
      <mesh>
        <vertices><vertex x="0" y="0" z="0"/><vertex x="10" y="0" z="0"/><vertex x="0" y="10" z="0"/></vertices>
        <triangles><triangle v1="0" v2="1" v3="2" pid="2" p1="0" p2="1" p3="2"/></triangles>
      </mesh>
    </object>
  </resources>
  <build><item objectid="3"/></build>
</model>`),
    });
    const ws = makeWorkspace({ 'model.3mf': threeMf });
    // Every object URL the viewer makes, by type.
    await page.addInitScript(() => {
      const made: string[] = [];
      (window as Window & { __objectUrlTypes?: string[] }).__objectUrlTypes = made;
      const create = URL.createObjectURL.bind(URL);
      URL.createObjectURL = (object: Blob | MediaSource) => {
        made.push(object instanceof Blob ? object.type : 'media-source');
        return create(object);
      };
    });
    await page.goto(`${ws.url}api/annotate/${await openFileTab(request, ws, 'model.3mf')}/`);
    // The loader's own unzip worker code is an object URL too (text/javascript); the images are the
    // workspace's bytes.
    const imageTypes = () => page.evaluate(() =>
      ((window as Window & { __objectUrlTypes?: string[] }).__objectUrlTypes ?? []).filter((type) => !type.endsWith('/javascript')));
    await expect.poll(imageTypes, { message: 'the viewer loads the texture', timeout: 15_000 }).not.toEqual([]);
    expect(await imageTypes()).toEqual(['image/png']);
    await expect(page.locator('#info')).toContainText('1 triangles');
  });
});
