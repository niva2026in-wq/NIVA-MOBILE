/**
 * Category Results Screen — /category/[name]
 *
 * Shows all in-stock, available menu items for a food category, filtered for
 * the customer's college. Tapping an item navigates to its restaurant menu.
 * Items can be added to cart directly from here.
 *
 * Availability rules (enforced by the backend):
 *   • Restaurant must be allocated to the customer's college.
 *   • Restaurant must be globally active and college_open.
 *   • Item must be is_active and in_stock (college overrides respected).
 *   • Prices are college-specific.
 */
import React, { useEffect, useState, useCallback } from 'react';
import {
  View, Text, FlatList, StyleSheet, TouchableOpacity,
  ActivityIndicator, Dimensions,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { theme } from '../../src/theme';
import { CachedImage } from '../../src/components/CachedImage';
import { menuApi, collegesApi } from '../../src/services/nivaApi';
import type { SearchItem } from '../../src/services/nivaApi';
import { useCustomerStore } from '../../src/services/customerStore';
import { useCart } from '../../src/services/cartStore';

const { width: SW } = Dimensions.get('window');
const H_PAD = theme.spacing.lg;

export default function CategoryScreen() {
  const { name } = useLocalSearchParams<{ name: string }>();
  const { customer } = useCustomerStore();
  const { addItem, updateQuantity, items: cartItems, totalItems } = useCart();
  const insets = useSafeAreaInsets();

  const [items, setItems] = useState<SearchItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [collegeId, setCollegeId] = useState<string | null>(null);

  // Resolve college once
  useEffect(() => {
    collegesApi.resolveCustomerCollegeId(customer)
      .then(setCollegeId)
      .catch(() => {});
  }, [customer?.college_id, customer?.college]);

  const loadItems = useCallback(async (cid: string | null) => {
    if (!name) return;
    setLoading(true);
    try {
      const result = await menuApi.getCategoryItems(name, cid);
      setItems(result);
    } catch {
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, [name]);

  useEffect(() => { loadItems(collegeId); }, [collegeId, loadItems]);

  // ── Helper: how many of this item are in the cart? ───────────────────────
  const cartQty = (itemId: string): number =>
    cartItems.find((ci) => ci.id === itemId)?.quantity ?? 0;

  // ── Render each item ────────────────────────────────────────────────────
  const renderItem = ({ item }: { item: SearchItem }) => {
    const qty = cartQty(item.id);
    const restaurantOpen = item.college_open !== false;

    return (
      <TouchableOpacity
        style={s.itemCard}
        activeOpacity={0.88}
        onPress={() => router.push(`/restaurant/${item.restaurant_id}` as any)}
      >
        {/* Left: image */}
        <View style={s.imgWrap}>
          <CachedImage
            uri={item.image_url}
            style={s.img}
            fallbackIcon="fast-food-outline"
            fallbackIconSize={24}
          />
        </View>

        {/* Centre: info */}
        <View style={s.info}>
          {/* Veg/NonVeg indicator + name */}
          <View style={s.nameRow}>
            <View style={[s.vegBox, { borderColor: item.is_veg ? '#16A34A' : '#DC2626' }]}>
              <View style={[s.vegFill, { backgroundColor: item.is_veg ? '#16A34A' : '#DC2626' }]} />
            </View>
            <Text style={s.name} numberOfLines={2}>{item.name}</Text>
          </View>

          {/* Restaurant name */}
          {item.restaurants?.name ? (
            <Text style={s.restName} numberOfLines={1}>{item.restaurants.name}</Text>
          ) : null}

          {/* Price */}
          <Text style={s.price}>₹{item.price}</Text>

          {/* Closed badge */}
          {!restaurantOpen && (
            <Text style={s.closedNote}>Restaurant closed</Text>
          )}
        </View>

        {/* Right: add / stepper */}
        <View style={s.ctaWrap}>
          {!restaurantOpen ? (
            <View style={s.closedBtn}>
              <Text style={s.closedBtnText}>Closed</Text>
            </View>
          ) : qty === 0 ? (
            <TouchableOpacity
              style={s.addBtn}
              onPress={(e) => {
                e.stopPropagation();
                addItem(item.restaurant_id, {
                  id: item.id,
                  name: item.name,
                  price: item.price,
                  quantity: 1,
                  image_url: item.image_url,
                  is_veg: item.is_veg,
                  restaurant_id: item.restaurant_id,
                  restaurant_name: item.restaurants?.name,
                });
              }}
            >
              <Text style={s.addBtnText}>ADD</Text>
            </TouchableOpacity>
          ) : (
            <View style={s.stepper}>
              <TouchableOpacity
                style={s.stepBtn}
                onPress={(e) => { e.stopPropagation(); updateQuantity(item.id, qty - 1); }}
              >
                <Text style={s.stepOp}>−</Text>
              </TouchableOpacity>
              <Text style={s.stepQty}>{qty}</Text>
              <TouchableOpacity
                style={s.stepBtn}
                onPress={(e) => { e.stopPropagation(); updateQuantity(item.id, qty + 1); }}
              >
                <Text style={s.stepOp}>+</Text>
              </TouchableOpacity>
            </View>
          )}
        </View>
      </TouchableOpacity>
    );
  };

  return (
    <SafeAreaView style={s.root} edges={['top']}>
      {/* Header */}
      <View style={s.header}>
        <TouchableOpacity onPress={() => router.back()} style={s.backBtn} hitSlop={8}>
          <Ionicons name="arrow-back" size={22} color={theme.colors.textPrimary} />
        </TouchableOpacity>
        <Text style={s.headerTitle} numberOfLines={1}>{name}</Text>
      </View>

      {loading ? (
        <View style={s.centered}>
          <ActivityIndicator color="#1A1A1A" size="large" />
        </View>
      ) : items.length === 0 ? (
        <View style={s.centered}>
          <Ionicons name="fast-food-outline" size={56} color={theme.colors.border} />
          <Text style={s.emptyTitle}>Nothing available</Text>
          <Text style={s.emptySub}>
            No {name} items are available for your campus right now.
          </Text>
        </View>
      ) : (
        <FlatList
          data={items}
          keyExtractor={(item) => item.id}
          renderItem={renderItem}
          contentContainerStyle={s.list}
          showsVerticalScrollIndicator={false}
          initialNumToRender={12}
          maxToRenderPerBatch={16}
          windowSize={5}
          ListHeaderComponent={
            <Text style={s.resultCount}>{items.length} item{items.length !== 1 ? 's' : ''}</Text>
          }
        />
      )}

      {/* Floating cart pill — same as the home page. Appears once the cart has
          items; tapping opens the cart. */}
      {totalItems > 0 && (
        <TouchableOpacity
          style={[s.cartPill, { bottom: Math.max(insets.bottom, 10) + 16 }]}
          onPress={() => router.push('/cart')}
          activeOpacity={0.88}
        >
          <Ionicons name="bag-handle" size={16} color="#fff" />
          <Text style={s.cartPillText}>
            {totalItems} {totalItems === 1 ? 'product' : 'products'}
          </Text>
        </TouchableOpacity>
      )}
    </SafeAreaView>
  );
}

const IMG_SIZE = 86;

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#F4F4F4' },

  header: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    paddingHorizontal: H_PAD, paddingVertical: 12,
    backgroundColor: '#fff',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#E8E8E8',
  },
  backBtn: { padding: 4 },
  headerTitle: {
    flex: 1,
    fontFamily: theme.fonts.bold,
    fontSize: 18,
    color: theme.colors.textPrimary,
    textTransform: 'capitalize',
  },

  centered: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 40 },
  emptyTitle: { fontFamily: theme.fonts.bold, fontSize: 16, color: theme.colors.textPrimary },
  emptySub: {
    fontFamily: theme.fonts.regular, fontSize: 14,
    color: theme.colors.textSecondary, textAlign: 'center',
  },

  list: { paddingHorizontal: H_PAD, paddingTop: 10, paddingBottom: 100, gap: 10 },
  resultCount: {
    fontFamily: theme.fonts.regular, fontSize: 12,
    color: theme.colors.textMuted, marginBottom: 6,
  },

  itemCard: {
    flexDirection: 'row', alignItems: 'center', gap: 12,
    backgroundColor: '#fff', borderRadius: 14,
    padding: 12,
    shadowColor: '#000', shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.06, shadowRadius: 6, elevation: 2,
  },
  imgWrap: { width: IMG_SIZE, height: IMG_SIZE, borderRadius: 10, overflow: 'hidden', backgroundColor: '#F0F0F0' },
  img: { width: IMG_SIZE, height: IMG_SIZE },
  info: { flex: 1, gap: 3 },
  nameRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 7 },
  vegBox: {
    width: 15, height: 15, borderRadius: 3,
    borderWidth: 1.5, alignItems: 'center', justifyContent: 'center',
    marginTop: 2, flexShrink: 0,
  },
  vegFill: { width: 7, height: 7, borderRadius: 3.5 },
  name: {
    flex: 1,
    fontFamily: theme.fonts.semibold,
    fontSize: 13.5,
    color: theme.colors.textPrimary,
    lineHeight: 18,
  },
  restName: {
    fontFamily: theme.fonts.regular,
    fontSize: 11.5, color: theme.colors.textSecondary,
  },
  price: { fontFamily: theme.fonts.bold, fontSize: 14, color: theme.colors.textPrimary },
  closedNote: { fontFamily: theme.fonts.regular, fontSize: 10.5, color: theme.colors.error },

  ctaWrap: { alignItems: 'center', justifyContent: 'center', minWidth: 68 },

  addBtn: {
    backgroundColor: '#1A1A1A',
    paddingHorizontal: 18, paddingVertical: 8,
    borderRadius: 8,
  },
  addBtnText: { fontFamily: theme.fonts.bold, fontSize: 12, color: '#fff' },

  stepper: {
    flexDirection: 'row', alignItems: 'center',
    borderWidth: 1.5, borderColor: '#1A1A1A',
    borderRadius: 999, backgroundColor: '#fff',
  },
  stepBtn: { paddingHorizontal: 10, paddingVertical: 5 },
  stepOp: { fontFamily: theme.fonts.bold, fontSize: 15, color: '#1A1A1A', lineHeight: 18 },
  stepQty: {
    fontFamily: theme.fonts.bold, fontSize: 12, color: '#1A1A1A',
    minWidth: 20, textAlign: 'center',
  },

  closedBtn: {
    backgroundColor: '#F3F4F6',
    paddingHorizontal: 14, paddingVertical: 8,
    borderRadius: 8, borderWidth: 1, borderColor: '#E5E7EB',
  },
  closedBtnText: { fontFamily: theme.fonts.medium, fontSize: 11, color: theme.colors.textMuted },

  // Floating cart pill — mirrors the home-page pill (tabs/_layout.tsx).
  cartPill: {
    position: 'absolute',
    right: 16,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    backgroundColor: '#1A1A1A',
    borderRadius: 24,
    paddingHorizontal: 18,
    paddingVertical: 11,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 10,
    elevation: 50,
  },
  cartPillText: {
    fontFamily: theme.fonts.semibold,
    fontSize: 14,
    color: '#fff',
    letterSpacing: 0.1,
  },
});
