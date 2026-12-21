/**
 * UniversitySheet — campus (university) selection gate.
 *
 * NIVA scopes restaurant visibility, menu pricing and delivery slots to the
 * customer's university (SRM AP / VIT AP / Amrita AP — all admin-configured in
 * the DB, never hardcoded here). A customer must have a university before
 * ordering, so this appears when an authenticated customer has none saved.
 *
 * This is intentionally separate from the delivery-address picker: a university
 * is "which campus", an address is "which hostel/room".
 *
 * Saving writes to the real profile API (PUT /api/customers/update/:id) and
 * updates the in-memory customer so the rest of the app re-scopes immediately.
 */
import React, { useEffect, useRef, useState } from 'react';
import {
  Modal, View, Text, TouchableOpacity, ScrollView,
  ActivityIndicator, StyleSheet, Animated, Easing,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { theme } from '../theme';
import { collegesApi } from '../services/nivaApi';
import { useCustomerStore } from '../services/customerStore';
import { useChangeCollege } from '../services/collegeSync';

interface College { id: string; name: string; code?: string }

interface Props {
  visible: boolean;
  /** Called after a university is saved (or skipped). */
  onDone: () => void;
  /** Allow dismissing without choosing (used when changing, not gating). */
  dismissible?: boolean;
  onClose?: () => void;
}

export function UniversitySheet({ visible, onDone, dismissible, onClose }: Props) {
  const { session, customer } = useCustomerStore();
  const changeCollege = useChangeCollege();
  const insets = useSafeAreaInsets();
  const [colleges, setColleges] = useState<College[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [saving, setSaving] = useState<string | null>(null);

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

  const loadColleges = () => {
    setLoading(true);
    setError(false);
    collegesApi.list()
      .then((list) => setColleges(list as College[]))
      .catch(() => setError(true))
      .finally(() => setLoading(false));
  };

  useEffect(() => { if (visible) loadColleges(); }, [visible]);

  const choose = async (college: College) => {
    if (!session || !customer || saving) return;
    setSaving(college.id);
    try {
      // Single source of truth: saves college_id + name to the backend, updates
      // the shared store, and clears college-scoped caches + any stale address
      // so the whole app (incl. the Home top bar) re-scopes immediately.
      await changeCollege({ id: college.id, name: college.name });
      onDone();
    } finally {
      setSaving(null);
    }
  };

  if (!rendered) return null;
  const translateY = anim.interpolate({ inputRange: [0, 1], outputRange: [500, 0] });
  const current = customer?.college;

  return (
    <Modal visible transparent animationType="none" statusBarTranslucent onRequestClose={() => dismissible && onClose?.()}>
      <Animated.View style={[s.backdrop, { opacity: anim }]} />
      <Animated.View style={[s.sheet, { paddingBottom: Math.max(insets.bottom, 16) + 8, transform: [{ translateY }] }]}>
        <View style={s.handle} />
        <View style={s.headerRow}>
          <View style={s.headerIcon}><Ionicons name="school" size={20} color={theme.colors.primary} /></View>
          {dismissible && (
            <TouchableOpacity onPress={onClose} hitSlop={10} style={s.closeBtn}>
              <Ionicons name="close" size={22} color={theme.colors.textMuted} />
            </TouchableOpacity>
          )}
        </View>
        <Text style={s.title}>Choose your campus</Text>
        <Text style={s.subtitle}>
          We'll show restaurants, prices and delivery slots for your university.
        </Text>

        {loading ? (
          <ActivityIndicator color={theme.colors.primary} style={{ marginVertical: 28 }} />
        ) : error ? (
          <View style={s.errorWrap}>
            <Text style={s.errorText}>Couldn't load campuses.</Text>
            <TouchableOpacity style={s.retryBtn} onPress={loadColleges}>
              <Text style={s.retryText}>Retry</Text>
            </TouchableOpacity>
            {dismissible && (
              <TouchableOpacity onPress={onClose} style={{ marginTop: 10 }}>
                <Text style={s.skipText}>Close</Text>
              </TouchableOpacity>
            )}
          </View>
        ) : (
          <ScrollView style={{ maxHeight: 360 }} showsVerticalScrollIndicator={false}>
            {colleges.map((c) => {
              const selected = current === c.name;
              return (
                <TouchableOpacity
                  key={c.id}
                  style={[s.card, selected && s.cardSelected]}
                  onPress={() => choose(c)}
                  activeOpacity={0.8}
                  disabled={!!saving}
                >
                  <View style={s.cardBody}>
                    <Text style={s.cardName}>{c.name}</Text>
                    {c.code ? <Text style={s.cardCode}>{c.code}</Text> : null}
                  </View>
                  {saving === c.id ? (
                    <ActivityIndicator size="small" color={theme.colors.primary} />
                  ) : (
                    <View style={[s.radio, selected && s.radioOn]}>
                      {selected && <Ionicons name="checkmark" size={13} color="#fff" />}
                    </View>
                  )}
                </TouchableOpacity>
              );
            })}
            {colleges.length === 0 && (
              <Text style={s.emptyText}>No campuses are available right now.</Text>
            )}
          </ScrollView>
        )}
      </Animated.View>
    </Modal>
  );
}

const s = StyleSheet.create({
  backdrop: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(16,18,20,0.55)' },
  sheet: {
    position: 'absolute', left: 0, right: 0, bottom: 0,
    backgroundColor: theme.colors.surface,
    borderTopLeftRadius: 28, borderTopRightRadius: 28,
    paddingHorizontal: theme.spacing.lg, paddingTop: 10, maxHeight: '82%',
    shadowColor: '#000', shadowOffset: { width: 0, height: -4 }, shadowOpacity: 0.12, shadowRadius: 20, elevation: 24,
  },
  handle: { width: 42, height: 4, borderRadius: 2, backgroundColor: theme.colors.borderStrong, alignSelf: 'center', marginBottom: 12 },
  headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  headerIcon: { width: 42, height: 42, borderRadius: 21, backgroundColor: theme.colors.primarySoft, alignItems: 'center', justifyContent: 'center' },
  closeBtn: { padding: 4 },
  title: { fontFamily: theme.fonts.bold, fontSize: 22, color: theme.colors.textPrimary, marginTop: 12 },
  subtitle: { fontFamily: theme.fonts.regular, fontSize: theme.fontSize.sm, color: theme.colors.textSecondary, marginTop: 4, marginBottom: 16 },
  card: {
    flexDirection: 'row', alignItems: 'center',
    backgroundColor: theme.colors.background, borderRadius: theme.radii.md,
    padding: theme.spacing.lg, marginBottom: 10,
    borderWidth: 1, borderColor: theme.colors.border,
  },
  cardSelected: { borderColor: theme.colors.primary, backgroundColor: theme.colors.primarySoft },
  cardBody: { flex: 1 },
  cardName: { fontFamily: theme.fonts.semibold, fontSize: theme.fontSize.md, color: theme.colors.textPrimary },
  cardCode: { fontFamily: theme.fonts.regular, fontSize: theme.fontSize.xs, color: theme.colors.textMuted, marginTop: 2 },
  radio: { width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: theme.colors.borderStrong, alignItems: 'center', justifyContent: 'center' },
  radioOn: { backgroundColor: theme.colors.primary, borderColor: theme.colors.primary },
  emptyText: { fontFamily: theme.fonts.regular, fontSize: theme.fontSize.sm, color: theme.colors.textMuted, textAlign: 'center', paddingVertical: 20 },
  errorWrap: { alignItems: 'center', paddingVertical: 24 },
  errorText: { fontFamily: theme.fonts.medium, fontSize: theme.fontSize.md, color: theme.colors.textSecondary, marginBottom: 12 },
  retryBtn: { backgroundColor: theme.colors.primary, paddingHorizontal: 28, paddingVertical: 11, borderRadius: theme.radii.pill },
  retryText: { fontFamily: theme.fonts.bold, fontSize: theme.fontSize.md, color: '#fff' },
  skipText: { fontFamily: theme.fonts.medium, fontSize: theme.fontSize.sm, color: theme.colors.textMuted },
});
