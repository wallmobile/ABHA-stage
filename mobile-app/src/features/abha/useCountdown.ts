import { useEffect, useState } from 'react';
import { secondsUntil } from './rules';

/** Seconds left until `iso`, ticking once a second (the resend wait). */
export function useCountdown(iso: string | null | undefined): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return iso ? secondsUntil(iso, now) : 0;
}
