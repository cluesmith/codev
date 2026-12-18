/**
 * Issue #2253: what the on-screen keyboard covers of the page, and how far the terminal's window scrolls to
 * show the cursor's line. The page and the terminal against a simulated keyboard are tested in a browser
 * (packages/codev `bugfix-2253-keyboard.test.ts`, apps/web `input.scenarios.ts`).
 */
import { describe, expect, it } from 'vitest';
import { keyboardInset, submitOf } from '../src/lib/visibleArea.js';
import { windowScrollFor } from '../src/lib/keyboardWindow.js';

describe('keyboardInset', () => {
  const page = 844;

  it('is 0 with no keyboard', () => {
    expect(keyboardInset(page, { offsetTop: 0, height: 844, scale: 1 })).toBe(0);
  });

  it('is what the keyboard covers, the page unpanned', () => {
    expect(keyboardInset(page, { offsetTop: 0, height: 544, scale: 1 })).toBe(300);
  });

  it('is less what the browser panned the page by, to 0 when it panned it all', () => {
    expect(keyboardInset(page, { offsetTop: 150, height: 544, scale: 1 })).toBe(150);
    expect(keyboardInset(page, { offsetTop: 300, height: 544, scale: 1 })).toBe(0);
  });

  it('is 0 while the page is pinch-zoomed: the visible area is small because of the zoom, not a keyboard', () => {
    expect(keyboardInset(page, { offsetTop: 100, height: 422, scale: 2 })).toBe(0);
  });

  it('is never negative and is whole pixels', () => {
    expect(keyboardInset(page, { offsetTop: 0, height: 900, scale: 1 })).toBe(0);
    expect(keyboardInset(page, { offsetTop: 0.4, height: 543.3, scale: 1 })).toBe(300);
  });
});

describe('windowScrollFor', () => {
  it('leaves the window at the grid\'s top while the cursor\'s line shows', () => {
    expect(windowScrollFor(17, 500, 300)).toBe(0);
    expect(windowScrollFor(500, 500, 300)).toBe(0);
  });

  it('scrolls so the cursor\'s line ends at the window\'s foot', () => {
    expect(windowScrollFor(616.5, 500, 300)).toBe(117);
  });

  it('never scrolls past the grid\'s end', () => {
    expect(windowScrollFor(900, 500, 300)).toBe(300);
  });
});

describe('submitOf: the control that sends a box, kept in sight with it above the keyboard', () => {
  it("is a form's submit control", () => {
    document.body.innerHTML = '<form><textarea></textarea><button type="button">Other</button><button type="submit">Send</button></form>';
    expect(submitOf(document.querySelector('textarea')!)?.textContent).toBe('Send');
  });

  it("is the views' ruling form's row of buttons, with Ask its architect wherever it wraps (Issue #2439)", () => {
    document.body.innerHTML = '<div class="decisions-form"><textarea></textarea><div class="decisions-form-actions">'
      + '<button type="button" class="decisions-submit-btn">Send my own answer</button>'
      + '<button type="button" class="decisions-ask-btn">Ask its architect</button></div></div>';
    const row = submitOf(document.querySelector('textarea')!);
    expect(row).toBe(document.querySelector('.decisions-form-actions'));
    expect(row?.querySelectorAll('button')).toHaveLength(2);
  });

  it("is none for a box in neither a form nor the views' ruling form", () => {
    document.body.innerHTML = '<div><textarea></textarea><button type="button">Send</button></div>';
    expect(submitOf(document.querySelector('textarea')!)).toBeNull();
  });
});
