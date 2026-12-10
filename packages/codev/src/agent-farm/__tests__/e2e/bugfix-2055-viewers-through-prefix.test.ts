/**
 * Bugfix #2055, end to end: Tower's file viewers served under Codev Cloud's path prefix, through the
 * stand-in for the cloud's browser proxy (`prefix-stand-in.ts`), whose content policy is the cloud's
 * for a proxied Tower page: `blob:` allowed for images, media and frames, `object-src 'none'`, and no
 * `blob:` worker.
 *
 * Each viewer fetches its file with the key header and shows it from a `blob:` URL. Through the
 * stand-in, an image, a video, a PDF, an STL model and a textured 3MF model each render, with no
 * content the policy refuses; the PDF in a frame, which `frame-src` governs, where an `<embed>`
 * (`object-src`) was refused whatever its URL. Directly from Tower, with no policy, the PDF renders
 * as before. Under a policy that still refuses `blob:` (the cloud's before #2055), each refused
 * viewer says the browser did not show the file, never that the file may be corrupted; a PDF that
 * cannot be fetched says it failed to load.
 *
 * The full Chromium runs this suite (`channel: 'chromium'`): the headless shell has no PDF viewer.
 *
 * Isolation, as the workspace SVG suite: a throwaway Tower (TOWER_TEST_PORT, never 4100, with its
 * own state and socket dirs, enforced by its config) and throwaway `mkdtemp` workspaces outside the
 * repository, removed afterwards. No workspace is started.
 *
 * Run:
 *   TOWER_TEST_PORT=14101 CODEV_AGENT_FARM_DIR="$(mktemp -d)" SHELLPER_SOCKET_DIR="$(mktemp -d)" \
 *     npx playwright test --config playwright.decisions.config.ts bugfix-2055
 */

import { test, expect } from './tower-auth.js';
import type { APIRequestContext, Browser, Page } from '@playwright/test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { CLOUD_CSP, startPrefixStandIn, type PrefixStandIn } from './prefix-stand-in.js';

const TOWER_PORT = process.env.TOWER_TEST_PORT;
if (!TOWER_PORT || TOWER_PORT === '4100') {
  throw new Error('TOWER_TEST_PORT must be set to a throwaway Tower port (not 4100, the live Tower) for the file viewer suite.');
}
const TOWER_URL = `http://localhost:${TOWER_PORT}`;
const REPO_ROOT = resolve(import.meta.dirname, '../../../../../../');

/** The cloud's policy for a proxied Tower page before #2055: no `blob:` for anything. */
const REFUSING_CSP = CLOUD_CSP.replace(/ blob:/g, '');

/** What a viewer says when the browser refused its content. */
const REFUSED = 'The browser did not show this file.';

test.use({ channel: 'chromium' });

/** A 4×3 PNG, solid blue. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAIAAAA7ljmRAAAAEklEQVR4nGNgYPiPhBgYGBgYAAAoAAH/ARpjswAAAABJRU5ErkJggg==',
  'base64',
);

/** A one-page PDF: a title and a large red rectangle, which a screenshot can find. */
function onePagePdf(): Buffer {
  const content = 'BT /F1 28 Tf 72 700 Td (Quarterly figures) Tj ET\n0.85 0.1 0.1 rg 72 300 468 340 re f\n';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}endstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

/** An ASCII STL tetrahedron: four triangles. */
const STL = `solid bracket
${[
    ['0 0 0', '10 0 0', '0 10 0'],
    ['0 0 0', '0 10 0', '0 0 10'],
    ['0 0 0', '0 0 10', '10 0 0'],
    ['10 0 0', '0 0 10', '0 10 0'],
  ].map(([a, b, c]) => `  facet normal 0 0 0\n    outer loop\n      vertex ${a}\n      vertex ${b}\n      vertex ${c}\n    endloop\n  endfacet`).join('\n')}
endsolid bracket
`;

/** A 3MF holding one triangle textured with {@link PNG}: the loader unzips it and shows the texture from a `blob:` URL. */
async function texturedThreeMf(): Promise<Uint8Array> {
  const { zipSync, strToU8 } = await import('../../../../templates/vendor/three-fflate.module.js');
  const MODEL = 'http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel';
  const TEXTURE = 'http://schemas.microsoft.com/3dmanufacturing/2013/01/3dtexture';
  return zipSync({
    '_rels/.rels': strToU8(`<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="${MODEL}"/></Relationships>`),
    '3D/_rels/3dmodel.model.rels': strToU8(`<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/Textures/tile.png" Id="tex0" Type="${TEXTURE}"/></Relationships>`),
    '3D/Textures/tile.png': new Uint8Array(PNG),
    '3D/3dmodel.model': strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:m="http://schemas.microsoft.com/3dmanufacturing/material/2015/02">
  <resources>
    <m:texture2d id="1" path="/3D/Textures/tile.png" contenttype="image/png"/>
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
}

/** A short WebM, recorded by the browser from a canvas, so the suite carries no video file. */
async function recordedWebm(browser: Browser): Promise<Buffer> {
  const page = await browser.newPage();
  try {
    const base64 = await page.evaluate(async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 64;
      canvas.height = 48;
      const context = canvas.getContext('2d')!;
      const recorder = new MediaRecorder(canvas.captureStream(25), { mimeType: 'video/webm' });
      const chunks: Blob[] = [];
      recorder.ondataavailable = (event) => chunks.push(event.data);
      const stopped = new Promise((done) => { recorder.onstop = done; });
      let frame = 0;
      const paint = () => { context.fillStyle = frame++ % 2 ? '#2a6' : '#a26'; context.fillRect(0, 0, 64, 48); };
      paint();
      recorder.start();
      const timer = setInterval(paint, 40);
      await new Promise((done) => setTimeout(done, 500));
      clearInterval(timer);
      recorder.stop();
      await stopped;
      const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
      let binary = '';
      for (const byte of bytes) binary += String.fromCharCode(byte);
      return btoa(binary);
    });
    return Buffer.from(base64, 'base64');
  } finally {
    await page.close();
  }
}

interface Workspace {
  root: string;
  /** The workspace's path segment: `workspace/<enc>/`. */
  segment: string;
}

const workspaces: string[] = [];

/** A throwaway workspace in the OS temp dir holding `files` (workspace-relative path → content). */
function makeWorkspace(files: Record<string, string | Uint8Array>): Workspace {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'viewer-e2e-')));
  workspaces.push(root);
  if (!relative(REPO_ROOT, root).startsWith('..')) {
    throw new Error(`refusing a test workspace inside the repo: ${root}`);
  }
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), content);
  }
  return { root, segment: `workspace/${Buffer.from(root).toString('base64url')}/` };
}

/** Open `file` in a file tab, as the dashboard does, and return the tab's viewer path under the workspace. */
async function openFileTab(request: APIRequestContext, ws: Workspace, file: string): Promise<string> {
  const response = await request.post(`${TOWER_URL}/${ws.segment}api/tabs/file`, { data: { path: file } });
  expect(response.ok(), `file tab for ${file}`).toBe(true);
  return `${ws.segment}api/annotate/${(await response.json()).id as string}/`;
}

/** Record, from the page's first script, every content policy violation and every worker it starts. */
async function watchPage(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const seen = { violations: [] as string[], workers: 0, revokedTypes: [] as string[] };
    (window as unknown as { __seen: typeof seen }).__seen = seen;
    document.addEventListener('securitypolicyviolation', (event) => seen.violations.push(`${event.effectiveDirective} ${event.blockedURI}`));
    const Native = window.Worker;
    window.Worker = class extends Native {
      constructor(url: string | URL, options?: WorkerOptions) {
        seen.workers++;
        super(url, options);
      }
    };
    // The type of each object URL revoked: the 3MF loader revokes a texture's only once it has loaded.
    const types = new Map<string, string>();
    const create = URL.createObjectURL.bind(URL);
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = (object: Blob | MediaSource) => {
      const url = create(object);
      types.set(url, object instanceof Blob ? object.type : 'media-source');
      return url;
    };
    URL.revokeObjectURL = (url: string) => {
      seen.revokedTypes.push(types.get(url) ?? 'unknown');
      revoke(url);
    };
  });
}

interface Seen {
  violations: string[];
  workers: number;
  revokedTypes: string[];
}

async function seen(page: Page): Promise<Seen> {
  return page.evaluate(() => (window as unknown as { __seen: Seen }).__seen);
}

/** The share of `png`'s pixels that are the PDF's red, read by drawing it on a canvas in a blank page. */
async function redShare(browser: Browser, png: Buffer): Promise<number> {
  const page = await browser.newPage();
  try {
    return await page.evaluate(async (base64) => {
      const image = new Image();
      image.src = `data:image/png;base64,${base64}`;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext('2d')!;
      context.drawImage(image, 0, 0);
      const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
      let red = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] > 180 && data[i + 1] < 80 && data[i + 2] < 80) red++;
      }
      return red / (data.length / 4);
    }, png.toString('base64'));
  } finally {
    await page.close();
  }
}

/** The PDF frame shows the page's red rectangle (the viewer renders asynchronously). */
async function expectPdfRendered(page: Page, browser: Browser): Promise<Buffer> {
  const frame = page.locator('#pdf-display');
  await expect(frame).toBeVisible();
  let shot = Buffer.alloc(0);
  await expect.poll(async () => {
    shot = await frame.screenshot();
    return redShare(browser, shot);
  }, { message: 'the PDF renders in its frame', timeout: 20_000 }).toBeGreaterThan(0.05);
  return shot;
}

let STAND_IN: PrefixStandIn;
let REFUSING: PrefixStandIn;
const tabs: Record<string, string> = {};

test.beforeAll(async ({ browser, request }) => {
  const ws = makeWorkspace({
    'site-photo.png': PNG,
    'walkthrough.webm': await recordedWebm(browser),
    'quarterly-figures.pdf': onePagePdf(),
    'bracket.stl': STL,
    'textured-tile.3mf': await texturedThreeMf(),
  });
  for (const file of ['site-photo.png', 'walkthrough.webm', 'quarterly-figures.pdf', 'bracket.stl', 'textured-tile.3mf']) {
    tabs[file] = await openFileTab(request, ws, file);
  }
  STAND_IN = await startPrefixStandIn({ towerPort: Number(TOWER_PORT), tower: 'viewer-tower' });
  REFUSING = await startPrefixStandIn({ towerPort: Number(TOWER_PORT), tower: 'viewer-tower', csp: REFUSING_CSP });
});

test.afterAll(async () => {
  await STAND_IN?.close();
  await REFUSING?.close();
  for (const root of workspaces) rmSync(root, { recursive: true, force: true });
});

test.describe('Bugfix #2055: the file viewers under Codev Cloud\'s path prefix and content policy', () => {
  test('an image tab renders from a blob: URL', async ({ page }) => {
    await watchPage(page);
    await page.goto(`${STAND_IN.base}${tabs['site-photo.png']}`);
    const image = page.locator('#image-display');
    await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth), { message: 'the image is shown' }).toBe(4);
    expect(await image.getAttribute('src')).toMatch(/^blob:/);
    await expect(page.locator('#image-error')).toBeHidden();
    expect((await seen(page)).violations).toEqual([]);
  });

  test('a video tab loads from a blob: URL', async ({ page }) => {
    await watchPage(page);
    await page.goto(`${STAND_IN.base}${tabs['walkthrough.webm']}`);
    const video = page.locator('#video-display');
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState), { message: 'the video has loaded' }).toBeGreaterThanOrEqual(1);
    expect(await video.getAttribute('src')).toMatch(/^blob:/);
    await expect(page.locator('#video-error')).toBeHidden();
    expect((await seen(page)).violations).toEqual([]);
  });

  test('a PDF tab renders in a frame from a blob: URL', async ({ page, browser }, testInfo) => {
    await watchPage(page);
    await page.setViewportSize({ width: 1100, height: 800 });
    await page.goto(`${STAND_IN.base}${tabs['quarterly-figures.pdf']}`);
    await expect(page.locator('#pdf-display')).toHaveAttribute('src', /^blob:/);
    await expectPdfRendered(page, browser);
    await expect(page.locator('#pdf-error')).toBeHidden();
    expect((await seen(page)).violations).toEqual([]);
    // The page's heading is the workspace file's path, which is this machine's.
    await testInfo.attach('pdf-through-prefix', { body: await page.screenshot({ mask: [page.locator('h1.path')] }), contentType: 'image/png' });
  });

  test('a PDF tab renders the same, directly from Tower', async ({ page, browser }) => {
    await watchPage(page);
    await page.goto(`${TOWER_URL}/${tabs['quarterly-figures.pdf']}`);
    await expect(page.locator('#pdf-display')).toHaveAttribute('src', /^blob:/);
    await expectPdfRendered(page, browser);
    expect((await seen(page)).violations).toEqual([]);
  });

  test('an STL tab renders, and the 3D viewer starts no worker', async ({ page }) => {
    await watchPage(page);
    await page.goto(`${STAND_IN.base}${tabs['bracket.stl']}`);
    await expect(page.locator('#info')).toContainText('4 triangles', { timeout: 15_000 });
    await expect(page.locator('#error')).toBeHidden();
    const { violations, workers } = await seen(page);
    expect({ violations, workers }).toEqual({ violations: [], workers: 0 });
  });

  test('a textured 3MF tab renders its texture from a blob: URL, and starts no worker', async ({ page }) => {
    await watchPage(page);
    await page.goto(`${STAND_IN.base}${tabs['textured-tile.3mf']}`);
    await expect(page.locator('#info')).toContainText('1 triangles, 1 object', { timeout: 15_000 });
    await expect.poll(async () => (await seen(page)).revokedTypes, { message: 'the texture loads' }).toContain('image/png');
    await expect(page.locator('#error')).toBeHidden();
    const { violations, workers } = await seen(page);
    expect({ violations, workers }).toEqual({ violations: [], workers: 0 });
  });

  test('a PDF that cannot be fetched says it failed to load', async ({ page }) => {
    await page.route('**/api/pdf?*', (route) => route.fulfill({ status: 500, body: 'gone' }));
    await page.goto(`${STAND_IN.base}${tabs['quarterly-figures.pdf']}`);
    await expect(page.locator('#pdf-error')).toHaveText('Failed to load PDF.');
    await expect(page.locator('#pdf-display')).toBeHidden();
  });

  test('under a policy that refuses blob:, each refused viewer says the browser did not show the file', async ({ page }, testInfo) => {
    for (const [file, error, shown] of [
      ['site-photo.png', '#image-error', '#image-display'],
      ['walkthrough.webm', '#video-error', '#video-display'],
      ['quarterly-figures.pdf', '#pdf-error', '#pdf-display'],
    ] as const) {
      await watchPage(page);
      await page.goto(`${REFUSING.base}${tabs[file]}`);
      await expect(page.locator(error), file).toHaveText(REFUSED);
      await expect(page.locator(shown), file).toBeHidden();
      expect((await seen(page)).violations, file).toEqual([expect.stringMatching(/^(img|media|frame)-src blob/)]);
      await testInfo.attach(`refused-${file}`, { body: await page.screenshot({ mask: [page.locator('h1.path')] }), contentType: 'image/png' });
    }
  });
});
