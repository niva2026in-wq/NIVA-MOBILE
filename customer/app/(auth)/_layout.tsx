/**
 * Auth layout guard.
 *
 * Prevents authenticated customers from ever landing on the login/register
 * screens. If the app opens to a stale auth route (e.g. Android restoring
 * the previous back-stack), or if a navigation event erroneously targets
 * the auth group while a session exists, this guard immediately redirects
 * to the main tabs.
 *
 * During session-restore ('loading') we render the screens normally —
 * the _layout.tsx loading overlay covers everything, so there is no flash.
 * We only redirect AFTER the restore has confirmed a valid session.
 */
import { Redirect, Stack } from 'expo-router';
import { theme } from '../../src/theme';
import { useCustomerStore } from '../../src/services/customerStore';

export default function AuthLayout() {
  const { authState, session } = useCustomerStore();

  // ── Guard: authenticated users never see auth screens ──────────────────
  // authState === 'loading'  → session restore in progress; don't redirect
  //                            (the loading overlay in _layout.tsx is visible)
  // authState === 'authenticated' → valid session; go to Home
  if (authState === 'authenticated' && session) {
    return <Redirect href="/(tabs)" />;
  }

  return (
    <Stack
      screenOptions={{
        headerShown: false,
        contentStyle: { backgroundColor: theme.colors.background },
      }}
    >
      <Stack.Screen name="login" />
      <Stack.Screen name="register" />
    </Stack>
  );
}
