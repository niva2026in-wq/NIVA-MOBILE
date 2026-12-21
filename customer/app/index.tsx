/**
 * Root entry point.
 *
 * Routing matrix:
 *   loading           → null (loading overlay in _layout.tsx is visible)
 *   unauthenticated   → /(tabs)  — guests browse freely; auth gated at checkout
 *   authenticated + complete profile → /(tabs)
 *   authenticated + genuinely incomplete profile → /complete-profile
 *
 * IMPORTANT: We NEVER redirect to /complete-profile while authState is
 * 'loading'. A session that hasn't finished restoring may have a stale
 * customer object missing phone/college — that is a LOADING state, not an
 * incomplete profile. Redirecting early would show complete-profile to users
 * who already have a valid profile.
 */
import { Redirect } from 'expo-router';
import { useCustomerStore } from '../src/services/customerStore';
import { isProfileComplete } from '../src/services/customerAuth';

export default function Index() {
  const { authState, session } = useCustomerStore();

  // Still restoring the session — the loading overlay is visible.
  // Do NOT evaluate profile completeness with a potentially stale session.
  if (authState === 'loading') return null;

  // Guests browse freely; authentication is only required at checkout.
  if (authState === 'unauthenticated' || !session) {
    return <Redirect href="/(tabs)" />;
  }

  // Authenticated — check if the profile has the minimum required fields.
  // isProfileComplete checks name, phone, college only.
  // Gender is NOT required here (migration 034 may not be applied yet).
  if (!isProfileComplete(session.customer)) {
    return <Redirect href="/complete-profile" />;
  }

  return <Redirect href="/(tabs)" />;
}
