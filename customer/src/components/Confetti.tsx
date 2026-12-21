/**
 * Confetti — a satisfying, longer-lived ribbon burst for coupon success.
 *
 * Design intent (black-and-white theme):
 *   • More ribbons (28) fall smoothly from the top over ~2.5–3s, then fade.
 *   • The longer duration lets the customer appreciate the coupon confirmation
 *     before the animation clears.
 *   • Staggered delays create a natural cascade rather than all pieces firing
 *     at once.
 *   • Absolute, non-interactive overlay (pointerEvents="none") — never blocks
 *     checkout interaction.
 *   • Respects the OS "reduce motion" accessibility setting.
 *   • Driven entirely by the RN Animated API (native driver) — no extra deps.
 *
 * Triggered once per unique non-zero `fireKey` value.  The parent increments
 * fireKey after the BACKEND confirms coupon success; invalid/failed coupons
 * never trigger an animation.
 */
import React, { useEffect, useRef, useState } from 'react';
import { View, Animated, Dimensions, Easing, StyleSheet, AccessibilityInfo } from 'react-native';

const { width: SCREEN_W } = Dimensions.get('window');

// Monochrome palette — deliberate restraint to fit the black-and-white theme.
// A few lighter greys in the mix create depth without adding colour.
const COLORS = ['#1A1A1A', '#3A3A3A', '#5A5A5A', '#8A8A8A', '#B8B8B8', '#D9D9D9'];
const COUNT  = 28;

// Min / max animation duration in ms.  The staggered delays mean individual
// pieces finish between ~2.0s and ~3.1s — giving the whole shower a natural
// trailing-off feel rather than a hard cutoff.
const DURATION_MIN = 2000;
const DURATION_MAX = 2800;

type Piece = {
  x:        number;
  width:    number;
  height:   number;
  color:    string;
  delay:    number;
  drift:    number;
  spin:     number;
  progress: Animated.Value;
};

function makePieces(): Piece[] {
  return Array.from({ length: COUNT }).map(() => {
    const baseSize = 5 + Math.random() * 7;
    return {
      x:        Math.random() * SCREEN_W,
      // Mix of thin ribbons and squarish confetti for variety.
      width:    baseSize,
      height:   baseSize * (1.4 + Math.random() * 1.0),
      color:    COLORS[Math.floor(Math.random() * COLORS.length)],
      // Stagger launches across 0–320ms so they don't all start simultaneously.
      delay:    Math.random() * 320,
      // Horizontal drift — moderate, keeps confetti in-view.
      drift:    (Math.random() - 0.5) * 100,
      // Rotation: up to 2.5 full turns (mix of fast-spinning and lazy).
      spin:     (Math.random() - 0.5) * 15,
      progress: new Animated.Value(0),
    };
  });
}

/** Re-fires whenever `fireKey` changes to a new truthy value. */
export function Confetti({ fireKey }: { fireKey: number }) {
  const [pieces, setPieces] = useState<Piece[]>([]);
  const reduceMotion = useRef(false);

  useEffect(() => {
    AccessibilityInfo.isReduceMotionEnabled?.()
      .then((v) => { reduceMotion.current = !!v; })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!fireKey || reduceMotion.current) return;

    const next = makePieces();
    setPieces(next);

    const anims = next.map((p) =>
      Animated.timing(p.progress, {
        toValue:         1,
        duration:        DURATION_MIN + Math.random() * (DURATION_MAX - DURATION_MIN),
        delay:           p.delay,
        // ease-out quad: fast entry, gradual slow-down as pieces reach the bottom
        easing:          Easing.out(Easing.quad),
        useNativeDriver: true,
      }),
    );

    Animated.parallel(anims).start(() => setPieces([]));
  }, [fireKey]);

  if (pieces.length === 0) return null;

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      {pieces.map((p, i) => {
        // Pieces start just above the screen top (-60) and fall ~540px,
        // clearing the fold on most phone screen heights (600–900dp).
        const translateY = p.progress.interpolate({
          inputRange:  [0, 1],
          outputRange: [-60, 540],
        });
        const translateX = p.progress.interpolate({
          inputRange:  [0, 1],
          outputRange: [0, p.drift],
        });
        const rotate = p.progress.interpolate({
          inputRange:  [0, 1],
          outputRange: ['0rad', `${p.spin}rad`],
        });
        // Stay fully opaque until ~80% of the fall, then fade gracefully so
        // pieces don't just snap out of existence.
        const opacity = p.progress.interpolate({
          inputRange:  [0, 0.80, 1],
          outputRange: [1,  1,   0],
        });

        return (
          <Animated.View
            key={i}
            style={{
              position:        'absolute',
              top:             0,
              left:            p.x,
              width:           p.width,
              height:          p.height,
              borderRadius:    2,
              backgroundColor: p.color,
              opacity,
              transform: [{ translateY }, { translateX }, { rotate }],
            }}
          />
        );
      })}
    </View>
  );
}
