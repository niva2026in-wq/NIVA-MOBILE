/**
 * NIVA — Your Orders Screen (Redesigned)
 *
 * Matches the reference design:
 *   • Header: back arrow, "Your Orders", order count, notification bell
 *   • Filter tabs: All | Active (N) | Completed
 *   • FlatList of styled OrderCards with View Details / Reorder actions
 *   • OrderTrackingSheet bottom-sheet (opens on "View Details" tap)
 *
 * Performance:
 *   • Tabs only filter the already-fetched array — no network round-trips on switch.
 *   • Supabase Realtime subscription kept on the full list while screen is mounted
 *     so active order status updates propagate immediately (not just inside sheet).
 *   • FlatList with stable keyExtractor + getItemLayout avoids layout thrash.
 *
 * Deep-link support:
 *   Pass ?orderId=UUID in the route params to auto-open the tracking sheet.
 *   Used when the customer taps a push notification.
 */

import React, {
  useState, useEffect, useCallback, useRef, useMemo,
} from 'react';
import {
  View, Text, StyleSheet, FlatList, TouchableOpacity,
  RefreshControl, ActivityIndicator, Alert, Linking,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import { theme } from '../../src/theme';
import { useCustomerStore } from '../../src/services/customerStore';
import { StatusBadge } from '../../src/components/ui/Badge';
import { EmptyState } from '../../src/components/ui/EmptyState';
import { OrderTrackingSheet } from '../../src/components/OrderTrackingSheet';
import { ordersApi, menuApi } from '../../src/services/nivaApi';
import { useCart } from '../../src/services/cartStore';
import { useNotifications } from '../../src/services/notificationsStore';
import { subscribeToOrders, unsubscribeChannel, setRealtimeAuth, ORDER_STATUS_COLORS } from '@niva/shared';

// ─── Types ────────────────────────────────────────────────────────────────────

type FilterTab = 'all' | 'active' | 'completed';

const ACTIVE_STATUSES   = ['pending', 'placed', 'taken', 'preparing', 'prepared', 'arrived_at_campus', 'out_for_delivery'];
const COMPLETE_STATUSES = ['delivered'];

// ─── Helpers ──────────────────────────────────────────────────────────────────

function formatDate(ds?: string): string {
  if (!ds) return '';
  return new Date(ds).toLocaleDateString('en-IN', {
    day: 'numeric', month: 'short', year: 'numeric',
  });
}

function parseItems(items: any): Array<{ name: string; quantity: number; price: number }> {
  if (Array.isArray(items)) return items;
  try { return JSON.parse(items); } catch { return []; }
}

function isActiveOrder(status: string): boolean {
  return ACTIVE_STATUSES.includes(status);
}

// ─── Main Screen ──────────────────────────────────────────────────────────────

export default function OrdersScreen() {
  const { session, authState } = useCustomerStore();
  const { addItem, clearCart } = useCart();
  const { unreadCount, refreshUnreadCount } = useNotifications();
  const { orderId: deepLinkOrderId } = useLocalSearchParams<{ orderId?: string }>();

  const [orders, setOrders]           = useState<any[]>([]);
  const [loading, setLoading]         = useState(true);
  const [refreshing, setRefreshing]   = useState(false);
  const [activeTab, setActiveTab]     = useState<FilterTab>('all');
  const [selectedOrder, setSelectedOrder] = useState<any | null>(null);
  const [sheetVisible, setSheetVisible]   = useState(false);

  // ── Fetch orders ───────────────────────────────────────────────────────────
  const load = useCallback(async (silent = false) => {
    if (!session) return;
    if (!silent) setLoading(true);
    try {
      const res = await ordersApi.getMyOrders(session.customer.id, session.token);
      if (res.success) setOrders((res as any).data ?? []);
    } catch {}
    finally { setLoading(false); setRefreshing(false); }
  }, [session]);

  useEffect(() => {
    if (authState === 'unauthenticated') return;
    load();
    if (session?.token) refreshUnreadCount(session.token);
  }, [load, authState, session?.token, refreshUnreadCount]);

  // ── Polling fallback — keeps the tracking sheet current when realtime lags ──
  // Polls the backend every 8 s while the sheet is open and the selected order
  // is still active.  This guarantees the timeline updates even if a realtime
  // event is missed (e.g. brief network drop, cold start before WS connects).
  useEffect(() => {
    if (!sheetVisible || !selectedOrder?.id || !session) return;
    if (!isActiveOrder(selectedOrder.status)) return;

    const orderId = selectedOrder.id;

    const intervalId = setInterval(async () => {
      try {
        const fresh = await ordersApi.getOrderById(session.customer.id, orderId, session.token);
        if (!fresh) return;
        // Only update state when the status actually changed to avoid
        // unnecessary re-renders.
        if (fresh.status !== selectedOrder.status) {
          setSelectedOrder((prev: any) =>
            prev && prev.id === fresh.id ? { ...prev, ...fresh } : prev
          );
          setOrders(prev =>
            prev.map(o => o.id === fresh.id ? { ...o, ...fresh } : o)
          );
        }
      } catch { /* non-fatal */ }
    }, 8_000);

    return () => clearInterval(intervalId);
    // Re-evaluate when status changes (stops polling if order is no longer active)
  }, [sheetVisible, selectedOrder?.id, selectedOrder?.status, session]);

  // ── Deep-link: auto-open tracking sheet from push notification tap ─────────
  // Also handles the post-placement flow where we navigate here with orderId.
  // If the order isn't in the list yet (new order just placed), trigger a
  // silent refresh so the list includes it, then re-run to open the sheet.
  const deepLinkHandledRef = useRef<string | null>(null);
  useEffect(() => {
    if (!deepLinkOrderId || loading) return;
    if (deepLinkOrderId === deepLinkHandledRef.current) return; // already opened

    const target = orders.find(o => o.id === deepLinkOrderId);
    if (target) {
      deepLinkHandledRef.current = deepLinkOrderId;
      setSelectedOrder(target);
      setSheetVisible(true);
    } else {
      // Order not in list yet (just placed) — fetch silently so it appears
      load(true);
    }
  }, [deepLinkOrderId, orders, loading, load]);

  // ── Supabase Realtime — patch live updates into the order list ─────────────
  // Single subscription owned by the Orders screen.  The tracking sheet receives
  // live data via the selectedOrder state update below — no second subscription.
  //
  // KEY FIX: setRealtimeAuth(session.token) authenticates the WebSocket so
  // Supabase evaluates RLS as the logged-in customer (auth.uid() = customer_id).
  // Without this, the anon connection gets auth.uid()=null, the
  // orders_restaurant_read policy never matches, and no UPDATE events are
  // delivered — explaining why the timeline never updated after acceptance.
  useEffect(() => {
    if (!session) return;
    const channelName = `orders-screen-${session.customer.id}`;
    // Authenticate BEFORE subscribing so the channel opens with the right JWT.
    setRealtimeAuth(session.token);
    subscribeToOrders(
      channelName,
      () => {},
      (payload) => {
        const updated = payload.new as any;
        if (!updated?.id) return;
        // Merge the realtime patch into both the list and the open sheet.
        // vendor_phone is not in the realtime payload (it comes from a JOIN),
        // so { ...o, ...updated } preserves the original vendor_phone correctly.
        setOrders(prev => prev.map(o => o.id === updated.id ? { ...o, ...updated } : o));
        setSelectedOrder((prev: any) =>
          prev && prev.id === updated.id ? { ...prev, ...updated } : prev
        );
      }
    );
    // Only unsubscribe THIS channel — not every channel in the registry.
    return () => { unsubscribeChannel(channelName); };
  }, [session]);

  // ── Computed filter sets ───────────────────────────────────────────────────
  const { all, active, completed } = useMemo(() => {
    const a = orders.filter(o => ACTIVE_STATUSES.includes(o.status));
    const c = orders.filter(o => COMPLETE_STATUSES.includes(o.status));
    return { all: orders, active: a, completed: c };
  }, [orders]);

  const displayedOrders = useMemo(() => {
    if (activeTab === 'active')    return active;
    if (activeTab === 'completed') return completed;
    return all;
  }, [activeTab, all, active, completed]);

  // ── Reorder logic ──────────────────────────────────────────────────────────
  const handleReorder = useCallback(async (order: any) => {
    if (!session || !order.restaurant_id) {
      Alert.alert('Reorder', 'Reorder is not available for this order.');
      return;
    }

    const doReorder = async () => {
      try {
        const { items: menuItems } = await menuApi.getMenuWithStatus(
          order.restaurant_id, session.customer.college_id ?? null
        );
        const prevItems = parseItems(order.items);
        const added: string[]    = [];
        const unavailable: string[] = [];

        clearCart();

        for (const prev of prevItems) {
          const match = menuItems.find(
            (m: any) => m.name.trim().toLowerCase() === prev.name.trim().toLowerCase()
          );
          if (match && match.in_stock) {
            for (let i = 0; i < prev.quantity; i++) {
              addItem(order.restaurant_id, {
                id:            match.id,
                name:          match.name,
                price:         match.price,
                quantity:      1,
                is_veg:        match.is_veg,
                restaurant_id: match.restaurant_id,
                in_stock:      match.in_stock,
                category:      match.category,
                productType:   'fastfood',
              });
            }
            added.push(prev.name);
          } else {
            unavailable.push(prev.name);
          }
        }

        let msg = '';
        if (added.length > 0) msg += `Added to cart: ${added.join(', ')}`;
        if (unavailable.length > 0) {
          if (msg) msg += '\n\n';
          msg += `Unavailable / out of stock: ${unavailable.join(', ')}`;
        }

        Alert.alert('Reorder', msg || 'No items could be reordered.', [
          added.length > 0
            ? { text: 'View Cart', onPress: () => router.push('/cart') }
            : { text: 'OK' },
          ...(added.length > 0 ? [{ text: 'OK' }] : []),
        ]);
      } catch (err: any) {
        Alert.alert('Reorder Failed', err.message ?? 'Could not load menu items.');
      }
    };

    // Clear any existing cart contents and reorder
    doReorder();
  }, [session, clearCart, addItem]);

  // NOTE: Order deletion is intentionally NOT supported.
  // Order history and payment records are preserved on the backend.
  // The hide/delete button has been removed from all order cards.

  // ── View details ────────────────────────────────────────────────────────────
  // Show the cached order immediately (no loading flicker), then silently
  // fetch the latest persisted status from the backend in case the realtime
  // channel missed an update while offline or the app was backgrounded.
  const handleViewDetails = useCallback(async (order: any) => {
    setSelectedOrder(order);
    setSheetVisible(true);
    if (session) {
      try {
        const fresh = await ordersApi.getOrderById(session.customer.id, order.id, session.token);
        if (fresh) {
          setSelectedOrder(fresh);
          setOrders(prev => prev.map(o => o.id === fresh.id ? { ...o, ...fresh } : o));
        }
      } catch { /* non-fatal — cached data already shown */ }
    }
  }, [session]);

  // ── Auth guard ─────────────────────────────────────────────────────────────
  if (authState !== 'loading' && !session) {
    return (
      <SafeAreaView style={s.root} edges={['top']}>
        <Header count={0} unreadCount={0} />
        <EmptyState
          icon="receipt-outline"
          title="Sign in to view orders"
          subtitle="Your order history will appear here after you sign in."
          action={{ label: 'Sign In', onPress: () => router.push('/(auth)/login') }}
        />
      </SafeAreaView>
    );
  }

  if (loading) {
    return (
      <SafeAreaView style={s.root} edges={['top']}>
        <Header count={0} unreadCount={unreadCount} />
        <View style={s.loadingWrap}>
          <ActivityIndicator color={theme.colors.primary} />
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={s.root} edges={['top']}>
      {/* ── Header ──────────────────────────────────────────────────────── */}
      <Header count={orders.length} unreadCount={unreadCount} />

      {/* ── Filter Tabs ─────────────────────────────────────────────────── */}
      <View style={s.tabRow}>
        <FilterTabBtn
          label="All"
          active={activeTab === 'all'}
          onPress={() => setActiveTab('all')}
        />
        <FilterTabBtn
          label={`Active (${active.length})`}
          active={activeTab === 'active'}
          onPress={() => setActiveTab('active')}
        />
        <FilterTabBtn
          label="Completed"
          active={activeTab === 'completed'}
          onPress={() => setActiveTab('completed')}
        />
      </View>

      {/* ── Order List ──────────────────────────────────────────────────── */}
      {displayedOrders.length === 0 ? (
        <EmptyState
          icon="bag-outline"
          title={
            activeTab === 'active'
              ? 'No active orders'
              : activeTab === 'completed'
              ? 'No completed orders'
              : 'No orders yet'
          }
          subtitle={
            activeTab === 'all'
              ? 'Browse restaurants and place your first order!'
              : undefined
          }
          action={
            activeTab === 'all'
              ? { label: 'Explore', onPress: () => router.push('/(tabs)') }
              : undefined
          }
        />
      ) : (
        <FlatList
          data={displayedOrders}
          keyExtractor={o => o.id}
          renderItem={({ item }) => (
            <OrderCard
              order={item}
              onViewDetails={() => handleViewDetails(item)}
              onReorder={() => handleReorder(item)}
            />
          )}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => { setRefreshing(true); load(true); }}
              tintColor={theme.colors.primary}
            />
          }
          contentContainerStyle={s.list}
          showsVerticalScrollIndicator={false}
        />
      )}

      {/* ── Order Tracking Bottom Sheet ──────────────────────────────────── */}
      <OrderTrackingSheet
        order={selectedOrder}
        visible={sheetVisible}
        onClose={() => { setSheetVisible(false); }}
      />
    </SafeAreaView>
  );
}

// ─── Header ───────────────────────────────────────────────────────────────────

function Header({ count, unreadCount }: { count: number; unreadCount: number }) {
  return (
    <View style={s.header}>
      <TouchableOpacity
        style={s.headerBack}
        onPress={() => router.back()}
        hitSlop={12}
      >
        <Ionicons name="arrow-back" size={22} color={theme.colors.textPrimary} />
      </TouchableOpacity>

      <Text style={s.headerTitle}>Your Orders</Text>

      <View style={s.headerRight}>
        {/* Notification bell with unread badge */}
        <TouchableOpacity
          style={s.bellBtn}
          onPress={() => router.push('/notifications')}
          hitSlop={8}
        >
          <Ionicons name="notifications-outline" size={22} color={theme.colors.textPrimary} />
          {unreadCount > 0 && (
            <View style={s.notifBadge}>
              <Text style={s.notifBadgeText}>
                {unreadCount > 99 ? '99+' : unreadCount}
              </Text>
            </View>
          )}
        </TouchableOpacity>

        {count > 0 && (
          <Text style={s.orderCount}>{count} order{count !== 1 ? 's' : ''}</Text>
        )}
      </View>
    </View>
  );
}

// ─── Filter Tab Button ────────────────────────────────────────────────────────

function FilterTabBtn({
  label, active: isActive, onPress,
}: {
  label: string; active: boolean; onPress: () => void;
}) {
  return (
    <TouchableOpacity
      style={[s.tab, isActive && s.tabActive]}
      onPress={onPress}
      activeOpacity={0.75}
    >
      <Text style={[s.tabLabel, isActive && s.tabLabelActive]}>{label}</Text>
    </TouchableOpacity>
  );
}

// ─── Order Card ───────────────────────────────────────────────────────────────

function OrderCard({
  order, onViewDetails, onReorder,
}: {
  order: any;
  onViewDetails: () => void;
  onReorder: () => void;
}) {
  const items    = parseItems(order.items);
  const orderNum = order.order_number || String(order.id).slice(0, 8).toUpperCase();
  const date     = formatDate(order.created_at || order.placed_at);
  const restName = order.vendor_name || order.restaurant_name || '';
  const phone    = order.vendor_phone || null;

  const handleCall = useCallback(() => {
    if (!phone) {
      Alert.alert('Contact Unavailable', 'Phone number is not available for this restaurant.');
      return;
    }
    const url = `tel:${phone.replace(/\s/g, '')}`;
    Linking.openURL(url).catch(() =>
      Alert.alert('Cannot Call', `Unable to open the phone dialler.\n${phone}`)
    );
  }, [phone]);

  return (
    <View style={s.card}>
      {/* ── Row 1: restaurant name + Call button ──────────────────────── */}
      <View style={s.cardTopRow}>
        <View style={s.cardTopLeft}>
          {!!restName && (
            <Text style={s.cardRestaurant} numberOfLines={1}>{restName}</Text>
          )}
        </View>
        <TouchableOpacity
          style={[s.cardCallBtn, !phone && s.cardCallBtnDisabled]}
          onPress={handleCall}
          activeOpacity={0.8}
          hitSlop={8}
        >
          <Ionicons
            name="call-outline"
            size={13}
            color={phone ? '#fff' : '#9CA3AF'}
          />
          <Text style={[s.cardCallBtnText, !phone && s.cardCallBtnTextDisabled]}>
            Call
          </Text>
        </TouchableOpacity>
      </View>

      {/* ── Row 2: order ID | status badge | date ─────────────────────── */}
      <View style={s.cardMetaRow}>
        <Text style={s.cardOrderNum}>#{orderNum}</Text>
        <StatusBadge status={order.status} />
        <Text style={s.cardDate}>{date}</Text>
      </View>

      {/* ── Items ───────────────────────────────────────────────────────── */}
      {items.map((item, idx) => (
        <View key={idx} style={s.itemRow}>
          <View style={s.itemTextWrap}>
            <Text style={s.itemName}>{item.name}</Text>
            <Text style={s.itemQty}>Qty: {item.quantity}</Text>
          </View>
          <Text style={s.itemPrice}>₹{item.price}</Text>
        </View>
      ))}

      {/* ── Total ───────────────────────────────────────────────────────── */}
      {/* Root-cause fix for ₹0 bug:
          COD free-advance orders: total_amount = 0 (nothing paid online),
          actual food value is in food_amount.
          COD advance orders:      total_amount = cod_advance + delivery_fee
          (a small NIVA fee), actual food value is in food_amount.
          Prepaid orders:          total_amount = full paid amount (correct).
          Rule: for COD use food_amount when available, else total_amount. */}
      <View style={s.totalRow}>
        <Text style={s.totalLabel}>Total</Text>
        <Text style={s.totalAmount}>
          {(() => {
            const isCod  = (order.payment_method || '').toLowerCase() === 'cod';
            const food   = Number(order.food_amount) || 0;
            const total  = Number(order.total_amount) || 0;
            const amount = (isCod && food > 0) ? food : (total || food);
            return amount > 0 ? `₹${amount.toFixed(0)}` : '—';
          })()}
        </Text>
      </View>

      {/* ── Action Buttons ───────────────────────────────────────────────── */}
      <View style={s.actions}>
        <TouchableOpacity style={s.btnPrimary} onPress={onViewDetails} activeOpacity={0.85}>
          <Text style={s.btnPrimaryText}>View Details</Text>
        </TouchableOpacity>
        <TouchableOpacity style={s.btnSecondary} onPress={onReorder} activeOpacity={0.75}>
          <Text style={s.btnSecondaryText}>Reorder</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#F5F5F5' },

  // Header
  header: {
    flexDirection:     'row',
    alignItems:        'center',
    paddingHorizontal: 16,
    paddingVertical:   12,
    backgroundColor:   '#F5F5F5',
  },
  headerBack: {
    marginRight: 8,
    padding:     4,
  },
  headerTitle: {
    fontFamily: theme.fonts.bold,
    fontSize:   theme.fontSize.lg,
    color:      theme.colors.textPrimary,
    flex:       1,
  },
  headerRight: {
    flexDirection: 'row',
    alignItems:    'center',
    gap:           10,
  },
  bellBtn: {
    position: 'relative',
    padding:  2,
  },
  notifBadge: {
    position:        'absolute',
    top:             -4,
    right:           -4,
    minWidth:        16,
    height:          16,
    borderRadius:    8,
    backgroundColor: theme.colors.error,
    alignItems:      'center',
    justifyContent:  'center',
    paddingHorizontal: 3,
  },
  notifBadgeText: {
    fontFamily: theme.fonts.bold,
    fontSize:   9,
    color:      '#fff',
  },
  orderCount: {
    fontFamily: theme.fonts.regular,
    fontSize:   theme.fontSize.sm,
    color:      theme.colors.textMuted,
  },

  // Tabs
  tabRow: {
    flexDirection:     'row',
    paddingHorizontal: 16,
    gap:               8,
    paddingVertical:   10,
  },
  tab: {
    paddingHorizontal: 16,
    paddingVertical:   8,
    borderRadius:      theme.radii.pill,
    backgroundColor:   '#E5E7EB',
  },
  tabActive: {
    backgroundColor: '#1A1A2E',
  },
  tabLabel: {
    fontFamily: theme.fonts.semibold,
    fontSize:   theme.fontSize.sm,
    color:      theme.colors.textSecondary,
  },
  tabLabelActive: {
    color: '#FFFFFF',
  },

  loadingWrap: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  list: { paddingHorizontal: 16, paddingTop: 4, paddingBottom: 120, gap: 12 },

  // Card
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius:    theme.radii.lg,
    padding:         16,
    ...theme.shadows.card,
  },
  // Row 1: restaurant name + Call button
  cardTopRow: {
    flexDirection:  'row',
    alignItems:     'center',
    justifyContent: 'space-between',
    marginBottom:   6,
    gap:            8,
  },
  cardTopLeft: {
    flex: 1,
  },
  cardRestaurant: {
    fontFamily: theme.fonts.bold,
    fontSize:   theme.fontSize.md,
    color:      theme.colors.textPrimary,
  },
  cardCallBtn: {
    flexDirection:     'row',
    alignItems:        'center',
    gap:               4,
    backgroundColor:   '#16A34A',
    paddingHorizontal: 12,
    paddingVertical:   7,
    borderRadius:      theme.radii.pill,
    flexShrink:        0,
  },
  cardCallBtnDisabled: {
    backgroundColor: '#E5E7EB',
  },
  cardCallBtnText: {
    fontFamily: theme.fonts.semibold,
    fontSize:   theme.fontSize.xs,
    color:      '#fff',
  },
  cardCallBtnTextDisabled: {
    color: '#9CA3AF',
  },
  // Row 2: order ID | status | date
  cardMetaRow: {
    flexDirection:  'row',
    alignItems:     'center',
    gap:            6,
    marginBottom:   12,
    flexWrap:       'wrap',
  },
  cardOrderNum: {
    fontFamily: theme.fonts.semibold,
    fontSize:   theme.fontSize.sm,
    color:      theme.colors.textMuted,
  },
  cardDate: {
    fontFamily: theme.fonts.regular,
    fontSize:   theme.fontSize.xs,
    color:      theme.colors.textMuted,
    marginLeft: 'auto',
  },

  // Item rows inside card
  itemRow: {
    flexDirection:  'row',
    justifyContent: 'space-between',
    alignItems:     'flex-start',
    marginBottom:   6,
  },
  itemTextWrap: { flex: 1, paddingRight: 8 },
  itemName: {
    fontFamily: theme.fonts.medium,
    fontSize:   theme.fontSize.sm,
    color:      theme.colors.textPrimary,
  },
  itemQty: {
    fontFamily: theme.fonts.regular,
    fontSize:   theme.fontSize.xs,
    color:      theme.colors.textMuted,
    marginTop:  1,
  },
  itemPrice: {
    fontFamily: theme.fonts.semibold,
    fontSize:   theme.fontSize.sm,
    color:      theme.colors.textPrimary,
  },

  // Total row
  totalRow: {
    flexDirection:  'row',
    justifyContent: 'space-between',
    alignItems:     'center',
    borderTopWidth: 1,
    borderTopColor: '#F3F4F6',
    marginTop:      8,
    paddingTop:     10,
    marginBottom:   12,
  },
  totalLabel: {
    fontFamily: theme.fonts.regular,
    fontSize:   theme.fontSize.sm,
    color:      theme.colors.textSecondary,
  },
  totalAmount: {
    fontFamily: theme.fonts.bold,
    fontSize:   theme.fontSize.md,
    color:      theme.colors.textPrimary,
  },

  // Action buttons
  actions: {
    flexDirection: 'row',
    gap:           8,
    alignItems:    'center',
  },
  btnPrimary: {
    flex:              2,
    backgroundColor:   '#1A1A2E',
    borderRadius:      theme.radii.md,
    paddingVertical:   12,
    alignItems:        'center',
  },
  btnPrimaryText: {
    fontFamily: theme.fonts.bold,
    fontSize:   theme.fontSize.sm,
    color:      '#FFFFFF',
  },
  btnSecondary: {
    flex:          1,
    borderWidth:   1.5,
    borderColor:   '#D1D5DB',
    borderRadius:  theme.radii.md,
    paddingVertical: 12,
    alignItems:    'center',
    backgroundColor: '#FFFFFF',
  },
  btnSecondaryText: {
    fontFamily: theme.fonts.semibold,
    fontSize:   theme.fontSize.sm,
    color:      theme.colors.textPrimary,
  },
});
