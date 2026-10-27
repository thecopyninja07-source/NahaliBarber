// frontend/src/components/KineticWords.tsx
//
// Kinetic headline helper: splits a title into per-word overflow masks so
// each word can rise into place on the reveal (staggered by --word-i).
// `startAt` offsets the stagger for a second line so a two-line headline
// reads as one continuous phrase. Purely presentational — text unchanged.
//
// It lived in the landing page until the auth pages wanted the same headline
// entrance. The `.word-mask` rules in globals.css are global and keyed off
// `.reveal-ready`, so any page that arms the reveal (see usePageReveal) can
// use it: the words rise only once their nearest `[data-reveal]` ancestor is
// revealed, which keeps them on the same clock as the block around them.

import { Fragment } from 'react';

export default function KineticWords({
  text,
  className,
  startAt = 0,
}: {
  text: string;
  className?: string;
  startAt?: number;
}) {
  return (
    <>
      {text.split(' ').map((word, i, arr) => (
        <Fragment key={`${i}-${word}`}>
          <span className="word-mask" style={{ '--word-i': startAt + i } as React.CSSProperties}>
            <span className={className}>{word}</span>
          </span>
          {i < arr.length - 1 ? ' ' : ''}
        </Fragment>
      ))}
    </>
  );
}
