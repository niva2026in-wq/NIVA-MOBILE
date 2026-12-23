/**
 * NIVA Customer — Root Layout
 *
 * Key rule for expo-router v5.1+: the root layout MUST always render the
 * <Stack> so the navigation context is established on first render.
 * Returning a plain <View> before the <Stack> (expo-router v5.0 pattern)
 * silently prevents navigation initialising in v5.1+, producing a black screen.
 * We handle the loading state with an absoluteFill overlay on top of the Stack.
 *
 * Startup sequence:
 *   1. Register the 401 → refresh → retry handler with the shared API layer.
 *   2. Load fonts.
 *   3. Restore + validate the persisted session (customerAuth.restoreSession).
 *   4. Resolve authState → 'authenticated' | 'unauthenticated', hide splash.
 *   5. Set up Expo push notifications channel + register device token.
 *   6. Register notification tap handler for deep-link navigation.
 */
// Must be first: on web this centers the app in a phone-width column and
// clamps Dimensions BEFORE any screen module reads it. No-op on native.
import { installAppFrame } from '../src/web/appFrame';
import { useEffect, useRef } from 'react';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { View, ActivityIndicator, StyleSheet } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import * as SplashScreen from 'expo-splash-screen';
import * as Font from 'expo-font';
import { router } from 'expo-router';
import {
  loadCustomerSession,
  saveCustomerSession,
  customerAuthApi,
  setAuthRefresher,
  customerSupabaseClient,
  setRealtimeClient,
} from '@niva/shared';
import type { CustomerSession } from '@niva/shared';
import { CustomerProvider, useCustomerStore } from '../src/services/customerStore';
import { CartProvider } from '../src/services/cartStore';
import { SelectedAddressProvider } from '../src/services/selectedAddressStore';
import { ProfilePrefsProvider } from '../src/services/profilePrefs';
import { NotificationsProvider } from '../src/services/notificationsStore';
import { restoreSession } from '../src/services/customerAuth';
import {
  setupCustomerPush,
  addNotificationResponseListener,
  addPushTokenRefreshListener,
  handleLastNotificationResponse,
} from '../src/services/pushNotifications';
import { ErrorBoundary } from '../src/components/ErrorBoundary';

installAppFrame();

SplashScreen.preventAutoHideAsync().catch(() => {});

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <CustomerProvider>
        <ProfilePrefsProvider>
          <SelectedAddressProvider>
            <CartProvider>
              <NotificationsProvider>
                <RootLayoutInner />
              </NotificationsProvider>
            </CartProvider>
          </SelectedAddressProvider>
        </ProfilePrefsProvider>
      </CustomerProvider>
    </SafeAreaProvider>
  );
}

function RootLayoutInner() {
  const { authState, setAuthState, setSession, session } = useCustomerStore();
  const initStarted = useRef(false);
  const notificationListener  = useRef<{ remove: () => void } | null>(null);
  const responseListener      = useRef<{ remove: () => void } | null>(null);
  const tokenRefreshListener  = useRef<{ remove: () => void } | null>(null);
  const pushSetupForCustomer  = useRef<string | null>(null);
  // Latest session access token, read lazily by the FCM token-refresh listener.
  const sessionTokenRef       = useRef<string | null>(null);

  useEffect(() => {
    if (initStarted.current) return;
    initStarted.current = true;

    // Inject the customer Supabase client into the realtime service so that
    // both auth and realtime share the same GoTrueClient instance on web.
    // This reduces the browser's GoTrueClient count from 4 to 2 (customer +
    // realtime become 1 shared instance; refresh/partner are lazy singletons).
    setRealtimeClient(customerSupabaseClient);

    // 401 → refresh → retry handler (shared API layer)
    setAuthRefresher(async () => {
      try {
        const stored = await loadCustomerSession();
        if (!stored?.refreshToken) return null;
        const data = await customerAuthApi.refreshSession(stored.refreshToken);
        const newAccess = data.session?.access_token;
        const newRefresh = data.session?.refresh_token;
        if (!newAccess) return null;
        const updated: CustomerSession = {
          ...stored,
          token: newAccess,
          refreshToken: newRefresh ?? stored.refreshToken,
        };
        await saveCustomerSession(updated);
        setSession(updated);
        return newAccess;
      } catch {
        return null;
      }
    });

    (async () => {
      try {
        await Font.loadAsync({
          'Gilroy-Regular': require('../assets/fonts/Gilroy-Regular.ttf'),
          'Gilroy-Medium': require('../assets/fonts/Gilroy-Medium.ttf'),
          'Gilroy-SemiBold': require('../assets/fonts/Gilroy-SemiBold.ttf'),
          'Gilroy-Bold': require('../assets/fonts/Gilroy-Bold.ttf'),
        }).catch(() => {});

        const session = await restoreSession();
        if (session) {
          setSession(session);
          setAuthState('authenticated');
          // Push registration is handled by the dedicated effect below (keyed on
          // the authenticated customer) so it covers BOTH cold-start restore and
          // fresh login/register/Google — not just this init path.
        } else {
          setAuthState('unauthenticated');
        }
      } catch (e) {
        console.error('[App] Init error:', e instanceof Error ? e.message : e);
        setAuthState('unauthenticated');
      } finally {
        SplashScreen.hideAsync().catch(() => {});
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Push registration lifecycle ────────────────────────────────────────────
  // Register this device's Expo push token whenever a customer becomes
  // authenticated. This fires for BOTH cold-start session restore AND a fresh
  // login / register / Google sign-in (all funnel through setSession +
  // setAuthState). Guarded per customer id so a silent token refresh does not
  // re-register or re-prompt for permission; account switching re-registers for
  // the new customer; logout (authState !== 'authenticated') resets the guard.
  useEffect(() => {
    if (authState !== 'authenticated') {
      pushSetupForCustomer.current = null;
      return;
    }
    const token = session?.token;
    const customerId = session?.customer?.id;
    if (!token || !customerId) return;
    if (pushSetupForCustomer.current === customerId) return;
    pushSetupForCustomer.current = customerId;
    // Fire-and-forget — push failure must never block the UI.
    setupCustomerPush(token).catch(() => {});
  }, [authState, session?.token, session?.customer?.id]);

  // Keep the latest access token available to the token-refresh listener.
  useEffect(() => { sessionTokenRef.current = session?.token ?? null; }, [session?.token]);

  // ── FCM token-refresh listener ─────────────────────────────────────────────
  // Re-registers this device when FCM rotates its token so the backend never
  // holds a stale token. Reads the current session token lazily (no re-subscribe
  // on every token change). Safe no-op in Expo Go / on web.
  useEffect(() => {
    tokenRefreshListener.current = addPushTokenRefreshListener(() => sessionTokenRef.current);
    return () => { tokenRefreshListener.current?.remove(); };
  }, []);

  // ── Push notification tap handler ──────────────────────────────────────────
  // Uses lazy helpers from pushNotifications.ts — safe no-ops in Expo Go.
  useEffect(() => {
    // Foreground + background tap handler
    responseListener.current = addNotificationResponseListener(handleNotificationTap);

    // Killed-state tap (app launched by notification)
    handleLastNotificationResponse(handleNotificationTap);

    return () => {
      responseListener.current?.remove();
    };
  }, []);

  return (
    <>
      <StatusBar style="dark" />
      <ErrorBoundary name="root">
        {/* Stack is ALWAYS rendered — navigation context must exist from frame 1 */}
        <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: '#FFF9F3' } }}>
          <Stack.Screen name="(auth)" />
          <Stack.Screen name="(tabs)" />
          <Stack.Screen name="auth-callback" />
          <Stack.Screen name="restaurant/[id]" />
          <Stack.Screen name="cart" />
          <Stack.Screen name="checkout" />
          <Stack.Screen name="deliveries" />
          <Stack.Screen name="order/[id]" />
          <Stack.Screen name="addresses" />
          <Stack.Screen name="edit-profile" />
          <Stack.Screen name="complete-profile" />
          <Stack.Screen name="notifications" />
          <Stack.Screen name="category/[name]" />
        </Stack>
      </ErrorBoundary>

      {/* Loading overlay — shown while session restore is running.
           Plain white screen with ActivityIndicator — no custom font used here
           because fonts are loaded asynchronously in the same effect and are
           not guaranteed to be available when this overlay first renders. */}
      {authState === 'loading' && (
        <View style={s.overlay}>
          <ActivityIndicator color="#1A1A1A" size="large" />
        </View>
      )}
    </>
  );
}

/**
 * Navigate to the relevant order when a push notification is tapped.
 * Handles both order_status notifications (from NIVA backend) and any
 * future notification types.
 *
 * Security: the Orders screen fetches the order from the backend using the
 * authenticated customer's token. The tracking sheet will only display
 * the order if it belongs to the current customer.
 */
function handleNotificationTap(data: Record<string, any> | null) {
  if (!data) return;
  if (data.type === 'order_status' && data.orderId) {
    // Navigate to Orders tab and open the tracking sheet for this order
    router.push({
      pathname: '/(tabs)/orders',
      params: { orderId: data.orderId },
    });
  }
}

const s = StyleSheet.create({
  overlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
});
