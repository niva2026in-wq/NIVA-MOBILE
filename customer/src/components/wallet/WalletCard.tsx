/**
 * WalletCard — the premium NIVA Wallet card (the page highlight).
 *
 * A real credit-card-like surface in NIVA's black-and-white identity with
 * genuine depth: a perspective entrance, a press-in 3D dip, a soft sheen sweep,
 * and a balance pulse when the amount changes. Every value is backend-supplied
 * (balance / totalEarned / totalSpent / unlocked) — the card renders, never
 * computes, money.
 *
 * Performance & accessibility:
 *   • All transforms run on the native driver.
 *   • No continuous loops — motion fires only on mount, press, and balance
 *     change, so it never drains battery or fights scrolling.
 *   • A finger-follow tilt is deliberately NOT used: it would capture the
 *     ScrollView's drag. Depth comes from the entrance + press dip instead.
 *   • Honours reduce-motion (static card, no animation).
 */
import React, { useEffect, useRef } from 'react';
import {
  View, Text, StyleSheet, Animated, Dimensions, Pressable,
} from 'react-native';
import * as Haptics from 'expo-haptics';
import { Ionicons } from '@expo/vector-icons';
import { theme } from '../../theme';
import { useReducedMotion } from './useReducedMotion';

const { width: SW } = Dimensions.get('window');
const H_PAD = 20;
const CARD_W = SW - H_PAD * 2;
const CARD_H = Math.min(Math.round(CARD_W * 0.62), 240);

/** Rupee formatting that matches the app: whole numbers show no decimals. */
const money = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2));

interface Props {
  balance: number;
  totalEarned: number;
  totalSpent: number;
  unlocked: boolean;
  remainingToUnlock: number;
  onPress?: () => void;
}

export function WalletCard({
  balance, totalEarned, totalSpent, unlocked, remainingToUnlock, onPress,
}: Props) {
  const reduced = useReducedMotion();
  const enter = useRef(new Animated.Value(reduced ? 1 : 0)).current;
  const press = useRef(new Animated.Value(0)).current;
  const pulse = useRef(new Animated.Value(0)).current;
  const sheen = useRef(new Animated.Value(0)).current;
  const prevBalance = useRef(balance);

  // Entrance + one sheen sweep on mount.
  useEffect(() => {
    if (reduced) { enter.setValue(1); return; }
    Animated.spring(enter, { toValue: 1, useNativeDriver: true, tension: 46, friction: 9 }).start();
    sheen.setValue(0);
    Animated.timing(sheen, { toValue: 1, duration: 1100, delay: 220, useNativeDriver: true }).start();
  }, [reduced]); // eslint-disable-line react-hooks/exhaustive-deps

  // Balance changed → pulse the number + sweep the sheen (satisfying feedback
  // after a reward credit). Skipped under reduce-motion.
  useEffect(() => {
    if (prevBalance.current === balance) return;
    prevBalance.current = balance;
    if (reduced) return;
    pulse.setValue(0);
    Animated.sequence([
      Animated.timing(pulse, { toValue: 1, duration: 170, useNativeDriver: true }),
      Animated.spring(pulse, { toValue: 0, useNativeDriver: true, bounciness: 8, speed: 12 }),
    ]).start();
    sheen.setValue(0);
    Animated.timing(sheen, { toValue: 1, duration: 950, useNativeDriver: true }).start();
  }, [balance, reduced]); // eslint-disable-line react-hooks/exhaustive-deps

  const onPressIn = () => {
    if (reduced) return;
    Animated.spring(press, { toValue: 1, useNativeDriver: true, tension: 300, friction: 12 }).start();
  };
  const onPressOut = () => {
    if (reduced) return;
    Animated.spring(press, { toValue: 0, useNativeDriver: true, tension: 220, friction: 10 }).start();
  };
  const handlePress = () => {
    Haptics.selectionAsync().catch(() => {});
    onPress?.();
  };

  const scale = Animated.multiply(
    enter.interpolate({ inputRange: [0, 1], outputRange: [0.96, 1] }),
    press.interpolate({ inputRange: [0, 1], outputRange: [1, 0.98] }),
  );
  const sheenTranslate = sheen.interpolate({ inputRange: [0, 1], outputRange: [-CARD_W * 0.7, CARD_W * 1.2] });
  const sheenOpacity = sheen.interpolate({ inputRange: [0, 0.4, 0.75, 1], outputRange: [0, 0.16, 0.16, 0] });
  const balanceScale = pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 1.1] });

  return (
    <Pressable onPress={handlePress} onPressIn={onPressIn} onPressOut={onPressOut}>
      <Animated.View
        style={[
          s.card,
          {
            opacity: enter,
            transform: [
              { perspective: 900 },
              { translateY: enter.interpolate({ inputRange: [0, 1], outputRange: [26, 0] }) },
              { scale },
              { rotateX: enter.interpolate({ inputRange: [0, 1], outputRange: ['11deg', '0deg'] }) },
              { rotateX: press.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '4deg'] }) },
            ],
          },
        ]}
      >
        {/* Depth layers (subtle inner highlight + lower sheen) */}
        <View style={s.edgeHighlight} pointerEvents="none" />

        {/* Moving sheen reflection */}
        <Animated.View
          pointerEvents="none"
          style={[s.sheen, { opacity: sheenOpacity, transform: [{ translateX: sheenTranslate }, { rotate: '18deg' }] }]}
        />

        {/* Top row: brand + status */}
        <View style={s.topRow}>
          <View>
            <Text style={s.brand}>NIVA</Text>
            <Text style={s.brandSub}>WALLET</Text>
          </View>
          <View style={[s.statusPill, unlocked ? s.statusPillOn : s.statusPillOff]}>
            <Ionicons
              name={unlocked ? 'lock-open' : 'lock-closed'}
              size={11}
              color={unlocked ? '#0E0E0E' : 'rgba(255,255,255,0.85)'}
            />
            <Text style={[s.statusText, unlocked ? s.statusTextOn : s.statusTextOff]}>
              {unlocked ? 'Unlocked' : 'Locked'}
            </Text>
          </View>
        </View>

        {/* Balance */}
        <View style={s.balanceBlock}>
          <Text style={s.balanceLabel}>Available balance</Text>
          <Animated.Text style={[s.balanceValue, { transform: [{ scale: balanceScale }] }]}>
            ₹{money(balance)}
          </Animated.Text>
        </View>

        {/* Bottom meta */}
        <View style={s.metaRow}>
          <View style={s.metaCol}>
            <Text style={s.metaLabel}>Rewards earned</Text>
            <Text style={s.metaValue}>₹{money(totalEarned)}</Text>
          </View>
          <View style={s.metaDivider} />
          <View style={s.metaCol}>
            <Text style={s.metaLabel}>Wallet used</Text>
            <Text style={s.metaValue}>₹{money(totalSpent)}</Text>
          </View>
          <View style={s.chip} pointerEvents="none">
            <View style={s.chipLine} />
            <View style={s.chipLine} />
          </View>
        </View>

        {!unlocked && remainingToUnlock > 0 && (
          <Text style={s.unlockHint}>₹{money(remainingToUnlock)} more to unlock spending</Text>
        )}
      </Animated.View>
    </Pressable>
  );
}

const s = StyleSheet.create({
  card: {
    width: CARD_W,
    height: CARD_H,
    borderRadius: 24,
    backgroundColor: '#0E0E0E',
    paddingHorizontal: 22,
    paddingVertical: 20,
    overflow: 'hidden',
    justifyContent: 'space-between',
    borderWidth: 1,
    borderColor: '#242424',
    // Realistic elevation
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 14 },
    shadowOpacity: 0.3,
    shadowRadius: 24,
    elevation: 14,
  },
  edgeHighlight: {
    position: 'absolute',
    top: 0, left: 0, right: 0, height: '55%',
    backgroundColor: 'rgba(255,255,255,0.04)',
    borderTopLeftRadius: 24, borderTopRightRadius: 24,
  },
  sheen: {
    position: 'absolute',
    top: -40, bottom: -40,
    width: 70,
    left: 0,
    backgroundColor: '#FFFFFF',
  },
  topRow: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between' },
  brand: { fontFamily: theme.fonts.bold, fontSize: 22, color: '#FFFFFF', letterSpacing: 3 },
  brandSub: { fontFamily: theme.fonts.semibold, fontSize: 10, color: 'rgba(255,255,255,0.5)', letterSpacing: 5, marginTop: 1 },
  statusPill: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999 },
  statusPillOn: { backgroundColor: '#FFFFFF' },
  statusPillOff: { backgroundColor: 'rgba(255,255,255,0.12)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.18)' },
  statusText: { fontFamily: theme.fonts.bold, fontSize: 10.5, letterSpacing: 0.4 },
  statusTextOn: { color: '#0E0E0E' },
  statusTextOff: { color: 'rgba(255,255,255,0.85)' },
  balanceBlock: { marginTop: 2 },
  balanceLabel: { fontFamily: theme.fonts.medium, fontSize: 11.5, color: 'rgba(255,255,255,0.55)', letterSpacing: 0.3 },
  balanceValue: { fontFamily: theme.fonts.bold, fontSize: 40, color: '#FFFFFF', marginTop: 4, letterSpacing: -1, alignSelf: 'flex-start' },
  metaRow: { flexDirection: 'row', alignItems: 'center' },
  metaCol: { marginRight: 18 },
  metaLabel: { fontFamily: theme.fonts.regular, fontSize: 10.5, color: 'rgba(255,255,255,0.5)' },
  metaValue: { fontFamily: theme.fonts.semibold, fontSize: 15, color: '#FFFFFF', marginTop: 2 },
  metaDivider: { width: 1, height: 26, backgroundColor: 'rgba(255,255,255,0.14)', marginRight: 18 },
  chip: {
    marginLeft: 'auto',
    width: 40, height: 30, borderRadius: 7,
    backgroundColor: 'rgba(255,255,255,0.14)',
    borderWidth: 1, borderColor: 'rgba(255,255,255,0.22)',
    justifyContent: 'center', gap: 5, paddingHorizontal: 6,
  },
  chipLine: { height: 1, backgroundColor: 'rgba(255,255,255,0.3)' },
  unlockHint: { fontFamily: theme.fonts.regular, fontSize: 10.5, color: 'rgba(255,255,255,0.45)', marginTop: -6 },
});
