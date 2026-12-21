/**
 * NIVA — Order Detail Page
 *
 * This page is a thin container that hosts the OrderTrackingSheet component.
 * It is navigated to by:
 *   - Push notification deep-link (via _layout.tsx handleNotificationTap)
 *   - Any legacy link that uses /order/:id directly
 *
 * The OrderTrackingSheet handles all display: status timeline, OTP, payment
 * breakdown, restaurant and partner call buttons, and live Supabase Realtime
 * updates. When the sheet is closed, the user returns to the previous screen
 * (typically the orders tab).
 *
 * Data: fetches the order from the customer's order list (no single-order API).
 * The sheet subscribes to Supabase Realtime for live status updates.
 */

import React, { useState, useEffect, useCallback } from 'react';
import { View, ActivityIndicator, StyleSheet, Text, TouchableOpacity } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { theme } from '../../src/theme';
import { useCustomerStore } from '../../src/services/customerStore';
import { ordersApi } from '../../src/services/nivaApi';
import { OrderTrackingSheet } from '../../src/components/OrderTrackingSheet';

export default function OrderDetailPage() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { session, customer } = useCustomerStore();

  const [order, setOrder]     = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError]     = useState<string | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);

  const loadOrder = useCallback(async () => {
    if (!session || !customer || !id) return;
    setLoading(true);
    setError(null);
    try {
      const res = await ordersApi.getMyOrders(customer.id, session.token);
      if (res.success) {
        const found = (res.data ?? []).find((o: any) => o.id === id);
        if (found) {
          setOrder(found);
          setSheetOpen(true);
        } else {
          setError('Order not found.');
        }
      } else {
        setError('Could not load order.');
      }
    } catch (e: any) {
      setError(e.message ?? 'Failed to load order.');
    } finally {
      setLoading(false);
    }
  }, [session, customer, id]);

  useEffect(() => {
    loadOrder();
  }, [loadOrder]);

  if (!session) {
    router.replace('/(auth)/login');
    return null;
  }

  const handleClose = () => {
    setSheetOpen(false);
    // Always land on the orders tab when closing — whether we arrived from
    // the success overlay, a push notification, or a direct link.
    router.replace('/(tabs)/orders');
  };

  return (
    <View style={s.root}>
      {/* Dark overlay background — the sheet floats on top */}
      <SafeAreaView style={s.root} edges={['top']}>
        {/* Back button in case the sheet hasn't loaded yet */}
        <View style={s.navBar}>
          <TouchableOpacity onPress={handleClose} style={s.backBtn} hitSlop={12}>
            <Ionicons name="arrow-back" size={22} color="#FFFFFF" />
          </TouchableOpacity>
        </View>

        {loading && (
          <View style={s.center}>
            <ActivityIndicator color="#FFFFFF" size="large" />
          </View>
        )}

        {error && !loading && (
          <View style={s.center}>
            <Text style={s.errorText}>{error}</Text>
            <TouchableOpacity style={s.retryBtn} onPress={loadOrder}>
              <Text style={s.retryText}>Try Again</Text>
            </TouchableOpacity>
          </View>
        )}
      </SafeAreaView>

      {/* The tracking sheet — opens as soon as the order loads */}
      <OrderTrackingSheet
        order={order}
        visible={sheetOpen}
        onClose={handleClose}
      />
    </View>
  );
}

const s = StyleSheet.create({
  root: {
    flex:            1,
    backgroundColor: 'rgba(0,0,0,0.65)',
  },
  navBar: {
    paddingHorizontal: 16,
    paddingVertical:   10,
  },
  backBtn: {
    padding:         6,
    alignSelf:       'flex-start',
  },
  center: {
    flex:            1,
    alignItems:      'center',
    justifyContent:  'center',
    gap:             16,
  },
  errorText: {
    fontFamily: theme.fonts.regular,
    fontSize:   theme.fontSize.md,
    color:      '#FFFFFF',
    textAlign:  'center',
    paddingHorizontal: 24,
  },
  retryBtn: {
    paddingHorizontal: 24,
    paddingVertical:   10,
    backgroundColor:   'rgba(255,255,255,0.15)',
    borderRadius:      theme.radii.pill,
    borderWidth:       1,
    borderColor:       'rgba(255,255,255,0.3)',
  },
  retryText: {
    fontFamily: theme.fonts.medium,
    fontSize:   theme.fontSize.sm,
    color:      '#FFFFFF',
  },
});
