/**
 * OrderSuccessOverlay — NIVA Customer App
 *
 * Full-screen green success animation shown immediately after a confirmed order
 * creation (COD or prepaid). The caller is responsible for navigation in onComplete.
 *
 * Animation sequence:
 *   1. Green background fades in (200ms)
 *   2. White circle + checkmark springs in (spring, bounciness 10)
 *   3. Text fades in (200ms, delayed 180ms after circle starts)
 *   4. After AUTO_DISMISS_MS total, everything fades out (250ms) → onComplete fires
 *
 * Rules:
 *   - Only shown after the backend confirms successful order creation.
 *   - Never shown on payment failure, cancellation, or dismiss.
 *   - Caller prevents duplicate triggers with their own guard (placingRef).
 *   - Absorbs all touch input while visible (no accidental back-navigations).
 */

import React, { useEffect, useRef } from 'react';
import {
  View, Text, StyleSheet, Animated, Dimensions,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { theme } from '../theme';

const { width: SW, height: SH } = Dimensions.get('window');
const CIRCLE_SIZE = Math.min(SW * 0.38, 148);
const ICON_SIZE   = Math.round(CIRCLE_SIZE * 0.52);

const SUCCESS_GREEN   = '#16A34A';
const CIRCLE_BG       = 'rgba(255,255,255,0.18)';
const CIRCLE_BORDER   = 'rgba(255,255,255,0.55)';

const AUTO_DISMISS_MS = 2600; // 2.6 s visible → onComplete fires

interface Props {
  visible: boolean;
  onComplete: () => void;
}

export function OrderSuccessOverlay({ visible, onComplete }: Props) {
  const bgOpacity    = useRef(new Animated.Value(0)).current;
  const circleScale  = useRef(new Animated.Value(0.25)).current;
  const textOpacity  = useRef(new Animated.Value(0)).current;

  const timerRef      = useRef<ReturnType<typeof setTimeout> | null>(null);
  const runningRef    = useRef(false);

  useEffect(() => {
    if (!visible) {
      bgOpacity.setValue(0);
      circleScale.setValue(0.25);
      textOpacity.setValue(0);
      runningRef.current = false;
      if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
      return;
    }

    if (runningRef.current) return; // guard against double-fire
    runningRef.current = true;

    // Phase 1 — background + circle simultaneously
    Animated.parallel([
      Animated.timing(bgOpacity, {
        toValue:        1,
        duration:       200,
        useNativeDriver: true,
      }),
      Animated.spring(circleScale, {
        toValue:         1,
        tension:         65,
        friction:        7,
        useNativeDriver: true,
      }),
    ]).start(() => {
      // Phase 2 — text
      Animated.timing(textOpacity, {
        toValue:         1,
        duration:        220,
        useNativeDriver: true,
      }).start();
    });

    // Phase 3 — auto-dismiss: fade out, then callback
    timerRef.current = setTimeout(() => {
      Animated.timing(bgOpacity, {
        toValue:         0,
        duration:        260,
        useNativeDriver: true,
      }).start(({ finished }) => {
        if (finished) {
          runningRef.current = false;
          onComplete();
        }
      });
    }, AUTO_DISMISS_MS);

    return () => {
      if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
    };
  }, [visible]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!visible) return null;

  return (
    <Animated.View style={[s.root, { opacity: bgOpacity }]}>
      {/* Absorbs all touch events — no accidental interaction */}
      <View style={s.absorb} onStartShouldSetResponder={() => true} />

      {/* Green background */}
      <View style={s.bg} />

      {/* Circle with checkmark */}
      <Animated.View style={[s.circle, { transform: [{ scale: circleScale }] }]}>
        <Ionicons name="checkmark" size={ICON_SIZE} color="#fff" />
      </Animated.View>

      {/* Text block */}
      <Animated.View style={[s.textWrap, { opacity: textOpacity }]}>
        <Text style={s.heading}>Order Placed Successfully!</Text>
        <Text style={s.sub}>Your order has been confirmed.</Text>
      </Animated.View>
    </Animated.View>
  );
}

const s = StyleSheet.create({
  root: {
    ...StyleSheet.absoluteFillObject,
    zIndex:          9999,
    alignItems:      'center',
    justifyContent:  'center',
  },
  // invisible responder to absorb touches
  absorb: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 0,
  },
  bg: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: SUCCESS_GREEN,
    zIndex:          1,
  },
  circle: {
    zIndex:          2,
    width:           CIRCLE_SIZE,
    height:          CIRCLE_SIZE,
    borderRadius:    CIRCLE_SIZE / 2,
    backgroundColor: CIRCLE_BG,
    borderWidth:     2.5,
    borderColor:     CIRCLE_BORDER,
    alignItems:      'center',
    justifyContent:  'center',
    marginBottom:    32,
  },
  textWrap: {
    zIndex:           2,
    alignItems:       'center',
    paddingHorizontal: 36,
  },
  heading: {
    fontFamily: theme.fonts.bold,
    fontSize:   22,
    color:      '#FFFFFF',
    textAlign:  'center',
    marginBottom: 8,
    letterSpacing: -0.3,
  },
  sub: {
    fontFamily: theme.fonts.regular,
    fontSize:   15,
    color:      'rgba(255,255,255,0.82)',
    textAlign:  'center',
    lineHeight: 22,
  },
});
