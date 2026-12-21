/**
 * Restaurant detail + menu screen – v2 (refined design)
 *
 * Layout (exact section order per product requirements):
 *   1. Curved dark header — SVG arch transitions dark → light
 *   2. Back button (top-left) + 3-dot share button (top-right)
 *   3. White restaurant info card — name, delivery time, cuisine, rating
 *      (no restaurant logo anywhere on this screen)
 *   4. Top Picks — real bestsellers from completed-order data
 *   5. Veg / Non-Veg toggle chips
 *   6. Restaurant-specific search bar
 *   7. Horizontal category chips
 *   8. Two-column menu grid
 *   9. Sticky bottom cart bar (hidden when cart is empty)
 *
 * Arch implementation: react-native-svg draws a white arch over the dark
 * background at the header/content boundary — creates a smooth curved
 * dark-to-light transition that works on all Android screen sizes.
 *
 * Bestseller logic: calls the backend bestsellers endpoint which aggregates
 * completed-order quantities for the restaurant. Falls back to rating-based
 * sorting when no order history is available.
 *
 * Share: native React Native Share sheet (WhatsApp, Telegram, Messages, etc.)
 * using the deep-link scheme `niva://restaurant/<id>`.
 */
import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  FlatList,
  ScrollView,
  TouchableOpacity,
  TextInput,
  ActivityIndicator,
  Animated,
  Dimensions,
  Share,
} from 'react-native';
import type { ImageStyle } from 'react-native';

import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { router, useLocalSearchParams } from 'expo-router';
import { theme } from '../../src/theme';
import { menuApi, collegesApi } from '../../src/services/nivaApi';
import type { MenuItem, Restaurant } from '../../src/services/nivaApi';
import { useCart } from '../../src/services/cartStore';
import type { CartItem } from '../../src/services/cartStore';
import { useCustomerStore } from '../../src/services/customerStore';
import { CachedImage, prefetchImages } from '../../src/components/CachedImage';

const { width: SCREEN_W } = Dimensions.get('window');
const H_PAD    = 14;
const GRID_GAP  = 10;
const CARD_W    = (SCREEN_W - H_PAD * 2 - GRID_GAP) / 2;
const DARK_BG   = '#1A1A1A';

/**
 * Two-pulse success haptic — same as cart.tsx so the add-to-cart feel is
 * consistent across the whole customer app.
 * Called only on a successful add or increment, never on failure.
 */
function triggerSuccessHaptic(): void {
  Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
  setTimeout(
    () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {}),
    80,
  );
}

/* ─── SmartImage ────────────────────────────────────────────────────────────
 * Thin adapter over the shared CachedImage (expo-image): disk/memory cache,
 * client-side downscaling, fade-in placeholder, priority + recycling. Kept as a
 * named wrapper so the card components read clearly and can request priority.
 */
function SmartImage({
  uri, style, resizeMode = 'cover', fallbackIcon = 'fast-food-outline', priority = 'normal',
}: {
  uri?: string | null;
  style: ImageStyle | ImageStyle[];
  resizeMode?: 'cover' | 'contain' | 'stretch';
  fallbackIcon?: React.ComponentProps<typeof Ionicons>['name'];
  priority?: 'low' | 'normal' | 'high';
}) {
  return (
    <CachedImage
      uri={uri}
      style={style}
      contentFit={resizeMode === 'stretch' ? 'fill' : resizeMode}
      priority={priority}
      fallbackIcon={fallbackIcon}
    />
  );
}

/* ─── VegDot — standard Indian food-type indicator ─────────────────────── */
function VegDot({ isVeg }: { isVeg: boolean }) {
  const c = isVeg ? theme.colors.success : theme.colors.error;
  return (
    <View style={[vd.box, { borderColor: c }]}>
      <View style={[vd.dot, { backgroundColor: c }]} />
    </View>
  );
}

/* ─── Helpers ───────────────────────────────────────────────────────────── */
function getDeliveryTime(r: Restaurant): string {
  if (r.delivery_time_min && r.delivery_time_max)
    return `${r.delivery_time_min}–${r.delivery_time_max} mins`;
  if (r.avg_delivery_time) return r.avg_delivery_time;
  return '20–30 mins';
}

function fmtRatingCount(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}

function fmtPrice(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
}

/* ═══════════════════════════════════════════════════════════════════════════
   MAIN SCREEN
══════════════════════════════════════════════════════════════════════════ */
export default function RestaurantMenuScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets  = useSafeAreaInsets();
  const { items: cartItems, addItem, updateQuantity, totalItems, subtotal, replaceCart } =
    useCart();
  const { session }  = useCustomerStore();
  const customer     = session?.customer;
  const collegeKey   = `${customer?.college_id ?? ''}|${customer?.college ?? ''}`;

  const [restaurant,     setRestaurant]     = useState<Restaurant | null>(null);
  const [menuItems,      setMenuItems]      = useState<MenuItem[]>([]);
  const [bestsellersIds, setBestsellersIds] = useState<string[]>([]);
  const [collegeOpen,    setCollegeOpen]    = useState(true);
  const [loading,        setLoading]        = useState(true);
  const [activeCategory, setActiveCategory] = useState('All');
  const [searchQuery,    setSearchQuery]    = useState('');
  const [vegFilter,      setVegFilter]      = useState<boolean | null>(null);
  const [replaceDialog,  setReplaceDialog]  = useState<{ item: MenuItem } | null>(null);

  /* ── data fetch (stale-while-revalidate) ──────────────────────────────── */
  useEffect(() => {
    if (!id) return;
    let cancelled = false;

    // 1) Instant paint from the in-memory cache on re-open / back-navigation.
    const peekCollegeId = customer?.college_id ?? null;
    const cached = menuApi.peekBundle(id as string, peekCollegeId);
    if (cached) {
      setRestaurant(cached.restaurant);
      setMenuItems(cached.items);
      setCollegeOpen(cached.restaurant_open);
      setBestsellersIds(cached.bestsellers);
      setLoading(false);
    } else {
      setLoading(true);
    }

    // 2) Always revalidate in the background so prices/availability stay fresh.
    (async () => {
      const collegeId = await collegesApi.resolveCustomerCollegeId(customer).catch(() => null);
      const bundle = await menuApi.loadBundle(id as string, collegeId);
      if (cancelled) return;
      setRestaurant(bundle.restaurant);
      setMenuItems(bundle.items);
      setCollegeOpen(bundle.restaurant_open);
      setBestsellersIds(bundle.bestsellers);
      // Warm the cache for the first, above-the-fold images.
      prefetchImages(bundle.items.slice(0, 8).map((i) => i.image_url));
    })()
      .catch(() => {})
      .finally(() => { if (!cancelled) setLoading(false); });

    return () => { cancelled = true; };
  }, [id, collegeKey]);

  /* ── derived ─────────────────────────────────────────────────────────── */
  const categories = useMemo(() => {
    const cats = Array.from(new Set(menuItems.map((i) => i.category).filter(Boolean)));
    return ['All', ...cats];
  }, [menuItems]);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return menuItems.filter((i) => {
      if (activeCategory !== 'All' && i.category !== activeCategory) return false;
      if (vegFilter === true  && !i.is_veg) return false;
      if (vegFilter === false &&  i.is_veg) return false;
      if (q && !i.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [menuItems, activeCategory, vegFilter, searchQuery]);

  /**
   * Top Picks ranked by real order data (bestsellersIds).
   * Falls back to rating-sort when order history is insufficient.
   * Always filters out out-of-stock items.
   */
  const topPicks = useMemo(() => {
    const available = menuItems.filter((i) => i.in_stock !== false);
    if (bestsellersIds.length >= 3) {
      const rank = new Map(bestsellersIds.map((bid, i) => [bid, i]));
      const ranked = available
        .filter((i) => rank.has(i.id))
        .sort((a, b) => (rank.get(a.id) ?? 999) - (rank.get(b.id) ?? 999));
      if (ranked.length >= 2) return ranked.slice(0, 8);
    }
    // Fallback: sort by item rating
    return available.sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0)).slice(0, 8);
  }, [menuItems, bestsellersIds]);

  const isOpen =
    restaurant?.restaurant_available !== false &&
    restaurant?.is_active !== false &&
    collegeOpen;

  /* ── share ──────────────────────────────────────────────────────────── */
  const handleShare = useCallback(async () => {
    if (!restaurant || !id) return;
    try {
      const deepLink = `niva://restaurant/${id}`;
      const message =
        `🍽️ Check out ${restaurant.name} on NIVA!\n` +
        `Order your favourite food right here on campus.\n\n` +
        `${deepLink}`;
      await Share.share({ message, title: restaurant.name });
    } catch {
      // User cancelled or platform error — do nothing
    }
  }, [restaurant, id]);

  /* ── cart helpers ──────────────────────────────────────────────────────
     Quantities are read from a memoized id→qty Map, and the add/inc/dec
     callbacks are referentially stable (they read the latest cart, open-state
     and restaurant name from refs). Stable props are what let the memoized
     GridCards skip re-rendering: changing one item's quantity now re-renders
     only that card, not every visible row. */
  const qtyById = useMemo(() => {
    const m = new Map<string, number>();
    for (const it of cartItems) m.set(it.id, it.quantity);
    return m;
  }, [cartItems]);

  const toCartItem = useCallback(
    (item: MenuItem): CartItem => ({
      id:              item.id,
      name:            item.name,
      price:           item.price,
      quantity:        1,
      image_url:       item.image_url ?? undefined,
      is_veg:          item.is_veg,
      restaurant_id:   item.restaurant_id,
      restaurant_name: restaurant?.name,
      category:        item.category,
    }),
    [restaurant?.name],
  );

  // Latest-value refs so the callbacks below can stay referentially stable.
  const qtyRef        = useRef(qtyById);
  const isOpenRef     = useRef(isOpen);
  const toCartItemRef = useRef(toCartItem);
  qtyRef.current        = qtyById;
  isOpenRef.current     = isOpen;
  toCartItemRef.current = toCartItem;

  const onAdd = useCallback((item: MenuItem) => {
    if (!isOpenRef.current || item.in_stock === false) return;
    const r = addItem(item.restaurant_id, toCartItemRef.current(item));
    if (r.ok) {
      // Fire the success haptic only when the item was actually added.
      triggerSuccessHaptic();
    } else if (r.reason === 'vendor_mismatch') {
      setReplaceDialog({ item });
    }
  }, [addItem]);

  const onInc = useCallback((item: MenuItem) => {
    updateQuantity(item.id, (qtyRef.current.get(item.id) ?? 0) + 1);
    // Same haptic as a fresh add — increasing quantity feels like adding.
    triggerSuccessHaptic();
  }, [updateQuantity]);

  const onDec = useCallback((item: MenuItem) => {
    // Light tap haptic for decrement (matches the feel of reducing quantity).
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    updateQuantity(item.id, (qtyRef.current.get(item.id) ?? 0) - 1);
  }, [updateQuantity]);

  const handleReplaceConfirm = () => {
    if (!replaceDialog) return;
    replaceCart(replaceDialog.item.restaurant_id, toCartItem(replaceDialog.item), restaurant?.name);
    setReplaceDialog(null);
    // Success haptic after the cart has been replaced successfully
    triggerSuccessHaptic();
  };

  const renderItem = useCallback(
    ({ item }: { item: MenuItem }) => (
      <GridCard
        item={item}
        qty={qtyById.get(item.id) ?? 0}
        isOpen={isOpen}
        onAdd={onAdd}
        onInc={onInc}
        onDec={onDec}
      />
    ),
    [qtyById, isOpen, onAdd, onInc, onDec],
  );

  /* ── loading ─────────────────────────────────────────────────────────── */
  if (loading) {
    return (
      <View style={s.root}>
        <SafeAreaView style={{ backgroundColor: DARK_BG }} edges={['top']}>
          <View style={s.navBar}>
            <TouchableOpacity style={s.navBack} onPress={() => router.back()} hitSlop={10}>
              <Ionicons name="arrow-back" size={22} color="#fff" />
            </TouchableOpacity>
          </View>
        </SafeAreaView>
        <View style={s.centerWrap}>
          <ActivityIndicator size="large" color={theme.colors.primary} />
        </View>
      </View>
    );
  }

  /* ── not found ──────────────────────────────────────────────────────── */
  if (!restaurant) {
    return (
      <View style={s.root}>
        <SafeAreaView style={{ backgroundColor: DARK_BG }} edges={['top']}>
          <View style={s.navBar}>
            <TouchableOpacity style={s.navBack} onPress={() => router.back()} hitSlop={10}>
              <Ionicons name="arrow-back" size={22} color="#fff" />
            </TouchableOpacity>
          </View>
        </SafeAreaView>
        <View style={s.centerWrap}>
          <Ionicons name="storefront-outline" size={48} color={theme.colors.border} />
          <Text style={s.errorText}>Restaurant not found</Text>
        </View>
      </View>
    );
  }

  const showTopPicks = topPicks.length > 0 && activeCategory === 'All' && !searchQuery;

  /* ── FlatList ListHeader ─────────────────────────────────────────────── */
  const ListHeader = (
    <View>
      {/* ── 4. Top Picks ── */}
      {showTopPicks && (
        <View style={s.topPicksSection}>
          <Text style={s.sectionTitle}>Top Picks</Text>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={s.topPicksRow}
          >
            {topPicks.map((item) => (
              <TopPickCard
                key={item.id}
                item={item}
                qty={qtyById.get(item.id) ?? 0}
                isOpen={isOpen}
                onAdd={onAdd}
                onInc={onInc}
                onDec={onDec}
              />
            ))}
          </ScrollView>
        </View>
      )}

      {/* ── 5. Veg / Non-Veg toggles ── */}
      <View style={s.vegToggleRow}>
        <TouchableOpacity
          style={[s.vegToggle, vegFilter === true && s.vegToggleVegActive]}
          onPress={() => setVegFilter((v) => (v === true ? null : true))}
          activeOpacity={0.8}
        >
          <VegDot isVeg />
          <Text style={[s.vegToggleText, vegFilter === true && s.vegToggleTextVegActive]}>
            Veg
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[s.vegToggle, vegFilter === false && s.vegToggleNonVegActive]}
          onPress={() => setVegFilter((v) => (v === false ? null : false))}
          activeOpacity={0.8}
        >
          <VegDot isVeg={false} />
          <Text style={[s.vegToggleText, vegFilter === false && s.vegToggleTextNonVegActive]}>
            Non‑Veg
          </Text>
        </TouchableOpacity>
      </View>

      {/* ── 6. Search bar ── */}
      <View style={s.searchWrap}>
        <Ionicons name="search-outline" size={18} color={theme.colors.textMuted} />
        <TextInput
          style={s.searchInput}
          placeholder={`Search in ${restaurant.name}…`}
          placeholderTextColor={theme.colors.textMuted}
          value={searchQuery}
          onChangeText={setSearchQuery}
          returnKeyType="search"
        />
        {searchQuery.length > 0 && (
          <TouchableOpacity onPress={() => setSearchQuery('')} hitSlop={10}>
            <Ionicons name="close-circle" size={18} color={theme.colors.textMuted} />
          </TouchableOpacity>
        )}
      </View>

      {/* ── 7. Category chips ── */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={s.catRow}
      >
        {categories.map((cat) => (
          <TouchableOpacity
            key={cat}
            style={[s.catPill, activeCategory === cat && s.catPillActive]}
            onPress={() => setActiveCategory(cat)}
            activeOpacity={0.8}
          >
            <Text style={[s.catPillText, activeCategory === cat && s.catPillTextActive]}>
              {cat}
            </Text>
          </TouchableOpacity>
        ))}
      </ScrollView>

      {/* Menu section header */}
      <View style={s.menuHeader}>
        <Text style={s.menuTitle}>Menu</Text>
        {activeCategory !== 'All' && (
          <Text style={s.menuSubtitle}>
            {filtered.length} item{filtered.length !== 1 ? 's' : ''}
          </Text>
        )}
      </View>
    </View>
  );

  /* ── main render ─────────────────────────────────────────────────────── */
  return (
    <View style={s.root}>

      {/* ══ 1-3. CURVED DARK HEADER ══ */}
      <View style={s.headerBg}>
        {/* Status bar + nav + info card */}
        <SafeAreaView style={{ backgroundColor: DARK_BG }} edges={['top']}>

          {/* 2. Nav: back + three-dot share */}
          <View style={s.navBar}>
            <TouchableOpacity style={s.navBack} onPress={() => router.back()} hitSlop={10}>
              <Ionicons name="arrow-back" size={22} color="#fff" />
            </TouchableOpacity>
            <View style={{ flex: 1 }} />
            <TouchableOpacity style={s.navBtn} onPress={handleShare} hitSlop={10}>
              <Ionicons name="ellipsis-vertical" size={20} color="#fff" />
            </TouchableOpacity>
          </View>

          {/* 3. Restaurant info card — NO logo */}
          <View style={s.infoCard}>
            <View style={s.infoRow}>
              <View style={{ flex: 1, paddingRight: 10 }}>
                <Text style={s.restName} numberOfLines={2}>{restaurant.name}</Text>
                <Text style={s.restMeta}>
                  {getDeliveryTime(restaurant)}
                  {restaurant.location ? `  ·  ${restaurant.location}` : ''}
                </Text>
                {restaurant.cuisine ? (
                  <Text style={s.restCuisine}>{restaurant.cuisine}</Text>
                ) : null}
              </View>

              {restaurant.rating ? (
                <View style={s.ratingBadge}>
                  <View style={s.ratingTop}>
                    <Text style={s.ratingNum}>{restaurant.rating.toFixed(1)}</Text>
                    <Ionicons name="star" size={11} color="#fff" />
                  </View>
                  {restaurant.rating_count ? (
                    <Text style={s.ratingCount}>
                      {fmtRatingCount(restaurant.rating_count)} ratings
                    </Text>
                  ) : null}
                </View>
              ) : null}
            </View>

            {!isOpen && (
              <View style={s.closedRow}>
                <Ionicons name="time-outline" size={13} color={theme.colors.error} />
                <Text style={s.closedText}>Currently closed</Text>
              </View>
            )}
          </View>
        </SafeAreaView>
      </View>

      {/* ══ 4-8. SCROLLABLE LIGHT CONTENT ══ */}
      <FlatList
        style={s.contentList}
        data={filtered}
        keyExtractor={(item) => item.id}
        renderItem={renderItem}
        numColumns={2}
        ListHeaderComponent={ListHeader}
        columnWrapperStyle={s.columnWrapper}
        contentContainerStyle={{
          paddingHorizontal: H_PAD,
          paddingTop: 10,
          paddingBottom: totalItems > 0 ? 110 + insets.bottom : insets.bottom + 24,
        }}
        ListEmptyComponent={
          <View style={s.emptyWrap}>
            <Ionicons name="fast-food-outline" size={44} color={theme.colors.border} />
            <Text style={s.emptyText}>
              {searchQuery
                ? `No results for "${searchQuery}"`
                : 'No items match your filters'}
            </Text>
          </View>
        }
        showsVerticalScrollIndicator={false}
        removeClippedSubviews
        initialNumToRender={6}
        maxToRenderPerBatch={6}
        updateCellsBatchingPeriod={60}
        windowSize={7}
        keyboardShouldPersistTaps="handled"
      />

      {/* ══ 9. STICKY CART BAR ══ */}
      {totalItems > 0 && (
        <CartBar totalItems={totalItems} bottomInset={insets.bottom} />
      )}

      {/* Replace-cart dialog */}
      {replaceDialog && (
        <ReplaceDialog
          currentRestaurantName={cartItems[0]?.restaurant_name ?? 'another restaurant'}
          newRestaurantName={restaurant?.name ?? 'this restaurant'}
          onCancel={() => setReplaceDialog(null)}
          onConfirm={handleReplaceConfirm}
        />
      )}
    </View>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
   TOP PICK CARD
══════════════════════════════════════════════════════════════════════════ */
const TP_W = 148;
const TP_H = 116;

type CardHandlers = {
  onAdd: (item: MenuItem) => void;
  onInc: (item: MenuItem) => void;
  onDec: (item: MenuItem) => void;
};

const TopPickCard = React.memo(function TopPickCard({
  item, qty, isOpen, onAdd, onInc, onDec,
}: { item: MenuItem; qty: number; isOpen: boolean } & CardHandlers) {
  const unavailable = !isOpen || item.in_stock === false;
  return (
    <View style={tp.card}>
      {/* Image — above the fold, so fetched at high priority */}
      <View style={tp.imgWrap}>
        <SmartImage uri={item.image_url} style={tp.img} priority="high" />
        {item.in_stock === false && (
          <View style={tp.soldOut}>
            <Text style={tp.soldOutText}>Sold out</Text>
          </View>
        )}
      </View>

      {/* Info: veg dot, name, then price + ADD in one row */}
      <View style={tp.info}>
        <View style={tp.vegRow}><VegDot isVeg={item.is_veg} /></View>
        <Text style={tp.name} numberOfLines={2}>{item.name}</Text>
        <View style={tp.footer}>
          <Text style={tp.price}>₹{fmtPrice(item.price)}</Text>
          {!unavailable && (
            qty === 0 ? (
              <TouchableOpacity style={tp.addBtn} onPress={() => onAdd(item)} activeOpacity={0.85}>
                <Text style={tp.addText}>ADD</Text>
              </TouchableOpacity>
            ) : (
              <View style={tp.stepper}>
                <TouchableOpacity style={tp.stepBtn} onPress={() => onDec(item)} hitSlop={6}>
                  <Ionicons
                    name={qty === 1 ? 'trash-outline' : 'remove'}
                    size={13}
                    color="#fff"
                  />
                </TouchableOpacity>
                <Text style={tp.stepQty}>{qty}</Text>
                <TouchableOpacity style={tp.stepBtn} onPress={() => onInc(item)} hitSlop={6}>
                  <Ionicons name="add" size={13} color="#fff" />
                </TouchableOpacity>
              </View>
            )
          )}
        </View>
      </View>
    </View>
  );
});

/* ═══════════════════════════════════════════════════════════════════════════
   GRID CARD  (two-column menu)
══════════════════════════════════════════════════════════════════════════ */
const GridCard = React.memo(function GridCard({
  item, qty, isOpen, onAdd, onInc, onDec,
}: { item: MenuItem; qty: number; isOpen: boolean } & CardHandlers) {
  const unavailable = !isOpen || item.in_stock === false;
  return (
    <View style={[gc.card, { width: CARD_W }]}>
      <View style={gc.imgWrap}>
        <SmartImage uri={item.image_url} style={gc.img} />
        <View style={gc.vegBadge}><VegDot isVeg={item.is_veg} /></View>
        {item.in_stock === false && (
          <View style={gc.soldOutOverlay}>
            <Text style={gc.soldOutText}>Out of stock</Text>
          </View>
        )}
      </View>
      <View style={gc.body}>
        <Text style={gc.name} numberOfLines={2}>{item.name}</Text>
        <View style={gc.footer}>
          <Text style={gc.price}>₹{fmtPrice(item.price)}</Text>
          {!unavailable && (
            qty === 0 ? (
              <TouchableOpacity style={gc.addBtn} onPress={() => onAdd(item)} activeOpacity={0.85}>
                <Text style={gc.addText}>ADD</Text>
              </TouchableOpacity>
            ) : (
              <View style={gc.stepper}>
                <TouchableOpacity style={gc.stepBtn} onPress={() => onDec(item)} hitSlop={6}>
                  <Ionicons name={qty === 1 ? 'trash-outline' : 'remove'} size={12} color="#fff" />
                </TouchableOpacity>
                <Text style={gc.stepQty}>{qty}</Text>
                <TouchableOpacity style={gc.stepBtn} onPress={() => onInc(item)} hitSlop={6}>
                  <Ionicons name="add" size={12} color="#fff" />
                </TouchableOpacity>
              </View>
            )
          )}
        </View>
      </View>
    </View>
  );
});

/* ═══════════════════════════════════════════════════════════════════════════
   STYLES — main screen
══════════════════════════════════════════════════════════════════════════ */
const s = StyleSheet.create({
  /* Root background matches the dark header so rounded corners have nothing
     light behind them — no colour bleed at the bottom corners. */
  root: { flex: 1, backgroundColor: DARK_BG },

  /* ── header ──
     The dark header keeps a tall bottom strip so the light content sheet can
     overlap it with rounded top corners — this produces the curved dark→light
     transition behind the restaurant name (instead of a flat straight edge). */
  headerBg: {
    backgroundColor: DARK_BG,
    paddingBottom: 26,
  },
  navBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 10,
    backgroundColor: DARK_BG,
  },
  navBack: { padding: 4 },
  navBtn:  { padding: 4 },

  /* ── info card (floating within dark section) ── */
  infoCard: {
    marginHorizontal: 12,
    marginBottom: 10,         /* dark strip visible below card before light content */
    backgroundColor: '#fff',
    borderRadius: 16,
    padding: 16,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.14,
    shadowRadius: 8,
    elevation: 5,
  },
  infoRow:    { flexDirection: 'row', alignItems: 'flex-start' },
  restName:   {
    fontFamily: theme.fonts.bold,
    fontSize: 20,
    color: theme.colors.textPrimary,
    lineHeight: 26,
    marginBottom: 4,
  },
  restMeta:   {
    fontFamily: theme.fonts.regular,
    fontSize: theme.fontSize.sm,
    color: theme.colors.textSecondary,
    lineHeight: 18,
  },
  restCuisine: {
    fontFamily: theme.fonts.medium,
    fontSize: theme.fontSize.xs,
    color: theme.colors.textMuted,
    marginTop: 3,
  },

  /* rating badge (Swiggy green) */
  ratingBadge: {
    backgroundColor: '#1A6B40',
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 7,
    alignItems: 'center',
    minWidth: 60,
  },
  ratingTop:   { flexDirection: 'row', alignItems: 'center', gap: 3 },
  ratingNum:   { fontFamily: theme.fonts.bold, fontSize: 16, color: '#fff', lineHeight: 20 },
  ratingCount: {
    fontFamily: theme.fonts.regular,
    fontSize: 10,
    color: 'rgba(255,255,255,0.85)',
    marginTop: 2,
    textAlign: 'center',
  },

  /* closed indicator */
  closedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginTop: 10,
    backgroundColor: '#FEF2F2',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    alignSelf: 'flex-start',
  },
  closedText: {
    fontFamily: theme.fonts.semibold,
    fontSize: theme.fontSize.xs,
    color: theme.colors.error,
  },

  /* ── loading / error ── */
  centerWrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 14,
    backgroundColor: '#F7F7F7',
  },
  errorText: {
    fontFamily: theme.fonts.medium,
    fontSize: theme.fontSize.md,
    color: theme.colors.textSecondary,
  },

  /* ── image fallback ── */
  imgFallback: {
    backgroundColor: '#F3F4F6',
    alignItems: 'center',
    justifyContent: 'center',
  },

  /* ── scrollable content area ──
     Pulled up over the dark header with rounded top corners so the dark
     "restaurant name" background ends in a smooth curve, not a flat line. */
  contentList: {
    flex: 1,
    backgroundColor: '#F7F7F7',
    marginTop: -22,
    borderTopLeftRadius: 26,
    borderTopRightRadius: 26,
    overflow: 'hidden',
  },

  /* ── Top Picks ── */
  topPicksSection: {
    marginTop: 6,
    marginBottom: 2,
    marginHorizontal: -H_PAD,  /* break out of grid padding for edge-to-edge scroll */
  },
  sectionTitle: {
    fontFamily: theme.fonts.bold,
    fontSize: 18,
    color: theme.colors.textPrimary,
    paddingHorizontal: H_PAD,
    marginBottom: 10,
  },
  topPicksRow: { paddingHorizontal: H_PAD, gap: 12, paddingBottom: 4 },

  /* ── Veg / Non-Veg toggle row ── */
  vegToggleRow: {
    flexDirection: 'row',
    gap: 10,
    paddingTop: 14,
    paddingBottom: 10,
  },
  vegToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#DEDEDE',
    backgroundColor: '#fff',
  },
  vegToggleVegActive:    { borderColor: theme.colors.success, backgroundColor: '#F0FFF4' },
  vegToggleNonVegActive: { borderColor: theme.colors.error,   backgroundColor: '#FFF5F5' },
  vegToggleText:         {
    fontFamily: theme.fonts.semibold,
    fontSize: theme.fontSize.sm,
    color: theme.colors.textSecondary,
  },
  vegToggleTextVegActive:    { color: '#1A7A3C' },
  vegToggleTextNonVegActive: { color: theme.colors.error },

  /* ── Search bar ── */
  searchWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#fff',
    borderRadius: 10,
    paddingHorizontal: 14,
    height: 44,
    borderWidth: 1,
    borderColor: '#E8E8E8',
    marginBottom: 12,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.04,
    shadowRadius: 2,
    elevation: 1,
  },
  searchInput: {
    flex: 1,
    fontFamily: theme.fonts.regular,
    fontSize: theme.fontSize.md,
    color: theme.colors.textPrimary,
    paddingVertical: 0,
  },

  /* ── Category chips ── */
  catRow: { gap: 8, paddingBottom: 8 },
  catPill: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: '#DEDEDE',
    backgroundColor: '#fff',
  },
  catPillActive:     { backgroundColor: DARK_BG, borderColor: DARK_BG },
  catPillText:       {
    fontFamily: theme.fonts.medium,
    fontSize: theme.fontSize.sm,
    color: theme.colors.textSecondary,
  },
  catPillTextActive: { color: '#fff', fontFamily: theme.fonts.semibold },

  /* ── Menu header ── */
  menuHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 16,
    paddingBottom: 10,
  },
  menuTitle:    { fontFamily: theme.fonts.bold, fontSize: 18, color: theme.colors.textPrimary },
  menuSubtitle: {
    fontFamily: theme.fonts.regular,
    fontSize: theme.fontSize.sm,
    color: theme.colors.textMuted,
  },

  /* ── Grid ── */
  columnWrapper: { gap: GRID_GAP, marginBottom: GRID_GAP },

  /* ── Empty state ── */
  emptyWrap: { paddingVertical: 48, alignItems: 'center', gap: 12 },
  emptyText: {
    fontFamily: theme.fonts.regular,
    fontSize: theme.fontSize.md,
    color: theme.colors.textMuted,
    textAlign: 'center',
  },

  /* ── Cart bar ── */
  cartBarWrap: {
    position: 'absolute',
    left: 0, right: 0, bottom: 0,
    paddingHorizontal: 16,
    paddingTop: 8,
  },
  cartBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#1A1A1A',
    borderRadius: 14,
    paddingHorizontal: 20,
    paddingVertical: 19,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 12,
    elevation: 12,
  },
  cartBarAdded: {
    fontFamily: theme.fonts.semibold,
    fontSize: 15,
    color: '#fff',
  },
  cartBarRight:   { flexDirection: 'row', alignItems: 'center', gap: 4 },
  cartBarCta:     { fontFamily: theme.fonts.bold, fontSize: 15, color: '#fff' },

  /* ── Replace-cart dialog ── */
  overlay: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 100,
    backgroundColor: 'rgba(0,0,0,0.55)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 28,
  },
  dialog:        { backgroundColor: '#fff', borderRadius: 20, padding: 24, width: '100%' },
  dialogTitle:   { fontFamily: theme.fonts.bold, fontSize: 20, color: theme.colors.textPrimary, marginBottom: 10 },
  dialogBody:    {
    fontFamily: theme.fonts.regular,
    fontSize: theme.fontSize.md,
    color: theme.colors.textSecondary,
    marginBottom: 24,
    lineHeight: 23,
  },
  dialogBtns:        { flexDirection: 'row', gap: 10 },
  dialogCancel:      {
    flex: 1, paddingVertical: 14, borderRadius: 12,
    borderWidth: 1, borderColor: '#E0E0E0',
    backgroundColor: '#F5F5F5', alignItems: 'center',
  },
  dialogCancelText:  {
    fontFamily: theme.fonts.semibold,
    fontSize: theme.fontSize.md,
    color: theme.colors.textSecondary,
  },
  dialogConfirm:     {
    flex: 1, paddingVertical: 14, borderRadius: 12,
    backgroundColor: DARK_BG, alignItems: 'center',
  },
  dialogConfirmText: { fontFamily: theme.fonts.bold, fontSize: theme.fontSize.md, color: '#fff' },
});

/* ═══════════════════════════════════════════════════════════════════════════
   STYLES — Top Pick card
══════════════════════════════════════════════════════════════════════════ */
const tp = StyleSheet.create({
  card: {
    width: TP_W,
    backgroundColor: '#fff',
    borderRadius: 14,
    overflow: 'hidden',
    elevation: 2,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.08,
    shadowRadius: 4,
  },
  imgWrap:  { position: 'relative' },
  img:      { width: TP_W, height: TP_H } as ImageStyle,
  soldOut: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(255,255,255,0.65)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  soldOutText: {
    fontFamily: theme.fonts.bold,
    fontSize: 11,
    color: theme.colors.error,
    backgroundColor: '#fff',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 4,
    overflow: 'hidden',
  },
  info:    { padding: 10 },
  vegRow:  { marginBottom: 4 },
  name:    {
    fontFamily: theme.fonts.semibold,
    fontSize: 13,
    color: theme.colors.textPrimary,
    lineHeight: 18,
    marginBottom: 6,
  },
  /* price + ADD in one row — same pattern as grid card */
  footer:  { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  price:   { fontFamily: theme.fonts.bold, fontSize: 14, color: theme.colors.textPrimary },
  addBtn: {
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 7,
    backgroundColor: DARK_BG,
  },
  addText: { fontFamily: theme.fonts.bold, fontSize: 12, color: '#fff' },
  stepper: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: DARK_BG,
    borderRadius: 7,
    paddingHorizontal: 4,
  },
  stepBtn: { padding: 4 },
  stepQty: {
    fontFamily: theme.fonts.bold,
    fontSize: 13,
    color: '#fff',
    minWidth: 14,
    textAlign: 'center',
  },
});

/* ═══════════════════════════════════════════════════════════════════════════
   STYLES — Grid card
══════════════════════════════════════════════════════════════════════════ */
const gc = StyleSheet.create({
  card: {
    backgroundColor: '#fff',
    borderRadius: 12,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: '#EFEFEF',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.06,
    shadowRadius: 4,
    elevation: 2,
  },
  imgWrap: { position: 'relative' },
  img:     { width: '100%', height: CARD_W } as ImageStyle,
  vegBadge: {
    position: 'absolute',
    bottom: 7,
    left: 7,
    backgroundColor: 'rgba(255,255,255,0.95)',
    borderRadius: 4,
    padding: 3,
  },
  soldOutOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(255,255,255,0.65)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  soldOutText: {
    fontFamily: theme.fonts.bold,
    fontSize: 11,
    color: theme.colors.error,
    backgroundColor: '#fff',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 4,
    overflow: 'hidden',
  },
  body:  { padding: 10 },
  name:  {
    fontFamily: theme.fonts.semibold,
    fontSize: 13,
    color: theme.colors.textPrimary,
    lineHeight: 18,
    marginBottom: 8,
  },
  footer: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  price:  { fontFamily: theme.fonts.bold, fontSize: 15, color: theme.colors.textPrimary },
  addBtn: {
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 7,
    backgroundColor: DARK_BG,
  },
  addText: { fontFamily: theme.fonts.bold, fontSize: 13, color: '#fff' },
  stepper: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: DARK_BG,
    borderRadius: 7,
    paddingHorizontal: 4,
  },
  stepBtn: { padding: 5 },
  stepQty: {
    fontFamily: theme.fonts.bold,
    fontSize: 13,
    color: '#fff',
    minWidth: 14,
    textAlign: 'center',
  },
});

/* ═══════════════════════════════════════════════════════════════════════════
   STYLES — VegDot
══════════════════════════════════════════════════════════════════════════ */
const vd = StyleSheet.create({
  box: {
    width: 14, height: 14, borderRadius: 3,
    borderWidth: 1.5, alignItems: 'center', justifyContent: 'center',
  },
  dot: { width: 6, height: 6, borderRadius: 3 },
});

/* ═══════════════════════════════════════════════════════════════════════════
   CART BAR  — slides up from bottom on first add, fades on clear
══════════════════════════════════════════════════════════════════════════ */
function CartBar({ totalItems, bottomInset }: { totalItems: number; bottomInset: number }) {
  const slideY = useRef(new Animated.Value(72)).current;
  const fade   = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    Animated.parallel([
      Animated.spring(slideY, { toValue: 0, useNativeDriver: true, tension: 60, friction: 10 }),
      Animated.timing(fade,   { toValue: 1, duration: 180, useNativeDriver: true }),
    ]).start();
  }, []);

  return (
    <Animated.View
      style={[
        s.cartBarWrap,
        { paddingBottom: Math.max(bottomInset, 10) + 6, opacity: fade, transform: [{ translateY: slideY }] },
      ]}
    >
      <TouchableOpacity style={s.cartBar} onPress={() => router.push('/cart')} activeOpacity={0.88}>
        <Text style={s.cartBarAdded}>{totalItems} item{totalItems !== 1 ? 's' : ''} added</Text>
        <View style={s.cartBarRight}>
          <Text style={s.cartBarCta}>View Cart</Text>
          <Ionicons name="chevron-forward" size={16} color="#fff" />
        </View>
      </TouchableOpacity>
    </Animated.View>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
   REPLACE DIALOG  — fade + scale entrance
══════════════════════════════════════════════════════════════════════════ */
function ReplaceDialog({
  currentRestaurantName,
  newRestaurantName,
  onCancel,
  onConfirm,
}: {
  currentRestaurantName: string;
  newRestaurantName: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const fade  = useRef(new Animated.Value(0)).current;
  const scale = useRef(new Animated.Value(0.9)).current;

  useEffect(() => {
    Animated.parallel([
      Animated.timing(fade,  { toValue: 1, duration: 220, useNativeDriver: true }),
      Animated.spring(scale, { toValue: 1, tension: 65, friction: 11, useNativeDriver: true }),
    ]).start();
  }, []);

  return (
    <View style={s.overlay}>
      {/* Backdrop tap dismisses */}
      <TouchableOpacity
        style={StyleSheet.absoluteFill}
        onPress={onCancel}
        activeOpacity={1}
      />
      <Animated.View style={[s.dialog, { opacity: fade, transform: [{ scale }] }]}>
        <Text style={s.dialogTitle}>Replace cart items?</Text>
        <Text style={s.dialogBody}>
          Your cart has items from{' '}
          <Text style={{ fontFamily: theme.fonts.semibold, color: theme.colors.textPrimary }}>
            {currentRestaurantName}
          </Text>
          . Replace with items from{' '}
          <Text style={{ fontFamily: theme.fonts.semibold, color: theme.colors.textPrimary }}>
            {newRestaurantName}
          </Text>
          ?
        </Text>
        <View style={s.dialogBtns}>
          <TouchableOpacity style={s.dialogCancel} onPress={onCancel} activeOpacity={0.8}>
            <Text style={s.dialogCancelText}>No</Text>
          </TouchableOpacity>
          <TouchableOpacity style={s.dialogConfirm} onPress={onConfirm} activeOpacity={0.85}>
            <Text style={s.dialogConfirmText}>Yes, replace</Text>
          </TouchableOpacity>
        </View>
      </Animated.View>
    </View>
  );
}
