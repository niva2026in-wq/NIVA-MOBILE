/**
 * WalletScratchDeck — horizontal deck of the customer's scratch cards.
 *
 * Shows every card returned by the backend with its true state:
 *   • pending   → covered "Scratch to Reveal" card, tappable → opens the
 *                 full-screen scratch modal (reward amount stays hidden; the
 *                 backend only reveals it on claim).
 *   • scratched/credited → revealed result (₹amount won, or a friendly "no luck"
 *                 face for a ₹0 card). Not tappable — a used card can't be
 *                 re-scratched.
 *   • void      → unavailable (order was cancelled/rejected).
 *
 * Nothing here decides win/lose or amounts — it renders backend data only.
 */
import React, { useEffect, useRef } from 'react';
import { View, Text, StyleSheet, ScrollView, Pressable, Animated } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { theme } from '../../theme';
import type { WalletReward } from '../../services/nivaApi';
import { useReducedMotion } from './useReducedMotion';

interface Props {
  rewards: WalletReward[];
  onOpen: (reward: WalletReward) => void;
}

export function WalletScratchDeck({ rewards, onOpen }: Props) {
  // Pending (available) first, then revealed/used, then void — the order the
  // customer cares about.
  const rank = (r: WalletReward) =>
    r.status === 'pending' ? 0 : r.status === 'scratched' || r.status === 'credited' ? 1 : 2;
  const ordered = [...rewards].sort(
    (a, b) => rank(a) - rank(b) || +new Date(b.createdAt) - +new Date(a.createdAt),
  );

  if (ordered.length === 0) {
    return (
      <View style={s.empty}>
        <View style={s.emptyIcon}><Ionicons name="gift-outline" size={22} color={theme.colors.textMuted} /></View>
        <Text style={s.emptyTitle}>No scratch cards yet</Text>
        <Text style={s.emptySub}>Place an order to earn a NIVA scratch card and win wallet rewards.</Text>
      </View>
    );
  }

  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.row}>
      {ordered.map((r, i) => (
        <ScratchPreview key={r.id} reward={r} index={i} onOpen={onOpen} />
      ))}
    </ScrollView>
  );
}

function ScratchPreview({ reward, index, onOpen }: { reward: WalletReward; index: number; onOpen: (r: WalletReward) => void }) {
  const reduced = useReducedMotion();
  const anim = useRef(new Animated.Value(reduced ? 1 : 0)).current;

  useEffect(() => {
    if (reduced) { anim.setValue(1); return; }
    Animated.spring(anim, { toValue: 1, delay: Math.min(index * 70, 500), useNativeDriver: true, bounciness: 7, speed: 12 }).start();
  }, [reduced]); // eslint-disable-line react-hooks/exhaustive-deps

  const pending = reward.status === 'pending';
  const revealed = reward.status === 'scratched' || reward.status === 'credited';
  const isVoid = reward.status === 'void';
  const won = revealed && (reward.amount ?? 0) > 0;

  const animStyle = {
    opacity: anim,
    transform: [
      { scale: anim.interpolate({ inputRange: [0, 1], outputRange: [0.9, 1] }) },
      { translateY: anim.interpolate({ inputRange: [0, 1], outputRange: [14, 0] }) },
    ],
  };

  const body = (
    <Animated.View style={[s.card, pending ? s.cardPending : s.cardRevealed, animStyle]}>
      {pending ? (
        <>
          <View style={s.coverGloss} pointerEvents="none" />
          <View style={s.giftWrap}><Ionicons name="gift" size={26} color="#fff" /></View>
          <Text style={s.coverTitle}>Scratch{'\n'}to Reveal</Text>
          <View style={s.coverTag}><Ionicons name="finger-print" size={11} color="rgba(255,255,255,0.8)" /><Text style={s.coverTagText}>Tap to open</Text></View>
        </>
      ) : won ? (
        <>
          <View style={s.wonBadge}><Ionicons name="checkmark" size={12} color="#fff" /></View>
          <Text style={s.wonAmount}>₹{(reward.amount ?? 0).toFixed(0)}</Text>
          <Text style={s.wonLabel}>{reward.status === 'credited' ? 'Added to wallet' : 'Credited on delivery'}</Text>
          <Text style={s.metaLine} numberOfLines={1}>{reward.vendorName || 'NIVA reward'}</Text>
        </>
      ) : isVoid ? (
        <>
          <Ionicons name="close-circle-outline" size={26} color={theme.colors.textMuted} />
          <Text style={s.resultLabel}>Unavailable</Text>
          <Text style={s.metaLine} numberOfLines={1}>Order not completed</Text>
        </>
      ) : (
        <>
          <Ionicons name="sad-outline" size={26} color={theme.colors.textMuted} />
          <Text style={s.resultLabel}>No luck</Text>
          <Text style={s.metaLine} numberOfLines={1}>{reward.vendorName || 'Better luck next time'}</Text>
        </>
      )}

      {!pending && (
        <View style={[s.usedTag, isVoid && s.usedTagMuted]}>
          <Text style={s.usedTagText}>{isVoid ? 'EXPIRED' : 'REVEALED'}</Text>
        </View>
      )}
    </Animated.View>
  );

  if (!pending) return body;

  return (
    <Pressable onPress={() => onOpen(reward)} accessibilityRole="button" accessibilityLabel="Open scratch card">
      {body}
    </Pressable>
  );
}

const CARD_W = 150;
const CARD_H = 184;

const s = StyleSheet.create({
  row: { gap: 14, paddingVertical: 4, paddingRight: 8 },
  card: {
    width: CARD_W, height: CARD_H, borderRadius: 20,
    alignItems: 'center', justifyContent: 'center', gap: 6,
    paddingHorizontal: 12, overflow: 'hidden',
  },
  cardPending: {
    backgroundColor: '#161616',
    borderWidth: 1, borderColor: '#2A2A2A',
    shadowColor: '#000', shadowOffset: { width: 0, height: 8 }, shadowOpacity: 0.22, shadowRadius: 14, elevation: 8,
  },
  cardRevealed: {
    backgroundColor: theme.colors.surface,
    borderWidth: 1, borderColor: theme.colors.border,
    ...theme.shadows.card,
  },
  coverGloss: { position: 'absolute', top: 0, left: 0, right: 0, height: '50%', backgroundColor: 'rgba(255,255,255,0.05)' },
  giftWrap: { width: 48, height: 48, borderRadius: 24, backgroundColor: 'rgba(255,255,255,0.12)', alignItems: 'center', justifyContent: 'center', marginBottom: 2 },
  coverTitle: { fontFamily: theme.fonts.bold, fontSize: 15, color: '#fff', textAlign: 'center', lineHeight: 19 },
  coverTag: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4, backgroundColor: 'rgba(255,255,255,0.1)', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 },
  coverTagText: { fontFamily: theme.fonts.medium, fontSize: 10.5, color: 'rgba(255,255,255,0.8)' },
  wonBadge: { position: 'absolute', top: 12, right: 12, width: 20, height: 20, borderRadius: 10, backgroundColor: theme.colors.success, alignItems: 'center', justifyContent: 'center' },
  wonAmount: { fontFamily: theme.fonts.bold, fontSize: 34, color: theme.colors.ink, letterSpacing: -1 },
  wonLabel: { fontFamily: theme.fonts.semibold, fontSize: 11.5, color: theme.colors.textSecondary },
  resultLabel: { fontFamily: theme.fonts.bold, fontSize: 15, color: theme.colors.textSecondary, marginTop: 2 },
  metaLine: { fontFamily: theme.fonts.regular, fontSize: 10.5, color: theme.colors.textMuted, textAlign: 'center', paddingHorizontal: 4 },
  usedTag: { position: 'absolute', bottom: 12, backgroundColor: theme.colors.primarySoft, paddingHorizontal: 10, paddingVertical: 3, borderRadius: 999 },
  usedTagMuted: { backgroundColor: theme.colors.errorSoft },
  usedTagText: { fontFamily: theme.fonts.bold, fontSize: 9, letterSpacing: 0.8, color: theme.colors.textMuted },

  empty: { backgroundColor: theme.colors.surface, borderRadius: 18, padding: 22, borderWidth: 1, borderColor: theme.colors.border, alignItems: 'center', gap: 6 },
  emptyIcon: { width: 48, height: 48, borderRadius: 24, backgroundColor: theme.colors.primarySoft, alignItems: 'center', justifyContent: 'center', marginBottom: 4 },
  emptyTitle: { fontFamily: theme.fonts.bold, fontSize: 15, color: theme.colors.textPrimary },
  emptySub: { fontFamily: theme.fonts.regular, fontSize: 12.5, color: theme.colors.textSecondary, textAlign: 'center', lineHeight: 18 },
});
