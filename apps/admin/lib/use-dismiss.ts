'use client';

import { useEffect, useRef, type RefObject } from 'react';
import { usePathname } from 'next/navigation';

/**
 * Closes a dropdown on a press outside it, on Escape and on a page change.
 * `ref` must wrap both the button that opens it and the dropdown itself.
 */
export function useDismiss(ref: RefObject<Element | null>, open: boolean, close: () => void) {
  const latest = useRef(close);
  latest.current = close;
  const pathname = usePathname();

  useEffect(() => {
    if (!open) return;
    function onPointerDown(e: PointerEvent) {
      if (!ref.current?.contains(e.target as Node)) latest.current();
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') latest.current();
    }
    // Capture phase: elements that stop propagation must not keep a menu open.
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [ref, open]);

  useEffect(() => {
    latest.current();
  }, [pathname]);
}
