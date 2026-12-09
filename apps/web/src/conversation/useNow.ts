/** The time, read again once a second while `on` (the state line's and the live card's clocks). */

import { useEffect, useState } from 'react';

export const TICK_MS = 1000;

export function useNow(on: boolean, now: () => number = Date.now): number {
  const [time, setTime] = useState(now);
  useEffect(() => {
    if (!on) return;
    setTime(now());
    const timer = setInterval(() => setTime(now()), TICK_MS);
    return () => clearInterval(timer);
  }, [on, now]);
  return time;
}
