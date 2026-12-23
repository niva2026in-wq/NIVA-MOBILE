/**
 * Push Notification Service — NIVA Customer App
 *
 * Expo Go removed Android push notification support in recent versions.
 * Every public function in this file gracefully no-ops when running in
 * Expo Go so the app works normally during development without crashing.
 *
 * Push notifications work correctly in:
 *   - Development builds  (`npx expo run:android`)
 *   - EAS production builds
 *
 * Architecture:
 *   Customer app → Expo Push Service → FCM (Android) / APNs (iOS) → device
 */

import Constants from 'expo-constants';
import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { API_BASE_URL } from '@niva/shared';

// Local key for the Expo push token registered by THIS device. Persisted so
// logout can deactivate exactly this device's token (see teardownCustomerPush).
const DEVICE_TOKEN_KEY = 'niva_customer_push_token';

// ─── Expo Go detection ────────────────────────────────────────────────────────

/**
 * Returns true when running inside Expo Go.
 * In Expo Go, push-notification APIs are unavailable — all functions below
 * return early silently so the rest of the app keeps working.
 *
 * `appOwnership === 'expo'` is the classic check, but it is deprecated and can
 * be undefined on SDK 50+. `executionEnvironment === 'storeClient'` is the
 * forward-compatible signal for Expo Go, so we treat either as Expo Go.
 */
function isExpoGo(): boolean {
  return (
    Constants.appOwnership === 'expo' ||
    (Constants as any).executionEnvironment === 'storeClient'
  );
}

// ─── Lazy Notifications import ────────────────────────────────────────────────
// expo-notifications throws at import time in Expo Go.
// We import it lazily (only when we know we're not in Expo Go) to avoid
// the module-level crash that blocked the app from rendering.

let _Notifications: typeof import('expo-notifications') | null = null;

function getNotifications(): typeof import('expo-notifications') | null {
  // Web has no FCM/APNs device push in this build — never load the native
  // module in a browser. Every public function funnels through here, so this
  // single guard makes the whole push layer a safe no-op on web.
  if (Platform.OS === 'web') return null;
  if (isExpoGo()) return null;
  if (_Notifications) return _Notifications;
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    _Notifications = require('expo-notifications');
    return _Notifications;
  } catch {
    return null;
  }
}

// ─── Foreground notification handler ─────────────────────────────────────────
/**
 * Configure how notifications appear while the app is in the foreground.
 * Must be called once early in the app lifecycle — but only outside Expo Go.
 * Safe to call multiple times (expo-notifications ignores repeated calls).
 */
export function configureForegroundHandler(): void {
  const N = getNotifications();
  if (!N) return;
  N.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList:   true,
      shouldPlaySound:  true,
      shouldSetBadge:   true,
    }),
  });
}

// ─── Android notification channel ────────────────────────────────────────────

export async function setupNotificationChannel(): Promise<void> {
  const N = getNotifications();
  if (!N || Platform.OS !== 'android') return;
  await N.setNotificationChannelAsync('niva_orders', {
    name:             'Order Updates',
    importance:       N.AndroidImportance.HIGH,
    vibrationPattern: [0, 250, 250, 250],
    lightColor:       '#F47738',
    sound:            'default',
    description:      'Notifications about your NIVA order status',
  });
}

// ─── Permission request ───────────────────────────────────────────────────────

export async function requestNotificationPermission(): Promise<'granted' | 'denied' | 'undecided'> {
  const N = getNotifications();
  if (!N) return 'denied'; // Expo Go — treat as denied, app works without push

  const { status: existing } = await N.getPermissionsAsync();
  if (existing === 'granted') return 'granted';
  if (existing === 'denied')  return 'denied';

  const { status: requested } = await N.requestPermissionsAsync();
  if (requested === 'granted') return 'granted';
  if (requested === 'denied')  return 'denied';
  return 'undecided';
}

// ─── Token retrieval ──────────────────────────────────────────────────────────

/**
 * Get the native FCM device registration token for this Android device.
 *
 * We use getDevicePushTokenAsync() (native FCM token) instead of
 * getExpoPushTokenAsync() (Expo Push Service token) because:
 *   - The Expo Push Service requires FCM Legacy server key (deprecated/disabled)
 *     or FCM V1 service account uploaded to EAS (plan-restricted).
 *   - The NIVA backend already has the Firebase service account for niva-93f96
 *     and sends notifications directly via FCM V1 for restaurant/partner apps.
 *   - Using the native FCM token lets the backend send directly via FCM V1
 *     with the same service account, bypassing Expo Push Service entirely.
 *
 * The token is a standard FCM registration token (long opaque string, NOT
 * starting with ExponentPushToken).
 */
export async function getExpoPushToken(): Promise<string | null> {
  const N = getNotifications();
  if (!N) return null;
  try {
    const { data: token } = await N.getDevicePushTokenAsync();
    return (token as string) ?? null;
  } catch (err: any) {
    const msg = String(err?.message ?? err);
    console.error('[PushNotifications] getDevicePushToken error:', msg);
    return null;
  }
}

// ─── Notification response listener ──────────────────────────────────────────

type Subscription = { remove: () => void } | null;

/**
 * Subscribe to notification taps (foreground + background launch).
 * Returns a subscription object with a `.remove()` method, or null in Expo Go.
 */
export function addNotificationResponseListener(
  handler: (data: Record<string, any>) => void
): Subscription {
  const N = getNotifications();
  if (!N) return null;

  const sub = N.addNotificationResponseReceivedListener((response) => {
    const data = response.notification.request.content.data as Record<string, any>;
    handler(data);
  });
  return sub;
}

/**
 * Check if the app was launched by tapping a notification (killed-state tap).
 * Calls `handler` with the notification data if one exists.
 */
export async function handleLastNotificationResponse(
  handler: (data: Record<string, any>) => void
): Promise<void> {
  const N = getNotifications();
  if (!N) return;
  try {
    const response = await N.getLastNotificationResponseAsync();
    if (!response) return;
    const data = response.notification.request.content.data as Record<string, any>;
    handler(data);
  } catch {}
}

// ─── Token registration with backend ─────────────────────────────────────────

export async function registerPushToken(token: string, authToken: string): Promise<void> {
  try {
    const res = await fetch(`${API_BASE_URL}/api/mobile/register-customer-token`, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${authToken}` },
      body:    JSON.stringify({ token, platform: Platform.OS }),
    });
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      console.warn('[PushNotifications] Token registration failed:', (d as any).error);
    } else {
      // Persist this device's token so logout can deactivate exactly it.
      await AsyncStorage.setItem(DEVICE_TOKEN_KEY, token).catch(() => {});
      console.log('[PushNotifications] Push token registered');
    }
  } catch (err: any) {
    console.error('[PushNotifications] registerPushToken error:', err.message);
  }
}

export async function unregisterPushToken(token: string, authToken: string): Promise<void> {
  try {
    await fetch(`${API_BASE_URL}/api/mobile/unregister-customer-token`, {
      method:  'DELETE',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${authToken}` },
      body:    JSON.stringify({ token }),
    });
  } catch {}
}

export async function unregisterAllPushTokens(authToken: string): Promise<void> {
  try {
    await fetch(`${API_BASE_URL}/api/mobile/unregister-customer-token`, {
      method:  'DELETE',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${authToken}` },
      body:    JSON.stringify({ all: true }),
    });
  } catch {}
}

/**
 * Subscribe to native FCM token rotations and re-register the new token with
 * the backend so this device keeps receiving notifications.
 *
 * FCM rotates the device registration token periodically (app data cleared,
 * restore to a new device, Play Services refresh). Without this listener the
 * backend keeps the STALE token — the send then fails as UNREGISTERED and the
 * device silently stops receiving pushes. `getAuthToken` is read lazily at fire
 * time so the latest session token is used; if the user is logged out we skip
 * (the per-login setupCustomerPush will re-register on next sign-in).
 *
 * Returns a subscription with `.remove()`, or null in Expo Go / on web.
 */
export function addPushTokenRefreshListener(
  getAuthToken: () => string | null | undefined
): Subscription {
  const N = getNotifications();
  if (!N || typeof (N as any).addPushTokenListener !== 'function') return null;

  const sub = (N as any).addPushTokenListener((tokenData: unknown) => {
    // Native device push token events deliver { type, data }; be defensive.
    const token =
      typeof tokenData === 'string'
        ? tokenData
        : (tokenData as { data?: string } | null)?.data;
    if (!token) return;
    const authToken = getAuthToken();
    if (!authToken) return; // no session yet — next login re-registers
    AsyncStorage.setItem(DEVICE_TOKEN_KEY, String(token)).catch(() => {});
    registerPushToken(String(token), authToken).catch(() => {});
  });
  return sub;
}

/** The Expo push token this device registered, if any. */
export async function getStoredDeviceToken(): Promise<string | null> {
  try { return await AsyncStorage.getItem(DEVICE_TOKEN_KEY); } catch { return null; }
}

async function clearStoredDeviceToken(): Promise<void> {
  try { await AsyncStorage.removeItem(DEVICE_TOKEN_KEY); } catch {}
}

/**
 * Tear down push on logout / account switch.
 *
 * Deactivates ONLY this device's token for the current customer so a logged-out
 * device never receives the previous customer's order or broadcast
 * notifications. The customer's other devices are left untouched. Must be
 * called while the access token is still valid (i.e. before Supabase signOut).
 */
export async function teardownCustomerPush(authToken: string): Promise<void> {
  const token = await getStoredDeviceToken();
  if (token) {
    await unregisterPushToken(token, authToken);
  }
  await clearStoredDeviceToken();
}

// ─── Full setup flow ──────────────────────────────────────────────────────────

/**
 * Complete push notification setup for an authenticated customer.
 * No-ops silently in Expo Go — the app works normally without push in dev.
 */
export async function setupCustomerPush(authToken: string): Promise<string | null> {
  if (Platform.OS === 'web' || isExpoGo()) {
    console.log('[PushNotifications] Push unsupported on this platform — setup skipped');
    return null;
  }
  try {
    configureForegroundHandler();
    await setupNotificationChannel();

    const permStatus = await requestNotificationPermission();
    if (permStatus !== 'granted') return null;

    const token = await getExpoPushToken();
    if (!token) return null;

    await registerPushToken(token, authToken);
    return token;
  } catch (err: any) {
    console.error('[PushNotifications] setupCustomerPush error (non-fatal):', err.message);
    return null;
  }
}
