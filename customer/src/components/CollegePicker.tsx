/**
 * CollegePicker — a form-level bottom sheet for choosing a university.
 *
 * Returns the selection via `onSelect({ id, name })` without saving to the
 * backend — the caller's form submit handles saving. Universities are fetched
 * from `/api/colleges` (admin-managed, not hardcoded).
 */
import React, { useEffect, useRef, useState } from 'react';
import {
  Modal, View, Text, TouchableOpacity, ActivityIndicator,
  StyleSheet, Animated, Easing, ScrollView,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { theme } from '../theme';
import { collegesApi } from '../services/nivaApi';

interface College { id: string; name: string; code?: string }

interface Props {
  visible: boolean;
  onClose: () => void;
  onSelect: (college: College) => void;
  selectedId?: string | null;
}

export function CollegePicker({ visible, onClose, onSelect, selectedId }: Props) {
  const insets = useSafeAreaInsets();
  const [colleges, setColleges] = useState<College[]>([]);
  const [loading, setLoading] = useState(false);
  const anim = useRef(new Animated.Value(0)).current;
  const [rendered, setRendered] = useState(visible);

  useEffect(() => {
    if (visible) {
      setRendered(true);
      Animated.timing(anim, { toValue: 1, duration: 240, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
    } else if (rendered) {
      Animated.timing(anim, { toValue: 0, duration: 180, easing: Easing.in(Easing.cubic), useNativeDriver: true })
        .start(({ finished }) => { if (finished) setRendered(false); });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  useEffect(() => {
    if (!visible) return;
    setLoading(true);
    collegesApi.list()
      .then((list) => setColleges(list as College[]))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [visible]);

  if (!rendered) return null;

  const translateY = anim.interpolate({ inputRange: [0, 1], outputRange: [400, 0] });

  return (
    <Modal visible transparent animationType="none" statusBarTranslucent onRequestClose={onClose}>
      {/* backdrop */}
      <Animated.View style={[s.backdrop, { opacity: anim }]}>
        <TouchableOpacity style={{ flex: 1 }} activeOpacity={1} onPress={onClose} />
      </Animated.View>

      <Animated.View style={[s.sheet, { paddingBottom: Math.max(insets.bottom, 16), transform: [{ translateY }] }]}>
        <View style={s.handle} />
        <View style={s.headerRow}>
          <Text style={s.title}>Choose your university</Text>
          <TouchableOpacity onPress={onClose} hitSlop={10}>
            <Ionicons name="close" size={22} color={theme.colors.textMuted} />
          </TouchableOpacity>
        </View>

        {loading ? (
          <ActivityIndicator color={theme.colors.primary} style={{ marginVertical: 32 }} />
        ) : (
          <ScrollView showsVerticalScrollIndicator={false} style={{ maxHeight: 320 }}>
            {colleges.map((c) => {
              const selected = c.id === selectedId;
              return (
                <TouchableOpacity
                  key={c.id}
                  style={[s.row, selected && s.rowSelected]}
                  onPress={() => { onSelect(c); onClose(); }}
                  activeOpacity={0.75}
                >
                  <View style={s.rowBody}>
                    <Text style={[s.collegeName, selected && s.collegeNameSelected]}>{c.name}</Text>
                    {c.code ? <Text style={s.collegeCode}>{c.code}</Text> : null}
                  </View>
                  <View style={[s.radio, selected && s.radioOn]}>
                    {selected && <Ionicons name="checkmark" size={13} color="#fff" />}
                  </View>
                </TouchableOpacity>
              );
            })}
            {colleges.length === 0 && (
              <Text style={s.empty}>No universities available right now.</Text>
            )}
          </ScrollView>
        )}
      </Animated.View>
    </Modal>
  );
}

const s = StyleSheet.create({
  backdrop: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(16,18,20,0.52)' },
  sheet: {
    position: 'absolute', left: 0, right: 0, bottom: 0,
    backgroundColor: theme.colors.surface,
    borderTopLeftRadius: 28, borderTopRightRadius: 28,
    paddingHorizontal: theme.spacing.lg, paddingTop: 10,
    shadowColor: '#000', shadowOffset: { width: 0, height: -4 }, shadowOpacity: 0.1, shadowRadius: 16, elevation: 20,
  },
  handle: { width: 42, height: 4, borderRadius: 2, backgroundColor: theme.colors.borderStrong, alignSelf: 'center', marginBottom: 14 },
  headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 },
  title: { fontFamily: theme.fonts.bold, fontSize: 18, color: theme.colors.textPrimary },
  row: {
    flexDirection: 'row', alignItems: 'center',
    padding: theme.spacing.lg, marginBottom: 8,
    borderRadius: theme.radii.md, borderWidth: 1.5, borderColor: theme.colors.border,
    backgroundColor: theme.colors.background,
  },
  rowSelected: { borderColor: theme.colors.ink, backgroundColor: theme.colors.gray.gray100 },
  rowBody: { flex: 1 },
  collegeName: { fontFamily: theme.fonts.semibold, fontSize: theme.fontSize.md, color: theme.colors.textPrimary },
  collegeNameSelected: { color: theme.colors.ink },
  collegeCode: { fontFamily: theme.fonts.regular, fontSize: theme.fontSize.xs, color: theme.colors.textMuted, marginTop: 2 },
  radio: { width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: theme.colors.borderStrong, alignItems: 'center', justifyContent: 'center' },
  radioOn: { backgroundColor: theme.colors.ink, borderColor: theme.colors.ink },
  empty: { fontFamily: theme.fonts.regular, fontSize: theme.fontSize.sm, color: theme.colors.textMuted, textAlign: 'center', paddingVertical: 24 },
});
