/**
 * Customer Login
 *
 * Layout: the NIVA image is a fixed background (position: absolute, full
 * natural size). A ScrollView sits on top with a transparent spacer that
 * reveals the image. The white form card starts peeking from the bottom.
 * Scrolling UP slides the form over the image; the image never moves.
 */
import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  View, Text, Image, ScrollView, TouchableOpacity, KeyboardAvoidingView,
  Platform, ActivityIndicator, Alert, StyleSheet, Dimensions, Keyboard,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { GoogleButton } from '../../src/components/ui/GoogleButton';
import { AuthField } from '../../src/components/ui/AuthField';
import { useCustomerStore } from '../../src/services/customerStore';
import { signInWithEmail, signInWithGoogle, requestPasswordReset, routeAfterAuth } from '../../src/services/customerAuth';
import { useProfilePrefs, applyPendingGender } from '../../src/services/profilePrefs';
import { theme } from '../../src/theme';

const { width: SCREEN_W, height: SCREEN_H } = Dimensions.get('window');
// Show full image at natural aspect ratio (992×1015 ≈ square)
const IMG_H = Math.round(SCREEN_W * (1015 / 992));
// Sheet starts exactly where the image ends — no gap
const PEEK = IMG_H;
const LOGIN_IMG = require('../../assets/NIVA-Login.png');
const REMEMBER_KEY = 'niva_remember_email';

export default function LoginScreen() {
  const insets = useSafeAreaInsets();
  const { setSession, setAuthState } = useCustomerStore();
  const { setGender } = useProfilePrefs();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(true);
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // ── Keyboard-scroll helpers ─────────────────────────────────────────────
  const scrollRef = useRef<ScrollView>(null);
  // Y position of each field container within the Sheet (measured via onLayout)
  const fieldY = useRef<Record<string, number>>({});

  const scrollToField = useCallback((name: string) => {
    const y = fieldY.current[name] ?? 0;
    // Small delay so the keyboard is opening and the layout is updated
    setTimeout(() => {
      scrollRef.current?.scrollTo({ y: PEEK + y - 60, animated: true });
    }, 160);
  }, []);

  useEffect(() => {
    AsyncStorage.getItem(REMEMBER_KEY)
      .then((v) => { if (v) { setEmail(v); setRemember(true); } })
      .catch(() => {});
  }, []);

  const finish = (customer: import('@niva/shared').Customer) => {
    setAuthState('authenticated');
    routeAfterAuth(customer);
  };

  const persistRemember = async () => {
    try {
      if (remember) await AsyncStorage.setItem(REMEMBER_KEY, email.trim());
      else await AsyncStorage.removeItem(REMEMBER_KEY);
    } catch {}
  };

  const handleEmailLogin = async () => {
    setError(null);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())) { setError('Enter a valid email address.'); return; }
    if (!password) { setError('Enter your password.'); return; }
    setLoading(true);
    try {
      const session = await signInWithEmail(email, password);
      await persistRemember();
      setSession(session);
      applyPendingGender(session.customer.id, session.customer.email).then((g) => { if (g) setGender(g); });
      finish(session.customer);
    } catch (e: any) {
      const msg = e?.message ?? 'Login failed. Check your connection.';
      setError(/invalid login credentials/i.test(msg)
        ? "Invalid email or password. If you haven't signed up yet, create an account first."
        : msg);
    } finally { setLoading(false); }
  };

  const handleGoogle = async () => {
    setError(null);
    setGoogleLoading(true);
    try {
      const session = await signInWithGoogle();
      setSession(session);
      applyPendingGender(session.customer.id, session.customer.email).then((g) => { if (g) setGender(g); });
      finish(session.customer);
    } catch (e: any) {
      setError(e?.message ?? 'Google sign-in failed.');
    } finally { setGoogleLoading(false); }
  };

  const handleForgot = async () => {
    const e = email.trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) {
      setError('Enter your email above, then tap "Forgot password?".');
      return;
    }
    try {
      await requestPasswordReset(e);
      Alert.alert('Check your email', `We sent a password reset link to ${e}.`);
    } catch (err: any) {
      Alert.alert('Could not send reset email', err?.message ?? 'Please try again.');
    }
  };

  return (
    <View style={s.root}>
      <StatusBar style="light" />

      {/* ── Fixed background image (never scrolls) ───────────────────── */}
      <Image
        source={LOGIN_IMG}
        style={[s.bgImage, { height: IMG_H }]}
        resizeMode="cover"
      />

      {/* ── Scrollable layer on top ───────────────────────────────────── */}
      <KeyboardAvoidingView
        style={s.flex}
        behavior="padding"
        keyboardVerticalOffset={0}
      >
        <ScrollView
          ref={scrollRef}
          contentContainerStyle={s.scroll}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          bounces
        >
          {/* Transparent spacer — reveals the fixed image behind */}
          <View style={s.spacer} />

          {/* Form sheet rides up over the image (and over the arrow) */}
          <View style={[s.sheet, { paddingBottom: 20 + insets.bottom }]}>
            <View style={s.handle} />

            <Text style={s.title}>Login</Text>
            <View style={s.switchRow}>
              <Text style={s.switchText}>Don't have an account? </Text>
              <TouchableOpacity onPress={() => router.replace('/(auth)/register')} hitSlop={8}>
                <Text style={s.switchLink}>Sign Up</Text>
              </TouchableOpacity>
            </View>

            {/* Google — primary CTA at the top */}
            <View style={s.googleWrap}>
              <GoogleButton onPress={handleGoogle} loading={googleLoading} disabled={loading} />
            </View>

            {/* Divider */}
            <View style={s.divider}>
              <View style={s.line} />
              <Text style={s.dividerText}>Or sign in with email</Text>
              <View style={s.line} />
            </View>

            {/* Email + password */}
            <View style={s.fields}>
              <View onLayout={(e) => { fieldY.current['email'] = e.nativeEvent.layout.y; }}>
                <AuthField
                  icon="mail-outline"
                  placeholder="Enter your email address"
                  value={email}
                  onChangeText={setEmail}
                  keyboardType="email-address"
                  autoCapitalize="none"
                  autoComplete="email"
                  returnKeyType="next"
                  onFocus={() => scrollToField('email')}
                />
              </View>
              <View onLayout={(e) => { fieldY.current['password'] = e.nativeEvent.layout.y; }}>
                <AuthField
                  icon="lock-closed-outline"
                  placeholder="Password"
                  value={password}
                  onChangeText={setPassword}
                  secureToggle
                  autoComplete="password"
                  returnKeyType="done"
                  onSubmitEditing={handleEmailLogin}
                  onFocus={() => scrollToField('password')}
                />
              </View>
            </View>

            <View style={s.rowBetween}>
              <TouchableOpacity style={s.remember} onPress={() => setRemember((r) => !r)} activeOpacity={0.7}>
                <View style={[s.checkbox, remember && s.checkboxOn]}>
                  {remember && <Ionicons name="checkmark" size={12} color="#fff" />}
                </View>
                <Text style={s.rememberText}>Remember me</Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={handleForgot} hitSlop={8}>
                <Text style={s.forgot}>Forgot password?</Text>
              </TouchableOpacity>
            </View>

            {error ? <Text style={s.error}>{error}</Text> : null}

            <TouchableOpacity
              style={[s.primaryBtn, (loading || googleLoading) && s.btnDisabled]}
              onPress={handleEmailLogin}
              disabled={loading || googleLoading}
              activeOpacity={0.9}
            >
              {loading ? <ActivityIndicator color="#fff" /> : <Text style={s.primaryText}>Login</Text>}
            </TouchableOpacity>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>

      {/* Back arrow — rendered AFTER the ScrollView so it's on top in z-order
          and receives taps. The clip container (overflow:hidden + pointerEvents
          box-none) limits it to the image area and passes form touches through. */}
      <View style={[s.arrowClip, { height: PEEK }]} pointerEvents="box-none">
        <TouchableOpacity
          style={[s.backOverlay, { top: insets.top + 10 }]}
          onPress={() => router.replace('/(tabs)')}
          hitSlop={12}
        >
          <View style={s.backCircle}>
            <Ionicons name="arrow-back" size={20} color="#fff" />
          </View>
        </TouchableOpacity>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  // Surface-white root: the image is position:absolute above it.
  // Using ink (black) here causes a black strip at the bottom whenever
  // KeyboardAvoidingView releases its padding on keyboard dismiss.
  root: { flex: 1, backgroundColor: theme.colors.surface },
  flex: { flex: 1 },

  // Fixed image — position absolute so it never scrolls
  bgImage: {
    position: 'absolute',
    top: 0, left: 0,
    width: SCREEN_W,
  },

  // Back arrow clip — position:absolute, clipped to image height, transparent to touches
  arrowClip: { position: 'absolute', top: 0, left: 0, right: 0, overflow: 'hidden' },
  backOverlay: { position: 'absolute', left: 16 },
  backCircle: {
    width: 38, height: 38, borderRadius: 19,
    backgroundColor: 'rgba(0,0,0,0.38)',
    alignItems: 'center', justifyContent: 'center',
  },

  scroll: { flexGrow: 1, minHeight: SCREEN_H },

  // Transparent spacer — just height, no arrow inside
  spacer: { height: PEEK },

  // Form card — white, rounded top corners, sits on the spacer
  sheet: {
    backgroundColor: theme.colors.surface,
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    paddingHorizontal: theme.spacing.xl,
    paddingTop: 14,
    minHeight: SCREEN_H - PEEK + 10,
    // Ensure the form renders above the absolute-positioned background image.
    // New Architecture (Fabric) changed how absolute elements composite —
    // elevation makes the stacking order explicit on Android.
    elevation: 2,
    zIndex: 2,
  },
  handle: {
    width: 40, height: 4, borderRadius: 2,
    backgroundColor: theme.colors.borderStrong,
    alignSelf: 'center', marginBottom: 18,
  },

  title: { fontFamily: theme.fonts.bold, fontSize: 26, color: theme.colors.textPrimary, textAlign: 'center' },
  switchRow: { flexDirection: 'row', justifyContent: 'center', marginTop: 6, marginBottom: 2 },
  switchText: { fontFamily: theme.fonts.regular, fontSize: theme.fontSize.sm, color: theme.colors.textSecondary },
  switchLink: { fontFamily: theme.fonts.bold, fontSize: theme.fontSize.sm, color: theme.colors.ink },

  googleWrap: { marginTop: 18 },

  divider: { flexDirection: 'row', alignItems: 'center', marginTop: 24, marginBottom: 18 },
  line: { flex: 1, height: 1, backgroundColor: theme.colors.border },
  dividerText: { marginHorizontal: 12, fontFamily: theme.fonts.medium, fontSize: theme.fontSize.sm, color: theme.colors.textMuted },

  fields: { gap: 10 },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 14 },
  remember: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  checkbox: {
    width: 20, height: 20, borderRadius: 6, borderWidth: 1.5, borderColor: theme.colors.borderStrong,
    alignItems: 'center', justifyContent: 'center',
  },
  checkboxOn: { backgroundColor: theme.colors.ink, borderColor: theme.colors.ink },
  rememberText: { fontFamily: theme.fonts.medium, fontSize: theme.fontSize.sm, color: theme.colors.textSecondary },
  forgot: { fontFamily: theme.fonts.semibold, fontSize: theme.fontSize.sm, color: theme.colors.ink },

  error: { marginTop: 12, color: theme.colors.error, fontFamily: theme.fonts.medium, fontSize: theme.fontSize.sm, textAlign: 'center' },

  primaryBtn: {
    marginTop: 20, height: 52, borderRadius: 14, backgroundColor: theme.colors.ink,
    alignItems: 'center', justifyContent: 'center',
  },
  btnDisabled: { opacity: 0.6 },
  primaryText: { fontFamily: theme.fonts.bold, fontSize: theme.fontSize.lg, color: '#fff' },
});
