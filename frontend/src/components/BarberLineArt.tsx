'use client';

/**
 * BarberLineArt — the living backdrop of the landing hero, drawn rather
 * than simulated. On phones it also sits behind the sign-in and register
 * forms, at a fraction of the hero's strength (`.auth-art`).
 *
 * Six monoline barber tools (pole, scissors, brush, comb, razor, dryer)
 * are hand-drawn as plain paths in a 100×100 box. Each stroke measures
 * itself and then draws on, holds, unwinds and starts again on its own
 * clock — so the stage is never empty and the marks never fall into
 * lockstep. All of it is CSS `stroke-dashoffset`: there is no canvas, no
 * per-frame JavaScript and no measurement — each path declares
 * `pathLength="1"`, so the stylesheet can draw it without asking the DOM how
 * long it is.
 *
 * Three gates keep it honest, and they are not the same gate. Off screen, the
 * strokes stop — a CSS animation still ticks otherwise, with nobody looking —
 * and the illustration resolves to its FINISHED drawing rather than being held
 * where it stood. A held frame is a tool stopped mid-stroke: scroll back and
 * that half-drawn tool sits on screen until the observer notices the hero is
 * there, which is exactly what a reader should never be shown.
 *
 * Where the page is not painting at all (a background tab, or a view that
 * never composites and so holds every animation at its first frame) the
 * finished drawing is the same answer, reached the same way, and kept for the
 * rest of the visit. `globals.css` shows it to reduced-motion users too.
 */

import { useEffect, useRef, type CSSProperties } from 'react';

type PropName = 'pole' | 'scissors' | 'brush' | 'comb' | 'razor' | 'dryer';

/* Original monoline art — every shape is a path in the same 100×100 box,
   so one renderer can place and draw them at any size.

   ONE path per tool, built from several subpaths. It used to be one <path> per
   stroke: 35 of them across the six tools, and every one carried its own
   `stroke-dashoffset` animation — 35 animations that each repaint their SVG on
   every frame, for as long as the hero is on screen. The drawing is identical
   (a subpath draws after the one before it, which is the same assemble order
   the per-stroke delays used to give) and the finished art is the same pixels;
   the phone just has six animations to advance instead of 35. */
const ART: Record<PropName, string> = {
  pole: [
    'M40 16 h20 a3 3 0 0 1 3 3 v62 a3 3 0 0 1 -3 3 h-20 a3 3 0 0 1 -3 -3 v-62 a3 3 0 0 1 3 -3 z',
    'M28 24 h44',
    'M28 76 h44',
    'M43 26 L57 40',
    'M43 48 L57 62',
    'M43 70 L55 80',
  ].join(' '),
  scissors: [
    'M26 32 L60 60',
    'M26 68 L60 40',
    'M60 40 L72 34',
    'M60 60 L72 66',
    'M78 30 a7 7 0 1 1 -0.01 0',
    'M78 70 a7 7 0 1 1 -0.01 0',
    'M44 50 a3 3 0 1 1 -0.01 0',
  ].join(' '),
  // Teeth end on one line. They used to alternate 22/26/22/26/22/24, which is
  // what a comb does not do: the uneven tips read as a drawing mistake rather
  // than as a comb, and they were the only staggered edge in the whole set.
  comb: [
    'M18 40 h64 a5 5 0 0 1 0 10 h-64 a5 5 0 0 1 0 -10 z',
    'M26 50 v22',
    'M36 50 v22',
    'M46 50 v22',
    'M56 50 v22',
    'M66 50 v22',
    'M76 50 v22',
  ].join(' '),
  razor: [
    'M20 44 h34 l10 -6 v24 l-10 -6 h-34 a4 4 0 0 1 0 -12 z',
    'M64 44 l16 -8 a4 4 0 0 1 4 3 l2 12 a4 4 0 0 1 -4 4 l-18 -1',
    'M78 62 a3 3 0 1 1 -0.01 0',
  ].join(' '),
  // A shaving brush, redrawn. The old paths put the handle block off to the
  // right of the head and floated two "bristle" ticks in empty space twelve
  // units above it, detached from every other stroke — the thing read as a
  // bottle with two antennae. Now it is one continuous object: a flared
  // bristle mass, the collar band, and a handle with a rounded base, with the
  // bristle lines inside the mass where they belong.
  brush: [
    'M32 24 a6 6 0 0 1 6 -6 h24 a6 6 0 0 1 6 6 v18 l-6 8 h-24 l-6 -8 z',
    'M36 50 h28 v7 a2 2 0 0 1 -2 2 h-24 a2 2 0 0 1 -2 -2 z',
    'M41 59 h18 v22 a5 5 0 0 1 -5 5 h-8 a5 5 0 0 1 -5 -5 z',
    'M42 24 v14',
    'M50 22 v16',
    'M58 24 v14',
  ].join(' '),
  // A hair dryer, redrawn. The old shape was a horn that widened away from
  // the hand, with three ticks radiating off the wide end — a megaphone. A
  // dryer is the opposite silhouette: a fat barrel with a clearly narrower
  // nozzle, and the grip hanging under the middle of it. The air now leaves
  // along the barrel's axis instead of fanning out, so nothing reads as sound.
  dryer: [
    'M12 38 a2 2 0 0 1 2 -2 h8 l4 -6 h38 a9 9 0 0 1 9 9 v6 a9 9 0 0 1 -9 9 h-38 l-4 -6 h-8 a2 2 0 0 1 -2 -2 z',
    'M46 54 L48 76 Q48 82 54 82 Q60 82 60 76 L62 54',
    'M2 38 h7',
    'M5 46 h4',
  ].join(' '),
};

/* Weighted to the stage edges: the copy column and the centre keep their
   middle ground, and the two centre tools stay the faintest.

   The percentages are a place to sit, not a licence to hang off the edge: on
   a narrow phone the tool that hugs 9% has half its box outside the stage, and
   the hero's `overflow: hidden` cut it in two. Each tool is therefore clamped
   to a range where its whole box fits — `clamp(half, place, 100% - half)` —
   which changes nothing at any width where the art already fitted. */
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

    // No measurement. Every path carries `pathLength="1"`, so the stylesheet
    // can draw it with a dash of exactly 1 and the browser does the scaling.
    // Each stroke used to be measured with getTotalLength() on mount, which
    // forces layout for a number the markup can declare for free. Only the
    // clocks are set here, and they need no layout at all.
    Array.from(root.querySelectorAll<SVGSVGElement>('svg')).forEach((svg, i) => {
      Array.from(svg.querySelectorAll<SVGPathElement>('path')).forEach((path, j) => {
        // Within one tool the strokes assemble part by part; across tools
        // the clocks are offset so the stage is never empty and never in
        // lockstep. Negative delays start each one mid-flight.
        path.style.setProperty('--dur', `${(12.5 + (i % 4) * 1.8).toFixed(1)}s`);
        path.style.setProperty('--delay', `${(-(i * 2.3) - j * 0.35).toFixed(2)}s`);
      });
    });

    // ── Away, or not painting ──────────────────────────────────────────
    // Off screen the hero is simply not on stage: the strokes stop
    // (`data-paused`) and the illustration resolves to its finished form. The
    // hold is not a frozen frame but the whole drawing, so the way back can
    // never land on a tool stopped mid-stroke; `animation: none` also costs
    // nothing while nobody is looking, and leaves each stroke free to begin its
    // own trace again once the hero is on stage.
    //
    // A page that is not painting at all is a different thing, and it gets the
    // same drawing. A CSS animation keeps its own clock whether or not a frame
    // is ever produced, so a background tab, or an embedded view that is never
    // composited, stops every stroke where it stood — and the hero is left
    // showing whatever was half-drawn when the frames stopped. There the
    // finished drawing is kept (`data-static`, see the line-art block in
    // globals.css), so a stalled view can only ever show the whole illustration.
    // The difference between the two is what clears them: the off-screen hold
    // hands the drawing back the moment the hero returns, while a view that has
    // proved it cannot paint keeps it for the rest of the visit.
    //
    // "Not painting" is proved rather than assumed: a visible document whose
    // animation clock has not moved between two readings a quarter of a second
    // apart is not producing frames — the same proof the reveal makes in
    // page.tsx. A hero that is away is excluded from the reading rather than
    // counted as stalled, because its strokes are resolved precisely because
    // nobody can see them.
    //
    // Once a view has proved it, it is not asked again: otherwise the
    // illustration would flap between finished and half-drawn as the clock came
    // and went.
    let onScreen = true;
    let provedStatic = false;
    const looks = new Set<number>();

    // One reading: how many strokes are running, and how far along they are.
    // The total is enough to see a clock move — the strokes never share a
    // phase, so it is monotonic while anything is being drawn.
    const clock = () => {
      let running = 0;
      let sum = 0;
      for (const a of root.getAnimations({ subtree: true })) {
        if (a.playState !== 'running') continue;
        running += 1;
        if (typeof a.currentTime === 'number') sum += a.currentTime;
      }
      return { running, sum };
    };

    // The two states are mutually exclusive, and each attribute keeps one
    // meaning: `data-static` — the page is not painting, so keep the finished
    // drawing for good; `data-paused` — the page is painting but the hero is
    // off stage, so show that same finished drawing for as long as that lasts.
    // Both present it (globals.css); only what clears them differs.
    const sync = () => {
      const finished = document.hidden || provedStatic;
      root.dataset.static = finished ? 'true' : 'false';
      root.dataset.paused = !finished && !onScreen ? 'true' : 'false';
    };

    const proveStalled = () => {
      if (provedStatic || document.hidden) return;
      // A copy that is not on stage has nothing to prove: its strokes are
      // already resolved (data-paused), and walking every SVG subtree to read
      // an animation clock that cannot be stuck is pure cost. This is the
      // auth panel's art at lg and up — display:none, but still mounted — and
      // the hero while it is scrolled away.
      if (!onScreen) return;
      const before = clock();
      // Nothing running to read: the strokes are resolved because the hero is
      // away, or motion is off altogether. Neither says anything about the
      // page.
      if (!before.running) return;
      const id = window.setTimeout(() => {
        looks.delete(id);
        if (provedStatic || document.hidden) return;
        const after = clock();
        if (!after.running || after.sum !== before.sum) return;
        provedStatic = true;
        sync();
      }, 250);
      looks.add(id);
    };

    const io = new IntersectionObserver(([entry]) => {
      onScreen = !!entry?.isIntersecting;
      sync();
      // A page that could not draw the hero while it was away gets one look
      // once the hero is on stage and the page has been asked to paint it.
      if (onScreen) proveStalled();
    });
    io.observe(root);

    const onVisibility = () => {
      sync();
      if (!document.hidden) proveStalled();
    };
    document.addEventListener('visibilitychange', onVisibility);

    sync();
    // The first reading waits for the stylesheet to be in place; the second
    // catches a page that was still starting up at the first.
    const firstLook = window.setTimeout(proveStalled, 600);
    const secondLook = window.setTimeout(proveStalled, 2200);
    looks.add(firstLook);
    looks.add(secondLook);

    return () => {
      io.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      looks.forEach((id) => window.clearTimeout(id));
      looks.clear();
    };
  }, []);

  return (
    <div
      ref={rootRef}
      className={`lineart ${className}`}
      data-paused="false"
      data-static="false"
      aria-hidden="true"
    >
      {PLACEMENT.map(([name, top, left, size, tilt]) => (
        <svg
          key={name}
          viewBox="0 0 100 100"
          width={size}
          height={size}
          style={
            {
              top: `clamp(${size / 2}px, ${top}%, calc(100% - ${size / 2}px))`,
              left: `clamp(${size / 2}px, ${left}%, calc(100% - ${size / 2}px))`,
              marginLeft: -size / 2,
              marginTop: -size / 2,
              '--tilt': `${tilt}deg`,
            } as CSSProperties
          }
        >
          <path d={ART[name]} pathLength={1} />
        </svg>
      ))}
    </div>
  );
}
