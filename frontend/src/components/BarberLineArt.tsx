'use client';

/**
 * BarberLineArt — the living backdrop of the landing hero, drawn rather
 * than simulated. On phones it also sits behind the sign-in and register
 * forms, at a fraction of the hero's strength (`.auth-art`).
 *
 * Monoline barber tools (pole, scissors, brush, comb, razor, dryer) are
 * hand-drawn as plain paths in a 100×100 box. The hero scatters six around
 * the copy column on desktop and splits five between the open column beside
 * the copy and the band below it on a phone; the auth variant adds three more
 * (clipper, chair, spray) and lays
 * them out against whatever its card leaves open. Each stroke measures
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

import useWideLayout from '@/components/useWideLayout';

type PropName =
  | 'pole'
  | 'scissors'
  | 'brush'
  | 'comb'
  | 'razor'
  | 'dryer'
  | 'clipper'
  | 'chair'
  | 'spray';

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
  // ── Auth-only tools ───────────────────────────────────────────────
  // The hero's six leave two gaps the sign-in screens kept coming back to:
  // the trade's signature tool (a clipper, not a dryer), the object the whole
  // shop is built around (the chair), and the thing that actually wets hair.
  // Teeth sit OUTSIDE the housing — inside it they read as a battery.
  clipper: [
    'M35 10 v6',
    'M42 10 v6',
    'M49 10 v6',
    'M56 10 v6',
    'M63 10 v6',
    'M30 16 h40 l-3 12 h-34 z',
    'M32 28 h36 v40 a9 9 0 0 1 -9 9 h-18 a9 9 0 0 1 -9 -9 z',
    'M41 40 h18 a2 2 0 0 1 0 4 h-18 a2 2 0 0 1 0 -4 z',
    'M50 77 v6 c0 5 -3 7 -7 7',
  ].join(' '),
  // Back, seat, two arms, post, base. The arms are what say "chair" rather
  // than "barber pole", so they are drawn as separate short returns.
  chair: [
    'M38 14 h24 a7 7 0 0 1 7 7 v33 h-38 v-33 a7 7 0 0 1 7 -7 z',
    'M42 14 v-5 h16 v5',
    'M24 54 h52 v9 a4 4 0 0 1 -4 4 h-44 a4 4 0 0 1 -4 -4 z',
    'M24 47 h12 v7',
    'M76 47 h-12 v7',
    'M50 67 v14',
    'M34 84 a16 4 0 1 1 32 0 a16 4 0 1 1 -32 0',
  ].join(' '),
  // Barrel, neck, cap, nozzle, trigger. The trigger is what separates it from
  // the pump bottle the first pass looked like.
  spray: [
    'M34 42 h32 v30 a10 10 0 0 1 -10 10 h-12 a10 10 0 0 1 -10 -10 z',
    'M42 42 v-6 h16 v6',
    'M38 36 h24 v-11 h-24 z',
    'M38 30 h-9',
    'M38 37 c-6 0 -8 4 -7 9',
    'M40 60 h20',
  ].join(' '),
};

/* The stage is the hero's copy block, not the whole hero: on desktop the
   panel is about 660px tall and the headline, badge and button fill its left
   two-thirds. So the art is placed around that block, never through it — the
   left column stays the reader's, and the drawings live in the corners and
   the right-hand negative space where the aurora and floor grid already are.

   Two things drove the current numbers. The old pole sat at 15%/9% and its
   right edge crossed the "walk in or book ahead" badge; the old dryer sat at
   41%/47%, which is inside the headline's bounding box. Both are now clear of
   every text rectangle at 1440, measured from the live DOM.

   The percentages are a place to sit, not a licence to hang off the edge: on
   a narrow phone the tool that hugs 9% has half its box outside the stage, and
   the hero's `overflow: hidden` cut it in two. Each tool is therefore clamped
   to a range where its whole box fits — `clamp(half, place, 100% - half)` —
   which changes nothing at any width where the art already fitted. */
const PLACEMENT: Array<[PropName, number, number, number, number]> = [
  // [tool, top %, left %, size px, tilt deg]
  ['pole', 6, 4, 96, -7],
  ['scissors', 17, 88, 104, 6],
  ['dryer', 24, 64, 78, -6],
  ['brush', 54, 89, 88, -5],
  ['razor', 76, 74, 88, 8],
  ['comb', 86, 5, 84, 5],
];

/* Below lg the hero has no negative space to hang a scatter in: the copy is
   full-width, and the strip between the header and the badge is too short to
   hold a legible tool (a 52px drawing sits in it, and 52px is where these
   shapes stop reading). An earlier pass put a pole and a pair of scissors up
   there anyway; on a 430px screen the pole's diagonals crossed the wordmark
   and the scissors hung off the bottom of the Get Started button.

   But the hero is taller than its copy: the stage runs past the button to the
   bottom of the scroll cue, and the copy is left-aligned, which leaves a real
   column open to the right of the badge and headline. So the five tools are
   split across the whole stage instead of pooled under the button: the pole
   and scissors take that upper column, and the comb, brush and razor fill the
   lower band (`lineart`, and its extension over the cue band, in
   globals.css). Heights, sizes and tilts all differ, so nothing lines up into
   a toolbar, and every box stays clear of the copy, the button, and the cue
   label and dot.

   The dryer stays off phones: it is the heaviest drawing of the six, and the
   one that used to cut through the headline. */
const PHONE_PLACEMENT: Array<[PropName, number, number, number, number]> = [
  ['pole', 17.5, 87, 58, -8],
  ['scissors', 35.5, 80, 58, 9],
  ['comb', 80.5, 9.5, 64, 8],
  ['brush', 79.5, 91, 62, -6],
  ['razor', 90, 69, 54, 12],
];

/* The auth stage is a different composition, not the hero with three more
   tools bolted on. On a phone the form card covers the middle of the page —
   roughly 38% to 68% of this column — so anything placed there is only ever
   paid for, never seen. The nine tools are therefore split into the two bands
   the card leaves open: above it (brand, heading, a wide margin) and below it
   (the sign-up link and the footer). Nothing sits behind the card, which is
   also why the auth set can afford three extra drawings: they are all in
   visible space, not layered under a frosted panel. */
const AUTH_PLACEMENT: Array<[PropName, number, number, number, number]> = [
  ['pole', 9, 7, 96, -7],
  ['scissors', 11, 90, 96, 6],
  ['spray', 27, 6, 68, -4],
  ['clipper', 25, 91, 70, 4],
  ['brush', 74, 91, 84, -5],
  ['chair', 76, 6, 76, -3],
  ['comb', 87, 56, 84, 5],
  ['razor', 93, 24, 80, 8],
  ['dryer', 94, 78, 74, -6],
];

/* Register is the one auth screen with no second band: its form is twice the
   height, so the card covers everything from about 26% down and the only open
   space is the strip above it. Nine placements there would be eight drawings
   nobody sees — the three new tools go in that strip instead, at sizes that
   clear the Back link, the wordmark and the heading. */
const AUTH_TALL_PLACEMENT: Array<[PropName, number, number, number, number]> = [
  // Two columns of two, above the card: the Back link owns the top left, so
  // the left column starts under it rather than behind it.
  ['pole', 12, 6, 64, -7],
  ['spray', 19, 4, 60, -4],
  ['scissors', 6, 90, 64, 6],
  ['clipper', 17, 92, 62, 4],
];

export default function BarberLineArt({
  className = '',
  variant = 'hero',
}: {
  className?: string;
  variant?: 'hero' | 'auth' | 'auth-tall';
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  // The hero's scatter is a desktop composition; below lg it becomes the
  // two-band frame. Decoration only, so the phone answer is the first render
  // and a desktop flips right after hydration (see useWideLayout).
  const wide = useWideLayout(1024);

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
    // Re-armed when the composition changes: a desktop swaps the five-tool
    // frame for the six-tool scatter after hydration, and the two arrivals
    // need their clocks set and the observer re-attached like the rest.
  }, [wide, variant]);

  return (
    <div
      ref={rootRef}
      className={`lineart ${className}`}
      data-variant={variant}
      data-paused="false"
      data-static="false"
      aria-hidden="true"
    >
      {(variant === 'auth'
        ? AUTH_PLACEMENT
        : variant === 'auth-tall'
          ? AUTH_TALL_PLACEMENT
          : wide
            ? PLACEMENT
            : PHONE_PLACEMENT
      ).map(([name, top, left, size, tilt]) => (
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
