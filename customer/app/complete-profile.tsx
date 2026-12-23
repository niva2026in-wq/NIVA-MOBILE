/**
 * Complete Profile — shown to any authenticated user whose profile is missing
 * one or more required fields (name, phone, gender, college_id).
 *
 * Cases:
 *   • Brand-new Google users: name prefilled from Google; phone/gender/college missing
 *   • Email users after confirmation: profile data applied from pending stash in
 *     buildSession; this screen appears only if that failed or data was partial
 *   • Existing users registered before migration 034: missing gender (and
 *     possibly college_id if the name-match bug left them with college_id = NULL)
 *
 * Shows ONLY the missing/invalid fields so existing users aren't made to
 * re-enter data they already have.
 *
 * Requires authentication — unauthenticated users are redirected to login.
 */
import React, { useEffect, useState } from 'react';
import {
  View, Text, ScrollView, TouchableOpacity, TextInput, StyleSheet,
  ActivityIndicator, KeyboardAvoidingView, Platform, Dimensions, Alert,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { customerApi } from '@niva/shared';
import { theme } from '../src/theme';
import { useCustomerStore } from '../src/services/customerStore';
import { isProfileComplete, routeAfterAuth } from '../src/services/customerAuth';
import { type Gender, isValidGender } from '../src/services/profilePrefs';
import { GenderAvatar } from '../src/components/GenderAvatar';
import { CollegePicker } from '../src/components/CollegePicker';

const { width: SCREEN_W } = Dimensions.get('window');

export default function CompleteProfileScreen() {
  const { session, customer, setCustomer } = useCustomerStore();

  // Guard — unauthenticated users go to login
  useEffect(() => {
    if (!session) router.replace('/(auth)/login');
  }, [session]);

  if (!session || !customer) return null;

  // Pre-fill from existing profile data
  const [name,    setName]    = useState(customer.name    ?? '');
  const [phone,   setPhone]   = useState(customer.phone   ?? '');
  const [gender,  setGender]  = useState<Gender | null>(
    isValidGender(customer.gender) ? customer.gender as Gender : null
  );
  const [college, setCollege] = useState<{ id: string; name: string } | null>(
    customer.college_id ? { id: customer.college_id, name: customer.college ?? '' } : null
  );
  const [showPicker, setShowPicker] = useState(false);
  const [saving,     setSaving]     = useState(false);
  const [error,      setError]      = useState<string | null>(null);

  // Which fields are genuinely missing/invalid?
  const needsName    = !customer.name?.trim();
  const needsPhone   = !customer.phone || !/^[6-9]\d{9}$/.test(customer.phone);
  // Treat legacy values ('other', 'prefer_not_to_say') as needing re-selection;
  // only 'male' and 'female' are accepted going forward.
  const needsGender  = !isValidGender(customer.gender);
  const needsCollege = !customer.college_id;

  const handleSave = async () => {
    setError(null);

    if (needsName  && !name.trim())                           { setError('Full name is required.'); return; }
    if (needsPhone && !/^[6-9]\d{9}$/.test(phone.trim()))    { setError('Enter a valid 10-digit Indian mobile number.'); return; }
    if (needsCollege && !college)                             { setError('Please choose your university.'); return; }
    // Gender is optional for routing; only validate it if the picker is visible
    if (needsGender && !gender) { /* skip — user can skip gender on this screen */ }

    setSaving(true);
    try {
      const updates: Record<string, string> = {};
      if (needsName   && name.trim())         updates.name = name.trim();
      if (needsPhone  && phone.trim())        updates.phone = phone.trim();
      if (needsGender && gender)              updates.gender = gender;
      if (needsCollege && college) {
        updates.college_id = college.id;
        updates.college    = college.name;
      }
      // Always update name if it changed (editable even if already set)
      if (!needsName && name.trim() && name.trim() !== customer.name) {
        updates.name = name.trim();
      }

      const res = await customerApi.updateProfile(customer.id, updates, session.token);
      const updated = res.data ?? { ...customer, ...updates };
      setCustomer({ ...customer, ...updated });

      // Check completeness with the fresh data (gender is now optional for routing)
      if (isProfileComplete(updated as any)) {
        router.replace('/(tabs)');
      } else {
        setError('Some required fields are still missing (name, phone, university).');
        setSaving(false);
      }
    } catch (e: any) {
      const msg = e?.message ?? 'Could not save your profile. Please try again.';
      const phoneConflict = e?.data?.code === 'PHONE_IN_USE' || /already registered|already linked/i.test(msg);
      setError(phoneConflict
        ? "This number already belongs to a NIVA account. If it's yours, go back and sign in with the Google or email you first used — your orders, wallet and addresses are safe there. If you think this is a mistake, contact NIVA support."
        : msg);
      setSaving(false);
    }
  };

  const missingCount = [needsName, needsPhone, needsCollege].filter(Boolean).length;
  // All routing-required fields are present — redirect to Home immediately.
  // Gender is intentionally not included here: it's optional for routing.
  const isExistingUser = !needsName && !needsPhone && !needsCollege;

  if (isExistingUser) {
    // Everything is complete — redirect immediately
    router.replace('/(tabs)');
    return null;
  }

  return (
    <SafeAreaView style={s.root} edges={['top']}>
      <StatusBar style="dark" />

      <CollegePicker
        visible={showPicker}
        onClose={() => setShowPicker(false)}
        onSelect={(c) => setCollege(c)}
        selectedId={college?.id}
      />

      <KeyboardAvoidingView style={s.flex} behavior="padding">
        <ScrollView
          contentContainerStyle={s.scroll}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          bounces
        >
          {/* Back */}
          <TouchableOpacity style={s.backBtn} onPress={() => router.back()} hitSlop={10}>
            <Ionicons name="arrow-back" size={22} color={theme.colors.textPrimary} />
          </TouchableOpacity>

          {/* Header */}
          <View style={s.header}>
            <View style={s.stepBadge}>
              <Text style={s.stepText}>{missingCount} field{missingCount !== 1 ? 's' : ''} to complete</Text>
            </View>
            <Text style={s.title}>Almost there!</Text>
            <Text style={s.subtitle}>
              We need a few more details before you can start ordering.
            </Text>
          </View>

          <View style={s.card}>

            {/* Name (shown if missing) */}
            {needsName && (
              <View style={s.fieldWrap}>
                <Text style={s.fieldLabel}>Full name</Text>
                <View style={s.inputRow}>
                  <Ionicons name="person-outline" size={18} color={theme.colors.textMuted} style={s.inputIcon} />
                  <TextInput
                    style={s.input}
                    placeholder="Your full name"
                    placeholderTextColor={theme.colors.textMuted}
                    value={name}
                    onChangeText={setName}
                    autoCapitalize="words"
                    autoComplete="name"
                  />
                </View>
              </View>
            )}

            {/* Phone (shown if missing/invalid) */}
            {needsPhone && (
              <View style={s.fieldWrap}>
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
                  />
                </View>
              </View>
            )}

            {/* Gender (shown if missing / legacy value) */}
            {needsGender && (
              <View style={s.fieldWrap}>
                <Text style={s.fieldLabel}>Gender</Text>
                <View style={s.genderRow}>
                  {(['male', 'female'] as const).map((g) => {
                    const sel = gender === g;
                    return (
                      <TouchableOpacity
                        key={g}
                        style={[s.genderCard, sel && s.genderCardSel]}
                        onPress={() => setGender(g)}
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
            )}

            {/* University (shown if missing) */}
            {needsCollege && (
              <View style={s.fieldWrap}>
                <Text style={s.fieldLabel}>University</Text>
                <TouchableOpacity
                  style={[s.universityRow, college && s.universityRowSel]}
                  onPress={() => setShowPicker(true)}
                  activeOpacity={0.8}
                >
                  <Ionicons
                    name="school-outline"
                    size={18}
                    color={college ? theme.colors.ink : theme.colors.textMuted}
                  />
                  <Text style={[s.universityText, college && s.universityTextSel]} numberOfLines={1}>
                    {college ? college.name : 'Select your university'}
                  </Text>
                  <Ionicons name="chevron-down" size={16} color={theme.colors.textMuted} />
                </TouchableOpacity>
              </View>
            )}
          </View>

          {error ? <Text style={s.error}>{error}</Text> : null}

          <TouchableOpacity
            style={[s.saveBtn, saving && s.btnDisabled]}
            onPress={handleSave}
            disabled={saving}
            activeOpacity={0.9}
          >
            {saving
              ? <ActivityIndicator color="#fff" />
              : <Text style={s.saveBtnText}>Save & Continue</Text>}
          </TouchableOpacity>

          <View style={{ height: 40 }} />
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.colors.background },
  flex: { flex: 1 },
  scroll: { paddingHorizontal: theme.spacing.xl, paddingTop: 8, paddingBottom: 20 },

  backBtn: { padding: 4, marginBottom: 16 },

  header: { marginBottom: 20 },
  stepBadge: {
    alignSelf: 'flex-start',
    backgroundColor: theme.colors.gray.gray100,   // grey, not orange
    paddingHorizontal: 10, paddingVertical: 4,
    borderRadius: theme.radii.pill, marginBottom: 10,
  },
  stepText: { fontFamily: theme.fonts.semibold, fontSize: theme.fontSize.xs, color: theme.colors.textSecondary },
  title: { fontFamily: theme.fonts.bold, fontSize: 26, color: theme.colors.textPrimary },
  subtitle: { fontFamily: theme.fonts.regular, fontSize: theme.fontSize.sm, color: theme.colors.textSecondary, marginTop: 6, lineHeight: 20 },

  card: { backgroundColor: theme.colors.surface, borderRadius: theme.radii.xl, padding: theme.spacing.lg, ...theme.shadows.card, gap: 20 },
  fieldWrap: {},
  fieldLabel: { fontFamily: theme.fonts.semibold, fontSize: theme.fontSize.sm, color: theme.colors.textSecondary, marginBottom: 8 },

  inputRow: {
    flexDirection: 'row', alignItems: 'center', height: 50, gap: 10,
    paddingHorizontal: 14, borderRadius: 14,
    backgroundColor: theme.colors.gray.gray100, borderWidth: 1.5, borderColor: 'transparent',
  },
  inputIcon: {},
  input: { flex: 1, fontFamily: theme.fonts.medium, fontSize: theme.fontSize.md, color: theme.colors.textPrimary },

  phoneWrap: {
    flexDirection: 'row', alignItems: 'center', height: 50,
    borderRadius: 14, backgroundColor: theme.colors.gray.gray100,
    borderWidth: 1.5, borderColor: 'transparent', overflow: 'hidden',
  },
  countryCode: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, gap: 6 },
  flag: { fontSize: 16 },
  countryCodeText: { fontFamily: theme.fonts.semibold, fontSize: theme.fontSize.md, color: theme.colors.textPrimary },
  phoneDivider: { width: 1, height: 24, backgroundColor: theme.colors.border },
  phoneInput: { flex: 1, paddingHorizontal: 12, fontFamily: theme.fonts.medium, fontSize: theme.fontSize.md, color: theme.colors.textPrimary },

  // Gender — avatar cards, Male / Female only, B/W selection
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

  error: { marginTop: 14, color: theme.colors.error, fontFamily: theme.fonts.medium, fontSize: theme.fontSize.sm, textAlign: 'center' },

  saveBtn: { marginTop: 20, height: 52, borderRadius: 14, backgroundColor: theme.colors.ink, alignItems: 'center', justifyContent: 'center' },
  btnDisabled: { opacity: 0.6 },
  saveBtnText: { fontFamily: theme.fonts.bold, fontSize: theme.fontSize.lg, color: '#fff' },
});
