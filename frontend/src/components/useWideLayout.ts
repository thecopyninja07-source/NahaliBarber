'use client';

// useWideLayout — is the viewport at least `minWidth` CSS pixels wide?
//
// The server cannot know the viewport, so the first render is always the
// narrow answer (`false`). That is deliberate: a phone keeps it forever, so
// anything that only exists at lg+ is never mounted on a phone at all, and a
// desktop flips it right after hydration and mounts that decoration then.
//
// This is for decoration whose absence cannot move the page. The caller must
// keep the layout box itself in the tree — only the contents wait.

import { useEffect, useState } from 'react';

export default function useWideLayout(minWidth = 1024): boolean {
  const [wide, setWide] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia(`(min-width: ${minWidth}px)`);
    const sync = () => setWide(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    // Some embedded and emulated viewports update `matches` without ever
    // dispatching the media-query change, which would leave a rotated tablet
    // on the composition it loaded with. A resize read is one boolean, so
    // both paths are cheap enough to keep.
    window.addEventListener('resize', sync);
    return () => {
      mq.removeEventListener('change', sync);
      window.removeEventListener('resize', sync);
    };
  }, [minWidth]);

  return wide;
}
