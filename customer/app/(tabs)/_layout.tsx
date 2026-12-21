/**
 * Customer Tab Navigator
 * Tabs: Home | Search | Orders (centre) | Wallet | Profile
 */
import React from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { Tabs, router } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { GlassTabBar } from '../../src/components/GlassTabBar';
import { useCart } from '../../src/services/cartStore';
import { theme } from '../../src/theme';

/** Floating cart pill — bottom-right, matches the reference design.
 *  Shows "🛍 N product(s)" in a black rounded pill above the tab bar.
 *  Only visible when the cart has items. Tapping navigates to /cart.
 */
function FloatingCartBar() {
  const { totalItems } = useCart();
  const insets = useSafeAreaInsets();
  if (totalItems === 0) return null;

  // Sits just above the tab bar: 60px bar height + safe area + 12px gap
  const bottom = Math.max(insets.bottom, 10) + 60 + 12;

  return (
    <TouchableOpacity
      style={[styles.cartPill, { bottom }]}
      onPress={() => router.push('/cart')}
      activeOpacity={0.88}
    >
      <Ionicons name="bag-handle" size={16} color="#fff" />
      <Text style={styles.cartPillText}>
        {totalItems} {totalItems === 1 ? 'product' : 'products'}
      </Text>
    </TouchableOpacity>
  );
}

export default function TabsLayout() {
  return (
    <View style={{ flex: 1 }}>
      <Tabs
        screenOptions={{ headerShown: false }}
        tabBar={(props) => <GlassTabBar {...props} />}
      >
        <Tabs.Screen name="index"   options={{ title: 'Home' }} />
        <Tabs.Screen name="search"  options={{ title: 'Search' }} />
        <Tabs.Screen name="orders"  options={{ title: 'Orders' }} />
        <Tabs.Screen name="wallet"  options={{ title: 'Wallet' }} />
        <Tabs.Screen name="profile" options={{ title: 'Profile' }} />
      </Tabs>
      {/* Rendered AFTER Tabs+GlassTabBar so it's always on top */}
      <FloatingCartBar />
    </View>
  );
}

const styles = StyleSheet.create({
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
    shadowOpacity: 0.30,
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
