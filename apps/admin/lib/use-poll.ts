import { useEffect, useRef } from 'react';

/** Runs `load` now, then every `ms` while the browser tab is visible. */
export function usePoll(load: () => void, ms: number) {
  const latest = useRef(load);
  latest.current = load;
  useEffect(() => {
    const run = () => {
      if (document.visibilityState === 'visible') latest.current();
    };
    latest.current();
    const t = setInterval(run, ms);
    document.addEventListener('visibilitychange', run);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', run);
    };
  }, [ms]);
}
