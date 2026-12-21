/**
 * useReducedMotion — honours the OS "reduce motion" accessibility setting.
 *
 * Wallet animations (3D card entrance/tilt, progress fill, streak reveal,
 * scratch celebration) check this so motion-sensitive users get a calm, static
 * experience. Mirrors the pattern already used by Confetti.tsx.
 */
import { useEffect, useState } from 'react';
import { AccessibilityInfo } from 'react-native';

export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);

  useEffect(() => {
    let alive = true;
    AccessibilityInfo.isReduceMotionEnabled?.()
      .then((v) => { if (alive) setReduced(!!v); })
      .catch(() => {});
    const sub = AccessibilityInfo.addEventListener?.(
      'reduceMotionChanged',
      (v: boolean) => setReduced(!!v),
    );
    return () => {
      alive = false;
      // RN returns a subscription with .remove() on modern versions.
      (sub as any)?.remove?.();
    };
  }, []);

  return reduced;
}
