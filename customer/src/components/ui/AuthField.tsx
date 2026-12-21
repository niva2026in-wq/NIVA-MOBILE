/**
 * AuthField — icon-led input for Login / Sign-up screens.
 *
 * Key Android fixes:
 *   • No paddingVertical: 0  — that clips text on Android. We let the
 *     system calculate vertical padding from the height constraint on the
 *     wrapper instead.
 *   • textAlignVertical: 'center' — explicit centering for Android.
 *   • includeFontPadding: false  — removes the hidden top-padding Android
 *     adds for ascenders, which shifts text down inside a fixed-height wrap.
 *
 * Password eye toggle never clears the value or dismisses the keyboard
 * because it only sets `secureTextEntry`; the TextInput stays mounted.
 */
import React, { useState } from 'react';
import { View, TextInput, TouchableOpacity, StyleSheet, Platform, type TextInputProps } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { theme } from '../../theme';

type IconName = React.ComponentProps<typeof Ionicons>['name'];

interface Props extends TextInputProps {
  icon: IconName;
  secureToggle?: boolean;
}

export function AuthField({ icon, secureToggle, style: _ignored, ...rest }: Props) {
  const [hidden, setHidden] = useState(!!secureToggle);
  const [focused, setFocused] = useState(false);

  return (
    <View style={[s.wrap, focused && s.wrapFocused]}>
      <Ionicons
        name={icon}
        size={18}
        color={focused ? theme.colors.ink : theme.colors.textMuted}   // black on focus
      />
      <TextInput
        {...rest}
        secureTextEntry={secureToggle ? hidden : rest.secureTextEntry}
        placeholderTextColor={theme.colors.textMuted}
        onFocus={(e) => { setFocused(true); rest.onFocus?.(e); }}
        onBlur={(e)  => { setFocused(false); rest.onBlur?.(e); }}
        style={s.input}
        underlineColorAndroid="transparent"
        // Android: black cursor, clearly visible against white input bg
        cursorColor={theme.colors.ink}
      />
      {secureToggle && (
        <TouchableOpacity
          onPress={() => setHidden((h) => !h)}
          hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
        >
          <Ionicons
            name={hidden ? 'eye-off-outline' : 'eye-outline'}
            size={19}
            color={theme.colors.textMuted}
          />
        </TouchableOpacity>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  wrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    height: 52,
    paddingHorizontal: 15,
    borderRadius: 14,
    backgroundColor: theme.colors.gray.gray100,
    borderWidth: 1.5,
    borderColor: 'transparent',
  },
  wrapFocused: {
    borderColor: theme.colors.ink,       // black border on focus (B/W theme)
    backgroundColor: theme.colors.surface,
  },
  input: {
    flex: 1,
    // ── DO NOT set paddingVertical: 0 — it clips text on Android ──
    // Height is controlled by the wrapper's height: 52
    fontFamily: theme.fonts.medium,
    fontSize: theme.fontSize.md,
    color: theme.colors.textPrimary,
    textAlignVertical: 'center',
    // includeFontPadding is intentionally NOT set to false here.
    // New Architecture (Expo Go / Fabric) clips font ascenders when
    // includeFontPadding is false, causing the top of letters to be cut off.
    // The wrapper height (52) is tall enough to absorb the default padding.
  },
});
