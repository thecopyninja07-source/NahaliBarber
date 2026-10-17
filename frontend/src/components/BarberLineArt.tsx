'use client';

/**
 * BarberLineArt — the living backdrop of the landing hero, drawn rather
 * than simulated.
 *
 * Six monoline barber tools (pole, scissors, brush, comb, razor, dryer)
 * are hand-drawn as plain paths in a 100×100 box. Each stroke measures
 * itself and then draws on, holds, unwinds and starts again on its own
 * clock — so the stage is never empty and the marks never fall into
 * lockstep. All of it is CSS `stroke-dashoffset`: there is no canvas and
 * no per-frame JavaScript, only a one-time length measurement.
 *
 * Two gates keep it honest: the strokes freeze whenever the hero is off
 * screen or the tab is hidden (a CSS animation still ticks otherwise),
 * and `globals.css` shows the finished drawing to reduced-motion users.
 */

import { useEffect, useRef, type CSSProperties } from 'react';

type PropName = 'pole' | 'scissors' | 'brush' | 'comb' | 'razor' | 'dryer';

/* Original monoline art — every shape is a path in the same 100×100 box,
   so one renderer can place and draw them at any size. */
const ART: Record<PropName, string[]> = {
  pole: [
    'M40 16 h20 a3 3 0 0 1 3 3 v62 a3 3 0 0 1 -3 3 h-20 a3 3 0 0 1 -3 -3 v-62 a3 3 0 0 1 3 -3 z',
    'M28 24 h44',
    'M28 76 h44',
    'M43 26 L57 40',
    'M43 48 L57 62',
    'M43 70 L55 80',
  ],
  scissors: [
    'M26 32 L60 60',
    'M26 68 L60 40',
    'M60 40 L72 34',
    'M60 60 L72 66',
    'M78 30 a7 7 0 1 1 -0.01 0',
    'M78 70 a7 7 0 1 1 -0.01 0',
    'M44 50 a3 3 0 1 1 -0.01 0',
  ],
  comb: [
    'M18 40 h64 a5 5 0 0 1 0 10 h-64 a5 5 0 0 1 0 -10 z',
    'M26 50 v22',
    'M36 50 v26',
    'M46 50 v22',
    'M56 50 v26',
    'M66 50 v22',
    'M76 50 v24',
  ],
  razor: [
    'M20 44 h34 l10 -6 v24 l-10 -6 h-34 a4 4 0 0 1 0 -12 z',
    'M64 44 l16 -8 a4 4 0 0 1 4 3 l2 12 a4 4 0 0 1 -4 4 l-18 -1',
    'M78 62 a3 3 0 1 1 -0.01 0',
  ],
  brush: [
    'M56 22 h22 a5 5 0 0 1 0 10 h-22 z',
    'M56 32 c-12 4 -16 14 -14 26 h28 c2 -12 -2 -22 -14 -26 z',
    'M38 62 a16 7 0 0 1 32 0 v10 a16 7 0 0 1 -32 0 z',
    'M38 72 a16 7 0 0 0 32 0',
    'M46 20 v-6',
    'M66 20 v-6',
  ],
  dryer: [
    'M26 44 l30 -14 a6 6 0 0 1 8 5 l2 22 a6 6 0 0 1 -8 5 l-30 -14 a4 4 0 0 1 0 -4 z',
    'M66 34 l14 -6 a4 4 0 0 1 5 3 l1 8 a4 4 0 0 1 -5 3 l-14 -4',
    'M34 52 v14 a6 6 0 0 0 6 6 h4',
    'M14 40 l6 -6',
    'M10 50 l8 -2',
    'M14 60 l6 -2',
  ],
};

/* Weighted to the stage edges: the copy column and the live card keep
   their middle ground, and the two centre tools stay the faintest. */
const PLACEMENT: Array<[PropName, number, number, number, number]> = [
  // [tool, top %, left %, size px, tilt deg]
  ['pole', 15, 9, 106, -7],
  ['scissors', 17, 83, 104, 6],
  ['brush', 64, 90, 88, -5],
  ['comb', 88, 58, 84, 5],
  ['razor', 78, 71, 88, 8],
  ['dryer', 41, 47, 78, -6],
];

export default function BarberLineArt({ className = '' }: { className?: string }) {
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;

    // Measure once. A stroke can only draw itself if it knows its own
    // length, and getTotalLength() needs a laid-out element.
    Array.from(root.querySelectorAll<SVGSVGElement>('svg')).forEach((svg, i) => {
      Array.from(svg.querySelectorAll<SVGPathElement>('path')).forEach((path, j) => {
        let len = 400;
        try {
          len = path.getTotalLength();
        } catch {
          /* Not rendered yet — the CSS fallback covers this frame. */
        }
        path.style.setProperty('--len', `${Math.max(len, 1).toFixed(1)}px`);
        // Within one tool the strokes assemble part by part; across tools
        // the clocks are offset so the stage is never empty and never in
        // lockstep. Negative delays start each one mid-flight.
        path.style.setProperty('--dur', `${(12.5 + (i % 4) * 1.8).toFixed(1)}s`);
        path.style.setProperty('--delay', `${(-(i * 2.3) - j * 0.35).toFixed(2)}s`);
      });
    });

    // A CSS animation keeps ticking off screen, so freeze the strokes
    // whenever the hero is not visible or the tab is hidden.
    let onScreen = true;
    const sync = () => {
      root.dataset.paused = onScreen && !document.hidden ? 'false' : 'true';
    };
    const io = new IntersectionObserver(([entry]) => {
      onScreen = !!entry?.isIntersecting;
      sync();
    });
    io.observe(root);
    document.addEventListener('visibilitychange', sync);
    sync();

    return () => {
      io.disconnect();
      document.removeEventListener('visibilitychange', sync);
    };
  }, []);

  return (
    <div ref={rootRef} className={`lineart ${className}`} data-paused="false" aria-hidden="true">
      {PLACEMENT.map(([name, top, left, size, tilt]) => (
        <svg
          key={name}
          viewBox="0 0 100 100"
          width={size}
          height={size}
          style={
            {
              top: `${top}%`,
              left: `${left}%`,
              marginLeft: -size / 2,
              marginTop: -size / 2,
              '--tilt': `${tilt}deg`,
            } as CSSProperties
          }
        >
          {ART[name].map((d, i) => (
            <path key={i} d={d} />
          ))}
        </svg>
      ))}
    </div>
  );
}
