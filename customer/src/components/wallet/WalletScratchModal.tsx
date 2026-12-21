/**
 * WalletScratchModal — full-screen, genuinely interactive scratch experience.
 *
 * Opened from the wallet deck when the customer taps a PENDING card. Flow:
 *   1. The card "opens" with a 3D scale + perspective flip (not an instant
 *      reveal) and a light haptic.
 *   2. A metallic silver coating covers the reward. The customer physically
 *      scratches it with a finger (react-native-svg <Mask> + PanResponder) — the
 *      same proven technique as the post-order ScratchCardSheet.
 *   3. Coverage is tracked on a cell grid. At ≈12% scratched (within the 10–15%
 *      target) the reward is revealed automatically — no need to clear the whole
 *      card, and a stray tap never triggers it.
 *   4. ONLY THEN is the backend claim called (`walletApi.claimReward`), so the
 *      amount is never known — let alone shown — before the threshold.
 *
 * Outcomes (always decided by the backend, never the frontend):
 *   • Win (amount > 0): falling ribbons (shared Confetti) + strong success
 *     vibration, the amount revealed large, a "Congratulations!" message, and a
 *     credited / credited-on-delivery note. The wallet is credited exactly once
 *     (idempotent reveal RPC).
 *   • No win (amount = 0): a friendly sad-face and one playful message, gentle
 *     haptic, no wallet change.
 *   • Void (order cancelled/rejected): a clear "unavailable" state.
 *
 * Idempotency / safety: a used card is never tappable in the deck, the reveal is
 * guarded by a ref, and the claim RPC returns the same result on every retry
 * (network failure → Retry; app restart → reopening a still-pending card
 * re-claims safely and never double-credits).
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View, Text, StyleSheet, Animated, TouchableOpacity,
  PanResponder, Dimensions, Modal, ActivityIndicator, BackHandler,
} from 'react-native';
import Svg, { Defs, Mask, Rect, Path, LinearGradient, Stop, Text as SvgText } from 'react-native-svg';
import * as Haptics from 'expo-haptics';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { theme } from '../../theme';
import { Confetti } from '../Confetti';
import { walletApi, type WalletReward, type ClaimRewardResult } from '../../services/nivaApi';

const { width: SW, height: SH } = Dimensions.get('window');
const H_PAD = 24;
const CARD_W = SW - H_PAD * 2;
const SCRATCH_H = 240;
const BRUSH_D = 56;
const BRUSH_R = BRUSH_D / 2;

// Coverage grid (≈12% reveal threshold — inside the 10–15% spec window).
const GRID_COLS = 44;
const GRID_ROWS = 26;
const CELL_W = CARD_W / GRID_COLS;
const CELL_H = SCRATCH_H / GRID_ROWS;
const TOTAL_CELLS = GRID_COLS * GRID_ROWS;
const REVEAL_THRESHOLD = 0.12;

const SAD_MESSAGES: Array<{ title: string; sub: string }> = [
  { title: 'Oops! Today is not your day!', sub: "Don't worry. Your lucky moment is waiting somewhere ahead!" },
  { title: 'No luck this time!', sub: 'Your next surprise could be a winner.' },
  { title: 'The rewards are playing hide and seek!', sub: 'Keep ordering — the next one could be yours.' },
  { title: 'Not this time!', sub: 'But your lucky day is coming. Stay tuned!' },
];

function markCoveredCells(cx: number, cy: number, r: number, cells: Set<string>): void {
  const minCol = Math.max(0, Math.floor((cx - r) / CELL_W));
  const maxCol = Math.min(GRID_COLS - 1, Math.ceil((cx + r) / CELL_W));
  const minRow = Math.max(0, Math.floor((cy - r) / CELL_H));
  const maxRow = Math.min(GRID_ROWS - 1, Math.ceil((cy + r) / CELL_H));
  for (let col = minCol; col <= maxCol; col++) {
    for (let row = minRow; row <= maxRow; row++) {
      const dx = cx - (col + 0.5) * CELL_W;
      const dy = cy - (row + 0.5) * CELL_H;
      if (dx * dx + dy * dy <= r * r) cells.add(`${col},${row}`);
    }
  }
}

/** Stable sad-message pick per reward so re-renders don't shuffle the copy. */
function sadFor(id: string) {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return SAD_MESSAGES[h % SAD_MESSAGES.length];
}

function triggerWinHaptics() {
  Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
  setTimeout(() => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => {}), 90);
}

interface Props {
  reward: WalletReward | null;
  token: string | null;
  visible: boolean;
  onClose: () => void;
  onClaimed: (rewardId: string, result: ClaimRewardResult) => void;
}

export function WalletScratchModal({ reward, token, visible, onClose, onClaimed }: Props) {
  const insets = useSafeAreaInsets();

  const [completedStrokes, setCompletedStrokes] = useState<string[]>([]);
  const [liveStroke, setLiveStroke] = useState('');
  const currentStrokeRef = useRef('');
  const scratchedCells = useRef<Set<string>>(new Set());
  const revealedRef = useRef(false);
  const pointCounterRef = useRef(0);

  const [revealed, setRevealed] = useState(false);
  const [claiming, setClaiming] = useState(false);
  const [claimResult, setClaimResult] = useState<ClaimRewardResult | null>(null);
  const [claimError, setClaimError] = useState(false);
  const [confettiKey, setConfettiKey] = useState(0);

  const openAnim = useRef(new Animated.Value(0)).current;   // 3D card entrance
  const coating = useRef(new Animated.Value(1)).current;    // coating opacity
  const resultScale = useRef(new Animated.Value(1)).current;
  const resultOpacity = useRef(new Animated.Value(0)).current;
  const ctaAnim = useRef(new Animated.Value(0)).current;

  // Reset everything when the sheet closes so the next card starts clean.
  useEffect(() => {
    if (visible) return;
    setCompletedStrokes([]);
    setLiveStroke('');
    currentStrokeRef.current = '';
    scratchedCells.current = new Set();
    revealedRef.current = false;
    pointCounterRef.current = 0;
    setRevealed(false);
    setClaiming(false);
    setClaimResult(null);
    setClaimError(false);
    openAnim.setValue(0);
    coating.setValue(1);
    resultScale.setValue(1);
    resultOpacity.setValue(0);
    ctaAnim.setValue(0);
  }, [visible]); // eslint-disable-line react-hooks/exhaustive-deps

  // Entrance: 3D "card opening" + light haptic.
  useEffect(() => {
    if (!visible || !reward) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    Animated.spring(openAnim, { toValue: 1, useNativeDriver: true, tension: 40, friction: 8 }).start();
  }, [visible, reward]); // eslint-disable-line react-hooks/exhaustive-deps

  // Android hardware back closes the sheet (claim already persisted if it ran).
  useEffect(() => {
    if (!visible) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { onClose(); return true; });
    return () => sub.remove();
  }, [visible, onClose]);

  const doClaim = useCallback(async () => {
    if (!reward || !token) return;
    setClaiming(true);
    setClaimError(false);
    try {
      const res = await walletApi.claimReward(reward.id, token);
      setClaimResult(res);
      setClaiming(false);
      if (res.success) {
        onClaimed(reward.id, res);
        if ((res.amount ?? 0) > 0) {
          triggerWinHaptics();
          setConfettiKey((k) => k + 1);
        } else if (!res.void) {
          Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
        }
      }
      // Pop the revealed result in (the layer is already visible from reveal).
      resultScale.setValue(0.7);
      Animated.spring(resultScale, { toValue: 1, useNativeDriver: true, bounciness: 12, speed: 10 }).start();
      Animated.timing(ctaAnim, { toValue: 1, duration: 280, delay: 120, useNativeDriver: true }).start();
    } catch {
      setClaiming(false);
      setClaimError(true);
      Animated.timing(ctaAnim, { toValue: 1, duration: 280, useNativeDriver: true }).start();
    }
  }, [reward, token, onClaimed, resultScale, resultOpacity, ctaAnim]);

  const triggerReveal = useCallback(() => {
    setCompletedStrokes((prev) => (currentStrokeRef.current ? [...prev, currentStrokeRef.current] : prev));
    setLiveStroke('');
    setRevealed(true);
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    // Fade the coating away AND fade the result layer in, so the loading
    // spinner is visible while the backend claim resolves.
    Animated.parallel([
      Animated.timing(coating, { toValue: 0, duration: 420, useNativeDriver: true }),
      Animated.timing(resultOpacity, { toValue: 1, duration: 320, useNativeDriver: true }),
    ]).start();
    doClaim();
  }, [coating, resultOpacity, doClaim]);

  const triggerRevealRef = useRef(triggerReveal);
  useEffect(() => { triggerRevealRef.current = triggerReveal; }, [triggerReveal]);

  const pan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => !revealedRef.current,
      onMoveShouldSetPanResponder: () => !revealedRef.current,
      onPanResponderGrant: (evt) => {
        if (revealedRef.current) return;
        const { locationX, locationY } = evt.nativeEvent;
        currentStrokeRef.current = `M ${locationX.toFixed(1)} ${locationY.toFixed(1)}`;
        markCoveredCells(locationX, locationY, BRUSH_R, scratchedCells.current);
        setLiveStroke(currentStrokeRef.current);
        Haptics.selectionAsync().catch(() => {});
        if (scratchedCells.current.size / TOTAL_CELLS >= REVEAL_THRESHOLD) {
          revealedRef.current = true;
          triggerRevealRef.current();
        }
      },
      onPanResponderMove: (evt) => {
        if (revealedRef.current) return;
        const { locationX, locationY } = evt.nativeEvent;
        currentStrokeRef.current += ` L ${locationX.toFixed(1)} ${locationY.toFixed(1)}`;
        markCoveredCells(locationX, locationY, BRUSH_R, scratchedCells.current);
        if (scratchedCells.current.size / TOTAL_CELLS >= REVEAL_THRESHOLD) {
          revealedRef.current = true;
          triggerRevealRef.current();
          return;
        }
        pointCounterRef.current++;
        if (pointCounterRef.current % 2 === 0) setLiveStroke(currentStrokeRef.current);
      },
      onPanResponderRelease: () => {
        if (!currentStrokeRef.current || revealedRef.current) return;
        const finished = currentStrokeRef.current;
        currentStrokeRef.current = '';
        setCompletedStrokes((prev) => [...prev, finished]);
        setLiveStroke('');
      },
      onPanResponderTerminate: () => {
        if (!currentStrokeRef.current || revealedRef.current) return;
        const finished = currentStrokeRef.current;
        currentStrokeRef.current = '';
        setCompletedStrokes((prev) => [...prev, finished]);
        setLiveStroke('');
      },
    }),
  ).current;

  if (!visible || !reward) return null;

  const amount = claimResult?.amount ?? 0;
  const isVoid = claimResult?.void ?? false;
  const credited = claimResult?.credited ?? false;
  const won = !isVoid && amount > 0;
  const sad = sadFor(reward.id);

  const headline = isVoid ? 'Reward Unavailable' : won ? 'Congratulations!' : sad.title;
  const sub = isVoid
    ? 'This reward is no longer available because the order was not completed.'
    : won
    ? credited
      ? 'Added to your NIVA Wallet!'
      : 'It will be added to your NIVA Wallet once your order is delivered.'
    : sad.sub;

  return (
    <Modal visible transparent animationType="fade" statusBarTranslucent onRequestClose={onClose}>
      <View style={s.backdrop}>
        <Animated.View
          style={[
            s.content,
            {
              paddingTop: insets.top + 8,
              paddingBottom: Math.max(insets.bottom, 20),
              opacity: openAnim,
              transform: [
                { perspective: 1000 },
                { translateY: openAnim.interpolate({ inputRange: [0, 1], outputRange: [44, 0] }) },
                { scale: openAnim.interpolate({ inputRange: [0, 1], outputRange: [0.82, 1] }) },
                { rotateX: openAnim.interpolate({ inputRange: [0, 1], outputRange: ['16deg', '0deg'] }) },
              ],
            },
          ]}
        >
          {/* Header */}
          <View style={s.header}>
            <Text style={s.eyebrow}>NIVA REWARDS</Text>
            <Text style={s.title}>{revealed ? headline : 'Scratch to Reveal Your Reward!'}</Text>
            <Text style={s.sub}>
              {revealed ? sub : 'Use your finger to scratch the silver panel below.'}
            </Text>
          </View>

          {/* Scratch card */}
          <View style={s.cardWrap}>
            {/* Reward / result content (under the coating) */}
            <Animated.View
              style={[s.result, { opacity: revealed ? resultOpacity : 0, transform: [{ scale: revealed ? resultScale : 1 }] }]}
              pointerEvents="none"
            >
              {claiming ? (
                <ActivityIndicator color={theme.colors.ink} size="large" />
              ) : claimError ? (
                <Text style={s.resultError}>Network error — tap Retry below</Text>
              ) : isVoid ? (
                <>
                  <Ionicons name="close-circle-outline" size={52} color={theme.colors.textMuted} />
                  <Text style={s.resultLabel}>Not available</Text>
                </>
              ) : won ? (
                <>
                  <Text style={s.resultAmount}>₹{amount}</Text>
                  <Text style={s.resultLabel}>
                    {claimResult?.isFirstOrder ? '✨ First Order Reward' : 'You won a reward!'}
                  </Text>
                </>
              ) : (
                <>
                  <View style={s.sadFace}>
                    <Ionicons name="sad-outline" size={56} color={theme.colors.textSecondary} />
                  </View>
                  <Text style={s.resultLabel}>No reward this time</Text>
                </>
              )}
            </Animated.View>

            {/* Placeholder shown under the coating before reveal (no amount leak) */}
            {!revealed && (
              <View style={s.placeholder} pointerEvents="none">
                <Ionicons name="help" size={40} color={theme.colors.borderStrong} />
              </View>
            )}

            {/* Silver scratch coating */}
            <Animated.View
              style={[s.coating, { opacity: coating }]}
              {...(!revealed ? pan.panHandlers : {})}
            >
              <Svg width={CARD_W} height={SCRATCH_H}>
                <Defs>
                  <LinearGradient id="silver" x1="0" y1="0" x2="1" y2="1">
                    <Stop offset="0" stopColor="#C9CBD0" />
                    <Stop offset="0.5" stopColor="#9A9DA4" />
                    <Stop offset="1" stopColor="#C9CBD0" />
                  </LinearGradient>
                  <Mask id="scratch">
                    <Rect x="0" y="0" width={CARD_W} height={SCRATCH_H} fill="white" />
                    {completedStrokes.map((d, i) => (
                      <Path key={i} d={d} stroke="black" strokeWidth={BRUSH_D} strokeLinecap="round" strokeLinejoin="round" fill="none" />
                    ))}
                    {liveStroke ? (
                      <Path d={liveStroke} stroke="black" strokeWidth={BRUSH_D} strokeLinecap="round" strokeLinejoin="round" fill="none" />
                    ) : null}
                  </Mask>
                </Defs>
                <Rect x="0" y="0" width={CARD_W} height={SCRATCH_H} fill="url(#silver)" mask="url(#scratch)" />
                {!revealed && (
                  <SvgText x={CARD_W / 2} y={SCRATCH_H / 2 - 6} textAnchor="middle" fill="#6C6F76" fontSize="14" fontWeight="700" letterSpacing="1">
                    SCRATCH HERE
                  </SvgText>
                )}
                {!revealed && (
                  <SvgText x={CARD_W / 2} y={SCRATCH_H / 2 + 16} textAnchor="middle" fill="#80838A" fontSize="11">
                    ← swipe your finger →
                  </SvgText>
                )}
              </Svg>
            </Animated.View>
          </View>

          {reward.orderNumber ? (
            <Text style={s.orderInfo}>Order #{reward.orderNumber}{reward.vendorName ? ` · ${reward.vendorName}` : ''}</Text>
          ) : <View style={{ height: 14 }} />}

          {/* CTA */}
          <Animated.View style={[s.ctaWrap, { opacity: ctaAnim, transform: [{ translateY: ctaAnim.interpolate({ inputRange: [0, 1], outputRange: [14, 0] }) }] }]}>
            {claimError && (
              <TouchableOpacity style={[s.btn, s.btnPrimary]} onPress={doClaim} activeOpacity={0.85} disabled={claiming}>
                <Text style={s.btnPrimaryText}>{claiming ? 'Retrying…' : 'Retry'}</Text>
              </TouchableOpacity>
            )}
            {!claimError && (
              <TouchableOpacity style={[s.btn, s.btnPrimary]} onPress={onClose} activeOpacity={0.85}>
                <Ionicons name="wallet-outline" size={18} color="#fff" style={{ marginRight: 8 }} />
                <Text style={s.btnPrimaryText}>Back to Wallet</Text>
              </TouchableOpacity>
            )}
          </Animated.View>
        </Animated.View>

        {/* Dismiss affordance before reveal */}
        {!revealed && (
          <TouchableOpacity style={[s.closeBtn, { top: insets.top + 10 }]} onPress={onClose} hitSlop={12}>
            <Ionicons name="close" size={24} color="rgba(255,255,255,0.9)" />
          </TouchableOpacity>
        )}

        {/* Falling ribbons — rendered last so they celebrate IN FRONT of the
            card; pointerEvents=none keeps the CTA tappable. */}
        <Confetti fireKey={confettiKey} />
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(6,6,8,0.92)', alignItems: 'center', justifyContent: 'center' },
  content: { width: SW, paddingHorizontal: H_PAD, alignItems: 'center' },
  header: { alignItems: 'center', marginBottom: 26, gap: 6 },
  eyebrow: { fontFamily: theme.fonts.semibold, fontSize: 11, color: 'rgba(255,255,255,0.5)', letterSpacing: 2.5 },
  title: { fontFamily: theme.fonts.bold, fontSize: 24, color: '#fff', textAlign: 'center', letterSpacing: -0.4 },
  sub: { fontFamily: theme.fonts.regular, fontSize: 13.5, color: 'rgba(255,255,255,0.65)', textAlign: 'center', paddingHorizontal: 20, lineHeight: 20 },
  cardWrap: {
    width: CARD_W, height: SCRATCH_H, borderRadius: 22, overflow: 'hidden',
    backgroundColor: '#FFFFFF',
    shadowColor: '#000', shadowOffset: { width: 0, height: 16 }, shadowOpacity: 0.4, shadowRadius: 28, elevation: 20,
  },
  result: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', gap: 8, paddingHorizontal: 24, backgroundColor: '#FFFFFF', zIndex: 1 },
  resultAmount: { fontFamily: theme.fonts.bold, fontSize: 66, color: theme.colors.ink, letterSpacing: -2, lineHeight: 72 },
  resultLabel: { fontFamily: theme.fonts.semibold, fontSize: 15, color: theme.colors.textPrimary, textAlign: 'center' },
  resultError: { fontFamily: theme.fonts.medium, fontSize: 14, color: theme.colors.error, textAlign: 'center' },
  sadFace: { marginBottom: 2 },
  placeholder: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', backgroundColor: '#FFFFFF' },
  coating: { ...StyleSheet.absoluteFillObject, zIndex: 2 },
  orderInfo: { fontFamily: theme.fonts.medium, fontSize: 12, color: 'rgba(255,255,255,0.6)', marginTop: 16 },
  ctaWrap: { width: '100%', marginTop: 22, gap: 10 },
  btn: { height: 52, borderRadius: 14, alignItems: 'center', justifyContent: 'center', flexDirection: 'row' },
  btnPrimary: { backgroundColor: '#FFFFFF' },
  btnPrimaryText: { fontFamily: theme.fonts.bold, fontSize: 15.5, color: '#0E0E0E' },
  closeBtn: { position: 'absolute', right: 18, width: 40, height: 40, borderRadius: 20, backgroundColor: 'rgba(255,255,255,0.12)', alignItems: 'center', justifyContent: 'center' },
});
