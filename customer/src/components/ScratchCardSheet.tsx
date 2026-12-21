/**
 * ScratchCardSheet — NIVA Customer App
 *
 * Premium interactive scratch-card experience shown after a successful order.
 *
 * UX flow:
 *   OrderSuccessOverlay fades out
 *   → This sheet slides up as a full-screen overlay
 *   → Customer sees a dark-coated scratch area
 *   → Customer scratches with finger (SVG Mask + PanResponder)
 *   → At 10% coverage the remaining coating fades away automatically
 *   → Reward amount pops in with spring animation
 *   → Claim API is called (atomic, idempotent)
 *   → "Open Wallet" button appears → navigates to Wallet tab
 *
 * Scratch technique:
 *   Each finger stroke is a SVG <Path> inside a <Mask>.
 *   The Mask starts all-white (coating visible everywhere).
 *   Black paths in the Mask erase the coating where the user has scratched.
 *   react-native-svg v15 handles SVG masks correctly on Android.
 *
 * Coverage tracking:
 *   A 40×20 pixel grid over the scratch area (800 cells).
 *   Each new scratch point marks nearby cells using the brush radius.
 *   At ≥10% (80 cells), full reveal is triggered.
 *
 * Performance:
 *   - Scratch data stored in refs during gesture to avoid per-pixel re-renders.
 *   - React state updated at most every 2nd gesture point (~30 fps on Android).
 *   - Each stroke is one SVG <Path> element (not thousands of circles).
 *   - Animated.Value + useNativeDriver for all opacity/scale transitions.
 *
 * Idempotency:
 *   - `revealedRef` guards against double-triggering the reveal animation.
 *   - The backend claim RPC is fully idempotent (re-calling it returns the
 *     same amount and never double-credits the wallet).
 *   - If the network request fails: a "Retry" button re-calls the claim.
 *   - If the reward is already scratched/credited: the backend returns the
 *     existing amount and the UI shows the correct state.
 */

import React, {
  useCallback, useEffect, useRef, useState,
} from 'react';
import {
  View, Text, StyleSheet, Animated, TouchableOpacity,
  PanResponder, Dimensions, Modal, ActivityIndicator, Platform,
} from 'react-native';
import Svg, {
  Defs, Mask, Rect, Path, LinearGradient, Stop,
  Text as SvgText,
} from 'react-native-svg';
import * as Haptics from 'expo-haptics';
import { router } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { theme } from '../theme';
import { walletApi, type WalletReward, type ClaimRewardResult } from '../services/nivaApi';

// ─── Layout constants ─────────────────────────────────────────────────────────

const { width: SW, height: SH } = Dimensions.get('window');
const CARD_H_PAD   = 24;
const CARD_WIDTH   = SW - CARD_H_PAD * 2;
const SCRATCH_H    = 170;        // height of the interactive scratch zone
const BRUSH_D      = 52;         // visible stroke diameter (looks satisfying)
const BRUSH_R      = BRUSH_D / 2;// radius used for coverage grid calculation

// Coverage grid: 40 cols × 20 rows = 800 cells
const GRID_COLS  = 40;
const GRID_ROWS  = 20;
const CELL_W     = CARD_WIDTH / GRID_COLS;
const CELL_H     = SCRATCH_H  / GRID_ROWS;
const TOTAL_CELLS = GRID_COLS * GRID_ROWS;   // 800
const REVEAL_THRESHOLD = 0.10;              // 10% = 80 cells

// ─── Grid coverage helper ─────────────────────────────────────────────────────

function markCoveredCells(
  cx: number,
  cy: number,
  r: number,
  cells: Set<string>,
): void {
  const minCol = Math.max(0, Math.floor((cx - r) / CELL_W));
  const maxCol = Math.min(GRID_COLS - 1, Math.ceil((cx + r) / CELL_W));
  const minRow = Math.max(0, Math.floor((cy - r) / CELL_H));
  const maxRow = Math.min(GRID_ROWS - 1, Math.ceil((cy + r) / CELL_H));

  for (let col = minCol; col <= maxCol; col++) {
    for (let row = minRow; row <= maxRow; row++) {
      const cellCx = (col + 0.5) * CELL_W;
      const cellCy = (row + 0.5) * CELL_H;
      const dist = Math.sqrt((cx - cellCx) ** 2 + (cy - cellCy) ** 2);
      if (dist <= r) {
        cells.add(`${col},${row}`);
      }
    }
  }
}

// ─── Props ────────────────────────────────────────────────────────────────────

export interface ScratchCardSheetProps {
  /** UUID of the successfully placed order */
  orderId: string | null;
  /** Customer JWT for API calls */
  token: string | null;
  /** Whether the sheet is visible */
  visible: boolean;
  /** Called after navigation away from this sheet */
  onDone: () => void;
}

// ─── Component ────────────────────────────────────────────────────────────────

export function ScratchCardSheet({
  orderId, token, visible, onDone,
}: ScratchCardSheetProps) {
  const insets = useSafeAreaInsets();

  // ── Reward loading ─────────────────────────────────────────────────────────
  const [reward,     setReward]     = useState<WalletReward | null>(null);
  const [loadingReward, setLoadingReward] = useState(false);

  // ── Scratch state ──────────────────────────────────────────────────────────
  // SVG paths — each completed stroke + the in-progress one are stored here
  const [completedStrokes,  setCompletedStrokes]  = useState<string[]>([]);
  const [liveStrokeSvg,     setLiveStrokeSvg]     = useState('');

  // Refs (mutated inside PanResponder without triggering re-renders)
  const currentStrokeRef = useRef('');
  const scratchedCells   = useRef<Set<string>>(new Set());
  const revealedRef      = useRef(false);
  const pointCounterRef  = useRef(0);

  // ── Reveal / claim state ───────────────────────────────────────────────────
  const [revealed,     setRevealed]     = useState(false);
  const [claiming,     setClaiming]     = useState(false);
  const [claimResult,  setClaimResult]  = useState<ClaimRewardResult | null>(null);
  const [claimError,   setClaimError]   = useState(false);

  // ── Animated values ────────────────────────────────────────────────────────
  const sheetSlide     = useRef(new Animated.Value(SH)).current;  // slides up from bottom
  const coatingOpacity = useRef(new Animated.Value(1)).current;
  const amountScale    = useRef(new Animated.Value(0.3)).current;
  const amountOpacity  = useRef(new Animated.Value(0)).current;
  const ctaTranslateY  = useRef(new Animated.Value(16)).current;
  const ctaOpacity     = useRef(new Animated.Value(0)).current;

  // ─────────────────────────────────────────────────────────────────────────

  // Reset all state whenever the sheet becomes invisible (e.g. navigating back)
  useEffect(() => {
    if (!visible) {
      // reset scratch state for next time
      setReward(null);
      setCompletedStrokes([]);
      setLiveStrokeSvg('');
      currentStrokeRef.current = '';
      scratchedCells.current   = new Set();
      revealedRef.current      = false;
      pointCounterRef.current  = 0;
      setRevealed(false);
      setClaiming(false);
      setClaimResult(null);
      setClaimError(false);
      // Reset animated values
      sheetSlide.setValue(SH);
      coatingOpacity.setValue(1);
      amountScale.setValue(0.3);
      amountOpacity.setValue(0);
      ctaTranslateY.setValue(16);
      ctaOpacity.setValue(0);
    }
  }, [visible]); // eslint-disable-line react-hooks/exhaustive-deps

  // Fetch reward and slide in
  useEffect(() => {
    if (!visible || !orderId || !token) return;
    setLoadingReward(true);

    walletApi.getRewardByOrder(orderId, token)
      .then((res) => {
        setReward(res.reward ?? null);
        // Slide sheet up
        Animated.spring(sheetSlide, {
          toValue:         0,
          useNativeDriver: true,
          tension:         52,
          friction:        9,
          bounciness:      0,
        }).start();
      })
      .catch(() => {
        // Reward fetch failed — skip scratch card, navigate to order
        onDone();
        router.replace(`/order/${orderId}` as any);
      })
      .finally(() => setLoadingReward(false));
  }, [visible, orderId, token]); // eslint-disable-line react-hooks/exhaustive-deps

  // If reward is null after loading (order not eligible), skip
  useEffect(() => {
    if (!loadingReward && visible && reward === null && orderId) {
      // No reward for this order — go straight to order detail
      onDone();
      router.replace(`/order/${orderId}` as any);
    }
  }, [loadingReward, reward, visible]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Claim API ─────────────────────────────────────────────────────────────

  const doClaim = useCallback(async () => {
    if (!reward || !token || claiming) return;
    setClaiming(true);
    setClaimError(false);
    try {
      const res = await walletApi.claimReward(reward.id, token);
      setClaimResult(res);
      if (res.success && (res.credited || res.amount !== undefined)) {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      }
      // Show CTA button after claim resolves
      Animated.parallel([
        Animated.timing(ctaOpacity,     { toValue: 1, duration: 280, useNativeDriver: true }),
        Animated.spring(ctaTranslateY,  { toValue: 0, useNativeDriver: true, bounciness: 6, speed: 16 }),
      ]).start();
    } catch {
      setClaimError(true);
      // Still show CTA so user can retry or go to wallet
      Animated.parallel([
        Animated.timing(ctaOpacity,     { toValue: 1, duration: 280, useNativeDriver: true }),
        Animated.spring(ctaTranslateY,  { toValue: 0, useNativeDriver: true, bounciness: 6, speed: 16 }),
      ]).start();
    } finally {
      setClaiming(false);
    }
  }, [reward, token, claiming, ctaOpacity, ctaTranslateY]);

  // ── Full-reveal animation (triggered at 10% coverage) ─────────────────────

  const triggerRevealFlow = useCallback(() => {
    // Snap current SVG state before reveal
    setCompletedStrokes((prev) => {
      const c = currentStrokeRef.current;
      return c ? [...prev, c] : prev;
    });
    setLiveStrokeSvg('');
    setRevealed(true);

    // Haptic: success on reveal
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});

    // 1. Fade out the remaining coating
    Animated.timing(coatingOpacity, {
      toValue:         0,
      duration:        420,
      useNativeDriver: true,
    }).start();

    // 2. Staggered: pop in the reward amount after coating starts fading
    setTimeout(() => {
      Animated.parallel([
        Animated.spring(amountScale, {
          toValue:         1,
          bounciness:      14,
          speed:           10,
          useNativeDriver: true,
        }),
        Animated.timing(amountOpacity, {
          toValue:         1,
          duration:        260,
          useNativeDriver: true,
        }),
      ]).start(() => {
        // Stronger haptic when the amount fully appears
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => {});
      });
    }, 180);

    // 3. Call claim API
    doClaim();
  }, [doClaim, coatingOpacity, amountScale, amountOpacity]);

  // Store triggerRevealFlow in a ref so PanResponder (created once) can call it
  const triggerRevealRef = useRef(triggerRevealFlow);
  useEffect(() => { triggerRevealRef.current = triggerRevealFlow; }, [triggerRevealFlow]);

  // ── PanResponder ──────────────────────────────────────────────────────────

  const panResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => !revealedRef.current,
      onMoveShouldSetPanResponder:  () => !revealedRef.current,

      onPanResponderGrant: (evt) => {
        if (revealedRef.current) return;
        const { locationX, locationY } = evt.nativeEvent;

        currentStrokeRef.current = `M ${locationX.toFixed(1)} ${locationY.toFixed(1)}`;
        markCoveredCells(locationX, locationY, BRUSH_R, scratchedCells.current);

        setLiveStrokeSvg(currentStrokeRef.current);
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});

        const coverage = scratchedCells.current.size / TOTAL_CELLS;
        if (coverage >= REVEAL_THRESHOLD && !revealedRef.current) {
          revealedRef.current = true;
          triggerRevealRef.current();
        }
      },

      onPanResponderMove: (evt) => {
        if (revealedRef.current) return;
        const { locationX, locationY } = evt.nativeEvent;

        currentStrokeRef.current += ` L ${locationX.toFixed(1)} ${locationY.toFixed(1)}`;
        markCoveredCells(locationX, locationY, BRUSH_R, scratchedCells.current);

        const coverage = scratchedCells.current.size / TOTAL_CELLS;
        if (coverage >= REVEAL_THRESHOLD && !revealedRef.current) {
          revealedRef.current = true;
          triggerRevealRef.current();
          return;
        }

        // Throttle SVG state updates to ~30fps on Android
        pointCounterRef.current++;
        if (pointCounterRef.current % 2 === 0) {
          setLiveStrokeSvg(currentStrokeRef.current);
        }
      },

      onPanResponderRelease: () => {
        if (!currentStrokeRef.current || revealedRef.current) return;
        const finished = currentStrokeRef.current;
        currentStrokeRef.current = '';
        setCompletedStrokes((prev) => [...prev, finished]);
        setLiveStrokeSvg('');
      },

      onPanResponderTerminate: () => {
        if (!currentStrokeRef.current) return;
        const finished = currentStrokeRef.current;
        currentStrokeRef.current = '';
        setCompletedStrokes((prev) => [...prev, finished]);
        setLiveStrokeSvg('');
      },
    })
  ).current;

  // ── Navigation helpers ────────────────────────────────────────────────────

  const goToWallet = useCallback(() => {
    onDone();
    router.replace('/(tabs)/wallet');
  }, [onDone]);

  const goToOrder = useCallback(() => {
    if (!orderId) { onDone(); router.replace('/(tabs)/orders'); return; }
    onDone();
    router.replace(`/order/${orderId}` as any);
  }, [orderId, onDone]);

  // ── Derived display values ────────────────────────────────────────────────

  const amount     = claimResult?.amount ?? 0;
  const credited   = claimResult?.credited ?? false;
  const isVoid     = claimResult?.void ?? false;
  const isFirstOrd = claimResult?.isFirstOrder ?? reward?.isFirstOrder ?? false;

  const amountText = isVoid
    ? '—'
    : amount > 0
    ? `₹${amount}`
    : '₹0';

  const headlineText = isVoid
    ? 'Reward Unavailable'
    : amount > 0
    ? '🎉 You Won!'
    : 'Better Luck Next Time';

  const subText = isVoid
    ? 'This reward is no longer available as the order was not completed.'
    : amount > 0 && credited
    ? 'Added to your NIVA Wallet!'
    : amount > 0
    ? 'Will be credited once your order is delivered.'
    : 'No reward this time — keep ordering for a chance to win!';

  // ── Skip (no reward case) ─────────────────────────────────────────────────

  if (!visible) return null;

  // Show loading while reward is being fetched
  if (loadingReward || (!reward && !loadingReward)) {
    return (
      <Modal visible={visible} transparent animationType="none" statusBarTranslucent>
        <View style={s.backdrop}>
          <ActivityIndicator color={theme.colors.surface} size="large" />
        </View>
      </Modal>
    );
  }

  // ── Render ────────────────────────────────────────────────────────────────

  return (
    <Modal visible={visible} transparent animationType="none" statusBarTranslucent>
      <View style={s.backdrop}>
        <Animated.View
          style={[
            s.sheet,
            {
              paddingBottom: Math.max(insets.bottom, 24),
              transform: [{ translateY: sheetSlide }],
            },
          ]}
        >
          {/* ── HEADER ────────────────────────────────────────────────── */}
          <View style={s.header}>
            <Text style={s.headerEyebrow}>NIVA REWARDS</Text>
            <Text style={s.headerTitle}>Your Reward Is Here!</Text>
            <Text style={s.headerSub}>
              {revealed
                ? headlineText
                : 'Scratch the card below to reveal your reward.'}
            </Text>
          </View>

          {/* ── SCRATCH CARD ─────────────────────────────────────────── */}
          <View style={s.cardWrap}>

            {/* ── Reward content (shows after reveal) ──────────────────── */}
            <Animated.View
              style={[
                s.rewardContent,
                { opacity: amountOpacity, transform: [{ scale: amountScale }] },
              ]}
              pointerEvents="none"
            >
              {claiming ? (
                <ActivityIndicator color={theme.colors.textPrimary} size="small" />
              ) : claimError ? (
                <Text style={s.rewardError}>Network error — tap Retry below</Text>
              ) : (
                <>
                  <Text style={s.rewardAmount}>{amountText}</Text>
                  <Text style={s.rewardLabel}>
                    {isVoid
                      ? 'Not Available'
                      : amount > 0 && isFirstOrd
                      ? '✨ First Order Reward!'
                      : amount > 0
                      ? 'Order Reward'
                      : 'No reward'}
                  </Text>
                  {amount > 0 && (
                    <Text style={s.rewardSub} numberOfLines={2}>{subText}</Text>
                  )}
                </>
              )}
            </Animated.View>

            {/* ── SVG scratch coating ──────────────────────────────────── */}
            <Animated.View
              style={[s.coatingWrap, { opacity: coatingOpacity }]}
              {...(!revealed ? panResponder.panHandlers : {})}
            >
              <Svg width={CARD_WIDTH} height={SCRATCH_H}>
                <Defs>
                  {/* Dark-to-darker shimmer for the coating */}
                  <LinearGradient id="coating-grad" x1="0" y1="0" x2="0" y2="1">
                    <Stop offset="0"   stopColor="#222222" stopOpacity="1" />
                    <Stop offset="0.5" stopColor="#1A1A1A" stopOpacity="1" />
                    <Stop offset="1"   stopColor="#2A2A2A" stopOpacity="1" />
                  </LinearGradient>

                  {/*
                    Scratch mask:
                    White = coating is visible
                    Black paths = coating is erased (finger stroke)
                  */}
                  <Mask id="scratch-mask">
                    <Rect
                      x="0" y="0"
                      width={CARD_WIDTH} height={SCRATCH_H}
                      fill="white"
                    />
                    {/* Completed finger strokes */}
                    {completedStrokes.map((d, i) => (
                      <Path
                        key={i}
                        d={d}
                        stroke="black"
                        strokeWidth={BRUSH_D}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        fill="none"
                      />
                    ))}
                    {/* Current in-progress stroke */}
                    {liveStrokeSvg ? (
                      <Path
                        d={liveStrokeSvg}
                        stroke="black"
                        strokeWidth={BRUSH_D}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        fill="none"
                      />
                    ) : null}
                  </Mask>
                </Defs>

                {/* The coating rectangle — only shows where mask is white */}
                <Rect
                  x="0" y="0"
                  width={CARD_WIDTH} height={SCRATCH_H}
                  fill="url(#coating-grad)"
                  mask="url(#scratch-mask)"
                />

                {/* Instruction text drawn on the coating */}
                {!revealed && (
                  <SvgText
                    x={CARD_WIDTH / 2}
                    y={SCRATCH_H / 2 - 10}
                    textAnchor="middle"
                    fill="#9A9A9A"
                    fontSize="13"
                    fontWeight="600"
                    letterSpacing="1"
                  >
                    SCRATCH HERE TO REVEAL
                  </SvgText>
                )}
                {!revealed && (
                  <SvgText
                    x={CARD_WIDTH / 2}
                    y={SCRATCH_H / 2 + 12}
                    textAnchor="middle"
                    fill="#6A6A6A"
                    fontSize="11"
                  >
                    ← swipe your finger →
                  </SvgText>
                )}
              </Svg>
            </Animated.View>

          </View>{/* cardWrap */}

          {/* ── ORDER INFO ───────────────────────────────────────────── */}
          <View style={s.orderInfo}>
            {reward?.orderNumber ? (
              <Text style={s.orderInfoText}>
                Order #{reward.orderNumber}
                {reward.vendorName ? ` · ${reward.vendorName}` : ''}
              </Text>
            ) : null}
          </View>

          {/* ── CTA BUTTONS ─────────────────────────────────────────── */}
          <Animated.View
            style={[
              s.ctaWrap,
              { opacity: ctaOpacity, transform: [{ translateY: ctaTranslateY }] },
            ]}
          >
            {claimError ? (
              <TouchableOpacity
                style={s.ctaBtn}
                onPress={doClaim}
                activeOpacity={0.85}
                disabled={claiming}
              >
                <Text style={s.ctaBtnText}>
                  {claiming ? 'Retrying…' : 'Retry'}
                </Text>
              </TouchableOpacity>
            ) : null}

            <TouchableOpacity
              style={[s.ctaBtn, s.ctaBtnPrimary]}
              onPress={goToWallet}
              activeOpacity={0.85}
            >
              <Ionicons name="wallet-outline" size={18} color="#fff" style={{ marginRight: 6 }} />
              <Text style={[s.ctaBtnText, { color: '#fff' }]}>Open Wallet</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={s.ctaBtnSecondary}
              onPress={goToOrder}
              activeOpacity={0.7}
            >
              <Text style={s.ctaBtnSecondaryText}>View Order Details</Text>
            </TouchableOpacity>
          </Animated.View>

        </Animated.View>
      </View>
    </Modal>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.65)',
    alignItems: 'center',
    justifyContent: 'flex-end',
  },

  sheet: {
    width: SW,
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    paddingTop: 20,
    paddingHorizontal: CARD_H_PAD,
    // Shadow above sheet
    shadowColor: '#000',
    shadowOffset: { width: 0, height: -6 },
    shadowOpacity: 0.18,
    shadowRadius: 20,
    elevation: 30,
  },

  // ── Header ──
  header: {
    alignItems: 'center',
    marginBottom: 20,
    gap: 4,
  },
  headerEyebrow: {
    fontFamily: theme.fonts.semibold,
    fontSize:   10,
    color:      theme.colors.textMuted,
    letterSpacing: 2,
    textTransform: 'uppercase',
  },
  headerTitle: {
    fontFamily: theme.fonts.bold,
    fontSize:   22,
    color:      theme.colors.textPrimary,
    letterSpacing: -0.4,
  },
  headerSub: {
    fontFamily: theme.fonts.regular,
    fontSize:   13.5,
    color:      theme.colors.textSecondary,
    textAlign:  'center',
    paddingHorizontal: 24,
    lineHeight: 20,
  },

  // ── Scratch card ──
  cardWrap: {
    width: CARD_WIDTH,
    height: SCRATCH_H,
    borderRadius: theme.radii.lg,
    overflow: 'hidden',
    backgroundColor: '#F5F5F5',
    // Subtle card border
    borderWidth: 1,
    borderColor: '#E8E8E8',
    // Drop shadow
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.12,
    shadowRadius: 12,
    elevation: 6,
  },

  // Reward content (behind the coating)
  rewardContent: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingHorizontal: 24,
    backgroundColor: '#FFFFFF',
    zIndex: 1,
  },
  rewardAmount: {
    fontFamily: theme.fonts.bold,
    fontSize:   56,
    color:      theme.colors.textPrimary,
    letterSpacing: -2,
    lineHeight: 60,
  },
  rewardLabel: {
    fontFamily: theme.fonts.semibold,
    fontSize:   15,
    color:      theme.colors.textPrimary,
  },
  rewardSub: {
    fontFamily: theme.fonts.regular,
    fontSize:   12,
    color:      theme.colors.textSecondary,
    textAlign:  'center',
    marginTop:  2,
  },
  rewardError: {
    fontFamily: theme.fonts.medium,
    fontSize:   13,
    color:      theme.colors.error,
    textAlign:  'center',
  },

  // The SVG coating layer sits on top of the reward content
  coatingWrap: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 2,
  },

  // ── Order info ──
  orderInfo: {
    alignItems: 'center',
    marginTop: 14,
  },
  orderInfoText: {
    fontFamily: theme.fonts.medium,
    fontSize:   12,
    color:      theme.colors.textMuted,
  },

  // ── CTA ──
  ctaWrap: {
    marginTop: 20,
    gap: 10,
  },
  ctaBtn: {
    height:          50,
    borderRadius:    theme.radii.md,
    backgroundColor: '#F5F5F5',
    alignItems:      'center',
    justifyContent:  'center',
    flexDirection:   'row',
  },
  ctaBtnPrimary: {
    backgroundColor: '#1A1A1A',
  },
  ctaBtnText: {
    fontFamily: theme.fonts.bold,
    fontSize:   15,
    color:      theme.colors.textPrimary,
  },
  ctaBtnSecondary: {
    height:     44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ctaBtnSecondaryText: {
    fontFamily: theme.fonts.medium,
    fontSize:   13.5,
    color:      theme.colors.textMuted,
  },
});
