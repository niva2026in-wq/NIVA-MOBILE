/**
 * GlassTabBar — NIVA customer bottom navigation.
 *
 * Five primary sections, Orders in the centre with stronger emphasis:
 *   Home · Search · Orders · Wallet · Profile
 *
 * Design: a frosted-glass bar (expo-blur + a translucent white wash) anchored
 * to the bottom edge, with rounded top corners, a hairline top border and a
 * soft shadow. The centre Orders tab is an elevated circular button in NIVA
 * orange that lifts above the bar. Active tabs use NIVA orange, inactive tabs
 * use neutral grey.
 *
 * Behaviour mirrors React Navigation's default tab bar: it emits `tabPress`,
 * respects `preventDefault`, and only navigates when the tab isn't already
 * focused — so switching is instant, history stays correct, and a double tap
 * can't push a duplicate. Each tab screen stays mounted (expo-router Tabs),
 * preserving its scroll position and state.
 */
import React, { useCallback, useRef } from 'react';
import { View, Text, Pressable, StyleSheet, Platform, Animated } from 'react-native';
import { BlurView } from 'expo-blur';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { BottomTabBarProps } from '@react-navigation/bottom-tabs';
import { theme } from '../theme';

type IconName = React.ComponentProps<typeof Ionicons>['name'];

const ICONS: Record<string, { active: IconName; inactive: IconName }> = {
  index:   { active: 'home',        inactive: 'home-outline' },
  search:  { active: 'search',      inactive: 'search-outline' },
  orders:  { active: 'receipt',     inactive: 'receipt-outline' },
  wallet:  { active: 'wallet',      inactive: 'wallet-outline' },
  profile: { active: 'person',      inactive: 'person-outline' },
};

const BAR_HEIGHT = 60;
const CENTER = 'orders';

export function GlassTabBar({ state, descriptors, navigation }: BottomTabBarProps) {
  const insets = useSafeAreaInsets();
  const bottomPad = Math.max(insets.bottom, 10);

  return (
    <View style={[styles.wrap, { height: BAR_HEIGHT + bottomPad }]} pointerEvents="box-none">
      {/* Frosted glass surface (rounded top, clipped) */}
      <View style={[styles.surface, { height: BAR_HEIGHT + bottomPad }]}>
        <BlurView
          intensity={Platform.OS === 'android' ? 30 : 40}
          tint="light"
          style={StyleSheet.absoluteFill}
          experimentalBlurMethod="dimezisBlurView"
        />
        <View style={styles.wash} />
        <View style={styles.hairline} />
      </View>

      {/* Tab row */}
      <View style={[styles.row, { paddingBottom: bottomPad }]}>
        {state.routes.map((route, index) => {
          const { options } = descriptors[route.key];
          const label =
            typeof options.tabBarLabel === 'string'
              ? options.tabBarLabel
              : options.title ?? route.name;
          const focused = state.index === index;
          const isCenter = route.name === CENTER;

          const onPress = () => {
            const event = navigation.emit({
              type: 'tabPress',
              target: route.key,
              canPreventDefault: true,
            });
            if (!focused && !event.defaultPrevented) {
              navigation.navigate(route.name as never);
            }
          };

          const onLongPress = () => {
            navigation.emit({ type: 'tabLongPress', target: route.key });
          };

          if (isCenter) {
            return (
              <CenterTab
                key={route.key}
                focused={focused}
                label={label}
                onPress={onPress}
                onLongPress={onLongPress}
              />
            );
          }

          return (
            <Tab
              key={route.key}
              name={route.name}
              focused={focused}
              label={label}
              onPress={onPress}
              onLongPress={onLongPress}
            />
          );
        })}
      </View>
    </View>
  );
}

function Tab({
  name, focused, label, onPress, onLongPress,
}: {
  name: string; focused: boolean; label: string; onPress: () => void; onLongPress: () => void;
}) {
  const icon = ICONS[name] ?? { active: 'ellipse', inactive: 'ellipse-outline' };
  const color = focused ? theme.colors.primary : theme.colors.textMuted;
  return (
    <Pressable
      style={styles.item}
      onPress={onPress}
      onLongPress={onLongPress}
      android_ripple={{ color: theme.colors.primarySoft, borderless: true, radius: 28 }}
      accessibilityRole="button"
      accessibilityState={{ selected: focused }}
      accessibilityLabel={label}
      hitSlop={8}
    >
      <Ionicons name={focused ? icon.active : icon.inactive} size={23} color={color} />
      <Text style={[styles.label, { color }]} numberOfLines={1}>{label}</Text>
    </Pressable>
  );
}

function CenterTab({
  focused, label, onPress, onLongPress,
}: {
  focused: boolean; label: string; onPress: () => void; onLongPress: () => void;
}) {
  const scale = useRef(new Animated.Value(1)).current;
  const pressIn = useCallback(() => {
    Animated.spring(scale, { toValue: 0.9, useNativeDriver: true, speed: 50, bounciness: 0 }).start();
  }, [scale]);
  const pressOut = useCallback(() => {
    Animated.spring(scale, { toValue: 1, useNativeDriver: true, speed: 20, bounciness: 8 }).start();
  }, [scale]);

  return (
    <Pressable
      style={styles.centerItem}
      onPress={onPress}
      onPressIn={pressIn}
      onPressOut={pressOut}
      onLongPress={onLongPress}
      accessibilityRole="button"
      accessibilityState={{ selected: focused }}
      accessibilityLabel={label}
      hitSlop={8}
    >
      <Animated.View style={[styles.centerBtn, { transform: [{ scale }] }]}>
        <Ionicons name="receipt" size={24} color={theme.colors.white} />
      </Animated.View>
      <Text style={[styles.label, styles.centerLabel, focused && { color: theme.colors.primary }]} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    overflow: 'visible',
  },
  surface: {
    ...StyleSheet.absoluteFillObject,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    overflow: 'hidden',
    backgroundColor: Platform.OS === 'android' ? 'rgba(255,255,255,0.92)' : 'transparent',
    // Soft shadow above the bar
    shadowColor: '#202124',
    shadowOffset: { width: 0, height: -6 },
    shadowOpacity: 0.1,
    shadowRadius: 16,
    elevation: 24,
  },
  wash: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(255,255,255,0.72)',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
  },
  hairline: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(32,33,36,0.08)',
  },
  row: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    overflow: 'visible',
  },
  item: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
    height: BAR_HEIGHT,
  },
  label: {
    fontFamily: theme.fonts.semibold,
    fontSize: 10.5,
    letterSpacing: 0.1,
  },
  centerItem: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'flex-start',
  },
  centerBtn: {
    width: 54,
    height: 54,
    borderRadius: 27,
    backgroundColor: theme.colors.primary,   // '#1A1A1A' — black circle
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: -22,
    borderWidth: 4,
    borderColor: '#FFFFFF',                  // always white — matches the white tab bar surface
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.25,
    shadowRadius: 10,
    elevation: 10,
  },
  centerLabel: {
    marginTop: 4,
    color: theme.colors.textMuted,
  },
});
