'use client';

/**
 * CursorGlow — a huge, very soft radial light that leans toward the
 * pointer. Rendered once per page at the root level; `document.body`
 * carries the CSS variables (`--glow-x/y/o`), so any descendant can paint
 * with them and React never re-renders on pointer movement.
 *
 * The light is deliberately slower than the pointer (lerp) — that lag is
 * what makes it read as a lamp being carried, not a cursor trail. Fine
 * pointers and motion-safe users only; hidden otherwise.
 */

import { useEffect, useRef } from 'react';

export default function CursorGlow() {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!window.matchMedia('(pointer: fine)').matches) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    // rAF-gated targets so a burst of pointermove events costs one probe.
    let tx = 0;
    let ty = 0;
    let x = 0;
    let y = 0;
    let raf = 0;

    const step = () => {
      raf = 0;
      x += (tx - x) * 0.08;
      y += (ty - y) * 0.08;
      el.style.setProperty('--glow-x', `${x.toFixed(1)}px`);
      el.style.setProperty('--glow-y', `${y.toFixed(1)}px`);
      el.style.setProperty('--glow-o', '1');
      if (Math.abs(tx - x) > 0.5 || Math.abs(ty - y) > 0.5) {
        raf = requestAnimationFrame(step);
      }
    };

    const onMove = (e: PointerEvent) => {
      tx = e.clientX;
      ty = e.clientY;
      if (!raf) raf = requestAnimationFrame(step);
    };
    const onLeave = () => {
      el.style.setProperty('--glow-o', '0');
    };

    window.addEventListener('pointermove', onMove, { passive: true });
    document.documentElement.addEventListener('pointerleave', onLeave);
    return () => {
      window.removeEventListener('pointermove', onMove);
      document.documentElement.removeEventListener('pointerleave', onLeave);
      if (raf) cancelAnimationFrame(raf);
    };
  }, []);

  return (
    <div
      ref={ref}
      aria-hidden="true"
      className="cursor-glow"
      style={{ '--glow-x': '50vw', '--glow-y': '40vh', '--glow-o': 0 } as React.CSSProperties}
    />
  );
}
