'use client';

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';

type MenuPosition = {
  top: number;
  left: number;
  maxHeight: number;
};

/**
 * Viewport-aware dropdown menu rendered in a fixed `document.body` portal so
 * overflow-clipped containers and narrow laptop viewports (1366/1440px) never
 * cut off the menu horizontally or vertically.
 */
export function KycActionMenu({
  label = 'More',
  ariaLabel,
  align = 'auto',
  buttonClassName = 'btn ghost sm',
  children,
}: {
  label?: string;
  ariaLabel?: string;
  align?: 'auto' | 'left' | 'right';
  buttonClassName?: string;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<MenuPosition | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const close = useCallback(() => {
    setOpen(false);
    setPos(null);
  }, []);

  const computePosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger || typeof window === 'undefined') return;

    const triggerRect = trigger.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const margin = 8;
    const gap = 6;

    const menuEl = menuRef.current;
    const menuWidth = Math.min(menuEl?.offsetWidth || 220, vw - margin * 2);
    const naturalHeight = menuEl?.scrollHeight || 320;

    let preferredLeft: number;
    if (align === 'right') {
      preferredLeft = triggerRect.right - menuWidth;
    } else if (align === 'left') {
      preferredLeft = triggerRect.left;
    } else {
      const inRightHalf = triggerRect.left + triggerRect.width / 2 > vw / 2;
      preferredLeft =
        inRightHalf && triggerRect.right - menuWidth >= margin
          ? triggerRect.right - menuWidth
          : triggerRect.left;
    }

    const left = Math.max(margin, Math.min(preferredLeft, vw - menuWidth - margin));

    const spaceBelow = vh - triggerRect.bottom - gap - margin;
    const spaceAbove = triggerRect.top - gap - margin;
    const openBelow =
      spaceBelow >= Math.min(naturalHeight, 220) || spaceBelow >= spaceAbove;

    let top: number;
    let maxHeight: number;
    if (openBelow) {
      maxHeight = Math.max(140, spaceBelow);
      top = Math.min(triggerRect.bottom + gap, vh - margin - Math.min(naturalHeight, maxHeight));
    } else {
      maxHeight = Math.max(140, spaceAbove);
      const renderedHeight = Math.min(naturalHeight, maxHeight);
      top = Math.max(margin, triggerRect.top - gap - renderedHeight);
    }

    setPos({ top, left, maxHeight });
  }, [align]);

  useLayoutEffect(() => {
    if (!open) return;
    computePosition();
    const raf = window.requestAnimationFrame(computePosition);
    return () => window.cancelAnimationFrame(raf);
  }, [open, computePosition]);

  useEffect(() => {
    if (!open) return;
    const handleViewportChange = () => computePosition();
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target)) return;
      if (menuRef.current?.contains(target)) return;
      close();
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };

    window.addEventListener('resize', handleViewportChange);
    window.addEventListener('scroll', handleViewportChange, true);
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('resize', handleViewportChange);
      window.removeEventListener('scroll', handleViewportChange, true);
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, close, computePosition]);

  return (
    <div className="kyc-menu-wrap">
      <button
        ref={triggerRef}
        className={buttonClassName}
        type="button"
        aria-label={ariaLabel ?? label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        {label}
      </button>
      {open && typeof document !== 'undefined'
        ? createPortal(
            <div
              ref={menuRef}
              className="kyc-pop kyc-pop-portal"
              role="menu"
              style={
                pos
                  ? {
                      top: pos.top,
                      left: pos.left,
                      maxHeight: pos.maxHeight,
                      visibility: 'visible',
                    }
                  : { top: 0, left: 0, visibility: 'hidden' }
              }
            >
              {children(close)}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
