/**
 * NIVA — Search Screen (live autocomplete)
 *
 * Uses the backend /api/restaurant-portal/restaurants/search endpoint which enforces:
 *   • College allocation (only restaurants/items for the customer's college)
 *   • Restaurant availability (is_active, restaurant_available, college_open)
 *   • Item availability (is_active, in_stock, college overrides)
 *   • College-specific prices
 *
 * Suggestions update on EVERY keystroke (from the 1st character) with a short
 * debounce. Each request carries a sequence id so a slow earlier response can
 * never overwrite a newer one. Category suggestions come from the existing
 * college-aware getCategories() (cached) and are filtered client-side.
 *
 * Direct Supabase queries are NOT used for search — they would bypass every
 * one of the above checks.
 */
import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  View, Text, StyleSheet, TextInput, ScrollView,
  TouchableOpacity, ActivityIndicator, Keyboard,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import { theme } from '../../src/theme';
import { CachedImage } from '../../src/components/CachedImage';
import { menuApi, collegesApi } from '../../src/services/nivaApi';
import type { Restaurant, SearchItem, HomeCategoryLite } from '../../src/services/nivaApi';
import { useCustomerStore } from '../../src/services/customerStore';
import { useCart } from '../../src/services/cartStore';

type SearchSection = 'all' | 'restaurants' | 'items';

const DEBOUNCE_MS = 300;      // debounce so a burst of keystrokes makes one request
const MIN_QUERY_LEN = 2;      // start at 2 chars — a single char matches almost
                              // everything (huge, slow payload) with little signal

/**
 * Rank by relevance so exact + prefix matches surface above partial ones.
 * Array.sort is stable (Hermes/ES2019), so same-score items keep the server's
 * original order (which already respects availability/allocation).
 */
function rankByName<T extends { name?: string }>(list: T[], q: string): T[] {
  const ql = q.trim().toLowerCase();
  if (!ql) return list;
  const score = (x: T) => {
    const n = (x.name || '').toLowerCase();
    if (n === ql) return 0;        // exact
    if (n.startsWith(ql)) return 1; // prefix
    if (n.includes(ql)) return 2;   // partial
    return 3;                       // matched on another field (e.g. cuisine/category)
  };
  return [...list].sort((a, b) => score(a) - score(b));
}

export default function SearchScreen() {
  const { addItem } = useCart();
  const { customer } = useCustomerStore();

  const [collegeId, setCollegeId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [section, setSection] = useState<SearchSection>('all');
  const [loading, setLoading] = useState(false);
  const [restaurants, setRestaurants] = useState<Restaurant[]>([]);
  const [menuItems, setMenuItems] = useState<SearchItem[]>([]);
  const [categories, setCategories] = useState<HomeCategoryLite[]>([]);
  const [searched, setSearched] = useState(false);
  const [error, setError] = useState(false);

  const debounce = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Monotonic request id — only the latest request is allowed to apply its
  // result / toggle loading, so out-of-order responses are discarded.
  const reqSeq = useRef(0);
  // Cancels the still-in-flight request when the user keeps typing.
  const abortRef = useRef<AbortController | null>(null);

  // Resolve the customer's college ID once — used to filter every search.
  useEffect(() => {
    collegesApi.resolveCustomerCollegeId(customer)
      .then((id) => setCollegeId(id))
      .catch(() => {});
  }, [customer?.college_id, customer?.college]);

  const doSearch = useCallback(async (raw: string, cid: string | null) => {
    const q = raw.trim();
    const myId = ++reqSeq.current;

    // Cancel any request still in flight from a previous keystroke.
    abortRef.current?.abort();

    if (q.length < MIN_QUERY_LEN) {
      setRestaurants([]); setMenuItems([]); setCategories([]);
      setSearched(false); setError(false); setLoading(false);
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    setSearched(true);
    setError(false);
    try {
      // Backend search (college-aware, availability-filtered, correct pricing)
      // + client-side category suggestions, in parallel. A cached identical
      // query returns instantly; otherwise the request is cancellable.
      const [res, cats] = await Promise.all([
        menuApi.searchAll(q, cid, 'all', controller.signal),
        menuApi.searchCategories(q, cid).catch(() => [] as HomeCategoryLite[]),
      ]);
      if (myId !== reqSeq.current) return; // a newer keystroke won — discard
      setRestaurants(rankByName(res.restaurants as Restaurant[], q));
      setMenuItems(rankByName(res.items, q));
      setCategories(cats);
    } catch (e: any) {
      // A cancelled (superseded) request must NOT clear results or flash an
      // error — the newer keystroke owns the UI. Keep whatever is on screen.
      if (e?.name === 'AbortError' || myId !== reqSeq.current) return;
      setRestaurants([]); setMenuItems([]); setCategories([]);
      setError(true);
    } finally {
      if (myId === reqSeq.current) setLoading(false);
    }
  }, []);

  const handleChange = (text: string) => {
    setQuery(text);
    if (debounce.current) clearTimeout(debounce.current);
    // Clearing the field should feel instant (no debounce, no spinner flash).
    if (text.trim().length < MIN_QUERY_LEN) {
      reqSeq.current++; // ignore any in-flight response
      setRestaurants([]); setMenuItems([]); setCategories([]);
      setSearched(false); setError(false); setLoading(false);
      return;
    }
    debounce.current = setTimeout(() => doSearch(text, collegeId), DEBOUNCE_MS);
  };

  // Re-run search when the college resolves/changes so results are never stale
  // from a previous campus.
  useEffect(() => {
    if (query.trim().length >= MIN_QUERY_LEN) doSearch(query, collegeId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [collegeId]);

  const clear = () => {
    reqSeq.current++; // discard any in-flight response
    setQuery('');
    setRestaurants([]); setMenuItems([]); setCategories([]);
    setSearched(false); setError(false); setLoading(false);
  };

  const retry = () => doSearch(query, collegeId);

  // Seed the query when opened from a Home category chip (?q=Biryani).
  const params = useLocalSearchParams<{ q?: string }>();
  const lastSeeded = useRef<string | null>(null);
  useEffect(() => {
    const q = params.q;
    if (q && q !== lastSeeded.current) {
      lastSeeded.current = q;
      setQuery(q);
      doSearch(q, collegeId);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.q]);

  const totalResults = restaurants.length + menuItems.length + categories.length;
  const showCategories = (section === 'all') && categories.length > 0;

  return (
    <SafeAreaView style={s.root} edges={['top']}>
      {/* Search bar */}
      <View style={s.bar}>
        <View style={s.inputWrap}>
          <Ionicons name="search" size={18} color={theme.colors.textPrimary} style={s.searchIcon} />
          <TextInput
            style={s.input}
            placeholder="Search restaurants, dishes…"
            placeholderTextColor={theme.colors.textMuted}
            value={query}
            onChangeText={handleChange}
            returnKeyType="search"
            onSubmitEditing={() => { Keyboard.dismiss(); doSearch(query, collegeId); }}
            autoFocus
            autoCorrect={false}
            autoCapitalize="none"
          />
          {loading && <ActivityIndicator size="small" color={theme.colors.textMuted} style={s.inlineSpinner} />}
          {query.length > 0 && (
            <TouchableOpacity onPress={clear} style={s.clearBtn} accessibilityLabel="Clear search">
              <Ionicons name="close-circle" size={18} color={theme.colors.textMuted} />
            </TouchableOpacity>
          )}
        </View>
      </View>

      {/* Filter pills */}
      <View style={s.pills}>
        {(['all', 'restaurants', 'items'] as SearchSection[]).map((sec) => (
          <TouchableOpacity
            key={sec}
            style={[s.pill, section === sec && s.pillActive]}
            onPress={() => setSection(sec)}
          >
            <Text style={[s.pillText, section === sec && s.pillTextActive]}>
              {sec === 'all' ? 'All' : sec === 'restaurants' ? 'Restaurants' : 'Dishes'}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      <ScrollView contentContainerStyle={s.scroll} keyboardShouldPersistTaps="handled">
        {!searched && !error && (
          <View style={s.placeholder}>
            <Ionicons name="search-outline" size={56} color={theme.colors.border} />
            <Text style={s.placeholderText}>Search for restaurants or dishes</Text>
          </View>
        )}

        {/* Error state with retry — never hidden behind a stale spinner. */}
        {error && !loading && (
          <View style={s.placeholder}>
            <Ionicons name="cloud-offline-outline" size={52} color={theme.colors.border} />
            <Text style={s.placeholderText}>Couldn't load results</Text>
            <Text style={s.placeholderHint}>Check your connection and try again.</Text>
            <TouchableOpacity style={s.retryBtn} onPress={retry} activeOpacity={0.85}>
              <Text style={s.retryBtnText}>Retry</Text>
            </TouchableOpacity>
          </View>
        )}

        {searched && !loading && !error && totalResults === 0 && (
          <View style={s.placeholder}>
            <Ionicons name="search-circle-outline" size={56} color={theme.colors.border} />
            <Text style={s.placeholderText}>No results for "{query.trim()}"</Text>
            {!!collegeId && (
              <Text style={s.placeholderHint}>
                Only showing restaurants and dishes available for your campus.
              </Text>
            )}
          </View>
        )}

        {/* Categories section */}
        {!loading && !error && showCategories && (
          <View style={s.section}>
            <Text style={s.sectionTitle}>Categories</Text>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={s.catRow}
            >
              {categories.map((c) => (
                <TouchableOpacity
                  key={c.normalized_name || c.name}
                  style={s.catChip}
                  activeOpacity={0.85}
                  onPress={() => router.push(`/category/${encodeURIComponent(c.name)}` as any)}
                >
                  <View style={s.catImgWrap}>
                    <CachedImage
                      uri={c.image_url || undefined}
                      style={s.catImg}
                      fallbackIcon="grid-outline"
                      fallbackIconSize={18}
                    />
                  </View>
                  <Text style={s.catLabel} numberOfLines={1}>{c.name}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
          </View>
        )}

        {/* Restaurants section */}
        {!loading && !error && (section === 'all' || section === 'restaurants') && restaurants.length > 0 && (
          <View style={s.section}>
            <Text style={s.sectionTitle}>Restaurants</Text>
            {restaurants.map((r) => {
              const isOpen = r.restaurant_available !== false &&
                r.is_active !== false &&
                r.college_open !== false;
              return (
                <TouchableOpacity
                  key={r.id}
                  style={[s.restRow, !isOpen && s.restRowClosed]}
                  onPress={() => router.push(`/restaurant/${r.id}` as any)}
                  disabled={!isOpen}
                >
                  <View style={s.restImgWrap}>
                    <CachedImage
                      uri={r.image_url || r.badge_url}
                      style={s.restImg}
                      fallbackIcon="restaurant-outline"
                      fallbackIconSize={22}
                    />
                    {!isOpen && (
                      <View style={s.closedBadge}><Text style={s.closedBadgeText}>CLOSED</Text></View>
                    )}
                  </View>
                  <View style={s.restRowInfo}>
                    <Text style={s.restRowName}>{r.name}</Text>
                    {r.cuisine ? <Text style={s.restRowCuisine}>{r.cuisine}</Text> : null}
                    <View style={s.restRowMeta}>
                      {r.rating ? (
                        <View style={s.ratingRow}>
                          <Ionicons name="star" size={11} color={isOpen ? theme.colors.success : theme.colors.textMuted} />
                          <Text style={[s.ratingText, !isOpen && { color: theme.colors.textMuted }]}>
                            {r.rating.toFixed(1)}
                          </Text>
                          {r.rating_count ? (
                            <Text style={s.ratingCount}>({r.rating_count})</Text>
                          ) : null}
                        </View>
                      ) : null}
                      {r.delivery_time_min && r.delivery_time_max ? (
                        <Text style={s.deliveryTime}>{r.delivery_time_min}–{r.delivery_time_max} mins</Text>
                      ) : null}
                    </View>
                  </View>
                  <Ionicons name="chevron-forward" size={16} color={theme.colors.textMuted} />
                </TouchableOpacity>
              );
            })}
          </View>
        )}

        {/* Dishes section */}
        {!loading && !error && (section === 'all' || section === 'items') && menuItems.length > 0 && (
          <View style={s.section}>
            <Text style={s.sectionTitle}>Dishes</Text>
            {menuItems.map((item) => {
              const isOpen = item.college_open !== false;
              const inStock = item.in_stock !== false;
              const orderable = isOpen && inStock;
              return (
                <TouchableOpacity
                  key={item.id}
                  style={s.itemRow}
                  onPress={() => router.push(`/restaurant/${item.restaurant_id}` as any)}
                >
                  <CachedImage uri={item.image_url} style={s.itemImg} fallbackIcon="fast-food-outline" fallbackIconSize={18} />
                  <View style={s.restRowInfo}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                      <View style={[s.vegDot, { backgroundColor: item.is_veg ? theme.colors.success : theme.colors.error }]} />
                      <Text style={s.restRowName}>{item.name}</Text>
                    </View>
                    <Text style={s.restRowCuisine}>
                      {item.restaurants?.name ? item.restaurants.name : item.category}
                    </Text>
                    <Text style={s.price}>₹{item.price}</Text>
                  </View>
                  {orderable ? (
                    <TouchableOpacity
                      style={s.addBtn}
                      onPress={(e) => {
                        e.stopPropagation();
                        addItem(item.restaurant_id, {
                          id: item.id, name: item.name, price: item.price,
                          quantity: 1, image_url: item.image_url,
                          is_veg: item.is_veg, restaurant_id: item.restaurant_id,
                          restaurant_name: item.restaurants?.name,
                        });
                      }}
                    >
                      <Text style={s.addBtnText}>ADD</Text>
                    </TouchableOpacity>
                  ) : (
                    <View style={s.unavailableBtn}>
                      <Text style={s.unavailableBtnText}>{isOpen ? 'Out of stock' : 'Closed'}</Text>
                    </View>
                  )}
                </TouchableOpacity>
              );
            })}
          </View>
        )}
        <View style={{ height: 120 }} />
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#FFFFFF' },
  bar: { paddingHorizontal: theme.spacing.lg, paddingVertical: 10 },
  inputWrap: {
    flexDirection: 'row', alignItems: 'center',
    backgroundColor: '#FFFFFF', borderRadius: theme.radii.md,
    borderWidth: 1, borderColor: '#E5E5E5', height: 46,
  },
  searchIcon: { marginLeft: 12 },
  input: {
    flex: 1, paddingHorizontal: 10, fontFamily: theme.fonts.regular,
    fontSize: theme.fontSize.md, color: theme.colors.textPrimary,
  },
  inlineSpinner: { marginRight: 4 },
  clearBtn: { padding: 10 },
  pills: { flexDirection: 'row', paddingHorizontal: theme.spacing.lg, gap: 8, marginBottom: 8 },
  pill: {
    paddingHorizontal: 16, paddingVertical: 7,
    borderRadius: theme.radii.pill, backgroundColor: theme.colors.surface,
    borderWidth: 1, borderColor: theme.colors.border,
  },
  pillActive: { backgroundColor: '#1A1A1A', borderColor: '#1A1A1A' },
  pillText: { fontFamily: theme.fonts.medium, fontSize: theme.fontSize.sm, color: theme.colors.textSecondary },
  pillTextActive: { color: '#fff' },
  scroll: { paddingHorizontal: theme.spacing.lg },
  placeholder: { alignItems: 'center', paddingTop: 60, gap: 12 },
  placeholderText: { ...theme.typography.bodyMuted, textAlign: 'center' },
  placeholderHint: {
    fontFamily: theme.fonts.regular, fontSize: theme.fontSize.xs,
    color: theme.colors.textMuted, textAlign: 'center', paddingHorizontal: 24,
  },
  retryBtn: {
    marginTop: 6, backgroundColor: '#1A1A1A',
    paddingHorizontal: 28, paddingVertical: 11, borderRadius: theme.radii.pill,
  },
  retryBtnText: { fontFamily: theme.fonts.bold, fontSize: theme.fontSize.sm, color: '#fff' },
  section: { marginTop: 16, gap: 10 },
  sectionTitle: {
    fontFamily: theme.fonts.bold, fontSize: theme.fontSize.md,
    color: theme.colors.textPrimary, marginBottom: 4,
  },

  // Categories
  catRow: { gap: 12, paddingVertical: 2, paddingRight: 8 },
  catChip: { width: 72, alignItems: 'center', gap: 6 },
  catImgWrap: {
    width: 60, height: 60, borderRadius: 30, overflow: 'hidden',
    backgroundColor: theme.colors.surface, borderWidth: 1, borderColor: theme.colors.border,
    alignItems: 'center', justifyContent: 'center',
  },
  catImg: { width: 60, height: 60 },
  catLabel: {
    fontFamily: theme.fonts.medium, fontSize: theme.fontSize.xs,
    color: theme.colors.textSecondary, textAlign: 'center',
  },

  // Restaurant row
  restRow: {
    flexDirection: 'row', alignItems: 'center', gap: 12,
    backgroundColor: theme.colors.surface, borderRadius: theme.radii.md,
    padding: theme.spacing.md, ...theme.shadows.card,
  },
  restRowClosed: { opacity: 0.72 },
  restImgWrap: { position: 'relative' },
  restImg: { width: 60, height: 60, borderRadius: theme.radii.sm },
  closedBadge: {
    position: 'absolute', bottom: 2, left: 2, right: 2,
    backgroundColor: 'rgba(0,0,0,0.65)', borderRadius: 4,
    paddingVertical: 2, alignItems: 'center',
  },
  closedBadgeText: { fontFamily: theme.fonts.bold, fontSize: 9, color: '#fff', letterSpacing: 0.5 },
  restRowInfo: { flex: 1 },
  restRowName: { fontFamily: theme.fonts.semibold, fontSize: theme.fontSize.md, color: theme.colors.textPrimary },
  restRowCuisine: {
    fontFamily: theme.fonts.regular, fontSize: theme.fontSize.sm,
    color: theme.colors.textSecondary, marginTop: 2,
  },
  restRowMeta: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 3 },
  ratingRow: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  ratingText: { fontFamily: theme.fonts.bold, fontSize: 12, color: theme.colors.success },
  ratingCount: { fontFamily: theme.fonts.regular, fontSize: 11, color: theme.colors.textMuted },
  deliveryTime: { fontFamily: theme.fonts.regular, fontSize: 11, color: theme.colors.textMuted },

  // Dish row
  itemRow: {
    flexDirection: 'row', alignItems: 'center', gap: 12,
    backgroundColor: theme.colors.surface, borderRadius: theme.radii.md,
    padding: theme.spacing.md, ...theme.shadows.card,
  },
  itemImg: { width: 56, height: 56, borderRadius: theme.radii.sm },
  vegDot: { width: 8, height: 8, borderRadius: 4 },
  price: {
    fontFamily: theme.fonts.bold, fontSize: theme.fontSize.sm,
    color: theme.colors.textPrimary, marginTop: 3,
  },
  addBtn: {
    backgroundColor: '#1A1A1A', paddingHorizontal: 14, paddingVertical: 7,
    borderRadius: theme.radii.sm,
  },
  addBtnText: { fontFamily: theme.fonts.bold, fontSize: theme.fontSize.xs, color: '#fff' },
  unavailableBtn: {
    backgroundColor: theme.colors.surface, paddingHorizontal: 12, paddingVertical: 7,
    borderRadius: theme.radii.sm, borderWidth: 1, borderColor: theme.colors.border,
  },
  unavailableBtnText: { fontFamily: theme.fonts.medium, fontSize: 10.5, color: theme.colors.textMuted },
});
