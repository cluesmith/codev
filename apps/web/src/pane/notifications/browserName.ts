/**
 * Spec 2296: what to call this browser, for a person to read: "Chrome on Mac". It decides nothing: whether a
 * browser can show a notification is found by trying, never by its name.
 */

/** The browsers that say they are another one too come before the one they name. */
const BROWSERS: ReadonlyArray<[RegExp, string]> = [
  [/\bEdg(e|A|iOS)?\//, 'Edge'],
  [/\b(OPR|OPiOS|OPT)\//, 'Opera'],
  [/\bSamsungBrowser\//, 'Samsung Internet'],
  [/\b(Firefox|FxiOS)\//, 'Firefox'],
  [/\b(Chrome|CriOS|HeadlessChrome)\//, 'Chrome'],
  [/\bVersion\/[\d.]+.*\bSafari\//, 'Safari'],
];

const SYSTEMS: ReadonlyArray<[RegExp, string]> = [
  [/\biPhone\b/, 'iPhone'],
  [/\biPad\b/, 'iPad'],
  [/\bAndroid\b/, 'Android'],
  [/\bCrOS\b/, 'ChromeOS'],
  [/\bWindows\b/, 'Windows'],
  [/\bMacintosh\b/, 'Mac'],
  [/\bLinux\b/, 'Linux'],
];

function named(names: ReadonlyArray<[RegExp, string]>, userAgent: string): string | null {
  return names.find(([pattern]) => pattern.test(userAgent))?.[1] ?? null;
}

/** An iPad calls itself a Mac; only its touch screen tells them apart. */
export function browserName({ userAgent, maxTouchPoints }: { userAgent: string; maxTouchPoints: number }): string {
  const browser = named(BROWSERS, userAgent) ?? 'A browser';
  const said = named(SYSTEMS, userAgent);
  const system = said === 'Mac' && maxTouchPoints > 1 ? 'iPad' : said;
  return system === null ? browser : `${browser} on ${system}`;
}
