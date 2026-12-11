/**
 * Spec 2202: a window's label comes from a fixed list, never from the User-Agent's text.
 */

import { describe, it, expect } from 'vitest';
import { viewerKindFromSocket, viewerLabel, isViewerKind } from '../viewer-label.js';

const UA = {
  chromeMac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  safariIphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  chromeIphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1',
  safariMac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
  firefoxLinux: 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0',
  edgeWindows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
  chromeAndroid: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  ipad: 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  headlessLinux: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.6778.33 Safari/537.36',
};

describe('viewerLabel', () => {
  it.each([
    [UA.chromeMac, 'Chrome on macOS'],
    [UA.safariIphone, 'Safari on iPhone'],
    [UA.chromeIphone, 'Chrome on iPhone'],
    [UA.safariMac, 'Safari on macOS'],
    [UA.firefoxLinux, 'Firefox on Linux'],
    [UA.edgeWindows, 'Edge on Windows'],
    [UA.chromeAndroid, 'Chrome on Android'],
    [UA.ipad, 'Safari on iPad'],
    [UA.headlessLinux, 'Chrome on Linux'],
  ])('names a dashboard window from its User-Agent', (ua, label) => {
    expect(viewerLabel('dashboard', ua)).toBe(label);
  });

  it('says "Browser" when it cannot tell', () => {
    expect(viewerLabel('dashboard', undefined)).toBe('Browser');
    expect(viewerLabel('dashboard', '')).toBe('Browser');
    expect(viewerLabel('dashboard', 'curl/8.4.0')).toBe('Browser');
  });

  it('never copies text from the User-Agent', () => {
    const hostile = `Chrome/1 <script>alert(1)</script> "quoted" ${'x'.repeat(5000)}`;
    expect(viewerLabel('dashboard', hostile)).toBe('Chrome');
  });

  it('names the other kinds without reading the User-Agent', () => {
    expect(viewerLabel('vscode', UA.chromeMac)).toBe('VS Code');
    expect(viewerLabel('attach', undefined)).toBe('afx attach');
    expect(viewerLabel('other', UA.chromeMac)).toBe('Window');
  });
});

describe('viewerKindFromSocket', () => {
  it('takes the kind the window names', () => {
    expect(viewerKindFromSocket('dashboard', undefined)).toBe('dashboard');
    expect(viewerKindFromSocket('vscode', 'http://localhost:4100')).toBe('vscode');
  });

  it('without a kind, a browser (Origin header) is the dashboard and anything else other', () => {
    expect(viewerKindFromSocket(null, 'http://localhost:4100')).toBe('dashboard');
    expect(viewerKindFromSocket(null, undefined)).toBe('other');
  });

  it('does not let a socket claim to be afx attach or something unknown', () => {
    expect(viewerKindFromSocket('attach', undefined)).toBe('other');
    expect(viewerKindFromSocket('evil', 'http://x')).toBe('dashboard');
  });

  it('isViewerKind', () => {
    expect(isViewerKind('attach')).toBe(true);
    expect(isViewerKind('nope')).toBe(false);
    expect(isViewerKind(3)).toBe(false);
  });
});
