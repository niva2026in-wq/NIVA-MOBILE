/**
 * WalletStreak — premium NIVA Streak experience (live 3D fire).
 *
 * Every value is backend-authoritative (GET /api/streak →
 * streakService.getCustomerStreakView): campaign name/description, required vs
 * completed DISTINCT IST ordering days, start/end dates, remaining campaign
 * days, the reward coupon (code + discount) and — once earned — the unlocked
 * coupon entitlement (code, expiry, redeemed). Nothing is computed or invented
 * on the client.
 *
 * Fire, not dots: each campaign day is a custom vector flame.
 *   • completed day  → a lit flame that gently "breathes" (burns)
 *   • current day     → a highlighted outline flame with a soft pulse
 *   • upcoming day     → a calm, inactive flame
 * Motion is monochrome (NIVA black-and-white identity), native-driver only,
 * and fully disabled under the OS reduce-motion setting. Loops are limited to
 * the hero flame + the visible completed flames, so there is no battery drain.
 *
 * Completion → celebration: when the campaign is completed and the reward
 * coupon is unlocked, the card shows a confetti burst (once per session), a
 * success haptic, the real coupon code, and Copy / Apply actions that reuse the
 * existing coupon flow (the code is already listed in the checkout CouponSheet).
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  View, Text, StyleSheet, ScrollView, Animated, Easing, Pressable, TouchableOpacity,
} from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { router } from 'expo-router';
import { theme } from '../../theme';
import { useReducedMotion } from './useReducedMotion';

// expo-clipboard is a native module; guard the import so a build that predates
// it (or Expo Go without it) degrades gracefully to "code shown, tap Apply".
let Clipboard: { setStringAsync?: (s: string) => Promise<boolean> } | null = null;
try { Clipboard = require('expo-clipboard'); } catch { Clipboard = null; }

export interface StreakReward {
  code: string;
  name?: string;
  discountType?: string;
  discountValue?: number | null;
  maxDiscount?: number | null;
  minOrderValue?: number;
}

/** Shape returned by getCustomerStreakView (camelCase). */
export interface StreakCampaign {
  campaignId: string;
  name: string;
  description?: string;
  durationDays?: number;
  requiredDays: number;
  completedDays: number;
  rawCompletedDays?: number;
  remainingDays?: number;
  remainingCampaignDays?: number;
  qualifyingDates?: string[];
  startDate?: string;
  endDate?: string;
  reward?: StreakReward | null;
  rewardLabel?: string;
  completed?: boolean;
  coupon?: {
    code: string;
    unlockedAt?: string;
    expiresAt?: string;
    redeemed?: boolean;
    expired?: boolean;
  } | null;
}

const MAX_FLAMES = 12; // keep the timeline on-screen; longer campaigns scale + scroll

// Fire once per app session per earned coupon, so reopening the Wallet doesn't
// re-celebrate every time (but a freshly-earned reward always celebrates).
const celebrated = new Set<string>();

function fmtDate(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' });
}
function fmtShort(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

// ── Flame vector ─────────────────────────────────────────────────────────────
// A designed two-layer flame (outer body + inner core), not an emoji. Rendered
// in NIVA monochrome; the "burning" look comes from shape + the breathing loop.
const OUTER = 'M12 1.6c1.5 3.9 5.4 5.9 5.4 10.9 0 1.9-.7 3.6-1.9 4.9.2-.6.3-1.3.3-2 0-2.6-1.7-4.3-2.9-5.7.3 2-.6 3.3-1.9 4.3-1.2.9-2.4 2.1-2.4 3.9 0 .6.1 1.2.3 1.7C7.5 18.3 6.6 16 6.6 13.8 6.6 9 11 7.3 12 1.6Z';
const INNER = 'M12 9.4c.9 1.6 2.6 2.6 2.6 4.8 0 1.9-1.4 3.4-3.2 3.4-1.7 0-3-1.2-3-2.9 0-1.8 1.4-2.7 2.1-3.9.2.8.9 1.3 1.5 1.5-.3-1.1-.2-2 .9-2.9Z';

type FlameState = 'done' | 'current' | 'todo';

function Flame({
  state, size = 30, reduced, delay = 0,
}: { state: FlameState; size?: number; reduced: boolean; delay?: number }) {
  const anim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    anim.stopAnimation();
    if (reduced || state === 'todo') { anim.setValue(0); return; }
    const up = state === 'done' ? 520 : 900;
    const down = state === 'done' ? 460 : 900;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(anim, { toValue: 1, duration: up, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
        Animated.timing(anim, { toValue: 0, duration: down, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
      ]),
    );
    const t = setTimeout(() => loop.start(), delay);
    return () => { clearTimeout(t); loop.stop(); };
  }, [state, reduced, delay, anim]);

  const outerFill = state === 'done' ? '#141414' : state === 'current' ? '#FFFFFF' : '#E4E4E4';
  const outerStroke = state === 'current' ? '#141414' : 'none';
  const innerFill = state === 'done' ? '#6A6A6A' : state === 'current' ? '#BDBDBD' : 'transparent';

  // done → subtle vertical "breathing" + glow pulse; current → gentle scale pulse.
  const scaleY = anim.interpolate({ inputRange: [0, 1], outputRange: state === 'done' ? [1, 1.13] : [1, 1.06] });
  const translateY = anim.interpolate({ inputRange: [0, 1], outputRange: state === 'done' ? [0, -1.6] : [0, 0] });
  const glowOpacity = anim.interpolate({ inputRange: [0, 1], outputRange: [0.06, 0.16] });

  return (
    <View style={{ width: size, height: size + 2, alignItems: 'center', justifyContent: 'center' }}>
      {state === 'done' && (
        <Animated.View
          pointerEvents="none"
          style={{
            position: 'absolute', width: size * 1.35, height: size * 1.35,
            borderRadius: size, backgroundColor: '#000', opacity: reduced ? 0.08 : glowOpacity,
          }}
        />
      )}
      <Animated.View style={{ transform: [{ translateY }, { scaleY }] }}>
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path d={OUTER} fill={outerFill} stroke={outerStroke} strokeWidth={outerStroke === 'none' ? 0 : 1.4} />
          {innerFill !== 'transparent' && <Path d={INNER} fill={innerFill} />}
        </Svg>
      </Animated.View>
    </View>
  );
}

// Bigger hero flame for the card header medallion (one continuous loop).
function HeroFlame({ active, reduced }: { active: boolean; reduced: boolean }) {
  const anim = useRef(new Animated.Value(0)).current;
  const p1 = useRef(new Animated.Value(0)).current;
  const p2 = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    anim.stopAnimation(); p1.stopAnimation(); p2.stopAnimation();
    if (reduced || !active) { anim.setValue(0); p1.setValue(0); p2.setValue(0); return; }
    const flame = Animated.loop(Animated.sequence([
      Animated.timing(anim, { toValue: 1, duration: 560, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
      Animated.timing(anim, { toValue: 0, duration: 520, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
    ]));
    const particle = (v: Animated.Value, dur: number, delay: number) =>
      Animated.loop(Animated.sequence([
        Animated.delay(delay),
        Animated.timing(v, { toValue: 1, duration: dur, easing: Easing.out(Easing.quad), useNativeDriver: true }),
        Animated.timing(v, { toValue: 0, duration: 0, useNativeDriver: true }),
      ]));
    flame.start();
    const a1 = particle(p1, 1300, 0); const a2 = particle(p2, 1500, 650);
    a1.start(); a2.start();
    return () => { flame.stop(); a1.stop(); a2.stop(); };
  }, [active, reduced, anim, p1, p2]);

  const scaleY = anim.interpolate({ inputRange: [0, 1], outputRange: [1, 1.14] });
  const translateY = anim.interpolate({ inputRange: [0, 1], outputRange: [0, -2] });
  const particleStyle = (v: Animated.Value, dx: number) => ({
    position: 'absolute' as const, top: 10, width: 3, height: 3, borderRadius: 2,
    backgroundColor: 'rgba(255,255,255,0.8)',
    opacity: v.interpolate({ inputRange: [0, 0.2, 1], outputRange: [0, 0.9, 0] }),
    transform: [
      { translateX: dx },
      { translateY: v.interpolate({ inputRange: [0, 1], outputRange: [0, -16] }) },
    ],
  });

  return (
    <View style={s.heroMedallion}>
      {active && !reduced && (<><Animated.View style={particleStyle(p1, -4)} /><Animated.View style={particleStyle(p2, 5)} /></>)}
      <Animated.View style={{ transform: [{ translateY }, { scaleY }] }}>
        <Svg width={34} height={34} viewBox="0 0 24 24">
          <Path d={OUTER} fill={active ? '#FFFFFF' : 'rgba(255,255,255,0.45)'} />
          {active && <Path d={INNER} fill="#C9C9C9" />}
        </Svg>
      </Animated.View>
    </View>
  );
}

// ── Card shell with a 3D entrance ─────────────────────────────────────────────
function StreakCard({ children, reduced }: { children: React.ReactNode; reduced: boolean }) {
  const enter = useRef(new Animated.Value(reduced ? 1 : 0)).current;
  useEffect(() => {
    if (reduced) { enter.setValue(1); return; }
    Animated.spring(enter, { toValue: 1, useNativeDriver: true, tension: 46, friction: 9 }).start();
  }, [reduced, enter]);
  return (
    <Animated.View
      style={[
        s.card,
        {
          opacity: enter,
          transform: [
            { perspective: 900 },
            { translateY: enter.interpolate({ inputRange: [0, 1], outputRange: [22, 0] }) },
            { scale: enter.interpolate({ inputRange: [0, 1], outputRange: [0.97, 1] }) },
            { rotateX: enter.interpolate({ inputRange: [0, 1], outputRange: ['10deg', '0deg'] }) },
          ],
        },
      ]}
    >
      {children}
    </Animated.View>
  );
}

export function WalletStreak({
  campaign, onCelebrate,
}: {
  campaign: StreakCampaign | null;
  /** Fired once per session when a reward is newly earned, so the parent can
   *  show a full-screen celebration (confetti) that isn't clipped to the card. */
  onCelebrate?: () => void;
}) {
  const reduced = useReducedMotion();
  const [copied, setCopied] = useState(false);

  const now = Date.now();
  const required = Math.max(1, campaign?.requiredDays || 0);
  const done = Math.max(0, Math.min(campaign?.completedDays ?? 0, required));
  const completed = !!campaign?.completed;
  const coupon = campaign?.coupon || null;
  const startMs = campaign?.startDate ? new Date(campaign.startDate).getTime() : 0;
  const endMs = campaign?.endDate ? new Date(campaign.endDate).getTime() : 0;
  const notStarted = startMs > 0 && now < startMs;
  const expired = endMs > 0 && now > endMs;

  // Celebrate once per session when a reward coupon is unlocked.
  const earnedKey = completed && coupon ? `${campaign!.campaignId}:${coupon.code}` : null;
  useEffect(() => {
    if (!earnedKey || celebrated.has(earnedKey)) return;
    celebrated.add(earnedKey);
    onCelebrate?.();
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
  }, [earnedKey, onCelebrate]);

  const flameCount = Math.min(required, MAX_FLAMES);
  const filled = required > MAX_FLAMES ? Math.round((done / required) * flameCount) : done;
  const flames = useMemo(() => Array.from({ length: flameCount }), [flameCount]);

  // ── Empty state (no active campaign) ──────────────────────────────────────
  if (!campaign) {
    return (
      <View style={s.empty}>
        <View style={s.emptyMedallion}><Flame state="todo" size={24} reduced={reduced} /></View>
        <View style={{ flex: 1 }}>
          <Text style={s.emptyTitle}>No active streak right now</Text>
          <Text style={s.emptySub}>Check back soon — new NIVA Streak rewards drop regularly.</Text>
        </View>
      </View>
    );
  }

  const rewardText = campaign.rewardLabel || (campaign.reward ? campaign.reward.code : '');

  return (
    <StreakCard reduced={reduced}>
      {/* Header */}
      <View style={s.header}>
        <HeroFlame active={!expired && (done > 0 || completed)} reduced={reduced} />
        <View style={{ flex: 1 }}>
          <Text style={s.brand}>NIVA STREAK</Text>
          <Text style={s.name} numberOfLines={1}>{campaign.name}</Text>
        </View>
        <View style={s.countPill}>
          <Text style={s.countNum}>{done}</Text>
          <Text style={s.countDen}>/{required}</Text>
        </View>
      </View>

      {/* Reward headline — what they earn by finishing */}
      {rewardText ? (
        <View style={s.rewardBanner}>
          <Ionicons name="gift" size={14} color={theme.colors.ink} />
          <Text style={s.rewardText} numberOfLines={2}>
            {completed ? 'You earned ' : 'Complete your streak & earn '}
            <Text style={s.rewardStrong}>{rewardText}</Text>
          </Text>
        </View>
      ) : null}

      {campaign.description ? <Text style={s.desc} numberOfLines={2}>{campaign.description}</Text> : null}

      {/* Fire timeline */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={s.timeline}
      >
        {flames.map((_, i) => {
          const state: FlameState = i < filled ? 'done' : i === filled && !completed && !expired ? 'current' : 'todo';
          const label = required > MAX_FLAMES ? '' : `D${i + 1}`;
          return (
            <View key={i} style={s.flameCol}>
              <Flame state={state} reduced={reduced} delay={Math.min(i * 140, 900)} />
              {label ? <Text style={[s.dayLabel, state !== 'todo' && s.dayLabelActive]}>{label}</Text> : null}
            </View>
          );
        })}
      </ScrollView>

      {/* Footer: progress + campaign window */}
      <View style={s.footerRow}>
        <Text style={s.progressText}>
          {done}<Text style={s.progressMuted}> / {required} days</Text>
        </Text>
        {!expired && !completed && typeof campaign.remainingCampaignDays === 'number' ? (
          <Text style={s.windowText}>
            {campaign.remainingCampaignDays} {campaign.remainingCampaignDays === 1 ? 'day' : 'days'} left
          </Text>
        ) : null}
      </View>

      {/* Campaign dates */}
      {campaign.endDate ? (
        <View style={s.dateRow}>
          <Ionicons name="calendar-outline" size={13} color={theme.colors.textMuted} />
          <Text style={s.dateText}>
            {notStarted
              ? `Starts ${fmtShort(campaign.startDate)} · ends ${fmtDate(campaign.endDate)}`
              : expired
                ? `Campaign ended ${fmtDate(campaign.endDate)}`
                : `Campaign ends: ${fmtDate(campaign.endDate)}`}
          </Text>
        </View>
      ) : null}

      {/* Status strip */}
      {notStarted ? (
        <View style={s.statusStrip}>
          <Text style={s.statusStripText}>Starts soon — place an order each day once it begins.</Text>
        </View>
      ) : completed && coupon ? (
        <RewardReveal
          coupon={coupon}
          label={rewardText}
          copied={copied}
          onCopy={async () => {
            try {
              if (Clipboard?.setStringAsync) await Clipboard.setStringAsync(coupon.code);
            } catch { /* clipboard unavailable — code is shown for manual copy */ }
            setCopied(true);
            Haptics.selectionAsync().catch(() => {});
            setTimeout(() => setCopied(false), 2000);
          }}
          onApply={() => router.push('/cart')}
        />
      ) : expired ? (
        <View style={s.statusStrip}>
          <Text style={s.statusStripText}>
            This campaign has ended.{done > 0 ? ` You completed ${done} of ${required} days.` : ''}
          </Text>
        </View>
      ) : (
        <View style={s.hintStrip}>
          <Ionicons name="flame" size={13} color={theme.colors.ink} />
          <Text style={s.hintText}>
            {done === 0
              ? `Order on ${required} different days to light up all ${required} flames.`
              : `${Math.max(0, required - done)} more ${required - done === 1 ? 'day' : 'days'} to complete your streak.`}
          </Text>
        </View>
      )}
    </StreakCard>
  );
}

function RewardReveal({
  coupon, label, copied, onCopy, onApply,
}: {
  coupon: NonNullable<StreakCampaign['coupon']>;
  label: string;
  copied: boolean;
  onCopy: () => void;
  onApply: () => void;
}) {
  const redeemed = !!coupon.redeemed;
  const expired = !!coupon.expired;
  const usable = !redeemed && !expired;

  return (
    <View style={s.reward}>
      <View style={s.rewardTop}>
        <Ionicons name="trophy" size={16} color="#fff" />
        <Text style={s.rewardTitle}>Streak Completed!</Text>
      </View>
      {label ? <Text style={s.rewardSub}>Your reward: <Text style={s.rewardSubStrong}>{label}</Text></Text> : null}

      <View style={s.codeRow}>
        <View style={s.codeTag}>
          <Text style={s.codeText}>{coupon.code}</Text>
        </View>
        <TouchableOpacity style={s.copyBtn} onPress={onCopy} activeOpacity={0.85} accessibilityLabel="Copy coupon code">
          <Ionicons name={copied ? 'checkmark' : 'copy-outline'} size={14} color="#fff" />
          <Text style={s.copyText}>{copied ? 'Copied' : 'Copy'}</Text>
        </TouchableOpacity>
      </View>

      <View style={s.rewardMetaRow}>
        <Text style={s.rewardMeta}>
          {redeemed ? 'Already redeemed'
            : expired ? `Expired ${fmtShort(coupon.expiresAt)}`
            : `Valid till ${fmtShort(coupon.expiresAt)}`}
        </Text>
        {usable && (
          <TouchableOpacity style={s.applyBtn} onPress={onApply} activeOpacity={0.85}>
            <Text style={s.applyText}>Apply at checkout</Text>
            <Ionicons name="arrow-forward" size={13} color={theme.colors.ink} />
          </TouchableOpacity>
        )}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  card: {
    backgroundColor: theme.colors.surface, borderRadius: 20, padding: 18,
    borderWidth: 1, borderColor: theme.colors.border,
    shadowColor: '#000', shadowOffset: { width: 0, height: 12 }, shadowOpacity: 0.12, shadowRadius: 20, elevation: 10,
  },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  heroMedallion: {
    width: 46, height: 46, borderRadius: 23, backgroundColor: '#0E0E0E',
    alignItems: 'center', justifyContent: 'center', overflow: 'hidden',
    borderWidth: 1, borderColor: '#242424',
  },
  brand: { fontFamily: theme.fonts.bold, fontSize: 10.5, letterSpacing: 2, color: theme.colors.textMuted },
  name: { fontFamily: theme.fonts.bold, fontSize: 16, color: theme.colors.textPrimary, marginTop: 1 },
  countPill: {
    flexDirection: 'row', alignItems: 'baseline',
    backgroundColor: theme.colors.ink, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6,
  },
  countNum: { fontFamily: theme.fonts.bold, fontSize: 16, color: '#fff' },
  countDen: { fontFamily: theme.fonts.semibold, fontSize: 11, color: 'rgba(255,255,255,0.7)' },

  rewardBanner: {
    flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 14,
    backgroundColor: theme.colors.primarySoft, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10,
  },
  rewardText: { flex: 1, fontFamily: theme.fonts.medium, fontSize: 13, color: theme.colors.textSecondary, lineHeight: 18 },
  rewardStrong: { fontFamily: theme.fonts.bold, color: theme.colors.textPrimary },

  desc: { fontFamily: theme.fonts.regular, fontSize: 12.5, color: theme.colors.textSecondary, marginTop: 10, lineHeight: 18 },

  timeline: { flexDirection: 'row', alignItems: 'flex-start', paddingVertical: 16, paddingRight: 8, gap: 10 },
  flameCol: { alignItems: 'center', gap: 5 },
  dayLabel: { fontFamily: theme.fonts.medium, fontSize: 10, color: theme.colors.textMuted, textAlign: 'center' },
  dayLabelActive: { color: theme.colors.textSecondary },

  footerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 2 },
  progressText: { fontFamily: theme.fonts.bold, fontSize: 14, color: theme.colors.textPrimary },
  progressMuted: { fontFamily: theme.fonts.regular, color: theme.colors.textMuted },
  windowText: { fontFamily: theme.fonts.medium, fontSize: 12, color: theme.colors.textMuted },

  dateRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 12 },
  dateText: { fontFamily: theme.fonts.semibold, fontSize: 12, color: theme.colors.textSecondary },

  hintStrip: { flexDirection: 'row', alignItems: 'center', gap: 7, marginTop: 12, paddingTop: 12, borderTopWidth: 1, borderTopColor: theme.colors.border },
  hintText: { flex: 1, fontFamily: theme.fonts.regular, fontSize: 12, color: theme.colors.textSecondary, lineHeight: 17 },

  statusStrip: { marginTop: 12, paddingTop: 12, borderTopWidth: 1, borderTopColor: theme.colors.border },
  statusStripText: { fontFamily: theme.fonts.regular, fontSize: 12.5, color: theme.colors.textMuted, lineHeight: 18 },

  // Reward reveal
  reward: {
    marginTop: 14, borderRadius: 16, padding: 16, backgroundColor: '#0E0E0E',
    borderWidth: 1, borderColor: '#242424',
  },
  rewardTop: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  rewardTitle: { fontFamily: theme.fonts.bold, fontSize: 15.5, color: '#fff' },
  rewardSub: { fontFamily: theme.fonts.regular, fontSize: 12.5, color: 'rgba(255,255,255,0.7)', marginTop: 6 },
  rewardSubStrong: { fontFamily: theme.fonts.bold, color: '#fff' },
  codeRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 14 },
  codeTag: {
    flex: 1, borderWidth: 1, borderColor: 'rgba(255,255,255,0.35)', borderStyle: 'dashed',
    borderRadius: 10, paddingHorizontal: 14, paddingVertical: 10,
  },
  codeText: { fontFamily: theme.fonts.bold, fontSize: 16, color: '#fff', letterSpacing: 2, textAlign: 'center' },
  copyBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    backgroundColor: 'rgba(255,255,255,0.14)', borderRadius: 10, paddingHorizontal: 14, paddingVertical: 11,
    borderWidth: 1, borderColor: 'rgba(255,255,255,0.2)',
  },
  copyText: { fontFamily: theme.fonts.bold, fontSize: 12.5, color: '#fff' },
  rewardMetaRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 12 },
  rewardMeta: { fontFamily: theme.fonts.regular, fontSize: 11.5, color: 'rgba(255,255,255,0.55)' },
  applyBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: '#fff', borderRadius: 999, paddingHorizontal: 14, paddingVertical: 8 },
  applyText: { fontFamily: theme.fonts.bold, fontSize: 12, color: theme.colors.ink },

  // Empty state
  empty: { flexDirection: 'row', alignItems: 'center', gap: 14, backgroundColor: theme.colors.surface, borderRadius: 20, padding: 18, borderWidth: 1, borderColor: theme.colors.border },
  emptyMedallion: { width: 44, height: 44, borderRadius: 22, backgroundColor: theme.colors.primarySoft, alignItems: 'center', justifyContent: 'center' },
  emptyTitle: { fontFamily: theme.fonts.bold, fontSize: 14.5, color: theme.colors.textPrimary },
  emptySub: { fontFamily: theme.fonts.regular, fontSize: 12.5, color: theme.colors.textSecondary, marginTop: 3, lineHeight: 18 },
});
