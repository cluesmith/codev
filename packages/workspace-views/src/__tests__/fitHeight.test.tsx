/**
 * The question, request and reply boxes fit their height to what they show (`useFitHeight`). A box
 * drawn while hidden, as on the Tower page in a panel behind another tab, has nothing to measure; it is
 * measured again when it is shown, so it is never left with no height (found in Spec 2269's browser
 * run, where the request form and a lone item's question box were drawn hidden).
 *
 * jsdom lays nothing out, so each test says what the browser would measure: the box's width and the
 * height its words or hint need.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { useFitHeight } from '../components/decisions/AskForm.js';

class StubResizeObserver {
  static made: StubResizeObserver[] = [];
  observed: Element[] = [];
  disconnected = false;
  constructor(private readonly callback: ResizeObserverCallback) {
    StubResizeObserver.made.push(this);
  }
  observe(target: Element): void {
    this.observed.push(target);
  }
  unobserve(): void {}
  disconnect(): void {
    this.disconnected = true;
  }
  /** As the browser does after the box's size changed. */
  notify(): void {
    this.callback([], this as unknown as ResizeObserver);
  }
}

/** What the browser would measure of every text box. */
const layout = { width: 0, content: 0 };
let frames: Map<number, FrameRequestCallback>;
let nextFrame = 1;

function runFrames(): void {
  const due = [...frames.values()];
  frames.clear();
  for (const callback of due) callback(0);
}

function Box({ text }: { text: string }) {
  const ref = useFitHeight(text, true);
  return <textarea ref={ref} value={text} readOnly aria-label="box" />;
}

function box(): HTMLTextAreaElement {
  return screen.getByRole('textbox', { name: 'box' }) as HTMLTextAreaElement;
}

beforeEach(() => {
  layout.width = 0;
  layout.content = 0;
  frames = new Map();
  StubResizeObserver.made = [];
  Object.defineProperty(HTMLTextAreaElement.prototype, 'clientWidth', { configurable: true, get: () => layout.width });
  Object.defineProperty(HTMLTextAreaElement.prototype, 'scrollHeight', { configurable: true, get: () => layout.content });
  vi.stubGlobal('ResizeObserver', StubResizeObserver);
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    const id = nextFrame++;
    frames.set(id, callback);
    return id;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete (HTMLTextAreaElement.prototype as { clientWidth?: number }).clientWidth;
  delete (HTMLTextAreaElement.prototype as { scrollHeight?: number }).scrollHeight;
});

describe('useFitHeight', () => {
  it('fits a box drawn while hidden once it is shown, a frame after its width changes', () => {
    render(<Box text="" />);
    expect(box().style.height).toBe('');

    layout.width = 320;
    layout.content = 38;
    const [observer] = StubResizeObserver.made;
    expect(observer.observed).toEqual([box()]);
    observer.notify();
    // Not inside the observer's callback: the next frame.
    expect(box().style.height).toBe('');
    runFrames();
    expect(box().style.height).toBe('38px');
  });

  it('hidden after it was fitted, it keeps its height, and is not measured when shown again as wide', () => {
    layout.width = 320;
    layout.content = 38;
    render(<Box text="" />);
    const [observer] = StubResizeObserver.made;

    // Hidden, the browser measures nothing, whether it is the box or the window that says so.
    layout.width = 0;
    layout.content = 0;
    observer.notify();
    expect(frames.size).toBe(0);
    window.dispatchEvent(new Event('resize'));
    expect(box().style.height).toBe('38px');

    layout.width = 320;
    layout.content = 38;
    observer.notify();
    expect(frames.size).toBe(0);
    expect(box().style.height).toBe('38px');
  });

  it('shown again at another width, or with other text, it is measured again', () => {
    layout.width = 320;
    layout.content = 38;
    const { rerender } = render(<Box text="" />);
    layout.width = 0;
    layout.content = 0;
    StubResizeObserver.made[0].notify();
    layout.width = 200;
    layout.content = 60;
    StubResizeObserver.made[0].notify();
    runFrames();
    expect(box().style.height).toBe('60px');

    layout.width = 0;
    layout.content = 0;
    rerender(<Box text="two lines" />);
    expect(box().style.height).toBe('60px');
    layout.width = 200;
    layout.content = 82;
    StubResizeObserver.made.at(-1)!.notify();
    runFrames();
    expect(box().style.height).toBe('82px');
  });

  it('does not measure again when only its height changed, as its own fit changes it', () => {
    layout.width = 320;
    layout.content = 38;
    render(<Box text="" />);
    expect(box().style.height).toBe('38px');

    layout.content = 60;
    StubResizeObserver.made[0].notify();
    expect(frames.size).toBe(0);
    expect(box().style.height).toBe('38px');
  });

  it('unmounted, it stops observing and drops a fit still waiting for its frame', () => {
    render(<Box text="" />);
    layout.width = 320;
    const [observer] = StubResizeObserver.made;
    observer.notify();
    expect(frames.size).toBe(1);

    cleanup();
    expect(observer.disconnected).toBe(true);
    expect(frames.size).toBe(0);
  });

  it('where the browser has no ResizeObserver, it still fits when the window is resized', () => {
    vi.stubGlobal('ResizeObserver', undefined);
    render(<Box text="" />);
    expect(box().style.height).toBe('');

    layout.width = 320;
    layout.content = 38;
    window.dispatchEvent(new Event('resize'));
    expect(box().style.height).toBe('38px');
  });
});
