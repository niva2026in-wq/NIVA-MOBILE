/**
 * AddressPickerSheet — delivery address selector bottom sheet.
 *
 * Shows:
 *   • Saved addresses (tap to select)
 *   • "Add a new address" button
 *
 * GPS / current-location option removed (not available on campus devices).
 */
import React, { useEffect, useRef, useState } from 'react';
import {
  Modal, View, Text, TouchableOpacity, TouchableWithoutFeedback,
  ScrollView, ActivityIndicator, StyleSheet, Animated, Easing,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { theme } from '../theme';
import { addressApi } from '../services/nivaApi';
import type { SavedAddress } from '../services/nivaApi';
import { useCustomerStore } from '../services/customerStore';

interface Props {
  visible: boolean;
  onClose: () => void;
  onSelect: (address: SavedAddress) => void;
  /** Currently selected address id — shows a tick on the matching row. */
  selectedId?: string | null;
}

export function AddressPickerSheet({ visible, onClose, onSelect, selectedId }: Props) {
  const { session, customer } = useCustomerStore();
  const insets = useSafeAreaInsets();
  const [addresses, setAddresses] = useState<SavedAddress[]>([]);
  const [loading, setLoading] = useState(false);

  // Mount/animation control so the sheet animates OUT before unmounting.
  const [rendered, setRendered] = useState(visible);
  const anim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (visible) {
      setRendered(true);
      Animated.timing(anim, { toValue: 1, duration: 260, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
    } else if (rendered) {
      Animated.timing(anim, { toValue: 0, duration: 200, easing: Easing.in(Easing.cubic), useNativeDriver: true })
        .start(({ finished }) => { if (finished) setRendered(false); });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  // Reload saved addresses each time the sheet opens.
  useEffect(() => {
    if (!visible || !session || !customer) return;
    setLoading(true);
    addressApi.getAddresses(customer.id, session.token)
      .then((r) => setAddresses(r.data ?? []))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [visible, session, customer]);

  const goAddManually = () => {
    onClose();
    setTimeout(() => router.push({ pathname: '/addresses', params: { add: '1' } }), 180);
  };

  const handleSelect = (addr: SavedAddress) => {
    onSelect(addr);
    onClose();
  };

  if (!rendered) return null;

  const translateY = anim.interpolate({ inputRange: [0, 1], outputRange: [500, 0] });

  return (
    <Modal visible transparent animationType="none" statusBarTranslucent onRequestClose={onClose}>
      <TouchableWithoutFeedback onPress={onClose}>
        <Animated.View style={[s.backdrop, { opacity: anim }]} />
      </TouchableWithoutFeedback>

      <Animated.View style={[s.sheet, { paddingBottom: Math.max(insets.bottom, 16) + 8, transform: [{ translateY }] }]}>
        <View style={s.handle} />
        <Text style={s.title}>Select Delivery Address</Text>
        <Text style={s.subtitle}>Tap an address to deliver there.</Text>

        {/* Primary action — add new address */}
        <TouchableOpacity style={s.action} onPress={goAddManually} activeOpacity={0.7}>
          <View style={s.actionIcon}><Ionicons name="add" size={20} color={theme.colors.primary} /></View>
          <View style={s.actionText}>
            <Text style={s.actionTitle}>Add a new address</Text>
            <Text style={s.actionSub}>Enter your hostel and room manually</Text>
          </View>
          <Ionicons name="chevron-forward" size={18} color={theme.colors.textMuted} />
        </TouchableOpacity>

        {/* Saved addresses */}
        {(loading || addresses.length > 0) && (
          <Text style={s.sectionLabel}>SAVED ADDRESSES</Text>
        )}

        {loading ? (
          <ActivityIndicator color={theme.colors.primary} style={{ marginVertical: 24 }} />
        ) : addresses.length === 0 ? (
          !session ? (
            <View style={s.empty}>
              <Text style={s.emptySub}>Sign in to save and reuse your delivery addresses.</Text>
            </View>
          ) : null
        ) : (
          <ScrollView style={s.list} showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 4 }}>
            {addresses.map((addr) => {
              const selected = addr.id === selectedId;
              return (
                  <TouchableOpacity
                  key={addr.id}
                  style={[s.card, selected && s.cardSelected]}
                  onPress={() => handleSelect(addr)}
                  activeOpacity={0.75}
                >
                  <Ionicons
                    name={iconForLabel(addr.label)}
                    size={18}
                    color={selected ? '#fff' : theme.colors.textSecondary}
                    style={{ marginTop: 1 }}
                  />
                  <View style={s.cardBody}>
                    <View style={s.cardTop}>
                      <Text style={[s.cardName, selected && { color: '#fff' }]} numberOfLines={1}>
                        {addr.label ? `${addr.label} · ` : ''}{addr.hostel_name}
                      </Text>
                      {addr.is_default && (
                        <View style={s.defaultBadge}><Text style={s.defaultBadgeText}>Default</Text></View>
                      )}
                    </View>
                    <Text style={[s.cardDetail, selected && { color: 'rgba(255,255,255,0.7)' }]} numberOfLines={1}>
                      Room {addr.room_number}{addr.college ? ` · ${addr.college}` : ''}
                    </Text>
                  </View>
                  <View style={[s.radio, selected && s.radioOn]}>
                    {selected && <Ionicons name="checkmark" size={13} color="#fff" />}
                  </View>
                </TouchableOpacity>
              );
            })}
          </ScrollView>
        )}
      </Animated.View>
    </Modal>
  );
}

function iconForLabel(label?: string): React.ComponentProps<typeof Ionicons>['name'] {
  const l = (label || '').toLowerCase();
  if (l.includes('home')) return 'home-outline';
  if (l.includes('hostel')) return 'bed-outline';
  if (l.includes('work') || l.includes('office')) return 'briefcase-outline';
  return 'location-outline';
}

const s = StyleSheet.create({
  backdrop: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(16,18,20,0.5)' },
  sheet: {
    position: 'absolute', left: 0, right: 0, bottom: 0,
    backgroundColor: theme.colors.surface,
    borderTopLeftRadius: 28, borderTopRightRadius: 28,
    paddingHorizontal: theme.spacing.lg, paddingTop: 10,
    maxHeight: '82%',
    shadowColor: '#000', shadowOffset: { width: 0, height: -4 }, shadowOpacity: 0.12, shadowRadius: 20, elevation: 24,
  },
  handle: { width: 42, height: 4, borderRadius: 2, backgroundColor: theme.colors.borderStrong, alignSelf: 'center', marginBottom: 16 },
  title: { fontFamily: theme.fonts.bold, fontSize: 22, color: theme.colors.textPrimary },
  subtitle: { fontFamily: theme.fonts.regular, fontSize: theme.fontSize.sm, color: theme.colors.textSecondary, marginTop: 4, marginBottom: 16 },
  action: {
    flexDirection: 'row', alignItems: 'center', gap: 14,
    paddingVertical: 12, paddingHorizontal: 12,
    borderRadius: theme.radii.md, borderWidth: 1, borderColor: theme.colors.border,
    marginBottom: 10, backgroundColor: theme.colors.surface,
  },
  actionIcon: {
    width: 40, height: 40, borderRadius: 20, backgroundColor: theme.colors.primarySoft,
    alignItems: 'center', justifyContent: 'center',
  },
  actionText: { flex: 1 },
  actionTitle: { fontFamily: theme.fonts.semibold, fontSize: theme.fontSize.md, color: theme.colors.textPrimary },
  actionSub: { fontFamily: theme.fonts.regular, fontSize: theme.fontSize.xs, color: theme.colors.textMuted, marginTop: 2 },
  sectionLabel: {
    fontFamily: theme.fonts.semibold, fontSize: theme.fontSize.xs, color: theme.colors.textMuted,
    letterSpacing: 1, marginTop: 14, marginBottom: 8,
  },
  list: { maxHeight: 280 },
  card: {
    flexDirection: 'row', alignItems: 'center', gap: 12,
    backgroundColor: theme.colors.background, borderRadius: 14,
    padding: theme.spacing.md, marginBottom: 10,
    borderWidth: 1, borderColor: theme.colors.border,
  },
  cardSelected: {
    borderColor: '#000', backgroundColor: '#111827',
  },
  cardBody: { flex: 1 },
  cardTop: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  cardName: { flex: 1, fontFamily: theme.fonts.semibold, fontSize: theme.fontSize.md, color: theme.colors.textPrimary },
  cardDetail: { fontFamily: theme.fonts.regular, fontSize: theme.fontSize.sm, color: theme.colors.textSecondary, marginTop: 2 },
  defaultBadge: { backgroundColor: '#fff', borderWidth: 1, borderColor: '#ccc', paddingHorizontal: 8, paddingVertical: 2, borderRadius: theme.radii.pill },
  defaultBadgeText: { fontFamily: theme.fonts.medium, fontSize: 10, color: '#374151' },
  radio: {
    width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: theme.colors.borderStrong,
    alignItems: 'center', justifyContent: 'center',
  },
  radioOn: { backgroundColor: theme.colors.primary, borderColor: theme.colors.primary },
  empty: { paddingVertical: 10 },
  emptySub: { fontFamily: theme.fonts.regular, fontSize: theme.fontSize.sm, color: theme.colors.textMuted, textAlign: 'center' },
});
