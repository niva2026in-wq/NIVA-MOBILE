/**
 * OAuth Deep-Link Callback
 *
 * Handles the return from Google OAuth. When the user taps "Continue with
 * Google" in the NIVA app:
 *   1. expo-web-browser opens the Supabase OAuth URL in a Chrome Custom Tab.
 *   2. After authentication, Google/Supabase redirect to:
 *        niva://auth-callback#access_token=...   (implicit flow)
 *      or niva://auth-callback?code=...          (PKCE flow)
 *   3. On an already-running app the OS delivers this as a LIVE deep-link event
 *      (Linking 'url'); on a cold start it is the initial URL. We read it from
 *      BOTH sources — never from getInitialURL() alone, which is null while the
 *      app is already running and was the cause of the false
 *      "No callback URL received" error.
 *   4. completeOAuthCallback() parses the tokens, builds + persists the session
 *      (deduped so the in-app-browser path can't process the same callback
 *      twice), and we route to the intended destination.
 *
 * Supabase Dashboard setup (Authentication → URL Configuration → Redirect URLs):
 *   Add: niva://auth-callback
 *   Without it, Supabase ignores redirectTo and falls back to the Site URL
 *   (the website), which is a separate, previously-known failure mode.
 */
import React, { useEffect, useRef, useState } from 'react';
import { View, Text, ActivityIndicator, StyleSheet } from 'react-native';
import { router } from 'expo-router';
import * as Linking from 'expo-linking';
import { useCustomerStore } from '../src/services/customerStore';
import { completeOAuthCallback, routeAfterAuth } from '../src/services/customerAuth';
import { theme } from '../src/theme';

// A real OAuth callback URL carries tokens, a code, or an error — use this to
// ignore unrelated deep links that may hit this screen.
const isAuthCallbackUrl = (url: string) =>
  /access_token=|[?&#]code=|[?&#]error=/.test(url);

export default function AuthCallbackScreen() {
  const { setSession, setAuthState } = useCustomerStore();
  const [status, setStatus] = useState<'processing' | 'error'>('processing');
  const [errorMessage, setErrorMessage] = useState<string>('');
  const handled = useRef(false);

  useEffect(() => {
    let timeout: ReturnType<typeof setTimeout>;

    const process = async (url: string | null) => {
      if (handled.current || !url || !isAuthCallbackUrl(url)) return;
      handled.current = true;
      clearTimeout(timeout);
      try {
        const session = await completeOAuthCallback(url);
        setSession(session);
        setAuthState('authenticated');
        routeAfterAuth(session.customer);
      } catch (e: any) {
        console.error('[AuthCallback] Error:', e?.message ?? e);
        setErrorMessage(e?.message ?? 'Authentication failed. Please try again.');
        setStatus('error');
        setTimeout(() => router.replace('/(auth)/login'), 2500);
      }
    };

    // Warm app (the usual OAuth case): the redirect arrives as a live event.
    const sub = Linking.addEventListener('url', ({ url }) => { process(url); });
    // Cold start: the redirect is the launch URL.
    Linking.getInitialURL().then(process).catch(() => {});

    // Fail clearly if no callback URL ever arrives — never hang on the spinner.
    timeout = setTimeout(() => {
      if (!handled.current) {
        setErrorMessage('No callback URL received. Please try signing in again.');
        setStatus('error');
        setTimeout(() => router.replace('/(auth)/login'), 2500);
      }
    }, 8000);

    return () => { sub.remove(); clearTimeout(timeout); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <View style={s.container}>
      {status === 'processing' ? (
        <>
          <ActivityIndicator size="large" color={theme.colors.primary} />
          <Text style={s.text}>Completing sign-in…</Text>
        </>
      ) : (
        <>
          <Text style={s.errorIcon}>✕</Text>
          <Text style={s.errorText}>{errorMessage}</Text>
          <Text style={s.hint}>Redirecting to login…</Text>
        </>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: theme.colors.background,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 16,
    paddingHorizontal: 32,
  },
  text: {
    fontFamily: theme.fonts.medium,
    fontSize: theme.fontSize.md,
    color: theme.colors.textSecondary,
  },
  errorIcon: {
    fontSize: 40,
    color: theme.colors.error,
  },
  errorText: {
    fontFamily: theme.fonts.medium,
    fontSize: theme.fontSize.md,
    color: theme.colors.error,
    textAlign: 'center',
  },
  hint: {
    fontFamily: theme.fonts.regular,
    fontSize: theme.fontSize.sm,
    color: theme.colors.textMuted,
  },
});
