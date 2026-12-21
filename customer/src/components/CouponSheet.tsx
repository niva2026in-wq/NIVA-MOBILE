/**
 * CouponSheet — bottom sheet for applying a coupon.
 *
 * Fix history (Dec 2026):
 *   • Root cause of the broken sheet on Android: the previous implementation
 *     used KeyboardAvoidingView with behavior={undefined} on Android (a no-op),
 *     meaning the keyboard always covered the input. The sheet also used a flex
 *     layout inside the Modal which breaks on Android when statusBarTranslucent
 *     is set — the containing-block height is miscalculated.
 *
 *   • Fix: use position:'absolute' + bottom:0 for the sheet (same as
 *     PaymentSheet), and animate `bottom` to equal the keyboard height via
 *     Keyboard.addListener. This is the most reliable approach for Android
 *     Modals — it does NOT depend on KeyboardAvoidingView, windowSoftInputMode,
 *     or adjustResize, all of which behave differently inside Dialog windows.
 *
 *   • Safe-area insets are applied to paddingBottom so the sheet never hides
 *     behind the Android navigation bar.
 *
 * Two ways to apply a coupon:
 *   1. Type a code manually and tap Apply.
 *   2. Tap one of the customer's available reward coupons (auto-fills + applies).
 *
 * The parent owns validation (couponApi.validate) and closes the sheet on
 * success; this component is purely presentational + input.
 */
import React, { useState, useEffect, useRef } from 'react';
import {
  Modal, View, Text, TextInput, TouchableOpacity, StyleSheet,
  Pressable, ActivityIndicator, ScrollView,
  Keyboard, Animated, Platform, Dimensions,
  type KeyboardEvent,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { theme } from '../theme';

const SCREEN_H = Dimensions.get('window').height;
// Max height for the scrollable coupon list — leaves room for the input row
// and the sheet chrome (handle, header, error) at any screen size.
const LIST_MAX_H = Math.round(SCREEN_H * 0.30);

export interface RewardCoupon {
  code: string;
  description?: string;
  discount_type?: string;
  discount_value?: number;
  expiry_date?: string;
}

export function CouponSheet({
  visible,
  onClose,
  coupons,
  checking,
  error,
  onApply,
}: {
  visible: boolean;
  onClose: () => void;
  coupons: RewardCoupon[];
  checking: boolean;
  error: string;
  onApply: (code: string) => void;
}) {
  const insets = useSafeAreaInsets();
  const [code, setCode] = useState('');
  // Animated value for the sheet's `bottom` offset — rises when keyboard opens.
  const bottomAnim = useRef(new Animated.Value(0)).current;

  // ── Reset state when sheet becomes invisible ────────────────────────────────
  useEffect(() => {
    if (!visible) {
      setCode('');
      // Snap back to 0 immediately so the next open starts clean.
      bottomAnim.setValue(0);
    }
  }, [visible, bottomAnim]);

  // ── Track keyboard to slide the sheet above it ──────────────────────────────
  // On iOS, keyboardWill* fires before the keyboard appears so the animation
  // matches perfectly. On Android, keyboardDid* fires after — a brief moment
  // of overlap is acceptable (all major food apps behave the same way).
  useEffect(() => {
    if (!visible) return;

    const showEvt = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvt = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';

    const onShow = (e: KeyboardEvent) => {
      Animated.timing(bottomAnim, {
        toValue: e.endCoordinates.height,
        // Match iOS keyboard animation duration; fixed 200 ms on Android.
        duration: Platform.OS === 'ios' ? (e.duration ?? 250) : 200,
        useNativeDriver: false, // 'bottom' is a layout property — no native driver
      }).start();
    };

    const onHide = (e: KeyboardEvent) => {
      Animated.timing(bottomAnim, {
        toValue: 0,
        duration: Platform.OS === 'ios' ? (e.duration ?? 200) : 150,
        useNativeDriver: false,
      }).start();
    };

    const sub1 = Keyboard.addListener(showEvt, onShow);
    const sub2 = Keyboard.addListener(hideEvt, onHide);
    return () => {
      sub1.remove();
      sub2.remove();
    };
  }, [visible, bottomAnim]);

  const apply = (c?: string) => {
    const final = (c ?? code).trim().toUpperCase();
    if (!final) return;
    setCode(final);
    onApply(final);
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
      statusBarTranslucent
    >
      {/* Backdrop — tap outside sheet to dismiss */}
      <Pressable style={st.backdrop} onPress={onClose} />

      {/*
        Sheet — position:'absolute' at bottom, rises when keyboard opens.
        maxHeight caps at 85 % of the full-screen Modal window (~85 % of screen).
        paddingBottom uses safe-area inset so content never hides behind the
        Android navigation bar.
      */}
      <Animated.View
        style={[
          st.sheet,
          {
            bottom: bottomAnim,
            paddingBottom: Math.max(insets.bottom, 12),
          },
        ]}
      >
        {/* Drag handle */}
        <View style={st.handle} />

        {/* Header */}
        <View style={st.header}>
          <Text style={st.title}>Apply Coupon</Text>
          <TouchableOpacity onPress={onClose} hitSlop={10}>
            <Ionicons name="close" size={22} color={theme.colors.textPrimary} />
          </TouchableOpacity>
        </View>

        {/* Manual code entry — always visible above the keyboard */}
        <View style={st.inputRow}>
          <TextInput
            style={st.input}
            placeholder="Enter coupon code"
            placeholderTextColor={theme.colors.textMuted}
            value={code}
            onChangeText={setCode}
            autoCapitalize="characters"
            autoCorrect={false}
            returnKeyType="done"
            onSubmitEditing={() => apply()}
          />
          <TouchableOpacity
            style={[st.applyBtn, (!code.trim() || checking) && st.applyBtnDisabled]}
            onPress={() => apply()}
            disabled={!code.trim() || checking}
            activeOpacity={0.85}
          >
            {checking
              ? <ActivityIndicator color="#fff" size="small" />
              : <Text style={st.applyText}>Apply</Text>}
          </TouchableOpacity>
        </View>

        {/* Validation error */}
        {error ? (
          <View style={st.errorRow}>
            <Ionicons name="alert-circle" size={15} color={theme.colors.error} />
            <Text style={st.errorText}>{error}</Text>
          </View>
        ) : null}

        {/* Available reward coupons — scrollable list below the input */}
        {coupons.length > 0 && (
          <View style={st.couponSection}>
            <Text style={st.sectionLabel}>AVAILABLE FOR YOU</Text>
            <ScrollView
              style={st.list}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
            >
              {coupons.map((c) => (
                <View key={c.code} style={st.couponCard}>
                  <View style={st.couponLeft}>
                    <View style={st.codeTag}>
                      <Text style={st.codeTagText}>{c.code}</Text>
                    </View>
                    {c.description
                      ? <Text style={st.couponDesc}>{c.description}</Text>
                      : null}
                    {c.expiry_date ? (
                      <Text style={st.couponExpiry}>
                        Expires{' '}
                        {new Date(c.expiry_date).toLocaleDateString('en-IN', {
                          day: 'numeric',
                          month: 'short',
                        })}
                      </Text>
                    ) : null}
                  </View>
                  <TouchableOpacity onPress={() => apply(c.code)} disabled={checking} hitSlop={6}>
                    <Text style={st.couponApply}>APPLY</Text>
                  </TouchableOpacity>
                </View>
              ))}
            </ScrollView>
          </View>
        )}
      </Animated.View>
    </Modal>
  );
}

const st = StyleSheet.create({
  /*
   * Full-screen tap target for dismissal. Rendered first so the sheet
   * (rendered after, as a sibling) has a higher z-order and receives touches.
   */
  backdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0,0,0,0.5)',
  },

  /*
   * The sheet itself — position:'absolute' at left/right/bottom like
   * PaymentSheet, so it pins to the bottom of the Modal window regardless of
   * Android's windowSoftInputMode. The `bottom` value is animated by
   * Keyboard.addListener above.
   * No explicit height — the sheet sizes to its content (handle + header +
   * input + optional coupon list). maxHeight caps it if many coupons are
   * present. backgroundColor must be explicit and opaque so no transparent
   * gaps show through the bottom section.
   */
  sheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    // bottom: set dynamically via Animated.Value (defaults to 0)
    backgroundColor: '#fff',
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    paddingHorizontal: 20,
    paddingTop: 10,
    maxHeight: '85%',
    // Ensure the rounded corners don't clip children on Android
    overflow: 'hidden',
  },

  handle: {
    alignSelf: 'center',
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: '#E0E0E0',
    marginBottom: 14,
  },

  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 16,
  },
  title: {
    fontFamily: theme.fonts.bold,
    fontSize: 18,
    color: theme.colors.textPrimary,
  },

  inputRow: {
    flexDirection: 'row',
    gap: 10,
    alignItems: 'center',
  },
  input: {
    flex: 1,
    height: 48,
    borderWidth: 1,
    borderColor: '#E0E0E0',
    borderRadius: 12,
    paddingHorizontal: 14,
    fontFamily: theme.fonts.semibold,
    fontSize: theme.fontSize.md,
    color: theme.colors.textPrimary,
    letterSpacing: 1,
  },
  applyBtn: {
    height: 48,
    paddingHorizontal: 22,
    borderRadius: 12,
    backgroundColor: '#1A1A1A',
    alignItems: 'center',
    justifyContent: 'center',
  },
  applyBtnDisabled: { opacity: 0.4 },
  applyText: {
    fontFamily: theme.fonts.bold,
    fontSize: theme.fontSize.md,
    color: '#fff',
  },

  errorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 10,
  },
  errorText: {
    flex: 1,
    fontFamily: theme.fonts.medium,
    fontSize: theme.fontSize.sm,
    color: theme.colors.error,
  },

  /*
   * couponSection is NOT flex:1 — that caused the sheet to jump to its full
   * maxHeight with a transparent empty ScrollView area below the coupon cards.
   * Instead we let the section size naturally and cap the list with maxHeight.
   */
  couponSection: {
    marginTop: 4,
  },
  sectionLabel: {
    fontFamily: theme.fonts.bold,
    fontSize: 11,
    letterSpacing: 1,
    color: theme.colors.textMuted,
    marginTop: 18,
    marginBottom: 10,
  },
  list: {
    maxHeight: LIST_MAX_H,
    marginHorizontal: -2,
    backgroundColor: '#fff', // prevent transparent gaps when list doesn't fill the view
  },

  couponCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderWidth: 1,
    borderColor: '#EDEDED',
    borderRadius: 12,
    padding: 14,
    marginBottom: 10,
  },
  couponLeft: { flex: 1, paddingRight: 12 },
  codeTag: {
    alignSelf: 'flex-start',
    borderWidth: 1,
    borderColor: '#1A1A1A',
    borderStyle: 'dashed',
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 3,
    marginBottom: 6,
  },
  codeTagText: {
    fontFamily: theme.fonts.bold,
    fontSize: theme.fontSize.sm,
    color: '#1A1A1A',
    letterSpacing: 1,
  },
  couponDesc: {
    fontFamily: theme.fonts.regular,
    fontSize: theme.fontSize.sm,
    color: theme.colors.textSecondary,
  },
  couponExpiry: {
    fontFamily: theme.fonts.regular,
    fontSize: theme.fontSize.xs,
    color: theme.colors.textMuted,
    marginTop: 3,
  },
  couponApply: {
    fontFamily: theme.fonts.bold,
    fontSize: theme.fontSize.sm,
    color: '#1A1A1A',
  },
});
