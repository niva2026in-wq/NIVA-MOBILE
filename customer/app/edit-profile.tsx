/**
 * NIVA — Edit Profile Screen
 * Update name, phone, gender (Male/Female), college.
 */
import React, { useState, useEffect } from 'react';
import {
  View, Text, StyleSheet, ScrollView, TouchableOpacity,
  TextInput, Alert, ActivityIndicator,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { theme } from '../src/theme';
import { useCustomerStore } from '../src/services/customerStore';
import { useSelectedAddress } from '../src/services/selectedAddressStore';
import { isCollegeChange, applyCollegeChangeSideEffects } from '../src/services/collegeSync';
import { customerApi } from '@niva/shared';
import { CollegePicker } from '../src/components/CollegePicker';
import { GenderAvatar } from '../src/components/GenderAvatar';
import { type Gender, isValidGender, useProfilePrefs } from '../src/services/profilePrefs';

// Male and Female only — legacy values ('other', 'prefer_not_to_say') are
// treated as unset and the user is prompted to pick one of these two.
const GENDER_OPTIONS: { value: Gender; label: string }[] = [
  { value: 'male',   label: 'Male'   },
  { value: 'female', label: 'Female' },
];

export default function EditProfileScreen() {
  const { session, customer, setCustomer } = useCustomerStore();
  const { selectedAddress, clearSelectedAddress } = useSelectedAddress();
  const { setGender: setGlobalGender } = useProfilePrefs();

  const [name,       setName]       = useState(customer?.name       ?? '');
  const [phone,      setPhone]      = useState(customer?.phone      ?? '');
  const [gender,     setGender]     = useState<Gender | null>(
    isValidGender(customer?.gender) ? customer!.gender as Gender : null
  );
  const [college,    setCollege]    = useState<{ id: string; name: string } | null>(
    customer?.college_id ? { id: customer.college_id, name: customer.college ?? '' } : null
  );
  const [showPicker, setShowPicker] = useState(false);
  const [saving,     setSaving]     = useState(false);

  if (!session || !customer) {
    router.replace('/(auth)/login');
    return null;
  }

  const handleSave = async () => {
    if (!name.trim()) { Alert.alert('Error', 'Name is required.'); return; }
    if (phone && !/^[6-9]\d{9}$/.test(phone.trim())) {
      Alert.alert('Error', 'Enter a valid 10-digit Indian mobile number.');
      return;
    }

    setSaving(true);
    try {
      const updates: Record<string, string> = { name: name.trim() };
      if (phone.trim()) updates.phone = phone.trim();
      if (gender)       updates.gender = gender;
      if (college)      { updates.college_id = college.id; updates.college = college.name; }

      // Did the campus actually change? Decide BEFORE we overwrite the store.
      const collegeSwitched = !!college && isCollegeChange(customer, { id: college.id, name: college.name });

      const res = await customerApi.updateProfile(customer.id, updates, session.token);
      if (res.data) {
        setCustomer({ ...customer, ...res.data });
        // Immediately update the global gender avatar so it reflects everywhere
        if (gender) setGlobalGender(gender);
        // College switched → drop college-scoped caches and the stale (old-campus)
        // delivery address so Home + every college-dependent screen re-scope and
        // the previous college name/address disappears from the UI at once.
        if (collegeSwitched && college) {
          applyCollegeChangeSideEffects(college.name, selectedAddress, clearSelectedAddress);
        }
        Alert.alert('Saved', 'Profile updated successfully.');
        router.back();
      }
    } catch (e: any) {
      const msg = e?.message ?? 'Failed to update profile.';
      const phoneConflict = e?.data?.code === 'PHONE_IN_USE' || /already registered|already linked/i.test(msg);
      Alert.alert(
        phoneConflict ? 'Number already in use' : 'Error',
        phoneConflict
          ? "This number already belongs to another NIVA account. If it's yours, sign in with the Google or email you first used. If you think this is a mistake, contact NIVA support."
          : msg
      );
    } finally { setSaving(false); }
  };

  return (
    <SafeAreaView style={s.root} edges={['top']}>
      <CollegePicker
        visible={showPicker}
        onClose={() => setShowPicker(false)}
        onSelect={(c) => setCollege(c)}
        selectedId={college?.id}
      />

      <View style={s.navBar}>
        <TouchableOpacity onPress={() => router.back()} style={s.backBtn}>
          <Ionicons name="arrow-back" size={22} color={theme.colors.textPrimary} />
        </TouchableOpacity>
        <Text style={s.navTitle}>Edit Profile</Text>
      </View>

      <ScrollView contentContainerStyle={s.scroll} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        <View style={s.card}>
          {/* Name */}
          <Field label="Name *">
            <TextInput
              style={s.input}
              value={name}
              onChangeText={setName}
              placeholder="Your full name"
              placeholderTextColor={theme.colors.textMuted}
              autoCapitalize="words"
            />
          </Field>

          {/* Email (read-only) */}
          <Field label="Email">
            <TextInput style={[s.input, s.inputDisabled]} value={customer.email} editable={false} />
            <Text style={s.hint}>Email cannot be changed here.</Text>
          </Field>

          {/* Phone */}
          <Field label="Mobile number">
            <View style={s.phoneWrap}>
              <View style={s.countryCode}>
                <Text style={s.flag}>🇮🇳</Text>
                <Text style={s.countryCodeText}>+91</Text>
              </View>
              <View style={s.phoneDivider} />
              <TextInput
                style={s.phoneInput}
                value={phone}
                onChangeText={(t) => setPhone(t.replace(/\D/g, '').slice(0, 10))}
                placeholder="10-digit number"
                placeholderTextColor={theme.colors.textMuted}
                keyboardType="number-pad"
                maxLength={10}
              />
            </View>
          </Field>

          {/* Gender */}
          <Field label="Gender">
            <View style={s.genderRow}>
              {GENDER_OPTIONS.map((opt) => {
                const sel = gender === opt.value;
                return (
                  <TouchableOpacity
                    key={opt.value}
                    style={[s.genderCard, sel && s.genderCardActive]}
                    onPress={() => setGender(opt.value)}
                    activeOpacity={0.85}
                  >
                    <GenderAvatar gender={opt.value} size={48} />
                    <Text style={[s.genderText, sel && s.genderTextActive]}>{opt.label}</Text>
                    {sel && (
                      <View style={s.genderCheck}>
                        <Ionicons name="checkmark" size={12} color="#fff" />
                      </View>
                    )}
                  </TouchableOpacity>
                );
              })}
            </View>
          </Field>

          {/* University */}
          <Field label="University">
            <TouchableOpacity
              style={[s.universityRow, college && s.universityRowSel]}
              onPress={() => setShowPicker(true)}
              activeOpacity={0.8}
            >
              <Ionicons name="school-outline" size={18} color={college ? theme.colors.ink : theme.colors.textMuted} />
              <Text style={[s.universityText, college && s.universityTextSel]} numberOfLines={1}>
                {college ? college.name : 'Select your university'}
              </Text>
              <Ionicons name="chevron-down" size={16} color={theme.colors.textMuted} />
            </TouchableOpacity>
          </Field>
        </View>

        <TouchableOpacity style={[s.saveBtn, saving && { opacity: 0.6 }]} onPress={handleSave} disabled={saving}>
          {saving ? <ActivityIndicator color="#fff" /> : <Text style={s.saveBtnText}>Save Changes</Text>}
        </TouchableOpacity>
        <View style={{ height: 60 }} />
      </ScrollView>
    </SafeAreaView>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <View style={s.field}>
      <Text style={s.fieldLabel}>{label}</Text>
      {children}
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.colors.background },
  navBar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: theme.spacing.md, paddingVertical: 10, gap: 10 },
  backBtn: { padding: 6 },
  navTitle: { fontFamily: theme.fonts.bold, fontSize: 20, color: theme.colors.textPrimary },
  scroll: { paddingHorizontal: theme.spacing.lg, paddingTop: 8, gap: 12 },
  card: { backgroundColor: theme.colors.surface, borderRadius: theme.radii.lg, padding: theme.spacing.lg, ...theme.shadows.card },
  field: { marginBottom: 16 },
  fieldLabel: { fontFamily: theme.fonts.semibold, fontSize: theme.fontSize.sm, color: theme.colors.textSecondary, marginBottom: 8 },

  input: { borderWidth: 1, borderColor: theme.colors.border, borderRadius: theme.radii.sm, paddingHorizontal: 12, height: 46, fontFamily: theme.fonts.regular, fontSize: theme.fontSize.md, color: theme.colors.textPrimary, backgroundColor: theme.colors.surface },
  inputDisabled: { backgroundColor: theme.colors.backgroundAlt, color: theme.colors.textMuted },
  hint: { fontFamily: theme.fonts.regular, fontSize: theme.fontSize.xs, color: theme.colors.textMuted, marginTop: 4 },

  phoneWrap: { flexDirection: 'row', alignItems: 'center', height: 46, borderRadius: theme.radii.sm, backgroundColor: theme.colors.surface, borderWidth: 1, borderColor: theme.colors.border, overflow: 'hidden' },
  countryCode: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 10, gap: 6 },
  flag: { fontSize: 15 },
  countryCodeText: { fontFamily: theme.fonts.semibold, fontSize: theme.fontSize.md, color: theme.colors.textPrimary },
  phoneDivider: { width: 1, height: 22, backgroundColor: theme.colors.border },
  phoneInput: { flex: 1, paddingHorizontal: 10, fontFamily: theme.fonts.regular, fontSize: theme.fontSize.md, color: theme.colors.textPrimary },

  genderRow: { flexDirection: 'row', gap: 12 },
  genderCard: {
    flex: 1, alignItems: 'center', paddingVertical: 12, gap: 6,
    borderRadius: 14, borderWidth: 1.5, borderColor: theme.colors.border, backgroundColor: theme.colors.surface,
  },
  genderCardActive: { borderColor: theme.colors.ink, backgroundColor: theme.colors.gray.gray100 },
  genderText: { fontFamily: theme.fonts.semibold, fontSize: theme.fontSize.sm, color: theme.colors.textSecondary },
  genderTextActive: { color: theme.colors.ink },
  genderCheck: {
    position: 'absolute', top: 6, right: 6,
    width: 18, height: 18, borderRadius: 9,
    backgroundColor: theme.colors.ink, alignItems: 'center', justifyContent: 'center',
  },

  universityRow: { flexDirection: 'row', alignItems: 'center', gap: 10, height: 46, paddingHorizontal: 12, borderRadius: theme.radii.sm, backgroundColor: theme.colors.surface, borderWidth: 1, borderColor: theme.colors.border },
  universityRowSel: { borderColor: theme.colors.ink, backgroundColor: theme.colors.gray.gray100 },
  universityText: { flex: 1, fontFamily: theme.fonts.regular, fontSize: theme.fontSize.md, color: theme.colors.textMuted },
  universityTextSel: { color: theme.colors.ink, fontFamily: theme.fonts.semibold },

  saveBtn: { backgroundColor: theme.colors.ink, borderRadius: theme.radii.lg, paddingVertical: 16, alignItems: 'center' },
  saveBtnText: { fontFamily: theme.fonts.bold, fontSize: theme.fontSize.lg, color: '#fff' },
});
