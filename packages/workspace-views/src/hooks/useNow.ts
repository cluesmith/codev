import { useEffect, useState } from 'react';

/** How often a shown age is worked out again: an age is told in whole minutes, so it is never long behind. */
const AGE_TICK_MS = 15_000;

/**
 * Spec 2294: the time now, kept current while the component is on the page. For an age in a view that is
 * otherwise drawn again only when what it shows changes.
 */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), AGE_TICK_MS);
    return () => clearInterval(timer);
  }, []);
  return now;
}
