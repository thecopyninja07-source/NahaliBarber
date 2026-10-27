// frontend/src/components/usePageReveal.ts
//
// Arms the landing page's entrance on a page that owns its own markup.
//
// The landing page keeps its reveal in page.tsx because it is tangled up with
// that page's scroll frame (the hero fade, the stage parallax, the progress
// hairline, the lazy-band rescue). The auth pages only want the entrance: the
// hidden state, the observer, and the promise that nothing can stay hidden.
// That is what lives here.
//
// Three rules, all of them copied from the landing for a reason:
//
//  1. `.reveal-ready` goes on <html>, never on the page's own root. A class
//     added to a container React has already painted can only hide what the
//     reader has seen, which reads as a glitch instead of an entrance. It also
//     means the hidden state is opted into by JS: with JS off, or under
//     prefers-reduced-motion, the page simply renders.
//
//  2. It is armed only once the document has produced two frames while
//     visible. A webview that is occluded, embedded or throttled stops
//     compositing while still reporting itself visible, and a transition
//     started there never advances — so arming in that state would leave a
//     form the reader cannot see. Frames are the proof, the animation clock
//     is not: it keeps ticking while nothing is being painted.
//
//  3. Every reveal is followed by a look. Anything on screen that has not
//     been revealed is shown outright, twice shortly after the entrance and
//     once more whenever a scroll comes to rest; and a reveal that is done
//     but still reads as transparent is proved frozen, not slow, before the
//     page resolves every reveal at once. The reveal is a promise that the
//     block becomes readable a moment later, and this is the page keeping it.
//
// `.reveal-ready` — and `.reveal-failsafe` once it has fired — are deliberately
// NOT removed on cleanup. The first has no targets outside the pages that opt
// in (`[data-reveal]`, `.word-mask`, `.section-accent`: all three live only on
// the landing and the auth pages), and removing either here would race the
// landing's own add during a client-side navigation, leaving the hero
// unanimated or with its entrance already spent. Both classes fail towards
// "the page is visible", never towards "the page is hidden". The landing adds
// and removes its own; this hook only ever adds it.

'use client';

import { useEffect } from 'react';

export default function usePageReveal(): void {
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    const root = document.documentElement;
    let raf = 0;
    let frames = 0;
    const timers = new Set<number>();
    let revealer: IntersectionObserver | null = null;

    const targets = () => Array.from(document.querySelectorAll<HTMLElement>('[data-reveal]'));

    let scrollTimer = 0;
    const onScrollEnd = () => {
      if (scrollTimer) window.clearTimeout(scrollTimer);
      scrollTimer = window.setTimeout(() => {
        scrollTimer = 0;
        showWhatIsOnScreen();
      }, 400);
    };

    // The promise, kept: anything on screen that has not been revealed is
    // revealed now. One layout read per pass, and always off the scroll path
    // itself — it runs on a timer or when a gesture has come to rest.
    const showWhatIsOnScreen = () => {
      const vh = window.innerHeight;
      for (const el of targets()) {
        if (el.classList.contains('is-revealed')) continue;
        const rect = el.getBoundingClientRect();
        if (rect.bottom > 0 && rect.top < vh) el.classList.add('is-revealed');
      }
    };

    // The entrance's own last look. A block can be `is-revealed` and still
    // read opacity 0: a transition started on a document that has stopped
    // being composited never advances, and `visibilityState` keeps answering
    // "visible" the whole time — which is the state the landing page's own
    // reveal learned to rescue itself from. So ask twice, 400ms apart: a rise
    // that is merely running moves between the two reads, one on a frozen
    // document does not. Only a promise this page cannot keep resolves every
    // reveal to its finished form at once (`.reveal-failsafe` in globals.css).
    const opacityOf = (el: HTMLElement) => Number.parseFloat(getComputedStyle(el).opacity);

    const frozenEntrance = () => {
      const stuck = targets().filter((el) => {
        if (!el.classList.contains('is-revealed')) return false;
        const rect = el.getBoundingClientRect();
        if (!(rect.bottom > 0 && rect.top < window.innerHeight)) return false;
        return opacityOf(el) < 1;
      });
      if (!stuck.length) return;
      const before = stuck.map(opacityOf);
      timers.add(
        window.setTimeout(() => {
          const frozen = stuck.some((el, i) => {
            const now = opacityOf(el);
            return now < 1 && now === before[i];
          });
          if (frozen) root.classList.add('reveal-failsafe');
        }, 400)
      );
    };

    const arm = () => {
      root.classList.add('reveal-ready');

      revealer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            const el = entry.target as HTMLElement;
            revealer?.unobserve(el);
            el.classList.add('is-revealed');
          }
        },
        // The same 8% the landing uses: a block starts rising just before it
        // is fully on screen rather than animating up from behind the fold.
        { rootMargin: '0px 0px -8% 0px' }
      );
      targets().forEach((el) => revealer?.observe(el));

      // …and the look afterwards. The observer reports what the browser has
      // already laid out; this catches what it cannot — a view that stops
      // painting after arming, or a block whose box arrives late. Two passes,
      // a beat apart, so a page that is merely between frames answers the
      // second one instead of being rescued for nothing.
      timers.add(window.setTimeout(showWhatIsOnScreen, 1500));
      timers.add(window.setTimeout(showWhatIsOnScreen, 3000));
      timers.add(window.setTimeout(frozenEntrance, 2500));

      // …and once more whenever a scroll comes to rest, because a block that
      // only reaches the screen later gets its box later. One layout pass per
      // gesture, off the scroll path — and nothing at all once the page has
      // resolved, since a block already revealed is skipped on the first line.
      window.addEventListener('scroll', onScrollEnd, { passive: true });
    };

    const tick = () => {
      frames += 1;
      if (frames >= 2 && document.visibilityState === 'visible') {
        arm();
        return;
      }
      // A view that keeps reporting itself hidden while frames arrive would
      // otherwise spin here for the life of the page; past ~2s the page is
      // simply left unarmed, and therefore visible.
      if (frames < 120) raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);

    return () => {
      window.cancelAnimationFrame(raf);
      timers.forEach((id) => window.clearTimeout(id));
      timers.clear();
      if (scrollTimer) window.clearTimeout(scrollTimer);
      window.removeEventListener('scroll', onScrollEnd);
      revealer?.disconnect();
    };
  }, []);
}
