/**
 * Issue #2443: how the decision cards under a root are drawn, measured from computed styles, so that the card
 * on a page's own colours can be held to what the same page drew before it: for each kind of text and edge, the
 * lowest contrast drawn, with the pair that gives it; and the font sizes the cards use.
 *
 * A kind is a role where the role has a colour of its own (the heading, the send button, Ask, the Recommended
 * tag, the box's placeholder, a control's edge), and otherwise the text's colour: text, quiet text, the accent,
 * a link, or a status colour, each read from the page's own tokens.
 */
import type { Locator } from '@playwright/test';

export interface Pair {
  ratio: number;
  fg: string;
  bg: string;
  what: string;
}

export type Pairs = Record<string, Pair>;

/** For each kind of text and edge on the cards under `root` (`article.decisions-card`), the lowest contrast drawn. */
export async function contrastByKind(root: Locator): Promise<Pairs> {
  return root.evaluate((rootEl) => {
    type Rgba = { r: number; g: number; b: number; a: number };
    const parse = (value: string): Rgba | null => {
      const m = /rgba?\(([^)]+)\)/.exec(value);
      if (!m) return null;
      const [r, g, b, a = '1'] = m[1]!.split(/[\s,/]+/).filter(Boolean);
      return { r: Number(r), g: Number(g), b: Number(b), a: Number(a) };
    };
    const over = (top: Rgba, under: Rgba): Rgba => ({
      r: top.r * top.a + under.r * (1 - top.a), g: top.g * top.a + under.g * (1 - top.a), b: top.b * top.a + under.b * (1 - top.a), a: 1,
    });
    const luminance = ({ r, g, b }: Rgba) => {
      const f = (v: number) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const ratio = (a: Rgba, b: Rgba) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi! + 0.05) / (lo! + 0.05); };
    const hex = ({ r, g, b }: Rgba) => `#${[r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
    /** The colour behind an element: its own background and every one under it, down to the first that is opaque. */
    const behind = (el: Element | null): Rgba => {
      const layers: Rgba[] = [];
      for (let e = el; e; e = e.parentElement) {
        const c = parse(getComputedStyle(e).backgroundColor);
        if (c && c.a > 0) { layers.push(c); if (c.a >= 1) break; }
      }
      return layers.reduceRight((under, top) => over(top, under), { r: 255, g: 255, b: 255, a: 1 });
    };
    /** The same, drawn at an element's opacity and its ancestors' over what lies under them. */
    const opacity = (el: Element) => { let o = 1; for (let e: Element | null = el; e; e = e.parentElement) o *= Number(getComputedStyle(e).opacity); return o; };
    const shown = (el: Element) => {
      const r = el.getBoundingClientRect();
      return r.width > 1 && r.height > 1 && getComputedStyle(el).visibility === 'visible' && !el.closest('.decisions-visually-hidden');
    };
    // The page's own colours for text, read as it reads them (with the views' own defaults).
    const token = (value: string) => {
      const probe = document.createElement('span');
      probe.style.color = value;
      rootEl.appendChild(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    };
    const byColor: [string, string][] = [
      [token('var(--codev-wv-fg, #e0e0e0)'), 'text'],
      [token('var(--codev-wv-fg-secondary, #a0a0a0)'), 'quiet text'],
      [token('var(--codev-wv-fg-muted, #666666)'), 'quiet text'],
      [token('var(--codev-wv-accent, #3b82f6)'), 'accent text'],
      [token('var(--codev-wv-link, #60a5fa)'), 'link text'],
      [token('var(--codev-wv-status-active, #22c55e)'), 'status text'],
      [token('var(--codev-wv-status-waiting, #eab308)'), 'status text'],
      [token('var(--codev-wv-status-error, #ef4444)'), 'status text'],
    ];
    /** Inert, whichever way a build says it: `aria-disabled` (keeps the focus) or `disabled`. */
    const inert = (button: Element) => button.getAttribute('aria-disabled') === 'true' || (button as HTMLButtonElement).disabled;
    const kindOf = (el: Element, color: string): string => {
      const send = el.closest('.decisions-submit-btn');
      if (send) return inert(send) && !send.hasAttribute('data-sending') ? 'send, nothing to send' : 'send';
      const ask = el.closest('.decisions-ask-btn');
      if (ask) return inert(ask) ? 'Ask, box empty' : 'Ask';
      if (el.closest('.decisions-badge')) return 'Recommended tag';
      if (el.closest('.decisions-card-question')) return 'heading';
      return byColor.find(([c]) => c === color)?.[1] ?? `other ${color}`;
    };
    const lowest: Record<string, { ratio: number; fg: string; bg: string; what: string }> = {};
    const note = (kind: string, fg: Rgba, bg: Rgba, el: Element) => {
      const r = Math.round(ratio(fg, bg) * 100) / 100;
      if (lowest[kind] && lowest[kind]!.ratio <= r) return;
      const what = `${el.tagName.toLowerCase()}.${[...el.classList].join('.')} "${(el.textContent ?? '').trim().slice(0, 30)}"`;
      lowest[kind] = { ratio: r, fg: hex(fg), bg: hex(bg), what };
    };
    for (const cardEl of rootEl.querySelectorAll('article.decisions-card')) {
      for (const el of [cardEl, ...cardEl.querySelectorAll('*')]) {
        if (!shown(el)) continue;
        const style = getComputedStyle(el);
        const ownText = [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim() !== '');
        if (ownText) {
          const bg = behind(el);
          const fg = parse(style.color)!;
          note(kindOf(el, style.color), over({ ...fg, a: fg.a * opacity(el) }, bg), bg, el);
        }
        if ((el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) && el.placeholder && el.value === '') {
          const bg = behind(el);
          const placeholder = parse(getComputedStyle(el, '::placeholder').color)!;
          note('placeholder', over({ ...placeholder, a: placeholder.a * opacity(el) }, bg), bg, el);
        }
        // A control's edge against what is around it, as drawn.
        const control = el.matches('button, textarea, input:not([type="hidden"]), select') && !el.closest('.decisions-markdown');
        const edge = parse(style.borderLeftColor);
        if (control && style.borderLeftStyle !== 'none' && parseFloat(style.borderLeftWidth) > 0 && edge && edge.a > 0) {
          const around = behind(el.parentElement);
          note('control edge', over({ ...edge, a: edge.a * opacity(el) }, around), around, el);
        }
      }
    }
    return lowest;
  });
}

/** The type of the text on the cards under `root`: each font size in px with every kind of element drawn in it (tag and classes), and each first font family. */
export async function cardType(root: Locator): Promise<{ sizes: Record<string, string[]>; families: string[] }> {
  return root.evaluate((rootEl) => {
    const sizes: Record<string, Set<string>> = {};
    const families = new Set<string>();
    for (const cardEl of rootEl.querySelectorAll('article.decisions-card')) {
      for (const el of [cardEl, ...cardEl.querySelectorAll('*')]) {
        const r = el.getBoundingClientRect();
        if (r.width <= 1 || r.height <= 1 || el.closest('.decisions-visually-hidden')) continue;
        const ownText = [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim() !== '');
        const placeholder = (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) && el.placeholder !== '';
        if (!ownText && !placeholder) continue;
        const style = getComputedStyle(el);
        const size = `${parseFloat(style.fontSize)}`;
        (sizes[size] ??= new Set()).add(`${el.tagName.toLowerCase()}.${[...el.classList].join('.')}`);
        families.add(style.fontFamily.split(',')[0]!.trim().replace(/^["']|["']$/g, '').toLowerCase());
      }
    }
    return { sizes: Object.fromEntries(Object.entries(sizes).map(([size, kinds]) => [size, [...kinds].sort()])), families: [...families].sort() };
  });
}
