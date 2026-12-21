/**
 * NIVA — Wallet Screen (redesigned)
 *
 * A premium, server-authoritative wallet. Everything shown comes from the
 * backend (routes/wallet.js + lib/walletService, routes/streak.js); the app
 * never computes a balance, decides a reward, or fabricates a transaction.
 *
 * Section order (fixed):
 *   1. Back arrow + "NIVA Wallet" header
 *   2. Premium 3D NIVA Wallet card
 *   3. ₹10 unlock progress timeline
 *   4. Admin-configured NIVA Streak
 *   5. Scratch & Win deck (tap a pending card → full-screen scratch modal)
 *   6. Wallet transaction history (FlatList, latest first, load-more)
 *
 * The scratch interaction opens in a dedicated full-screen modal so the wallet
 * stays a smooth single-scroll surface.
 */
import React, { useState, useCallback, useRef } from 'react';
import {
  View, Text, StyleSheet, FlatList, TouchableOpacity,
  RefreshControl, ActivityIndicator,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { router, useFocusEffect } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { theme } from '../../src/theme';
import { useCustomerStore } from '../../src/services/customerStore';
import { streakApi, walletApi } from '../../src/services/nivaApi';
import type { WalletSummary, WalletReward, WalletTransaction, ClaimRewardResult } from '../../src/services/nivaApi';
import { WalletCard } from '../../src/components/wallet/WalletCard';
import { WalletUnlockProgress } from '../../src/components/wallet/WalletUnlockProgress';
import { WalletStreak, type StreakCampaign } from '../../src/components/wallet/WalletStreak';
import { WalletScratchDeck } from '../../src/components/wallet/WalletScratchDeck';
import { WalletScratchModal } from '../../src/components/wallet/WalletScratchModal';
import { Confetti } from '../../src/components/Confetti';

const TX_PAGE = 50;
const TX_MAX = 200; // backend hard cap

// ── Stale-while-revalidate snapshot (display only) ───────────────────────────
// Reopening the Wallet tab used to start empty and show a skeleton on EVERY
// focus while four endpoints re-fetched. We keep the last successful payload in
// memory (keyed by customer id, cleared on app restart) so a re-open paints
// instantly with no skeleton flash. The balance stays backend-authoritative:
// the screen still revalidates from the server (see useFocusEffect), and any
// in-app money event (scratch claim, pull-to-refresh) forces a fresh fetch, so
// caching never shows a wrong balance.
type WalletSnapshot = {
  wallet: WalletSummary | null;
  rewards: WalletReward[];
  transactions: WalletTransaction[];
  campaigns: StreakCampaign[];
};
const _walletSnap: { id: string | null; ts: number; data: WalletSnapshot | null } = {
  id: null, ts: 0, data: null,
};
// How long a snapshot is considered fresh enough to skip the on-focus refetch
// (prevents duplicate calls when the user flips tabs rapidly). Short on purpose.
const WALLET_SWR_TTL = 5000;

export default function WalletScreen() {
  const { session } = useCustomerStore();
  const customerId = session?.customer?.id ?? null;
  const seed = _walletSnap.id === customerId ? _walletSnap.data : null;

  const [wallet, setWallet] = useState<WalletSummary | null>(seed?.wallet ?? null);
  const [rewards, setRewards] = useState<WalletReward[]>(seed?.rewards ?? []);
  const [transactions, setTransactions] = useState<WalletTransaction[]>(seed?.transactions ?? []);
  const [campaigns, setCampaigns] = useState<StreakCampaign[]>(seed?.campaigns ?? []);
  const [txLimit, setTxLimit] = useState(TX_PAGE);
  const [txHasMore, setTxHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);

  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(false);
  // Streak is a secondary section — its failure must NOT block the page, but we
  // track it so it shows its own retry affordance instead of looking "empty".
  const [streakError, setStreakError] = useState(false);
  const [streakReloading, setStreakReloading] = useState(false);

  const [scratchReward, setScratchReward] = useState<WalletReward | null>(null);
  const [scratchVisible, setScratchVisible] = useState(false);
  // Screen-level celebration when a streak reward is newly earned (full-screen,
  // so the ribbons aren't clipped to the streak card).
  const [streakCelebrateKey, setStreakCelebrateKey] = useState(0);

  // Dedupe overlapping loads (e.g. a focus refetch racing a pull-to-refresh) so
  // the Wallet never fires the same four requests twice at once.
  const inFlight = useRef(false);

  const load = useCallback(async (silent = false) => {
    if (!session) return;
    if (inFlight.current) return;
    inFlight.current = true;
    if (!silent) setLoading(true);
    setError(false);
    try {
      const [walletRes, rewardRes, txRes, streakRes] = await Promise.all([
        walletApi.getWallet(session.token).catch(() => ({ success: false, wallet: null as any })),
        walletApi.getRewards(session.token).catch(() => ({ success: false, rewards: [] as WalletReward[] })),
        walletApi.getTransactions(session.token, TX_PAGE).catch(() => ({ success: false, transactions: [] as WalletTransaction[] })),
        streakApi.getStreak(session.token).catch(() => ({ success: false, campaigns: [] as StreakCampaign[] })),
      ]);
      if (walletRes.success && walletRes.wallet) setWallet(walletRes.wallet);
      if (rewardRes.success) setRewards(rewardRes.rewards ?? []);
      if (txRes.success) {
        const list = txRes.transactions ?? [];
        setTransactions(list);
        setTxLimit(TX_PAGE);
        setTxHasMore(list.length >= TX_PAGE && TX_PAGE < TX_MAX);
      }
      if (streakRes.success) {
        setCampaigns((streakRes.campaigns as StreakCampaign[]) ?? []);
        setStreakError(false);
      } else {
        setStreakError(true);
      }
      // Full-screen error ONLY when the PRIMARY wallet data all failed. A failed
      // streak/scratch/ledger section degrades on its own, never the whole page.
      if (!walletRes.success && !rewardRes.success && !txRes.success) setError(true);

      // Refresh the display snapshot with the freshest authoritative values.
      // A section that failed keeps its previously cached value, so one failing
      // request never wipes the whole cache.
      const prev = _walletSnap.id === customerId ? _walletSnap.data : null;
      _walletSnap.id = customerId;
      _walletSnap.ts = Date.now();
      _walletSnap.data = {
        wallet: walletRes.success && walletRes.wallet ? walletRes.wallet : prev?.wallet ?? null,
        rewards: rewardRes.success ? (rewardRes.rewards ?? []) : prev?.rewards ?? [],
        transactions: txRes.success ? (txRes.transactions ?? []) : prev?.transactions ?? [],
        campaigns: streakRes.success ? ((streakRes.campaigns as StreakCampaign[]) ?? []) : prev?.campaigns ?? [],
      };
    } catch {
      setError(true);
    } finally {
      inFlight.current = false;
      setLoading(false);
      setRefreshing(false);
    }
  }, [session, customerId]);

  // Retry just the streak section without reloading the whole page.
  const reloadStreak = useCallback(async () => {
    if (!session || streakReloading) return;
    setStreakReloading(true);
    try {
      const res = await streakApi.getStreak(session.token);
      if (res.success) {
        setCampaigns((res.campaigns as StreakCampaign[]) ?? []);
        setStreakError(false);
      } else {
        setStreakError(true);
      }
    } catch {
      setStreakError(true);
    } finally {
      setStreakReloading(false);
    }
  }, [session, streakReloading]);

  // Load on first focus and refresh every time the Wallet is reopened, so the
  // balance/rewards/ledger are never stale after an order, a reward claim, or a
  // credit/debit elsewhere. The first focus shows the skeleton; later refocuses
  // refresh silently (no skeleton flash). `load` is session-scoped, so a session
  // that restores while the tab is open re-triggers the load.
  const hasLoadedOnce = useRef(false);
  useFocusEffect(
    useCallback(() => {
      const hasSnap = _walletSnap.id === customerId && !!_walletSnap.data;
      const fresh = hasSnap && Date.now() - _walletSnap.ts < WALLET_SWR_TTL;
      // Snapshot already painted the screen; only hit the network when the data
      // isn't fresh. When we do refetch and already have content, do it silently
      // (no skeleton flash). First ever open (no snapshot) shows the skeleton.
      if (!fresh) load(hasLoadedOnce.current || hasSnap);
      hasLoadedOnce.current = true;
    }, [load, customerId]),
  );

  const onRefresh = () => { setRefreshing(true); load(true); };

  const loadMoreTx = useCallback(async () => {
    if (!session || loadingMore || !txHasMore) return;
    const next = Math.min(txLimit + TX_PAGE, TX_MAX);
    setLoadingMore(true);
    try {
      const res = await walletApi.getTransactions(session.token, next);
      if (res.success) {
        const list = res.transactions ?? [];
        setTransactions(list);
        setTxLimit(next);
        setTxHasMore(list.length >= next && next < TX_MAX);
      }
    } catch { /* keep current */ }
    finally { setLoadingMore(false); }
  }, [session, loadingMore, txHasMore, txLimit]);

  const openScratch = (reward: WalletReward) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    setScratchReward(reward);
    setScratchVisible(true);
  };

  // Optimistically reflect the claim, then pull fresh server state so the
  // balance, progress, deck and ledger all converge on the backend truth.
  const onClaimed = useCallback((rewardId: string, result: ClaimRewardResult) => {
    setRewards((prev) => prev.map((r) =>
      r.id === rewardId
        ? { ...r, status: result.rewardStatus ?? 'scratched', amount: result.amount ?? 0 }
        : r,
    ));
    if (typeof result.newBalance === 'number') {
      setWallet((w) => (w ? { ...w, balance: result.newBalance! } : w));
      // Keep the snapshot in step so a quick re-open shows the credited balance.
      if (_walletSnap.id === customerId && _walletSnap.data?.wallet) {
        _walletSnap.data.wallet = { ..._walletSnap.data.wallet, balance: result.newBalance };
      }
    }
  }, [customerId]);

  const closeScratch = useCallback(() => {
    setScratchVisible(false);
    // Reconcile everything with the server after the interaction.
    load(true);
  }, [load]);

  const goBack = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/(tabs)');
  };

  // ── Guest ──────────────────────────────────────────────────────────────────
  if (!session) {
    return (
      <SafeAreaView style={s.root} edges={['top']}>
        <Header onBack={goBack} />
        <View style={s.center}>
          <View style={s.guestIcon}><Ionicons name="wallet-outline" size={30} color={theme.colors.textMuted} /></View>
          <Text style={s.emptyTitle}>Sign in to view your wallet</Text>
          <Text style={s.emptySub}>Track your balance, rewards, streaks and scratch cards.</Text>
          <TouchableOpacity style={s.primaryBtn} onPress={() => router.push('/(auth)/login')} activeOpacity={0.85}>
            <Text style={s.primaryBtnText}>Sign In</Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  const threshold = wallet?.unlockThreshold ?? 10;
  const remaining = wallet?.remainingToUnlock ?? threshold;
  const fraction = wallet
    ? wallet.unlocked
      ? 1
      : wallet.unlockThresholdPaise && wallet.progressPaise != null
        ? wallet.progressPaise / wallet.unlockThresholdPaise
        : Math.min((wallet.balance || 0) / (threshold || 10), 1)
    : 0;

  const hasAnyContent =
    wallet !== null || rewards.length > 0 || transactions.length > 0 || campaigns.length > 0;

  // Plain element (not useMemo) so hook order stays stable across the guest
  // early-return above. Rebuilding this tree is cheap and child components
  // (e.g. the animated WalletCard) reconcile by position — they don't remount,
  // so entrance animations never replay on a transaction-state change.
  const header = (
    <View>
      {/* 2 · Premium 3D wallet card */}
      <View style={s.cardSlot}>
        <WalletCard
          balance={wallet?.balance ?? 0}
          totalEarned={wallet?.totalEarned ?? 0}
          totalSpent={wallet?.totalSpent ?? 0}
          unlocked={wallet?.unlocked ?? false}
          remainingToUnlock={remaining}
        />
      </View>

      {/* 3 · Admin-configured streak — immediately after the wallet card */}
      <SectionLabel>NIVA Streak</SectionLabel>
      {streakError && campaigns.length === 0 ? (
        <View style={s.sectionRetry}>
          <Ionicons name="flame-outline" size={20} color={theme.colors.textMuted} />
          <View style={{ flex: 1 }}>
            <Text style={s.sectionRetryTitle}>Couldn't load your streak</Text>
            <Text style={s.sectionRetrySub}>Your wallet and rewards are fine — just this section.</Text>
          </View>
          <TouchableOpacity style={s.sectionRetryBtn} onPress={reloadStreak} disabled={streakReloading} activeOpacity={0.85}>
            {streakReloading
              ? <ActivityIndicator size="small" color={theme.colors.textSecondary} />
              : <Text style={s.sectionRetryBtnText}>Retry</Text>}
          </TouchableOpacity>
        </View>
      ) : campaigns.length === 0 ? (
        <WalletStreak campaign={null} />
      ) : (
        campaigns.map((c, i) => (
          <View key={c.campaignId} style={i > 0 ? { marginTop: 12 } : undefined}>
            <WalletStreak campaign={c} onCelebrate={() => setStreakCelebrateKey((k) => k + 1)} />
          </View>
        ))
      )}

      {/* 4 · ₹10 unlock progress */}
      <SectionLabel>Wallet unlock</SectionLabel>
      <WalletUnlockProgress
        balance={wallet?.balance ?? 0}
        threshold={threshold}
        remainingToUnlock={remaining}
        unlocked={wallet?.unlocked ?? false}
        fraction={fraction}
      />

      {/* 5 · Scratch & Win */}
      <View style={s.scratchHeader}>
        <SectionLabel noPad>Scratch &amp; Win</SectionLabel>
        <Text style={s.scratchHint}>Tap a card to scratch</Text>
      </View>
      <WalletScratchDeck rewards={rewards} onOpen={openScratch} />

      {/* 6 · Transactions heading */}
      <SectionLabel>Transaction history</SectionLabel>
    </View>
  );

  // Initial full-screen states
  const showInitialSpinner = loading && !hasAnyContent;
  const showInitialError = error && !hasAnyContent;

  return (
    <SafeAreaView style={s.root} edges={['top']}>
      <Header onBack={goBack} />

      {showInitialSpinner ? (
        <View style={s.center}><ActivityIndicator color={theme.colors.ink} /></View>
      ) : showInitialError ? (
        <View style={s.center}>
          <Ionicons name="cloud-offline-outline" size={40} color={theme.colors.border} />
          <Text style={s.emptyTitle}>Couldn't load your wallet</Text>
          <Text style={s.emptySub}>Check your connection and try again.</Text>
          <TouchableOpacity style={s.primaryBtn} onPress={() => load()} activeOpacity={0.85}>
            <Text style={s.primaryBtnText}>Retry</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <FlatList
          data={transactions}
          keyExtractor={(t) => t.id}
          renderItem={({ item }) => <TransactionRow tx={item} />}
          ListHeaderComponent={header}
          ListEmptyComponent={
            <View style={s.emptyLedger}>
              <Ionicons name="receipt-outline" size={28} color={theme.colors.border} />
              <Text style={s.emptyLedgerText}>No transactions yet</Text>
              <Text style={s.emptyLedgerSub}>Your wallet credits and debits will appear here.</Text>
            </View>
          }
          ItemSeparatorComponent={() => <View style={s.sep} />}
          ListFooterComponent={
            <View>
              {txHasMore && (
                <TouchableOpacity style={s.loadMore} onPress={loadMoreTx} activeOpacity={0.8} disabled={loadingMore}>
                  {loadingMore
                    ? <ActivityIndicator color={theme.colors.textSecondary} size="small" />
                    : <Text style={s.loadMoreText}>Load more</Text>}
                </TouchableOpacity>
              )}
              <View style={{ height: 130 }} />
            </View>
          }
          showsVerticalScrollIndicator={false}
          contentContainerStyle={s.scroll}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={theme.colors.ink} />}
          removeClippedSubviews
          initialNumToRender={12}
        />
      )}

      <WalletScratchModal
        reward={scratchReward}
        token={session.token}
        visible={scratchVisible}
        onClose={closeScratch}
        onClaimed={onClaimed}
      />

      {/* Full-screen streak-completion celebration (ribbons). */}
      <Confetti fireKey={streakCelebrateKey} />
    </SafeAreaView>
  );
}

function Header({ onBack }: { onBack: () => void }) {
  return (
    <View style={s.header}>
      <TouchableOpacity style={s.headerBack} onPress={onBack} hitSlop={12} accessibilityLabel="Go back">
        <Ionicons name="arrow-back" size={22} color={theme.colors.textPrimary} />
      </TouchableOpacity>
      <Text style={s.headerTitle}>NIVA Wallet</Text>
      <View style={s.headerSpacer} />
    </View>
  );
}

function SectionLabel({ children, noPad }: { children: React.ReactNode; noPad?: boolean }) {
  return <Text style={[s.sectionLabel, noPad && { paddingHorizontal: 0, paddingTop: 0 }]}>{children}</Text>;
}

function TransactionRow({ tx }: { tx: WalletTransaction }) {
  const credit = tx.type === 'CREDIT' || (tx.type !== 'DEBIT' && tx.amount >= 0 && !/debit|hold|spent|redeem/i.test(tx.type || ''));
  const sign = credit ? '+' : '-';
  const abs = Math.abs(tx.amount);
  const amt = Number.isInteger(abs) ? String(abs) : abs.toFixed(2);
  const d = new Date(tx.createdAt);
  const dateStr = d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
  const timeStr = d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true });
  const ref = tx.orderId ? `Order #${String(tx.orderId).slice(0, 8)}` : tx.rewardId ? 'Scratch reward' : null;
  const pending = tx.status && tx.status !== 'completed';

  return (
    <View style={s.txRow}>
      <View style={[s.txIcon, credit ? s.txIconCredit : s.txIconDebit]}>
        <Ionicons name={credit ? 'arrow-down' : 'arrow-up'} size={16} color={credit ? theme.colors.success : theme.colors.ink} />
      </View>
      <View style={s.txInfo}>
        <Text style={s.txDesc} numberOfLines={1}>{tx.description || prettyType(tx.type)}</Text>
        <Text style={s.txMeta} numberOfLines={1}>
          {dateStr} · {timeStr}{ref ? ` · ${ref}` : ''}
        </Text>
      </View>
      <View style={s.txAmountWrap}>
        <Text style={[s.txAmount, { color: credit ? theme.colors.success : theme.colors.ink }]}>{sign}₹{amt}</Text>
        {pending ? <Text style={s.txStatus}>{String(tx.status)}</Text> : null}
      </View>
    </View>
  );
}

function prettyType(type: string) {
  if (!type) return 'Transaction';
  const t = type.toLowerCase();
  if (t === 'credit') return 'Wallet credit';
  if (t === 'debit') return 'Wallet debit';
  return type.charAt(0).toUpperCase() + type.slice(1).replace(/_/g, ' ');
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.colors.background },
  header: {
    flexDirection: 'row', alignItems: 'center',
    paddingHorizontal: theme.spacing.lg, paddingVertical: 12,
  },
  headerBack: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.colors.surface, borderWidth: 1, borderColor: theme.colors.border },
  headerTitle: { flex: 1, textAlign: 'center', fontFamily: theme.fonts.bold, fontSize: 18, color: theme.colors.textPrimary },
  headerSpacer: { width: 36 },

  center: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32, gap: 10 },
  guestIcon: { width: 70, height: 70, borderRadius: 35, backgroundColor: theme.colors.primarySoft, alignItems: 'center', justifyContent: 'center', marginBottom: 4 },
  emptyTitle: { fontFamily: theme.fonts.bold, fontSize: 17, color: theme.colors.textPrimary, textAlign: 'center' },
  emptySub: { fontFamily: theme.fonts.regular, fontSize: 13.5, color: theme.colors.textSecondary, textAlign: 'center', lineHeight: 20 },
  primaryBtn: { marginTop: 10, backgroundColor: theme.colors.ink, paddingHorizontal: 32, paddingVertical: 13, borderRadius: theme.radii.pill },
  primaryBtnText: { fontFamily: theme.fonts.bold, fontSize: 15, color: '#fff' },

  scroll: { paddingHorizontal: 20, paddingTop: 4 },
  cardSlot: { alignItems: 'center' },
  sectionLabel: {
    fontFamily: theme.fonts.bold, fontSize: 15, color: theme.colors.textPrimary,
    paddingTop: 26, paddingBottom: 12,
  },
  scratchHeader: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', paddingTop: 26, paddingBottom: 12 },
  scratchHint: { fontFamily: theme.fonts.regular, fontSize: 12, color: theme.colors.textMuted },

  // Transactions
  sep: { height: 1, backgroundColor: theme.colors.border, marginLeft: 52 },
  txRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12 },
  txIcon: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  txIconCredit: { backgroundColor: theme.colors.successSoft },
  txIconDebit: { backgroundColor: theme.colors.primarySoft },
  txInfo: { flex: 1 },
  txDesc: { fontFamily: theme.fonts.semibold, fontSize: 14.5, color: theme.colors.textPrimary },
  txMeta: { fontFamily: theme.fonts.regular, fontSize: 11.5, color: theme.colors.textMuted, marginTop: 3 },
  txAmountWrap: { alignItems: 'flex-end' },
  txAmount: { fontFamily: theme.fonts.bold, fontSize: 15 },
  txStatus: { fontFamily: theme.fonts.medium, fontSize: 10, color: theme.colors.warning, marginTop: 2, textTransform: 'capitalize' },

  emptyLedger: { alignItems: 'center', paddingVertical: 30, gap: 6 },
  emptyLedgerText: { fontFamily: theme.fonts.bold, fontSize: 14, color: theme.colors.textSecondary },
  emptyLedgerSub: { fontFamily: theme.fonts.regular, fontSize: 12.5, color: theme.colors.textMuted, textAlign: 'center' },

  loadMore: { alignSelf: 'center', marginTop: 16, paddingHorizontal: 24, paddingVertical: 11, borderRadius: theme.radii.pill, borderWidth: 1, borderColor: theme.colors.borderStrong, backgroundColor: theme.colors.surface },
  loadMoreText: { fontFamily: theme.fonts.bold, fontSize: 13, color: theme.colors.textSecondary },

  // Per-section retry (e.g. streak) — a secondary failure never blocks the page.
  sectionRetry: {
    flexDirection: 'row', alignItems: 'center', gap: 12,
    backgroundColor: theme.colors.surface, borderRadius: 18, padding: 16,
    borderWidth: 1, borderColor: theme.colors.border,
  },
  sectionRetryTitle: { fontFamily: theme.fonts.bold, fontSize: 14, color: theme.colors.textPrimary },
  sectionRetrySub: { fontFamily: theme.fonts.regular, fontSize: 12, color: theme.colors.textMuted, marginTop: 2, lineHeight: 17 },
  sectionRetryBtn: {
    paddingHorizontal: 18, paddingVertical: 9, borderRadius: theme.radii.pill,
    borderWidth: 1, borderColor: theme.colors.borderStrong, backgroundColor: theme.colors.surface,
    minWidth: 72, alignItems: 'center',
  },
  sectionRetryBtnText: { fontFamily: theme.fonts.bold, fontSize: 12.5, color: theme.colors.textSecondary },
});
