'use client';

/**
 * useSceneCamera — orbits every `.scene-3d` on the page a couple of
 * degrees with the pointer, easing on rAF so the motion has weight.
 *
 * Both the landing hero and the auth brand panels are one camera. Because
 * the layers inside sit at different depths, that tiny rotation is what
 * actually reads as 3D. Fine pointers and motion-safe users only; the
 * loop stops itself as soon as it settles, so an idle page costs nothing.
 */

import { useEffect } from 'react';

export default function useSceneCamera(enabled = true) {
  useEffect(() => {
    if (!enabled) return;
    if (typeof window === 'undefined') return;
    if (!window.matchMedia('(pointer: fine)').matches) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    const scenes = Array.from(document.querySelectorAll<HTMLElement>('.scene-3d'));
    if (!scenes.length) return;

    const MAX_YAW = 3.4;
    const MAX_PITCH = 2.2;
    let targetYaw = 0;
    let targetPitch = 0;
    let yaw = 0;
    let pitch = 0;
    let raf = 0;

    const step = () => {
      yaw += (targetYaw - yaw) * 0.09;
      pitch += (targetPitch - pitch) * 0.09;
      for (const scene of scenes) {
        scene.style.setProperty('--cam-x', `${yaw.toFixed(2)}deg`);
        scene.style.setProperty('--cam-y', `${pitch.toFixed(2)}deg`);
      }
      if (Math.abs(targetYaw - yaw) > 0.01 || Math.abs(targetPitch - pitch) > 0.01) {
        raf = requestAnimationFrame(step);
      } else {
        raf = 0;
      }
    };
    const kick = () => {
      if (!raf) raf = requestAnimationFrame(step);
    };

    // Same sign convention as the tilt on the cards: the scene leans away
    // from the pointer, so the pointer feels like it is pressing on it.
    const onMove = (e: PointerEvent) => {
      const nx = e.clientX / window.innerWidth - 0.5;
      const ny = e.clientY / window.innerHeight - 0.5;
      targetYaw = nx * 2 * MAX_YAW;
      targetPitch = -ny * 2 * MAX_PITCH;
      kick();
    };
    const onReset = () => {
      targetYaw = 0;
      targetPitch = 0;
      kick();
    };

    window.addEventListener('pointermove', onMove, { passive: true });
    document.addEventListener('pointerleave', onReset);
    return () => {
      window.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerleave', onReset);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [enabled]);
}
