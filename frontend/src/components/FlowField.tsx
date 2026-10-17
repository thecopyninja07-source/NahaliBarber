'use client';

/**
 * FlowField — the living backdrop of the auth brand panels.
 *
 * A hundred-plus autonomous particles advected through a smooth
 * pseudo-noise velocity field, drawn as short fading trails on a canvas
 * that never fully clears — which is what makes them read as flowing
 * silk rather than wandering dots. The pointer injects a local swirl, so
 * the field visibly reacts to you. The loop suspends whenever the canvas
 * is off screen or the tab is hidden, and reduced-motion users get none
 * of it.
 */

import { useEffect, useRef } from 'react';

// The panels are the brand's warm-black stage in BOTH themes, so the field is
// lit brass with cream glints for depth; `light` is the deep-brass pair for a
// field that ever has to sit on a cream ground.
const PALETTES = {
  dark: ['rgba(212, 184, 94, 0.5)', 'rgba(255, 245, 225, 0.3)', 'rgba(184, 146, 78, 0.45)'],
  light: ['rgba(184, 146, 78, 0.5)', 'rgba(168, 128, 47, 0.35)', 'rgba(200, 164, 92, 0.5)'],
};

export default function FlowField({
  className = '',
  onDark = false,
}: {
  className?: string;
  /** Re-ink the veil for a permanently-dark surface (the auth brand panel). */
  onDark?: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const ctx = canvas.getContext('2d', { willReadFrequently: false });
    if (!ctx) return;

    let w = 0;
    let h = 0;
    let particles: Array<{ x: number; y: number; hue: number; speed: number }> = [];
    let raf = 0;
    let running = false;
    let t = Math.random() * 1000;
    let dark = document.documentElement.classList.contains('dark');
    const pointer = { x: -9999, y: -9999, active: false };

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = rect.width;
      h = rect.height;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const count = Math.round(Math.min(200, Math.max(60, (w * h) / 9500)));
      particles = Array.from({ length: count }, () => ({
        x: Math.random() * w,
        y: Math.random() * h,
        hue: Math.floor(Math.random() * 3),
        speed: 0.6 + Math.random() * 0.9,
      }));
      ctx.clearRect(0, 0, w, h);
    };

    // Field value: layered sines at incommensurate frequencies. Cheap,
    // smooth, and non-repeating on any human timescale — a hand-rolled
    // stand-in for simplex noise.
    const angleAt = (x: number, y: number) =>
      Math.sin(x * 0.0016 + t * 0.9) * 1.7 +
      Math.cos(y * 0.0021 - t * 0.6) * 1.9 +
      Math.sin((x + y) * 0.0011 + t * 0.35) * 1.2;

    const step = () => {
      raf = 0;
      if (!running) return;
      t += 0.0035;

      // Fade the previous frame instead of clearing: every dot leaves a
      // short comet trail. destination-out erases alpha only, so the fade
      // is theme-independent.
      ctx.globalCompositeOperation = 'destination-out';
      ctx.fillStyle = 'rgba(0, 0, 0, 0.055)';
      ctx.fillRect(0, 0, w, h);
      ctx.globalCompositeOperation = 'source-over';

      // `onDark` wins over the document theme: the auth panels stay the warm
      // black stage in light mode too, and the deep light-mode brass would
      // sink into it.
      const palette = dark || onDark ? PALETTES.dark : PALETTES.light;
      for (const p of particles) {
        const a = angleAt(p.x, p.y);
        let vx = Math.cos(a) * p.speed;
        let vy = Math.sin(a) * p.speed * 0.7;

        if (pointer.active) {
          const dx = p.x - pointer.x;
          const dy = p.y - pointer.y;
          const d2 = dx * dx + dy * dy;
          if (d2 < 32400 && d2 > 1) {
            // 180px radius: a swirl plus a gentle outward push.
            const d = Math.sqrt(d2);
            const f = (1 - d / 180) * 1.6;
            vx += (-dy / d) * f + (dx / d) * f * 0.35;
            vy += (dx / d) * f + (dy / d) * f * 0.35;
          }
        }

        p.x += vx;
        p.y += vy;
        if (p.x < -8) p.x = w + 8; else if (p.x > w + 8) p.x = -8;
        if (p.y < -8) p.y = h + 8; else if (p.y > h + 8) p.y = -8;

        ctx.fillStyle = palette[p.hue];
        ctx.fillRect(p.x, p.y, 1.4, 1.4);
      }

      raf = requestAnimationFrame(step);
    };

    const start = () => {
      if (!running) {
        running = true;
        raf = requestAnimationFrame(step);
      }
    };
    const stop = () => {
      running = false;
      if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
    };

    // Off-screen or hidden tab → suspend; back → resume. IntersectionObserver
    // owns visibility; visibilitychange owns the tab state.
    let ioVisible = true;
    const sync = () => {
      if (ioVisible && !document.hidden) start();
      else stop();
    };

    const io = new IntersectionObserver(([entry]) => {
      ioVisible = !!entry?.isIntersecting;
      sync();
    });
    io.observe(canvas);
    document.addEventListener('visibilitychange', sync);

    const ro = new ResizeObserver(() => resize());
    ro.observe(canvas);
    resize();

    // Theme flips re-ink the particles without a restart.
    const themeWatch = new MutationObserver(() => {
      dark = document.documentElement.classList.contains('dark');
    });
    themeWatch.observe(document.documentElement, { attributeFilter: ['class'] });

    // Pointer swirl — rAF-throttled, canvas-local coordinates.
    let pending: { x: number; y: number } | null = null;
    let ptrRaf = 0;
    const applyPtr = () => {
      ptrRaf = 0;
      if (!pending) return;
      const rect = canvas.getBoundingClientRect();
      pointer.x = pending.x - rect.left;
      pointer.y = pending.y - rect.top;
      pointer.active = pointer.y > -60 && pointer.y < rect.height + 60;
    };
    const onMove = (e: PointerEvent) => {
      pending = { x: e.clientX, y: e.clientY };
      if (!ptrRaf) ptrRaf = requestAnimationFrame(applyPtr);
    };
    const onLeave = () => {
      pointer.active = false;
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    document.documentElement.addEventListener('pointerleave', onLeave);

    if (!document.hidden) start();

    return () => {
      stop();
      io.disconnect();
      ro.disconnect();
      themeWatch.disconnect();
      document.removeEventListener('visibilitychange', sync);
      window.removeEventListener('pointermove', onMove);
      document.documentElement.removeEventListener('pointerleave', onLeave);
      if (ptrRaf) cancelAnimationFrame(ptrRaf);
    };
  }, [canvasRef, onDark]);

  return (
    <div className={`flow-field ${onDark ? 'flow-field--onDark' : ''} ${className}`} aria-hidden="true">
      <canvas ref={canvasRef} />
    </div>
  );
}
