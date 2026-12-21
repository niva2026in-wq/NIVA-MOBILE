/**
 * Customer authentication service.
 *
 * Thin orchestration layer over the shared Supabase auth + profile APIs. It is
 * the ONLY place in the customer app that turns Supabase credentials into a
 * persisted CustomerSession, so there is no duplicate auth logic scattered
 * across screens (one of the Phase 2 rules).
 *
 * Model (mirrors the web frontend, see NIVA-Frontend/src/pages/CustomerLogin.js
 * and utils/customerProfile.js):
 *   • Auth      → Supabase (email/password + Google OAuth), real user accounts.
 *   • Profile   → `customers` table via the protected backend endpoints, which
 *                 derive ownership from the JWT. Created on first login.
 *   • Sessions  → persisted manually in expo-secure-store; refreshed explicitly
 *                 (no Supabase auto-refresh), identical to the partner app.
 */
import { Platform } from 'react-native';
import * as Linking from 'expo-linking';
import {
  customerAuthApi,
  customerApi,
  saveCustomerSession,
  loadCustomerSession,
  clearSession,
} from '@niva/shared';
import type { Customer, CustomerSession } from '@niva/shared';

// expo-web-browser is a native module only available in development builds,
// not in Expo Go. Guard the import so a missing native module doesn't crash
// the whole app — Google OAuth simply won't work in Expo Go.
let WebBrowser: typeof import('expo-web-browser') | null = null;
try {
  WebBrowser = require('expo-web-browser');
  WebBrowser?.maybeCompleteAuthSession?.();
} catch {
  if (__DEV__) console.warn('[Auth] expo-web-browser native module not found — Google sign-in disabled. Use a dev build to enable it.');
}

/** Profile completeness — requires name, valid Indian phone, and university.
 *
 * Gender is intentionally NOT required for routing. The `gender` column was
 * added in migration 034 which may not yet be applied on all environments.
 * Requiring gender would permanently block every existing customer from the
 * app until the migration runs. Gender can be set via Edit Profile.
 *
 * ONE authoritative check — used by login, register, session-restore, and
 * app/index.tsx. Any temporary API error that returns a Customer without
 * phone/college must NOT be misread as "incomplete profile"; callers must
 * distinguish network errors from genuine incompleteness.
 */
export function isProfileComplete(c: Customer | null | undefined): boolean {
  if (!c) return false;
  const name  = (c.name  || '').trim();
  const email = (c.email || '').trim();
  const phone = String(c.phone || '').trim();
  if (!name || !email) return false;
  // Phone: exactly 10 digits, starting with 6–9 (Indian mobile)
  if (!/^[6-9]\d{9}$/.test(phone)) return false;
  // University: prefer authoritative college_id; fall back to free-text college
  const hasCollege = !!c.college_id || (!!c.college && c.college !== 'Select your university');
  if (!hasCollege) return false;
  return true;
}

interface SupabaseAuthResult {
  session: { access_token: string; refresh_token: string } | null;
  user: { id: string; email?: string | null; user_metadata?: Record<string, any> | null } | null;
}

/**
 * Turn a Supabase auth result into a persisted CustomerSession, fetching the
 * customer profile and creating it on first login if it does not exist yet.
 * The returned profile may be incomplete — callers route to profile completion
 * using isProfileComplete().
 */
async function buildSession(auth: SupabaseAuthResult): Promise<CustomerSession> {
  const token = auth.session?.access_token;
  const refreshToken = auth.session?.refresh_token;
  const user = auth.user;
  if (!token || !user?.id) {
    throw new Error('No active session. If you just signed up, confirm your email first.');
  }

  let customer: Customer | null = null;

  // Try to read the existing profile. A 401 here is fatal (bad token), but a
  // null `data` simply means "no record yet" → create it.
  const res = await customerApi.getProfile(user.id, token);
  customer = res.data;

  if (!customer) {
    const email = user.email ?? '';
    const name = user.user_metadata?.full_name || (email ? email.split('@')[0] : 'User');
    const created = await customerApi.upsertProfile({ id: user.id, name, email }, token);
    if (!created.data) {
      // Upsert returned no data — this is an unrecoverable error. Do NOT use a
      // phantom in-memory customer: subsequent updateProfile calls would target
      // a row that doesn't exist in the DB, producing "Cannot coerce" errors.
      throw new Error(
        (created as any)?.error?.message
          ?? 'Could not create your profile. Please check your connection and try again.'
      );
    }
    customer = created.data;
  }

  // Apply any profile data that was stashed locally during the email-confirmation
  // signup flow (name, phone, gender, college_id entered before email was confirmed).
  const { popPendingProfile } = await import('./profilePrefs');
  const pending = await popPendingProfile(customer.email).catch(() => null);
  if (pending) {
    const patch: Record<string, string> = {};
    if (pending.name && !customer.name)         patch.name = pending.name;
    if (pending.phone && !customer.phone)        patch.phone = pending.phone;
    if (pending.gender && !customer.gender)      patch.gender = pending.gender;
    if (pending.college_id && !customer.college_id) {
      patch.college_id = pending.college_id;
      if (pending.college) patch.college = pending.college;
    }
    if (Object.keys(patch).length > 0) {
      try {
        const updated = await customerApi.updateProfile(user.id, patch, token);
        if (updated.data) customer = updated.data;
      } catch { /* non-critical; user will be prompted in complete-profile */ }
    }
  }

  const session: CustomerSession = {
    token,
    refreshToken: refreshToken ?? undefined,
    customer,
    role: 'customer',
  };
  await saveCustomerSession(session);
  return session;
}

/** Email + password sign-in. Throws a user-friendly Error on failure. */
export async function signInWithEmail(email: string, password: string): Promise<CustomerSession> {
  const data = await customerAuthApi.signIn(email, password);
  return buildSession(data as SupabaseAuthResult);
}

export interface RegisterResult {
  session: CustomerSession | null;
  /**
   * True when Supabase "Confirm email" is ON and signUp returned no session.
   * The user must check their inbox and log in after clicking the link.
   * This disappears once you disable Confirm Email in the Supabase dashboard.
   */
  needsEmailConfirmation: boolean;
  /**
   * True when this email is already registered with NIVA.
   * Detection: Supabase returns a fake success with user.identities = []
   * when the email exists, regardless of the confirmation setting.
   */
  emailAlreadyExists: boolean;
}

/**
 * Email + password registration.
 *
 * Email-already-exists detection:
 *   Supabase intentionally does not error on a duplicate-email signUp to prevent
 *   email enumeration. Instead, it returns `{ user: { identities: [] }, session: null }`.
 *   An empty `identities` array means no NEW identity was created — the email is taken.
 *   This works whether "Confirm Email" is ON or OFF.
 *
 * Email-confirmation required:
 *   When "Confirm Email" is ON (Supabase dashboard → Authentication → Email Settings),
 *   signUp for a genuinely new email returns `{ user: { identities: [...] }, session: null }`.
 *   The user must confirm before a session is issued.
 *   To allow immediate sign-up without email confirmation, disable that setting.
 */
export async function registerWithEmail(email: string, password: string): Promise<RegisterResult> {
  const raw = (await customerAuthApi.signUp(email, password)) as SupabaseAuthResult & {
    user?: { identities?: unknown[] } | null;
  };

  // Existing-email detection: Supabase's "fake success" always returns an empty identities array.
  const identities = Array.isArray((raw.user as any)?.identities) ? (raw.user as any).identities : null;
  if (raw.user != null && identities !== null && identities.length === 0) {
    return { session: null, needsEmailConfirmation: false, emailAlreadyExists: true };
  }

  // No session → email confirmation is required (Supabase project setting)
  if (!raw.session?.access_token) {
    return { session: null, needsEmailConfirmation: true, emailAlreadyExists: false };
  }

  // Immediate session → registration succeeded (confirmation is OFF)
  const session = await buildSession(raw);
  return { session, needsEmailConfirmation: false, emailAlreadyExists: false };
}

/**
 * Google OAuth via an in-app browser + deep-link callback.
 *
 * REQUIRES (Supabase dashboard → Authentication → URL Configuration):
 *   • the redirect URL printed below (niva://auth-callback in a release build)
 *     added to the allow-list, and
 *   • the Google provider enabled (already configured for the web app).
 *
 * Uses the implicit flow (set on customerSupabaseClient), so the tokens arrive
 * in the callback URL fragment and we hand them straight to setSession.
 */
export async function signInWithGoogle(): Promise<CustomerSession> {
  // In a standalone/release build this resolves to `niva://auth-callback`.
  // This EXACT string must be in the Supabase dashboard allow-list
  // (Authentication → URL Configuration → Redirect URLs). If it is not,
  // Supabase ignores redirectTo and falls back to the Site URL (the website) —
  // which is the "Google sign-in opens the website" bug.
  // On the web there is no custom-tab / deep-link model. The redirect must be
  // an http(s) URL on this site; Supabase returns the tokens in the fragment
  // and app/auth-callback.tsx parses them on the way back. The exact URL below
  // must be allow-listed in Supabase (Authentication → URL Configuration).
  const redirectTo =
    Platform.OS === 'web' && typeof window !== 'undefined'
      ? `${window.location.origin}/auth-callback`
      : Linking.createURL('auth-callback');
  if (__DEV__) console.log('[GoogleAuth] redirectTo =', redirectTo);

  const authUrl = await customerAuthApi.getOAuthUrl(redirectTo);

  // Web: navigate the whole tab to Google. The browser returns to
  // `${origin}/auth-callback#access_token=...`, which auth-callback.tsx reads
  // via Linking.getInitialURL() → completeOAuthCallback(). A popup/custom-tab
  // flow is deliberately avoided because popups are commonly blocked.
  if (Platform.OS === 'web') {
    if (typeof window !== 'undefined') window.location.assign(authUrl);
    // The tab is navigating away — keep the caller in its loading state.
    return new Promise<CustomerSession>(() => {});
  }

  if (!WebBrowser) {
    throw new Error('Google sign-in requires a development build. Email/password login works in Expo Go.');
  }
  const result = await WebBrowser.openAuthSessionAsync(authUrl, redirectTo);

  // Preferred path: the in-app browser handed us the redirect URL directly.
  if (result.type === 'success' && result.url) {
    return completeOAuthCallback(result.url);
  }

  // Otherwise the OS may have delivered the `niva://auth-callback` redirect to
  // the running app as a deep link (handled by app/auth-callback.tsx) instead of
  // resolving here. Give that path a moment to persist the session before giving
  // up — this is what previously surfaced as "No callback URL received".
  if (result.type === 'cancel' || result.type === 'dismiss') {
    const viaDeepLink = await waitForPersistedSession(4000);
    if (viaDeepLink) return viaDeepLink;
  }

  // Genuinely cancelled, or Supabase redirected to the website (allow-list miss)
  // and the user closed the tab without returning to the app.
  throw new Error('Google sign-in was cancelled.');
}

/**
 * Parse tokens/code from an OAuth redirect URL (fragment or query).
 * Parsed by hand rather than via URLSearchParams — React Native's polyfill is
 * incomplete and `.get()` is not reliable across versions.
 */
function parseAuthCallback(url: string): {
  accessToken?: string;
  refreshToken?: string;
  code?: string;
  error?: string;
  errorDescription?: string;
} {
  const params: Record<string, string> = {};
  const hashIndex = url.indexOf('#');
  const queryIndex = url.indexOf('?');

  const collect = (segment: string) => {
    for (const pair of segment.split('&')) {
      if (!pair) continue;
      const eq = pair.indexOf('=');
      const key = eq === -1 ? pair : pair.slice(0, eq);
      const val = eq === -1 ? '' : pair.slice(eq + 1);
      try {
        params[decodeURIComponent(key)] = decodeURIComponent(val.replace(/\+/g, ' '));
      } catch {
        params[key] = val;
      }
    }
  };

  // Fragment (implicit flow): niva://auth-callback#access_token=...&refresh_token=...
  if (hashIndex !== -1) collect(url.slice(hashIndex + 1));
  // Query (PKCE fallback): niva://auth-callback?code=...
  if (queryIndex !== -1) {
    const end = hashIndex === -1 ? url.length : hashIndex;
    collect(url.slice(queryIndex + 1, end));
  }

  return {
    accessToken: params['access_token'] || undefined,
    refreshToken: params['refresh_token'] || undefined,
    code: params['code'] || undefined,
    error: params['error'] || undefined,
    errorDescription: params['error_description'] || undefined,
  };
}

// ── OAuth callback completion (shared by BOTH entry points) ──────────────────
// A Google redirect can reach the app two ways:
//   (a) WebBrowser.openAuthSessionAsync resolves with the redirect URL directly
//       (the in-app-browser path, below in signInWithGoogle), or
//   (b) the OS routes the `niva://auth-callback` deep link to the already-running
//       app and expo-router opens app/auth-callback.tsx.
// Both now funnel through completeOAuthCallback so the callback is parsed into a
// session in exactly ONE place and processed only once (no duplicate handling).
const _claimedCallbacks = new Set<string>();

function claimOAuthCallback(key?: string): boolean {
  const k = (key || '').trim();
  if (!k) return true; // nothing to dedupe on → allow
  if (_claimedCallbacks.has(k)) return false;
  _claimedCallbacks.add(k);
  if (_claimedCallbacks.size > 16) {
    const first = _claimedCallbacks.values().next().value;
    if (first) _claimedCallbacks.delete(first);
  }
  return true;
}

/** Poll secure storage briefly for a session persisted by the other path. */
async function waitForPersistedSession(timeoutMs = 2500): Promise<CustomerSession | null> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const s = await loadCustomerSession().catch(() => null);
    if (s?.token) return s;
    await new Promise((r) => setTimeout(r, 120));
  }
  return null;
}

/**
 * Turn an OAuth redirect URL into a persisted CustomerSession. Safe to call from
 * either completion path: the first caller for a given callback builds the
 * session; a concurrent second caller reuses the persisted result instead of
 * processing the same tokens twice. buildSession() persists the session.
 */
export async function completeOAuthCallback(url: string): Promise<CustomerSession> {
  const { accessToken, refreshToken, code, error, errorDescription } = parseAuthCallback(url);

  if (error) {
    throw new Error(errorDescription || error || 'Google sign-in was cancelled.');
  }
  if (!accessToken && !code) {
    // Reached the app but with no tokens/code — almost always a Supabase
    // redirect-allow-list miss ("niva://auth-callback" not allow-listed).
    throw new Error(
      'Google sign-in did not return a session. Ensure "niva://auth-callback" is added to the Supabase redirect allow-list.',
    );
  }

  const key = accessToken || code;
  if (!claimOAuthCallback(key)) {
    // The other path is already completing this exact callback — reuse its result.
    const existing = await waitForPersistedSession();
    if (existing) return existing;
    // Claim-holder evidently failed to persist — fall through and complete it here.
  }

  let authData: SupabaseAuthResult;
  if (accessToken && refreshToken) {
    // Implicit flow — tokens arrive in the URL fragment.
    authData = (await customerAuthApi.setSession(accessToken, refreshToken)) as SupabaseAuthResult;
  } else if (code) {
    // PKCE flow — exchange the authorization code for a session.
    authData = (await customerAuthApi.exchangeCodeForSession(code)) as SupabaseAuthResult;
  } else {
    // access_token without refresh_token — setSession needs both; treat as a retryable failure.
    throw new Error('Google sign-in returned an incomplete session. Please try again.');
  }

  return buildSession(authData); // persists via saveCustomerSession
}

/**
 * Restore and validate a persisted session at cold start.
 *
 * Strategy (mirrors the partner app):
 *   a) No stored session         → null (unauthenticated).
 *   b) getProfile succeeds        → authenticated (refresh the cached profile).
 *   c) getProfile 401             → access token expired AND the API layer's
 *      transparent refresh also failed → refresh token dead → clear → null.
 *   d) Non-401 (network/5xx)      → keep the cached session optimistically so a
 *      temporary connectivity loss never logs the customer out.
 */
export async function restoreSession(): Promise<CustomerSession | null> {
  const stored = await loadCustomerSession();
  if (!stored) return null;

  try {
    const res = await customerApi.getProfile(stored.customer.id, stored.token);
    // getProfile may have triggered a transparent refresh — re-read the latest
    // persisted tokens so we keep the freshest access token.
    const latest = (await loadCustomerSession()) ?? stored;
    const session: CustomerSession = {
      ...latest,
      customer: res.data ?? latest.customer,
    };
    await saveCustomerSession(session).catch(() => {});
    return session;
  } catch (e: any) {
    if (e?.status === 401) {
      await clearSession();
      return null;
    }
    // Temporary failure — stay logged in with the cached session.
    return stored;
  }
}

/** Sign out: best-effort Supabase sign-out + local secure-store clear. */
export async function logout(): Promise<void> {
  // Deactivate THIS device's push token before signing out, while the access
  // token is still valid. Without this, the customer_device_tokens row stays
  // active mapped to the previous customer, so this device could still receive
  // their order / broadcast notifications after logout or account switch.
  // Non-fatal: push cleanup must never block logout.
  try {
    const stored = await loadCustomerSession();
    if (stored?.token) {
      const { teardownCustomerPush } = await import('./pushNotifications');
      await teardownCustomerPush(stored.token);
    }
  } catch { /* ignore — proceed with sign-out regardless */ }

  await customerAuthApi.signOut();
  await clearSession();
}

/** Send a Supabase password-reset email to the given address. */
export async function requestPasswordReset(email: string): Promise<void> {
  await customerAuthApi.resetPassword(email);
}

/**
 * Route helper: after any auth event, navigate to either the home tabs or the
 * profile-completion screen depending on what the customer has filled in.
 * Import this in login, register and auth-callback to keep routing consistent.
 */
export function routeAfterAuth(customer: import('@niva/shared').Customer | null): void {
  const { router } = require('expo-router') as typeof import('expo-router');
  if (!customer || !isProfileComplete(customer)) {
    router.replace('/complete-profile' as any);
  } else {
    router.replace('/(tabs)');
  }
}
