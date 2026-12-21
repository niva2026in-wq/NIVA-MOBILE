/**
 * Customer Registration
 *
 * Layout: same as before — fixed NIVA image as background (position: absolute),
 * white sheet card scrolls up over it.
 *
 * Logic additions (UI unchanged):
 *   • emailAlreadyExists: detected via Supabase user.identities = [] trick.
 *     Shows an inline banner + "Go to Login" button instead of the form.
 *   • needsEmailConfirmation: now shows a note about disabling Confirm Email.
 *
 * To remove the email-confirmation screen entirely:
 *   Supabase Dashboard → Authentication → Providers → Email → Confirm email → OFF
 */
import React, { useState, useRef, useCallback } from 'react';
import {
  View, Text, Image, ScrollView, TouchableOpacity, KeyboardAvoidingView,
  Platform, ActivityIndicator, Alert, StyleSheet, Dimensions, TextInput,
  Keyboard,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { GoogleButton } from '../../src/components/ui/GoogleButton';
import { AuthField } from '../../src/components/ui/AuthField';
import { GenderAvatar } from '../../src/components/GenderAvatar';
import { CollegePicker } from '../../src/components/CollegePicker';
import { useCustomerStore } from '../../src/services/customerStore';
import { registerWithEmail, signInWithGoogle, routeAfterAuth } from '../../src/services/customerAuth';
import { stashPendingProfile, useProfilePrefs, type Gender } from '../../src/services/profilePrefs';
import { customerApi } from '@niva/shared';
import { theme } from '../../src/theme';

const { width: SCREEN_W, height: SCREEN_H } = Dimensions.get('window');
const IMG_H = Math.round(SCREEN_W * (1015 / 992));
const PEEK = IMG_H;
const LOGIN_IMG = require('../../assets/NIVA-Login.png');
const SITE_TERMS = 'https://www.niva2026.in/terms.html';

export default function RegisterScreen() {
  const insets = useSafeAreaInsets();
  const { setSession, setAuthState } = useCustomerStore();
  const { setGender: setGlobalGender } = useProfilePrefs();

  const [name,     setName]     = useState('');
  const [email,    setEmail]    = useState('');
  const [password, setPassword] = useState('');
  const [confirm,  setConfirm]  = useState('');
  const [phone,    setPhone]    = useState('');
  const [gender,   setGender]   = useState<Gender | null>(null);
  const [college,  setCollege]  = useState<{ id: string; name: string } | null>(null);
  const [showPicker, setShowPicker] = useState(false);

  const [loading,       setLoading]       = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [error,         setError]         = useState<string | null>(null);
  // Set to the email that is already registered — shows inline banner instead of form
  const [existingEmail, setExistingEmail] = useState<string | null>(null);

  // ── Keyboard-scroll helpers ─────────────────────────────────────────────
  const scrollRef = useRef<ScrollView>(null);
  const fieldY = useRef<Record<string, number>>({});
  const scrollToField = useCallback((key: string) => {
    const y = fieldY.current[key] ?? 0;
    setTimeout(() => {
      scrollRef.current?.scrollTo({ y: PEEK + y - 60, animated: true });
    }, 160);
  }, []);

  const validate = (): string | null => {
    if (!name.trim())                                       return 'Full name is required.';
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())) return 'Enter a valid email address.';
    if (password.length < 6)                               return 'Password must be at least 6 characters.';
    if (password !== confirm)                               return 'Passwords do not match.';
    if (!/^[6-9]\d{9}$/.test(phone.trim()))                return 'Enter a valid 10-digit Indian mobile number.';
    if (!gender)                                            return 'Please select your gender.';
    if (!college)                                           return 'Please choose your university.';
    return null;
  };

  const handleRegister = async () => {
    setError(null);
    setExistingEmail(null);
    Keyboard.dismiss();

    const err = validate();
    if (err) { setError(err); return; }
    if (loading || googleLoading) return;

    setLoading(true);
    try {
      const result = await registerWithEmail(email.trim(), password);

      // ── Email already registered ─────────────────────────────────────
      if (result.emailAlreadyExists) {
        setExistingEmail(email.trim());
        return;
      }

      // ── Supabase "Confirm email" is ON  ───────────────────────────────
      // Disable via: Supabase → Auth → Providers → Email → Confirm email → OFF
      if (result.needsEmailConfirmation || !result.session) {
        await stashPendingProfile(email.trim(), {
          name: name.trim(), phone: phone.trim(),
          gender: gender!, college_id: college!.id, college: college!.name,
        });
        Alert.alert(
          'Check your email',
          `We sent a confirmation link to ${email.trim()}. Confirm it, then log in to access NIVA.`,
          [{ text: 'OK', onPress: () => router.replace('/(auth)/login') }]
        );
        return;
      }

      // ── Success — session available immediately ───────────────────────
      const updated = await customerApi.updateProfile(result.session.customer.id, {
        name: name.trim(), phone: phone.trim(),
        gender: gender!, college_id: college!.id, college: college!.name,
      }, result.session.token);

      const customer = updated.data ?? {
        ...result.session.customer, name: name.trim(), phone: phone.trim(),
        gender: gender!, college_id: college!.id, college: college!.name,
      };

      setSession({ ...result.session, customer });
      setAuthState('authenticated');
      setGlobalGender(gender!);   // persist to context so avatar is correct on Home
      routeAfterAuth(customer);
    } catch (e: any) {
      const msg = e?.message ?? 'Registration failed. Please try again.';
      setError(/already registered|already exists/i.test(msg)
        ? 'This email is already registered. Try logging in instead.' : msg);
    } finally { setLoading(false); }
  };

  const handleGoogle = async () => {
    setError(null);
    setExistingEmail(null);
    if (loading || googleLoading) return;
    setGoogleLoading(true);
    try {
      const session = await signInWithGoogle();
      setSession(session);
      setAuthState('authenticated');
      routeAfterAuth(session.customer);
    } catch (e: any) {
      setError(e?.message ?? 'Google sign-in failed.');
    } finally { setGoogleLoading(false); }
  };

  return (
    <View style={s.root}>
      <StatusBar style="light" />

      {/* Fixed background image */}
      <Image source={LOGIN_IMG} style={[s.bgImage, { height: IMG_H }]} resizeMode="cover" />

      <CollegePicker
        visible={showPicker}
        onClose={() => setShowPicker(false)}
        onSelect={(c) => setCollege(c)}
        selectedId={college?.id}
      />

      {/* ── Scrollable form ──────────────────────────────────────────── */}
      <KeyboardAvoidingView style={s.flex} behavior="padding" keyboardVerticalOffset={0}>
        <ScrollView
          ref={scrollRef}
          contentContainerStyle={s.scroll}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          bounces
        >
          {/* Transparent spacer reveals the fixed image */}
          <View style={s.spacer} />

          <View style={[s.sheet, { paddingBottom: Math.max(insets.bottom, 20) + 8 }]}>
            <View style={s.handle} />

            {/* Header — centred */}
            <Text style={s.title}>Sign up</Text>
            <View style={s.switchRow}>
              <Text style={s.switchText}>Already have an account? </Text>
              <TouchableOpacity onPress={() => router.replace('/(auth)/login')} hitSlop={8}>
                <Text style={s.switchLink}>Log In</Text>
              </TouchableOpacity>
            </View>

            {/* ── Already-registered inline banner ───────────────────── */}
            {existingEmail ? (
              <View style={s.existingWrap}>
                <View style={s.existingBanner}>
                  <Ionicons name="information-circle-outline" size={20} color={theme.colors.textPrimary} />
                  <View style={{ flex: 1 }}>
                    <Text style={s.existingTitle}>Account already exists</Text>
                    <Text style={s.existingBody}>
                      <Text style={{ fontFamily: theme.fonts.semibold }}>{existingEmail}</Text>
                      {' '}is already registered with NIVA. Please log in to your account.
                    </Text>
                  </View>
                </View>

                <TouchableOpacity
                  style={s.goLoginBtn}
                  onPress={() => router.replace('/(auth)/login')}
                  activeOpacity={0.88}
                >
                  <Text style={s.goLoginText}>Go to Login</Text>
                  <Ionicons name="arrow-forward" size={16} color="#fff" />
                </TouchableOpacity>

                <TouchableOpacity
                  style={s.tryDifferent}
                  onPress={() => { setExistingEmail(null); setEmail(''); setError(null); }}
                  hitSlop={10}
                >
                  <Text style={s.tryDifferentText}>Use a different email</Text>
                </TouchableOpacity>
              </View>
            ) : (
              <>
                {/* Google */}
                <View style={s.googleWrap}>
                  <GoogleButton onPress={handleGoogle} loading={googleLoading} disabled={loading} label="Continue with Google" />
                </View>

                <View style={s.divider}>
                  <View style={s.line} />
                  <Text style={s.dividerText}>Or sign up with email</Text>
                  <View style={s.line} />
                </View>

                {/* ── Fields ──────────────────────────────────────────── */}
                <View style={s.fields}>
                  {/* Full Name */}
                  <View onLayout={(e) => { fieldY.current['name'] = e.nativeEvent.layout.y; }}>
                    <Text style={s.fieldLabel}>Full name</Text>
                    <AuthField
                      icon="person-outline"
                      placeholder="Your full name"
                      value={name}
                      onChangeText={setName}
                      autoCapitalize="words"
                      autoComplete="name"
                      returnKeyType="next"
                      onFocus={() => scrollToField('name')}
                    />
                  </View>

                  {/* Email */}
                  <View onLayout={(e) => { fieldY.current['email'] = e.nativeEvent.layout.y; }}>
                    <Text style={s.fieldLabel}>Email</Text>
                    <AuthField
                      icon="mail-outline"
                      placeholder="you@example.com"
                      value={email}
                      onChangeText={setEmail}
                      keyboardType="email-address"
                      autoCapitalize="none"
                      autoComplete="email"
                      returnKeyType="next"
                      onFocus={() => scrollToField('email')}
                    />
                  </View>

                  {/* Password */}
                  <View onLayout={(e) => { fieldY.current['password'] = e.nativeEvent.layout.y; }}>
                    <Text style={s.fieldLabel}>Password</Text>
                    <AuthField
                      icon="lock-closed-outline"
                      placeholder="Min 6 characters"
                      value={password}
                      onChangeText={setPassword}
                      secureToggle
                      returnKeyType="next"
                      onFocus={() => scrollToField('password')}
                    />
                  </View>

                  {/* Confirm password */}
                  <View onLayout={(e) => { fieldY.current['confirm'] = e.nativeEvent.layout.y; }}>
                    <Text style={s.fieldLabel}>Confirm password</Text>
                    <AuthField
                      icon="lock-closed-outline"
                      placeholder="Re-enter your password"
                      value={confirm}
                      onChangeText={setConfirm}
                      secureToggle
                      returnKeyType="next"
                      onFocus={() => scrollToField('confirm')}
                    />
                  </View>

                  {/* Phone */}
                  <View onLayout={(e) => { fieldY.current['phone'] = e.nativeEvent.layout.y; }}>
                    <Text style={s.fieldLabel}>Mobile number</Text>
                    <View style={s.phoneWrap}>
                      <View style={s.countryCode}>
                        <Text style={s.flag}>🇮🇳</Text>
                        <Text style={s.countryCodeText}>+91</Text>
                      </View>
                      <View style={s.phoneDivider} />
                      <TextInput
                        style={s.phoneInput}
                        placeholder="10-digit number"
                        placeholderTextColor={theme.colors.textMuted}
                        value={phone}
                        onChangeText={(t) => setPhone(t.replace(/\D/g, '').slice(0, 10))}
                        keyboardType="number-pad"
                        maxLength={10}
                        returnKeyType="done"
                        onFocus={() => scrollToField('phone')}
                      />
                    </View>
                  </View>

                  {/* Gender */}
                  <View>
                    <Text style={s.fieldLabel}>Gender</Text>
                    <View style={s.genderRow}>
                      {(['male', 'female'] as const).map((g) => {
                        const sel = gender === g;
                        return (
                          <TouchableOpacity
                            key={g}
                            style={[s.genderCard, sel && s.genderCardSel]}
                            onPress={() => {
                              setGender(g);
                              // Update the global avatar immediately so the
                              // profile icon shows the selection straight away.
                              setGlobalGender(g);
                            }}
                            activeOpacity={0.85}
                          >
                            <GenderAvatar gender={g} size={52} />
                            <Text style={[s.genderCardText, sel && s.genderCardTextSel]}>
                              {g === 'male' ? 'Male' : 'Female'}
                            </Text>
                            {sel && (
                              <View style={s.genderCheck}>
                                <Ionicons name="checkmark" size={12} color="#fff" />
                              </View>
                            )}
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                  </View>

                  {/* University */}
                  <View>
                    <Text style={s.fieldLabel}>University</Text>
                    <TouchableOpacity
                      style={[s.universityRow, college && s.universityRowSel]}
                      onPress={() => setShowPicker(true)}
                      activeOpacity={0.8}
                    >
                      <Ionicons
                        name="school-outline" size={18}
                        color={college ? theme.colors.ink : theme.colors.textMuted}
                      />
                      <Text style={[s.universityText, college && s.universityTextSel]} numberOfLines={1}>
                        {college ? college.name : 'Select your university'}
                      </Text>
                      <Ionicons name="chevron-down" size={16} color={theme.colors.textMuted} />
                    </TouchableOpacity>
                  </View>
                </View>

                {error ? <Text style={s.error}>{error}</Text> : null}

                <TouchableOpacity
                  style={[s.primaryBtn, (loading || googleLoading) && s.btnDisabled]}
                  onPress={handleRegister}
                  disabled={loading || googleLoading}
                  activeOpacity={0.9}
                >
                  {loading
                    ? <ActivityIndicator color="#fff" />
                    : <Text style={s.primaryText}>Create Account</Text>}
                </TouchableOpacity>

                <Text style={s.terms}>
                  By creating an account you agree to our{' '}
                  <Text style={s.termsLink} onPress={() => { require('expo-linking').openURL(SITE_TERMS); }}>
                    Terms & Privacy Policy
                  </Text>
                </Text>
              </>
            )}
          </View>
        </ScrollView>
      </KeyboardAvoidingView>

      {/* Back arrow — rendered AFTER ScrollView (on top in z-order) */}
      <View style={[s.arrowClip, { height: PEEK }]} pointerEvents="box-none">
        <TouchableOpacity
          style={[s.backOverlay, { top: insets.top + 10 }]}
          onPress={() => router.replace('/(auth)/login')}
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
  root: { flex: 1, backgroundColor: theme.colors.surface },
  flex: { flex: 1 },
  bgImage: { position: 'absolute', top: 0, left: 0, width: SCREEN_W },
  arrowClip: { position: 'absolute', top: 0, left: 0, right: 0, overflow: 'hidden' },
  backOverlay: { position: 'absolute', left: 16 },
  backCircle: {
    width: 38, height: 38, borderRadius: 19,
    backgroundColor: 'rgba(0,0,0,0.38)',
    alignItems: 'center', justifyContent: 'center',
  },
  scroll: { flexGrow: 1, minHeight: SCREEN_H },
  spacer: { height: PEEK },
  sheet: {
    backgroundColor: theme.colors.surface,
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    paddingHorizontal: theme.spacing.xl,
    paddingTop: 14,
    minHeight: SCREEN_H - PEEK + 10,
    // Same elevation fix as login — ensures the form card composites
    // above the absolute-positioned background image in New Architecture.
    elevation: 2,
    zIndex: 2,
  },
  handle: { width: 40, height: 4, borderRadius: 2, backgroundColor: theme.colors.borderStrong, alignSelf: 'center', marginBottom: 14 },
  title: { fontFamily: theme.fonts.bold, fontSize: 24, color: theme.colors.textPrimary, textAlign: 'center' },
  switchRow: { flexDirection: 'row', marginTop: 6, justifyContent: 'center' },
  switchText: { fontFamily: theme.fonts.regular, fontSize: theme.fontSize.sm, color: theme.colors.textSecondary },
  switchLink: { fontFamily: theme.fonts.bold, fontSize: theme.fontSize.sm, color: theme.colors.ink },
  googleWrap: { marginTop: 16 },
  divider: { flexDirection: 'row', alignItems: 'center', marginTop: 20, marginBottom: 16 },
  line: { flex: 1, height: 1, backgroundColor: theme.colors.border },
  dividerText: { marginHorizontal: 10, fontFamily: theme.fonts.medium, fontSize: theme.fontSize.sm, color: theme.colors.textMuted },
  fields: { gap: 14 },
  fieldLabel: { fontFamily: theme.fonts.semibold, fontSize: theme.fontSize.sm, color: theme.colors.textSecondary, marginBottom: 6 },
  phoneWrap: {
    flexDirection: 'row', alignItems: 'center', height: 50,
    borderRadius: 14, backgroundColor: theme.colors.gray.gray100,
    borderWidth: 1.5, borderColor: 'transparent', overflow: 'hidden',
  },
  countryCode: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, gap: 6 },
  flag: { fontSize: 16 },
  countryCodeText: { fontFamily: theme.fonts.semibold, fontSize: theme.fontSize.md, color: theme.colors.textPrimary },
  phoneDivider: { width: 1, height: 24, backgroundColor: theme.colors.border },
  phoneInput: {
    flex: 1, paddingHorizontal: 12,
    fontFamily: theme.fonts.medium, fontSize: theme.fontSize.md, color: theme.colors.textPrimary,
  },
  genderRow: { flexDirection: 'row', gap: 12 },
  genderCard: {
    flex: 1, alignItems: 'center', paddingVertical: 14, gap: 8,
    borderRadius: 14, borderWidth: 1.5, borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface,
  },
  genderCardSel: { borderColor: theme.colors.ink, backgroundColor: theme.colors.gray.gray100 },
  genderCardText: { fontFamily: theme.fonts.semibold, fontSize: theme.fontSize.sm, color: theme.colors.textSecondary },
  genderCardTextSel: { color: theme.colors.ink },
  genderCheck: {
    position: 'absolute', top: 8, right: 8,
    width: 18, height: 18, borderRadius: 9,
    backgroundColor: theme.colors.ink, alignItems: 'center', justifyContent: 'center',
  },
  universityRow: {
    flexDirection: 'row', alignItems: 'center', gap: 10, height: 50,
    paddingHorizontal: 14, borderRadius: 14,
    backgroundColor: theme.colors.gray.gray100, borderWidth: 1.5, borderColor: 'transparent',
  },
  universityRowSel: { borderColor: theme.colors.ink, backgroundColor: theme.colors.gray.gray100 },
  universityText: { flex: 1, fontFamily: theme.fonts.medium, fontSize: theme.fontSize.md, color: theme.colors.textMuted },
  universityTextSel: { color: theme.colors.ink, fontFamily: theme.fonts.semibold },
  error: { marginTop: 10, color: theme.colors.error, fontFamily: theme.fonts.medium, fontSize: theme.fontSize.sm, textAlign: 'center' },
  primaryBtn: {
    marginTop: 20, height: 52, borderRadius: 14, backgroundColor: theme.colors.ink,
    alignItems: 'center', justifyContent: 'center',
  },
  btnDisabled: { opacity: 0.6 },
  primaryText: { fontFamily: theme.fonts.bold, fontSize: theme.fontSize.lg, color: '#fff' },
  terms: { fontFamily: theme.fonts.regular, fontSize: 11, color: theme.colors.textMuted, textAlign: 'center', marginTop: 12, lineHeight: 16 },
  termsLink: { color: theme.colors.ink, fontFamily: theme.fonts.medium },

  /* ── Already-registered banner ─────────────────────────────────────── */
  existingWrap: { marginTop: 16, gap: 14 },
  existingBanner: {
    flexDirection: 'row', gap: 12, alignItems: 'flex-start',
    padding: 16, borderRadius: 14,
    backgroundColor: theme.colors.gray.gray100,
    borderWidth: 1, borderColor: theme.colors.border,
  },
  existingTitle: { fontFamily: theme.fonts.bold, fontSize: theme.fontSize.md, color: theme.colors.textPrimary, marginBottom: 4 },
  existingBody: { fontFamily: theme.fonts.regular, fontSize: theme.fontSize.sm, color: theme.colors.textSecondary, lineHeight: 20 },
  goLoginBtn: {
    height: 52, borderRadius: 14, backgroundColor: theme.colors.ink,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
  },
  goLoginText: { fontFamily: theme.fonts.bold, fontSize: theme.fontSize.lg, color: '#fff' },
  tryDifferent: { alignItems: 'center' },
  tryDifferentText: { fontFamily: theme.fonts.medium, fontSize: theme.fontSize.sm, color: theme.colors.textMuted, textDecorationLine: 'underline' },
});
