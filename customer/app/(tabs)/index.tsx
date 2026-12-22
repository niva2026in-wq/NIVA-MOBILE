/**
 * NIVA Customer — Home Screen
 * Visual design matches the reference image exactly.
 * Animations are lightweight to ensure reliable rendering on Android.
 */
import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import {
  View, Text, ScrollView, RefreshControl, TouchableOpacity,
  StyleSheet, Dimensions, Linking, NativeSyntheticEvent, NativeScrollEvent,
  Animated, ActivityIndicator,
} from 'react-native';
import { router } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { theme } from '../../src/theme';
import { CachedImage, prefetchImages } from '../../src/components/CachedImage';
import { useCustomerStore } from '../../src/services/customerStore';
import { useSelectedAddress } from '../../src/services/selectedAddressStore';
import { restaurantsApi, bannersApi, collegesApi, menuApi, addressApi } from '../../src/services/nivaApi';
import type { Restaurant, HeroBanner, SavedAddress } from '../../src/services/nivaApi';
import { AddressPickerSheet } from '../../src/components/AddressPickerSheet';
import { UniversitySheet } from '../../src/components/UniversitySheet';
import { GenderAvatar } from '../../src/components/GenderAvatar';
import { useProfilePrefs } from '../../src/services/profilePrefs';

const { width: SW } = Dimensions.get('window');
const H_PAD = 20;
// Banner: full-width, 16:9 aspect ratio
const BANNER_W = SW;
const BANNER_H = Math.round(SW * 9 / 16);
const THUMB = 110;

// ─── Category chip ────────────────────────────────────────────────────────────
function CategoryChip({ name, imageUrl, onPress }: { name: string; imageUrl?: string | null; onPress: () => void }) {
  return (
    <TouchableOpacity style={cc.wrap} activeOpacity={0.7} onPress={onPress}>
      <View style={cc.circle}>
        {imageUrl ? (
          <CachedImage uri={imageUrl} style={cc.img} fallbackIcon={iconForCategory(name)} fallbackIconSize={24} />
        ) : (
          <View style={cc.iconWrap}>
            <Ionicons name={iconForCategory(name)} size={24} color="#CCCCCC" />
          </View>
        )}
      </View>
      <Text style={cc.label} numberOfLines={2}>{name}</Text>
    </TouchableOpacity>
  );
}

const cc = StyleSheet.create({
  wrap: { alignItems: 'center', width: 72 },
  circle: {
    width: 64, height: 64, borderRadius: 32,
    overflow: 'hidden',
    backgroundColor: '#1F1F1F',
    borderWidth: 1, borderColor: '#2A2A2A',
    marginBottom: 4,
  },
  img: { width: 64, height: 64 },
  iconWrap: { width: 64, height: 64, alignItems: 'center', justifyContent: 'center', backgroundColor: '#1F1F1F' },
  label: { fontFamily: theme.fonts.medium, fontSize: 10.5, color: '#E5E7EB', textAlign: 'center', lineHeight: 13 },
});

// ─── Restaurant card ──────────────────────────────────────────────────────────
const RestaurantCard = React.memo(function RestaurantCard({ restaurant }: { restaurant: Restaurant }) {
  const isOpen =
    restaurant.restaurant_available !== false &&
    restaurant.is_active !== false &&
    restaurant.college_open !== false;

  const cover = restaurant.image_url || restaurant.banner_url || restaurant.badge_url;

  const deliveryTime = restaurant.delivery_time_min && restaurant.delivery_time_max
    ? `${restaurant.delivery_time_min}–${restaurant.delivery_time_max} mins`
    : restaurant.avg_delivery_time ?? null;

  const ratingCountStr = restaurant.rating_count
    ? restaurant.rating_count >= 1000
      ? `${(restaurant.rating_count / 1000).toFixed(1)}k`
      : String(restaurant.rating_count)
    : null;

  return (
    <TouchableOpacity
      style={rc.card}
      activeOpacity={0.7}
      onPress={() => isOpen ? router.push(`/restaurant/${restaurant.id}` as any) : undefined}
      disabled={!isOpen}
    >
      {/* Thumbnail — rounded square */}
      <View style={rc.thumbWrap}>
        {cover ? (
          <CachedImage uri={cover} style={rc.thumb} fallbackIcon="restaurant-outline" fallbackIconSize={28} />
        ) : (
          <View style={[rc.thumb, rc.thumbFallback]}>
            <Ionicons name="restaurant-outline" size={30} color="#D1D5DB" />
          </View>
        )}
        {/* Grey overlay desaturates closed restaurants */}
        {!isOpen && <View style={rc.closedOverlay} />}
        {/* CLOSED badge — small salmon pill near the bottom */}
        {!isOpen && (
          <View style={rc.closedBadge}>
            <Text style={rc.closedBadgeText}>CLOSED</Text>
          </View>
        )}
      </View>

      {/* Info */}
      <View style={rc.info}>
        <Text style={[rc.name, !isOpen && rc.nameClosed]} numberOfLines={1}>
          {restaurant.name}
        </Text>

        {/* ★ 5 (7) • 15–20 mins */}
        {(restaurant.rating || deliveryTime) ? (
          <View style={rc.metaRow}>
            {restaurant.rating ? (
              <>
                <Ionicons name="star" size={13} color={isOpen ? '#16A34A' : '#9CA3AF'} />
                <Text style={[rc.rating, !isOpen && rc.ratingClosed]}>
                  {' '}{restaurant.rating.toFixed(1)}
                </Text>
                {ratingCountStr ? <Text style={rc.ratingCount}> ({ratingCountStr})</Text> : null}
              </>
            ) : null}
            {restaurant.rating && deliveryTime ? <Text style={rc.bullet}>  •  </Text> : null}
            {deliveryTime ? <Text style={rc.meta}>{deliveryTime}</Text> : null}
          </View>
        ) : null}

        {restaurant.cuisine ? (
          <Text style={rc.cuisine} numberOfLines={1}>{restaurant.cuisine}</Text>
        ) : null}

        {restaurant.location ? (
          <Text style={rc.location} numberOfLines={1}>{restaurant.location}</Text>
        ) : null}
      </View>
    </TouchableOpacity>
  );
});

const rc = StyleSheet.create({
  // Flat card — no border/shadow, blends into the page background
  card: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 14,
    backgroundColor: 'transparent',
    paddingVertical: 2,
  },
  // Rounded square thumbnail (matches reference ~16px radius)
  thumbWrap: { width: THUMB, height: THUMB, borderRadius: 16, overflow: 'hidden', backgroundColor: '#F0F0F0', flexShrink: 0, position: 'relative' },
  thumb: { width: THUMB, height: THUMB },
  thumbFallback: { alignItems: 'center', justifyContent: 'center', backgroundColor: '#EBEBEB' },
  closedOverlay: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(190,190,190,0.45)' },
  // Small salmon rounded pill centered near the bottom of the image
  closedBadge: {
    position: 'absolute',
    bottom: 10,
    alignSelf: 'center',
    backgroundColor: '#F08486',
    paddingHorizontal: 12,
    paddingVertical: 3,
    borderRadius: 5,
  },
  closedBadgeText: { fontFamily: theme.fonts.bold, fontSize: 10, color: '#fff', letterSpacing: 0.6 },
  info: { flex: 1, paddingTop: 6, paddingRight: 2 },
  name: { fontFamily: theme.fonts.bold, fontSize: 16, color: '#1F2937', lineHeight: 21 },
  nameClosed: { color: '#6B7280' },
  metaRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', marginTop: 4 },
  rating: { fontFamily: theme.fonts.bold, fontSize: 12.5, color: '#16A34A' },
  ratingClosed: { color: '#9CA3AF' },
  ratingCount: { fontFamily: theme.fonts.regular, fontSize: 12.5, color: '#6B7280' },
  bullet: { fontSize: 11, color: '#9CA3AF' },
  meta: { fontFamily: theme.fonts.regular, fontSize: 12.5, color: '#6B7280' },
  cuisine: { fontFamily: theme.fonts.regular, fontSize: 13, color: '#4B5563', marginTop: 6 },
  location: { fontFamily: theme.fonts.regular, fontSize: 12.5, color: '#9CA3AF', marginTop: 3 },
});

// ─── Skeleton ─────────────────────────────────────────────────────────────────
function RestaurantSkeleton() {
  const opacity = useRef(new Animated.Value(0.4)).current;
  useEffect(() => {
    Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, { toValue: 1, duration: 700, useNativeDriver: true }),
        Animated.timing(opacity, { toValue: 0.4, duration: 700, useNativeDriver: true }),
      ])
    ).start();
  }, [opacity]);
  return (
    <Animated.View style={[rc.card, { opacity }]}>
      <View style={[rc.thumbWrap, { backgroundColor: '#E9EAEC' }]} />
      <View style={{ flex: 1, paddingTop: 8, gap: 10 }}>
        <View style={{ width: '62%', height: 15, backgroundColor: '#E9EAEC', borderRadius: 5 }} />
        <View style={{ width: '45%', height: 12, backgroundColor: '#E9EAEC', borderRadius: 5 }} />
        <View style={{ width: '38%', height: 11, backgroundColor: '#E9EAEC', borderRadius: 5 }} />
      </View>
    </Animated.View>
  );
}

// ─── Main screen ──────────────────────────────────────────────────────────────
const INITIAL_PAGE_SIZE = 8;   // restaurants shown before first "Load more"
const PAGE_SIZE = 6;           // restaurants loaded per subsequent batch

export default function HomeScreen() {
  const { session, customer } = useCustomerStore();
  const { selectedAddress, selectAddress, clearSelectedAddress, hydrated } = useSelectedAddress();
  const { gender } = useProfilePrefs();

  const [allRestaurants, setAllRestaurants] = useState<Restaurant[]>([]);
  const [visibleCount, setVisibleCount] = useState(INITIAL_PAGE_SIZE);
  const [banners, setBanners] = useState<HeroBanner[]>([]);
  const [categories, setCategories] = useState<Array<{ name: string; count: number; image_url?: string | null; normalized_name?: string }>>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [bannerIdx, setBannerIdx] = useState(0);
  const [showAddressPicker, setShowAddressPicker] = useState(false);
  const [showUniversity, setShowUniversity] = useState(false);
  const addressGateRan = useRef(false);

  // "What's on your mind" is the first item inside the scroll view, so it
  // scrolls up and tucks under the fixed search-bar header on scroll-down and
  // comes back on scroll-up — pure native scrolling, always smooth, and the
  // whole list (every restaurant) is fully reachable.

  const hasCollege = !!(customer?.college_id || customer?.college);

  // The customer's campus comes from the PROFILE — the single source of truth
  // used everywhere (restaurants, prices, blocks, slots). The Home top bar must
  // read it from here, never from the persisted delivery-address snapshot, or it
  // goes stale the moment the customer switches college in Profile.
  const collegeName = customer?.college?.trim() || null;

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const collegeId = await collegesApi.resolveCustomerCollegeId(session?.customer).catch(() => null);
      const [restRes, bannerRes, cats] = await Promise.all([
        restaurantsApi.getActive(collegeId).catch(() => ({ success: false, restaurants: [] })),
        bannersApi.getBanners('foods', collegeId).catch(() => ({ success: false, banners: [] })),
        menuApi.getCategories(14, collegeId).catch(() => []),
      ]);
      if (restRes.success) {
        setAllRestaurants(restRes.restaurants ?? []);
        setVisibleCount(INITIAL_PAGE_SIZE); // reset pager on fresh load
      }
      if (bannerRes.success) setBanners(bannerRes.banners ?? []);
      setCategories(cats);

      // Warm the image cache for above-the-fold content only.
      const restList = restRes.success ? (restRes.restaurants ?? []) : [];
      const bannerList = bannerRes.success ? (bannerRes.banners ?? []) : [];
      prefetchImages([
        ...bannerList.map((b) => b.image_url),
        ...restList.slice(0, INITIAL_PAGE_SIZE).map((r) => r.image_url || r.banner_url || r.badge_url),
        ...cats.slice(0, 10).map((c) => c.image_url),
      ]);
    } catch { /* keep previous data */ }
    finally { setLoading(false); setRefreshing(false); }
  }, [session]);

  useEffect(() => { load(); }, [load]);

  // When the profile college changes, re-validate the delivery address for the
  // new campus. The address gate below runs once per mount via addressGateRan;
  // resetting it here lets the gate re-pick a default (or clear a now-invalid
  // selection) after a SRM → VIT switch without a logout/restart.
  const collegeKey = customer?.college_id || customer?.college || null;
  const collegeKeyRef = useRef<string | null>(collegeKey);
  useEffect(() => {
    if (collegeKeyRef.current !== collegeKey) {
      collegeKeyRef.current = collegeKey;
      addressGateRan.current = false;
    }
  }, [collegeKey]);

  useEffect(() => {
    if (session && customer && !hasCollege) setShowUniversity(true);
    else setShowUniversity(false);
  }, [session, customer, hasCollege]);

  useEffect(() => {
    if (!session || !customer || !hasCollege || !hydrated || showUniversity) return;
    if (addressGateRan.current) return;
    addressGateRan.current = true;
    addressApi.getAddresses(customer.id, session.token)
      .then((r) => {
        const list = r.data ?? [];
        if (selectedAddress && list.some((a: any) => a.id === selectedAddress.id)) return;
        if (selectedAddress) clearSelectedAddress();
        const def = list.find((a: any) => a.is_default) ?? list[0];
        if (def) selectAddress(def);
        else setShowAddressPicker(true);
      })
      .catch(() => {});
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, customer, hasCollege, hydrated, showUniversity]);

  const onRefresh = () => { setRefreshing(true); load(true); };

  // Sort: open restaurants first (by rating desc), then closed (by rating desc).
  const sortedRestaurants = useMemo(() => {
    if (allRestaurants.length === 0) return allRestaurants;
    return [...allRestaurants].sort((a, b) => {
      const aOpen = a.restaurant_available !== false && a.college_open !== false;
      const bOpen = b.restaurant_available !== false && b.college_open !== false;
      if (aOpen !== bOpen) return bOpen ? 1 : -1;
      return (Number(b.rating) || 0) - (Number(a.rating) || 0);
    });
  }, [allRestaurants]);

  // Slice the visible batch. useMemo avoids re-slicing on every render.
  const visibleRestaurants = useMemo(
    () => sortedRestaurants.slice(0, visibleCount),
    [sortedRestaurants, visibleCount],
  );
  const hasMore = visibleCount < sortedRestaurants.length;

  // Load the next page when the user scrolls near the end of the list.
  const loadMore = useCallback(() => {
    if (loadingMore || !hasMore) return;
    setLoadingMore(true);
    // Defer one frame so the scroll gesture completes cleanly.
    requestAnimationFrame(() => {
      setVisibleCount((c) => Math.min(c + PAGE_SIZE, sortedRestaurants.length));
      setLoadingMore(false);
    });
  }, [loadingMore, hasMore, sortedRestaurants.length]);

  const onBannerScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const i = Math.round(e.nativeEvent.contentOffset.x / BANNER_W);
    if (i !== bannerIdx) setBannerIdx(i);
  };

  const handleBanner = (b: HeroBanner) => {
    const link = b.redirect_link?.trim();
    if (!link) return;
    if (/^https?:\/\//i.test(link)) Linking.openURL(link).catch(() => {});
    else router.push(link as any);
  };

  const openCategory = (name: string) => {
    // Use the object form with explicit params — most reliable across expo-router versions
    (router as any).push({ pathname: '/category/[name]', params: { name } });
  };

  const addressTitle = selectedAddress ? (selectedAddress.label || selectedAddress.hostel_name) : 'Select delivery address';
  // College is sourced from the PROFILE (collegeName), not the address snapshot,
  // so switching campus updates this line instantly and never shows the old one.
  const addressSub   = selectedAddress
    ? `Room ${selectedAddress.room_number}${collegeName ? ` · ${collegeName}` : ''}`
    : 'Tap to choose where to deliver';

  return (
    <SafeAreaView style={s.root} edges={['top']}>
      {/* ── Fixed black header: address + search (always visible) ──── */}
      <View style={s.darkHeader}>
        {/* Address row */}
        <View style={s.header}>
          <TouchableOpacity style={s.addressBtn} activeOpacity={0.7} onPress={() => setShowAddressPicker(true)}>
            <Text style={s.deliverLabel}>DELIVERING TO</Text>
            <View style={s.addressRow}>
              <Ionicons name="location-sharp" size={15} color="#F97316" />
              <Text style={s.addressTitle} numberOfLines={1}>{addressTitle}</Text>
              <Ionicons name="chevron-down" size={14} color="#FFFFFF" />
            </View>
            <Text style={s.addressSub} numberOfLines={1}>{addressSub}</Text>
          </TouchableOpacity>
          <TouchableOpacity activeOpacity={0.8} onPress={() => router.push('/(tabs)/profile')} accessibilityLabel="Open profile">
            <GenderAvatar gender={session ? gender : null} size={42} />
          </TouchableOpacity>
        </View>

        {/* Search bar — dark variant */}
        <TouchableOpacity style={s.searchBar} activeOpacity={0.8} onPress={() => router.push('/(tabs)/search')}>
          <Ionicons name="search" size={18} color="#9CA3AF" />
          <Text style={s.searchPlaceholder}>Search for restaurants, dishes…</Text>
        </TouchableOpacity>
      </View>

      {/* ── Scrollable content ───────────────────────────────────────── */}
      <ScrollView
        style={s.scrollView}
        showsVerticalScrollIndicator={false}
        scrollEventThrottle={16}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor="#000" />}
        contentContainerStyle={s.scroll}
        onScroll={(e) => {
          const { layoutMeasurement, contentOffset, contentSize } = e.nativeEvent;
          const nearBottom = layoutMeasurement.height + contentOffset.y >= contentSize.height - 300;
          if (nearBottom) loadMore();
        }}
      >
        {/* What's on your mind — first item, so it scrolls up under the search
            bar on scroll-down and comes back on scroll-up (native scrolling). */}
        {categories.length > 0 && (
          <View style={s.catBlock}>
            <Text style={s.catTitle}>What's on your mind?</Text>
            <ScrollView
              horizontal showsHorizontalScrollIndicator={false}
              contentContainerStyle={{ paddingHorizontal: H_PAD, paddingBottom: 12, gap: 14 }}
            >
              {categories.map((c) => (
                <CategoryChip key={c.normalized_name ?? c.name} name={c.name} imageUrl={c.image_url} onPress={() => openCategory(c.name)} />
              ))}
            </ScrollView>
          </View>
        )}

        {/* Hero banners */}
        {banners.length > 0 && (
          <View style={s.bannerSection}>
            <ScrollView
              horizontal
              pagingEnabled={false}
              snapToInterval={BANNER_W}
              decelerationRate="fast"
              showsHorizontalScrollIndicator={false}
              onScroll={onBannerScroll}
              scrollEventThrottle={16}
              contentContainerStyle={{ gap: 0 }}
            >
              {banners.map((b) => (
                <TouchableOpacity key={b.id} activeOpacity={0.9} onPress={() => handleBanner(b)} style={s.bannerCard}>
                  <CachedImage uri={b.image_url} style={s.bannerImg} priority="high" fallbackIcon="image-outline" />
                </TouchableOpacity>
              ))}
            </ScrollView>
            {banners.length > 1 && (
              <View style={s.dots}>
                {banners.map((_, i) => <View key={i} style={[s.dot, i === bannerIdx && s.dotActive]} />)}
              </View>
            )}
          </View>
        )}

        {/* Restaurants Near You */}
        <View style={s.sectionHeader}>
          <Text style={s.sectionTitle}>Restaurants Near You</Text>
        </View>

        {loading ? (
          <View style={s.list}>
            {[0, 1, 2].map((k) => <RestaurantSkeleton key={k} />)}
          </View>
        ) : allRestaurants.length === 0 ? (
          <View style={s.emptyWrap}>
            <Ionicons name="storefront-outline" size={48} color="#D1D5DB" />
            <Text style={s.emptyTitle}>No restaurants yet</Text>
            <Text style={s.emptySub}>
              {hasCollege ? 'Nothing is open for your campus right now. Pull to refresh.' : "Pull to refresh to see what's available."}
            </Text>
          </View>
        ) : (
          <View style={s.list}>
            {visibleRestaurants.map((r) => <RestaurantCard key={r.id} restaurant={r} />)}
          </View>
        )}

        {/* Load-more spinner / end-of-list indicator */}
        {hasMore && (
          <View style={{ alignItems: 'center', paddingVertical: 16 }}>
            {loadingMore
              ? <ActivityIndicator color="#9CA3AF" size="small" />
              : <TouchableOpacity onPress={loadMore} activeOpacity={0.7} style={s.loadMoreBtn}>
                  <Text style={s.loadMoreText}>Load more</Text>
                </TouchableOpacity>}
          </View>
        )}

        <View style={{ height: 140 }} />
      </ScrollView>

      <UniversitySheet visible={showUniversity} onDone={() => setShowUniversity(false)} />
      <AddressPickerSheet
        visible={showAddressPicker}
        onClose={() => setShowAddressPicker(false)}
        onSelect={(addr: SavedAddress) => selectAddress(addr)}
        selectedId={selectedAddress?.id}
      />
    </SafeAreaView>
  );
}

function iconForCategory(name: string): React.ComponentProps<typeof Ionicons>['name'] {
  const n = name.toLowerCase();
  if (/(biry|rice|meal|thali|curry|veg|north|south)/.test(n)) return 'restaurant';
  if (/(pizza)/.test(n)) return 'pizza';
  if (/(burger|fast|fries|snack|roll|wrap|sandwich)/.test(n)) return 'fast-food';
  if (/(noodle|chinese|manch|momo)/.test(n)) return 'restaurant-outline';
  if (/(drink|beverage|juice|shake|tea|coffee|cola)/.test(n)) return 'cafe';
  if (/(dessert|sweet|ice|cake|choco)/.test(n)) return 'ice-cream';
  return 'fast-food-outline';
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000000' },
  // ── Black header block (address + search + categories) ──────────────────
  darkHeader: {
    backgroundColor: '#000000',
    paddingBottom: 0,
  },
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: H_PAD, paddingTop: 6, paddingBottom: 10, gap: 12,
    backgroundColor: '#000000',
  },
  addressBtn: { flex: 1 },
  deliverLabel: { fontFamily: theme.fonts.bold, fontSize: 10, letterSpacing: 1, color: '#F97316' },
  addressRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2 },
  addressTitle: { fontFamily: theme.fonts.bold, fontSize: 17, color: '#FFFFFF', maxWidth: SW - 130 },
  addressSub: { fontFamily: theme.fonts.regular, fontSize: 12, color: '#9CA3AF', marginTop: 1 },
  // Dark-themed search bar
  searchBar: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    marginHorizontal: H_PAD, marginBottom: 10,
    height: 44, borderRadius: 10, paddingHorizontal: 14,
    backgroundColor: '#1A1A1A', borderWidth: 1, borderColor: '#333333',
  },
  searchPlaceholder: { fontFamily: theme.fonts.regular, fontSize: 14, color: '#6B7280' },
  // The scroll view fills the area below the fixed header. Black background so
  // the top-bounce/overscroll matches the header while the category strip is shown.
  scrollView: { flex: 1, backgroundColor: '#000000' },
  // "What's on your mind?" category strip — the first scroll item (black, so it
  // reads as a continuation of the header until it scrolls away).
  catBlock: { backgroundColor: '#000000', paddingTop: 6 },
  // "What's on your mind?" label — compact
  catTitle: {
    fontFamily: theme.fonts.bold, fontSize: 14, color: '#FFFFFF',
    paddingHorizontal: H_PAD, marginBottom: 8, marginTop: 2,
  },
  // Scroll content below the category strip is white.
  scroll: { paddingBottom: 24, backgroundColor: '#FFFFFF' },

  bannerSection: { marginTop: 0 },
  // Full-width 16:9 banner, edge-to-edge with rounded corners
  bannerCard: { width: BANNER_W, height: BANNER_H, overflow: 'hidden', backgroundColor: '#EBEBEB',
                borderTopLeftRadius: 0, borderTopRightRadius: 0,
                borderBottomLeftRadius: 18, borderBottomRightRadius: 18 },
  bannerImg: { width: '100%', height: '100%' },
  dots: { flexDirection: 'row', gap: 6, alignSelf: 'center', marginTop: 10, marginBottom: 4 },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: '#D1D5DB' },
  dotActive: { backgroundColor: '#1A1A1A', width: 20, borderRadius: 3 },

  sectionHeader: { marginTop: 20, paddingHorizontal: H_PAD, marginBottom: 2 },
  sectionTitle: { fontFamily: theme.fonts.bold, fontSize: 20, color: '#111827', letterSpacing: -0.3 },

  list: { paddingHorizontal: H_PAD, gap: 22, marginTop: 16 },
  emptyWrap: { alignItems: 'center', paddingVertical: 56, paddingHorizontal: 40, gap: 10 },
  emptyTitle: { fontFamily: theme.fonts.bold, fontSize: 17, color: '#374151' },
  emptySub: { fontFamily: theme.fonts.regular, fontSize: 13.5, color: '#9CA3AF', textAlign: 'center', lineHeight: 20 },
  loadMoreBtn: {
    paddingHorizontal: 24, paddingVertical: 10,
    borderRadius: 20, backgroundColor: '#F3F4F6',
    borderWidth: 1, borderColor: '#E5E7EB',
  },
  loadMoreText: { fontFamily: theme.fonts.medium, fontSize: 13, color: '#6B7280' },
});
