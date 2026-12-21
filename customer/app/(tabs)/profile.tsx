/**
 * NIVA — Profile
 *
 * Flat design inspired by the reference:
 *   • Rows are TRANSPARENT — the warm cream background shows through
 *   • Dark circle icon containers with icons inside (like the reference)
 *   • No card/box wrappers around sections — just hairline dividers
 *   • Back arrow top-left, "Profile" centred
 *   • Guest: big full-width centred Login/Sign-up button
 *   • Social: real brand colours (Email red, Instagram pink-purple, WhatsApp green)
 */
import React, { useState } from 'react';
import {
  View, Text, StyleSheet, ScrollView, TouchableOpacity, Alert, Linking, Share,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { theme } from '../../src/theme';
import { useCustomerStore } from '../../src/services/customerStore';
import { useProfilePrefs } from '../../src/services/profilePrefs';
import { useCart } from '../../src/services/cartStore';
import { useSelectedAddress } from '../../src/services/selectedAddressStore';
import { logout } from '../../src/services/customerAuth';
import { GenderAvatar } from '../../src/components/GenderAvatar';

type IonName = React.ComponentProps<typeof Ionicons>['name'];

const SITE = 'https://www.niva2026.in';
const LINKS = {
  faq:   `${SITE}/faq.html`,
  terms: `${SITE}/terms.html`,
  about: `${SITE}/about.html`,
  help:  `${SITE}/help.html`,
};
const SOCIAL = {
  email:    'mailto:niva2026.in@gmail.com',
  instagram:'https://instagram.com/_niva_2026',
  whatsapp: 'https://whatsapp.com/channel/0029VbCQhdxId7nKq0tZEf3v',
};

const open = (url: string) => Linking.openURL(url).catch(() => Alert.alert('Unable to open link'));

/** A single flat row — transparent bg, light grey icon circle, NO divider between rows */
function Row({
  icon, label, onPress, danger,
}: {
  icon: IonName; label: string;
  onPress?: () => void; danger?: boolean;
}) {
  return (
    <TouchableOpacity
      style={s.row}
      onPress={onPress}
      disabled={!onPress}
      activeOpacity={0.5}
    >
      {/* Light grey circle icon container */}
      <View style={[s.iconCircle, danger && s.iconCircleDanger]}>
        <Ionicons
          name={icon}
          size={16}
          color={danger ? theme.colors.error : theme.colors.textSecondary}
        />
      </View>
      <Text style={[s.rowLabel, danger && { color: theme.colors.error }]}>{label}</Text>
      {onPress && (
        <Ionicons name="chevron-forward" size={16} color={theme.colors.textMuted} />
      )}
    </TouchableOpacity>
  );
}

export default function ProfileScreen() {
  const { session, customer, setSession, setAuthState } = useCustomerStore();
  const { gender } = useProfilePrefs();
  const { clearCart } = useCart();
  const { clearSelectedAddress } = useSelectedAddress();
  const [loggingOut, setLoggingOut] = useState(false);
  const loggedIn = !!(session && customer);

  const handleLogout = () => {
    Alert.alert('Log out', 'Are you sure you want to log out?', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Log Out', style: 'destructive', onPress: async () => {
          setLoggingOut(true);
          try { await logout(); }
          finally {
            // Clear per-account data so the next customer on this device never
            // inherits the previous user's cart or saved delivery address
            // (recipient name/phone/hostel/room). A guest who never logged in
            // does not reach logout, so the guest-cart flow is unaffected.
            clearSelectedAddress();
            clearCart();
            setSession(null);
            setAuthState('unauthenticated');
            setLoggingOut(false);
          }
        },
      },
    ]);
  };

  const handleShare = async () => {
    try {
      await Share.share({
        message: 'Order food on campus with NIVA — fast, fresh, delivered to your hostel! https://niva2026.in',
        title: 'NIVA Campus Food Delivery',
      });
    } catch { /* dismissed */ }
  };

  return (
    <SafeAreaView style={s.root} edges={['top']}>

      {/* ── Header ──────────────────────────────────────────────────── */}
      <View style={s.header}>
        <TouchableOpacity style={s.backBtn} onPress={() => router.replace('/(tabs)')} hitSlop={10}>
          <Ionicons name="arrow-back" size={22} color={theme.colors.textPrimary} />
        </TouchableOpacity>
        <Text style={s.headerTitle}>Profile</Text>
        {/* Spacer to keep title centred */}
        <View style={{ width: 36 }} />
      </View>

      <ScrollView contentContainerStyle={s.scroll} showsVerticalScrollIndicator={false}>

        {/* ── Profile hero ────────────────────────────────────────────── */}
        {loggedIn ? (
          /* Logged-in: avatar + name + edit arrow */
          <TouchableOpacity style={s.profileHero} onPress={() => router.push('/edit-profile')} activeOpacity={0.7}>
            {(gender === 'male' || gender === 'female') ? (
              <GenderAvatar gender={gender} size={52} />
            ) : (
              <View style={s.initials}>
                <Text style={s.initialsText}>{(customer!.name || 'U').charAt(0).toUpperCase()}</Text>
              </View>
            )}
            <View style={s.heroMeta}>
              <Text style={s.heroName} numberOfLines={1}>{customer!.name || 'User'}</Text>
              <Text style={s.heroSub} numberOfLines={1}>{customer!.phone || customer!.email}</Text>
              {customer!.college ? <Text style={s.heroCollege} numberOfLines={1}>{customer!.college}</Text> : null}
            </View>
            <Ionicons name="chevron-forward" size={18} color={theme.colors.textMuted} />
          </TouchableOpacity>
        ) : (
          /* Guest hero — directly on background, no box */
          <View style={s.guestHero}>
            <Text style={s.guestTitle}>Your Account</Text>
            <Text style={s.guestSub}>Log in or sign up to view your complete profile</Text>
          </View>
        )}

        {/* ── Guest CTA — single full-width centred button ─────────────── */}
        {!loggedIn && (
          <View style={s.ctaWrap}>
            <TouchableOpacity style={s.ctaBtn} onPress={() => router.push('/(auth)/register')} activeOpacity={0.88}>
              <Text style={s.ctaBtnText}>Login / Sign up</Text>
            </TouchableOpacity>
          </View>
        )}

        {/* One separator after the CTA / profile hero */}
        <View style={s.sep} />

        {/* ── YOUR INFORMATION ─────────────────────────────────────────── */}
        <Text style={s.sectionLabel}>YOUR INFORMATION</Text>
        {loggedIn && (
          <>
            <Row icon="bag-outline"    label="Your Orders"   onPress={() => router.push('/(tabs)/orders')} />
            <Row icon="wallet-outline" label="NIVA Wallet"   onPress={() => router.push('/(tabs)/wallet')} />
            <Row icon="cart-outline"   label="Your Cart"     onPress={() => router.push('/cart')} />
          </>
        )}
        <Row icon="location-outline" label="Saved Addresses"
          onPress={loggedIn ? () => router.push('/addresses') : () => router.push('/(auth)/login')}
        />

        {/* One separator after YOUR INFORMATION */}
        <View style={s.sep} />

        {/* ── OTHER INFORMATION — Share first, then Help, About, FAQs, Terms */}
        <Text style={s.sectionLabel}>OTHER INFORMATION</Text>
        <Row icon="share-social-outline"       label="Share the app"      onPress={handleShare} />
        <Row icon="headset-outline"             label="Help & Support"     onPress={() => open(LINKS.help)} />
        <Row icon="information-circle-outline"  label="About Us"           onPress={() => open(LINKS.about)} />
        <Row icon="help-circle-outline"         label="FAQs"               onPress={() => open(LINKS.faq)} />
        <Row icon="document-text-outline"       label="Terms & Conditions" onPress={() => open(LINKS.terms)} />

        {/* One separator after OTHER INFORMATION */}
        <View style={s.sep} />

        {/* ── Logout ───────────────────────────────────────────────────── */}
        {loggedIn && (
          <>
            <Text style={s.sectionLabel}>ACCOUNT</Text>
            <Row
              icon="log-out-outline"
              label={loggingOut ? 'Logging out…' : 'Log out'}
              onPress={loggingOut ? undefined : handleLogout}
              danger
            />
            <View style={s.sep} />
          </>
        )}

        {/* ── "Get the latest updates" + social icons ─────────────────── */}
        <Text style={s.socialHeading}>Get the latest updates</Text>
        <View style={s.socialRow}>
          {/* Email — red */}
          <TouchableOpacity style={[s.socialBtn, { backgroundColor: '#EA4335' }]} onPress={() => open(SOCIAL.email)} activeOpacity={0.82}>
            <Ionicons name="mail" size={20} color="#fff" />
          </TouchableOpacity>
          {/* Instagram — pink-purple */}
          <TouchableOpacity style={[s.socialBtn, { backgroundColor: '#C13584' }]} onPress={() => open(SOCIAL.instagram)} activeOpacity={0.82}>
            <Ionicons name="logo-instagram" size={20} color="#fff" />
          </TouchableOpacity>
          {/* WhatsApp — green */}
          <TouchableOpacity style={[s.socialBtn, { backgroundColor: '#25D366' }]} onPress={() => open(SOCIAL.whatsapp)} activeOpacity={0.82}>
            <Ionicons name="logo-whatsapp" size={20} color="#fff" />
          </TouchableOpacity>
        </View>

        <Text style={s.brand}>NIVA · v1.0.0</Text>
        <View style={{ height: 120 }} />
      </ScrollView>
    </SafeAreaView>
  );
}

const ICON_CIRCLE_SIZE = 36;

const s = StyleSheet.create({
  /* Screen background — white, clean and premium */
  root: { flex: 1, backgroundColor: '#FFFFFF' },

  /* ── Header ── */
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.colors.border,
  },
  backBtn: { padding: 6 },
  headerTitle: { fontFamily: theme.fonts.bold, fontSize: 17, color: theme.colors.textPrimary },

  scroll: { paddingBottom: 24 },

  /* ── Profile hero (logged in) ── */
  profileHero: {
    flexDirection: 'row', alignItems: 'center', gap: 14,
    paddingHorizontal: 16, paddingVertical: 18,
  },
  initials: {
    width: 52, height: 52, borderRadius: 26,
    backgroundColor: theme.colors.ink,
    alignItems: 'center', justifyContent: 'center',
  },
  initialsText: { fontFamily: theme.fonts.bold, fontSize: 20, color: '#fff' },
  heroMeta: { flex: 1, gap: 3 },
  heroName: { fontFamily: theme.fonts.bold, fontSize: theme.fontSize.lg, color: theme.colors.textPrimary },
  heroSub: { fontFamily: theme.fonts.regular, fontSize: theme.fontSize.sm, color: theme.colors.textSecondary },
  heroCollege: { fontFamily: theme.fonts.medium, fontSize: theme.fontSize.xs, color: theme.colors.textMuted },

  /* ── Guest hero ── */
  guestHero: { paddingHorizontal: 16, paddingTop: 24, paddingBottom: 8, gap: 6 },
  guestTitle: { fontFamily: theme.fonts.bold, fontSize: 26, color: theme.colors.textPrimary },
  guestSub: { fontFamily: theme.fonts.regular, fontSize: theme.fontSize.sm, color: theme.colors.textSecondary, lineHeight: 20 },

  /* ── Guest CTA — single full-width button ── */
  ctaWrap: { paddingHorizontal: 16, paddingTop: 16, paddingBottom: 8 },
  ctaBtn: {
    height: 54, borderRadius: 14,
    backgroundColor: theme.colors.ink,
    alignItems: 'center', justifyContent: 'center',
  },
  ctaBtnText: { fontFamily: theme.fonts.bold, fontSize: 17, color: '#fff' },

  /* ── Section label ── */
  sectionLabel: {
    fontFamily: theme.fonts.bold, fontSize: 11, letterSpacing: 1.1,
    color: theme.colors.textMuted, textTransform: 'uppercase',
    paddingHorizontal: 16, paddingTop: 24, paddingBottom: 8,
  },

  /* ── Rows — TRANSPARENT background, NO hairlines between rows ── */
  row: {
    flexDirection: 'row', alignItems: 'center', gap: 14,
    paddingHorizontal: 16, paddingVertical: 13,
    backgroundColor: 'transparent',
  },
  /* One hairline separator between SECTIONS only */
  sep: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: theme.colors.border,
    marginVertical: 8,
  },
  /* Dark circle icon container — matches the reference */
  iconCircle: {
    width: ICON_CIRCLE_SIZE, height: ICON_CIRCLE_SIZE, borderRadius: ICON_CIRCLE_SIZE / 2,
    backgroundColor: theme.colors.gray.gray200,   // ← light grey, not black
    alignItems: 'center', justifyContent: 'center',
    flexShrink: 0,
  },
  iconCircleDanger: { backgroundColor: theme.colors.errorSoft },
  rowLabel: { flex: 1, fontFamily: theme.fonts.medium, fontSize: theme.fontSize.md, color: theme.colors.textPrimary },

  /* ── Social ── */
  socialHeading: {
    fontFamily: theme.fonts.semibold, fontSize: theme.fontSize.md,
    color: theme.colors.textPrimary, textAlign: 'center',
    marginTop: 32, marginBottom: 16,
  },
  socialRow: { flexDirection: 'row', justifyContent: 'center', gap: 18 },
  socialBtn: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center' },

  brand: {
    fontFamily: theme.fonts.regular, fontSize: 11,
    color: theme.colors.textMuted, textAlign: 'center', marginTop: 14,
  },
});
