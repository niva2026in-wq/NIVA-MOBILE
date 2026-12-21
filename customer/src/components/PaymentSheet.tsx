/**
 * PaymentSheet — bottom sheet for selecting payment method.
 *
 * Presents two options:
 *   1. Cash on Delivery (default) — advance payment via Razorpay, rest on delivery.
 *   2. Pay Online — full prepaid via Razorpay (UPI, cards, net banking).
 *
 * COD does NOT mean "no Razorpay" — the backend collects a small advance via
 * Razorpay and creates the COD order. This sheet makes that clear to the user.
 *
 * Parent handles the actual Razorpay interaction; this component is display only.
 */
import React from 'react';
import {
  Modal, View, Text, TouchableOpacity, StyleSheet, Pressable,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { theme } from '../theme';

type PaymentMethod = 'cod' | 'online';

export function PaymentSheet({
  visible,
  method,
  onSelect,
  onClose,
}: {
  visible: boolean;
  method: PaymentMethod;
  onSelect: (m: PaymentMethod) => void;
  onClose: () => void;
}) {
  const choose = (m: PaymentMethod) => { onSelect(m); onClose(); };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <Pressable style={ps.backdrop} onPress={onClose} />
      <View style={ps.sheet}>
        <View style={ps.handle} />
        <Text style={ps.title}>Payment Method</Text>

        {/* Cash on Delivery */}
        <TouchableOpacity
          style={[ps.option, method === 'cod' && ps.optionActive]}
          onPress={() => choose('cod')}
          activeOpacity={0.8}
        >
          <View style={[ps.iconWrap, method === 'cod' && ps.iconWrapActive]}>
            <Ionicons name="cash-outline" size={20} color={method === 'cod' ? '#fff' : '#1A1A1A'} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={[ps.optionLabel, method === 'cod' && ps.optionLabelActive]}>Cash on Delivery</Text>
            <Text style={ps.optionDesc}>Pay a small advance via Razorpay, rest paid on delivery</Text>
          </View>
          {method === 'cod'
            ? <Ionicons name="checkmark-circle" size={22} color="#1A1A1A" />
            : <View style={ps.radioEmpty} />}
        </TouchableOpacity>

        {/* Pay Online */}
        <TouchableOpacity
          style={[ps.option, method === 'online' && ps.optionActive]}
          onPress={() => choose('online')}
          activeOpacity={0.8}
        >
          <View style={[ps.iconWrap, method === 'online' && ps.iconWrapActive]}>
            <Ionicons name="card-outline" size={20} color={method === 'online' ? '#fff' : '#1A1A1A'} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={[ps.optionLabel, method === 'online' && ps.optionLabelActive]}>Pay Online</Text>
            <Text style={ps.optionDesc}>UPI (PhonePe, GPay), cards, net banking via Razorpay</Text>
          </View>
          {method === 'online'
            ? <Ionicons name="checkmark-circle" size={22} color="#1A1A1A" />
            : <View style={ps.radioEmpty} />}
        </TouchableOpacity>

        <TouchableOpacity style={ps.closeBtn} onPress={onClose} activeOpacity={0.85}>
          <Text style={ps.closeBtnText}>Done</Text>
        </TouchableOpacity>
      </View>
    </Modal>
  );
}

const DARK = '#1A1A1A';

const ps = StyleSheet.create({
  backdrop: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.5)' },
  sheet: {
    position: 'absolute',
    left: 0, right: 0, bottom: 0,
    backgroundColor: '#fff',
    borderTopLeftRadius: 22, borderTopRightRadius: 22,
    paddingHorizontal: 20, paddingTop: 10, paddingBottom: 32,
  },
  handle: { alignSelf: 'center', width: 40, height: 4, borderRadius: 2, backgroundColor: '#E0E0E0', marginBottom: 16 },
  title: { fontFamily: theme.fonts.bold, fontSize: 18, color: theme.colors.textPrimary, marginBottom: 18 },

  option: {
    flexDirection: 'row', alignItems: 'center', gap: 14,
    paddingVertical: 14, paddingHorizontal: 14,
    borderWidth: 1, borderColor: '#EDEDED', borderRadius: 14, marginBottom: 10,
  },
  optionActive: { borderColor: DARK, backgroundColor: '#FAFAFA' },

  iconWrap: {
    width: 40, height: 40, borderRadius: 10, borderWidth: 1.5,
    borderColor: '#E0E0E0', alignItems: 'center', justifyContent: 'center',
    backgroundColor: '#F4F4F4',
  },
  iconWrapActive: { backgroundColor: DARK, borderColor: DARK },

  optionLabel: { fontFamily: theme.fonts.semibold, fontSize: theme.fontSize.md, color: theme.colors.textPrimary },
  optionLabelActive: { color: DARK, fontFamily: theme.fonts.bold },
  optionDesc: { fontFamily: theme.fonts.regular, fontSize: theme.fontSize.xs, color: theme.colors.textMuted, marginTop: 2, lineHeight: 16 },

  radio: {
    width: 22, height: 22, // placeholder — same dimensions as checkmark-circle icon
  },
  radioActive: {},
  radioDot: {},
  /* Spacer that keeps the layout width consistent when unselected. */
  radioEmpty: { width: 22, height: 22 },

  closeBtn: {
    marginTop: 8, backgroundColor: DARK, borderRadius: 12,
    paddingVertical: 14, alignItems: 'center',
  },
  closeBtnText: { fontFamily: theme.fonts.bold, fontSize: theme.fontSize.md, color: '#fff' },
});
