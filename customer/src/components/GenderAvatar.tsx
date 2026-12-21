/**
 * GenderAvatar — shows the NIVA male or female avatar for binary selections;
 * a neutral black circle with a person icon for 'other', 'prefer_not_to_say',
 * or unknown.
 */
import React from 'react';
import { View, Image, StyleSheet, type StyleProp, type ViewStyle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { theme } from '../theme';
import type { Gender } from '../services/profilePrefs';

const MALE   = require('../../assets/NIVA-MALE-AVATAR.png');
const FEMALE = require('../../assets/NIVA-FEMALE-AVATAR.jpg');

export function GenderAvatar({
  gender, size = 44, style,
}: {
  gender?: Gender | string | null;
  size?: number;
  style?: StyleProp<ViewStyle>;
}) {
  const radius = size / 2;
  const base = { width: size, height: size, borderRadius: radius } as const;

  if (gender === 'male') {
    return (
      <Image
        source={MALE}
        style={[base, styles.img, style] as any}
        resizeMode="cover"
      />
    );
  }
  if (gender === 'female') {
    return (
      <Image
        source={FEMALE}
        style={[base, styles.img, style] as any}
        resizeMode="cover"
      />
    );
  }

  // 'other', 'prefer_not_to_say', null/undefined → neutral avatar
  return (
    <View style={[base, styles.fallback, style]}>
      <Ionicons name="person" size={size * 0.5} color="#fff" />
    </View>
  );
}

const styles = StyleSheet.create({
  img: { backgroundColor: theme.colors.backgroundAlt },
  fallback: { backgroundColor: theme.colors.ink, alignItems: 'center', justifyContent: 'center' },
});
