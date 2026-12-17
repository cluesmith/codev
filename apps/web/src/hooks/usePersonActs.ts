import { useEffect, useRef } from 'react';

/**
 * Issue #2409: calls `onAct` whenever the person presses anywhere on the page or types into something
 * on it. Keys that land on the page's body, as when the terminal they were typing in was hidden, choose
 * no place, so they do not count.
 */
export function usePersonActs(onAct: () => void): void {
  const latest = useRef(onAct);
  latest.current = onAct;
  useEffect(() => {
    const acted = (event: Event) => {
      if (event.type === 'keydown' && event.target === document.body) return;
      latest.current();
    };
    document.addEventListener('pointerdown', acted, true);
    document.addEventListener('keydown', acted, true);
    return () => {
      document.removeEventListener('pointerdown', acted, true);
      document.removeEventListener('keydown', acted, true);
    };
  }, []);
}
