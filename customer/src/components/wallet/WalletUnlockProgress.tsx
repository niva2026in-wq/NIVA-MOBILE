/**
 * WalletUnlockProgress — animated ₹10 unlock timeline.
 *
 * NIVA wallet SPENDING unlocks once lifetime rewards reach ₹10 (1000 paise).
 * This is enforced and decided by the backend (`walletService`): the component
 * only renders the server's `unlocked` flag and `remainingToUnlock` value — it
 * never computes eligibility and never shows a negative remainder.
 *
 * Because spending is locked until unlock, balance == lifetime-earned in the
 * pre-unlock state, so the examples in the spec (₹4 → "₹6 more", ₹8 → "just ₹2
 * more", ≥₹10 → "unlocked") all hold exactly.
 */
import React, { useEffect, useRef } from 'react';
import { View, Text, StyleSheet, Animated } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { theme } from '../../theme';
import { useReducedMotion } from './useReducedMotion';

interface Props {
  balance: number;          // rupees (shown as current progress toward ₹10)
  threshold: number;        // rupees (10)
  remainingToUnlock: number;// rupees, backend-clamped ≥ 0
  unlocked: boolean;
  /** 0..1 fraction toward unlock, backend-exact when available. */
  fraction: number;
}

export function WalletUnlockProgress({ balance, threshold, remainingToUnlock, unlocked, fraction }: Props) {
  const reduced = useReducedMotion();
  const clamped = Math.max(0, Math.min(1, fraction));
  const anim = useRef(new Animated.Value(reduced ? clamped : 0)).current;

  useEffect(() => {
    if (reduced) { anim.setValue(clamped); return; }
    Animated.timing(anim, {
      toValue: clamped,
      duration: 900,
      useNativeDriver: false, // width is a layout prop
    }).start();
  }, [clamped, reduced]); // eslint-disable-line react-hooks/exhaustive-deps

  const widthPct = anim.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'] });
  const pct = Math.round(clamped * 100);
  const current = Math.min(balance, threshold);

  const message = unlocked
    ? 'Your NIVA Wallet is unlocked!'
    : remainingToUnlock > 0 && remainingToUnlock < 5
    ? `Just ₹${trim(remainingToUnlock)} more to unlock your NIVA Wallet!`
    : `Add ₹${trim(remainingToUnlock)} more to unlock your NIVA Wallet.`;

  return (
    <View style={s.wrap}>
      <View style={s.headerRow}>
        <View style={[s.iconWrap, unlocked && s.iconWrapOn]}>
          <Ionicons name={unlocked ? 'lock-open' : 'sparkles'} size={14} color={unlocked ? '#fff' : theme.colors.ink} />
        </View>
        <Text style={s.message}>{message}</Text>
      </View>

      {/* Timeline */}
      <View style={s.track}>
        <View style={s.trackBg} />
        <Animated.View style={[s.trackFill, { width: widthPct }]} />
        {/* Start node */}
        <View style={[s.node, s.nodeStart, s.nodeDone]}>
          <Text style={s.nodeLabelInline}>₹0</Text>
        </View>
        {/* End node */}
        <View style={[s.node, s.nodeEnd, unlocked ? s.nodeDone : s.nodeTodo]}>
          <Ionicons name={unlocked ? 'checkmark' : 'flag'} size={12} color={unlocked ? '#fff' : theme.colors.textMuted} />
        </View>
      </View>

      <View style={s.footerRow}>
        <Text style={s.footerText}>₹{trim(current)} <Text style={s.footerMuted}>/ ₹{trim(threshold)}</Text></Text>
        <Text style={s.footerPct}>{pct}%</Text>
      </View>
    </View>
  );
}

/** Drop a trailing ".00" so ₹10.00 reads as ₹10 but ₹2.50 stays ₹2.50. */
function trim(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
}

const s = StyleSheet.create({
  wrap: {
    backgroundColor: theme.colors.surface,
    borderRadius: 18,
    padding: 18,
    borderWidth: 1,
    borderColor: theme.colors.border,
    ...theme.shadows.card,
  },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 16 },
  iconWrap: {
    width: 28, height: 28, borderRadius: 14,
    backgroundColor: theme.colors.primarySoft,
    alignItems: 'center', justifyContent: 'center',
  },
  iconWrapOn: { backgroundColor: theme.colors.ink },
  message: { flex: 1, fontFamily: theme.fonts.semibold, fontSize: 14, color: theme.colors.textPrimary },
  track: { height: 28, justifyContent: 'center', marginHorizontal: 4 },
  trackBg: { position: 'absolute', left: 0, right: 0, height: 6, borderRadius: 3, backgroundColor: theme.colors.border },
  trackFill: { position: 'absolute', left: 0, height: 6, borderRadius: 3, backgroundColor: theme.colors.ink },
  node: {
    position: 'absolute',
    width: 26, height: 26, borderRadius: 13,
    alignItems: 'center', justifyContent: 'center',
    borderWidth: 2,
  },
  nodeStart: { left: -2 },
  nodeEnd: { right: -2 },
  nodeDone: { backgroundColor: theme.colors.ink, borderColor: theme.colors.ink },
  nodeTodo: { backgroundColor: theme.colors.surface, borderColor: theme.colors.borderStrong },
  nodeLabelInline: { fontFamily: theme.fonts.bold, fontSize: 9, color: '#fff' },
  footerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 12 },
  footerText: { fontFamily: theme.fonts.bold, fontSize: 14, color: theme.colors.textPrimary },
  footerMuted: { fontFamily: theme.fonts.regular, color: theme.colors.textMuted },
  footerPct: { fontFamily: theme.fonts.bold, fontSize: 13, color: theme.colors.textSecondary },
});
