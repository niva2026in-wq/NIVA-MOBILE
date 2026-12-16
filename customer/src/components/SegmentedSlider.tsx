/**
 * SegmentedSlider — a black-and-white segmented control with a sliding pill.
 *
 * The selected segment is marked by a single black pill that slides smoothly
 * between positions (spring). Used for delivery type and delivery timing.
 *
 * Pass `disabledKeys` to prevent selection and visually grey out specific options.
 */
import React, { useEffect, useRef, useState } from 'react';
import { View, Text, Pressable, Animated, StyleSheet, LayoutChangeEvent } from 'react-native';
import { theme } from '../theme';

export interface SegOption<T extends string> {
  key: T;
  label: string;
}

export function SegmentedSlider<T extends string>({
  options,
  value,
  onChange,
  compact = false,
  disabledKeys = [],
}: {
  options: SegOption<T>[];
  value: T;
  onChange: (key: T) => void;
  /**
   * compact — reduces font size and vertical padding so three labels fit
   * on small screens without clipping. Use when there are ≥ 3 options.
   */
  compact?: boolean;
  /**
   * disabledKeys — option keys that cannot be selected. Tapping them is a no-op.
   * Disabled options are visually dimmed (opacity 0.4) so the customer can see
   * which options are currently unavailable without accidentally selecting them.
   */
  disabledKeys?: T[];
}) {
  const [width, setWidth] = useState(0);
  const anim = useRef(new Animated.Value(0)).current;
  const index = Math.max(0, options.findIndex((o) => o.key === value));
  const segW = width > 0 ? (width - 8) / options.length : 0;

  useEffect(() => {
    Animated.spring(anim, {
      toValue: index,
      useNativeDriver: true,
      tension: 70,
      friction: 11,
    }).start();
  }, [index, anim]);

  const onLayout = (e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width);

  const translateX = anim.interpolate({
    inputRange: options.map((_, i) => i),
    outputRange: options.map((_, i) => i * segW),
  });

  return (
    <View style={styles.track} onLayout={onLayout}>
      {width > 0 && (
        <Animated.View
          style={[styles.pill, { width: segW, transform: [{ translateX }] }]}
          pointerEvents="none"
        />
      )}
      {options.map((opt) => {
        const active = opt.key === value;
        const disabled = disabledKeys.includes(opt.key);
        return (
          <Pressable
            key={opt.key}
            style={[
              styles.segment,
              compact && styles.segmentCompact,
              disabled && styles.segmentDisabled,
            ]}
            onPress={() => { if (!disabled) onChange(opt.key); }}
            accessibilityRole="button"
            accessibilityState={{ selected: active, disabled }}
            accessibilityLabel={
              disabled
                ? `${opt.label} — unavailable`
                : opt.label
            }
          >
            <Text
              style={[
                styles.label,
                compact && styles.labelCompact,
                active && styles.labelActive,
                disabled && styles.labelDisabled,
              ]}
              numberOfLines={1}
            >
              {opt.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  track: {
    flexDirection: 'row',
    backgroundColor: '#F1F1F1',
    borderRadius: 999,
    padding: 4,
    position: 'relative',
  },
  pill: {
    position: 'absolute',
    top: 4,
    left: 4,
    bottom: 4,
    backgroundColor: '#1A1A1A',
    borderRadius: 999,
  },
  segment: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    zIndex: 1,
  },
  /** Compact variant — slightly less padding so three labels fit. */
  segmentCompact: {
    paddingVertical: 9,
  },
  /** Disabled variant — dimmed so the customer can see it is unavailable. */
  segmentDisabled: {
    opacity: 0.4,
  },
  label: {
    fontFamily: theme.fonts.semibold,
    fontSize: theme.fontSize.sm,
    color: theme.colors.textSecondary,
  },
  labelActive: { color: '#fff', fontFamily: theme.fonts.bold },
  /** Compact variant — 11 sp prevents clipping on 360 dp devices. */
  labelCompact: {
    fontSize: theme.fontSize.xs,
  },
  /** Disabled state — muted color (opacity is on the container, this is a belt-and-suspenders). */
  labelDisabled: {
    color: theme.colors.textMuted,
  },
});
