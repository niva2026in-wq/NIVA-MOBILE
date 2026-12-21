/**
 * Realtime Service — Supabase channel subscription for order updates.
 *
 * Uses a named-channel registry so multiple screens can hold independent
 * subscriptions at the same time (e.g. Orders list + Tracking sheet) without
 * one silently killing the other.  The original singleton `activeChannel` was
 * the root cause of live-status updates stopping after the tracking sheet
 * was opened and closed.
 *
 * Authentication fix (Dec 2026):
 *   The orders table has an RLS policy requiring auth.uid() = customer_id.
 *   Without a JWT on the realtime connection, auth.uid() is null and Supabase
 *   silently drops all UPDATE events for the customer's orders.
 *   Call setRealtimeAuth(session.token) once after login to fix this.
 */

import { createClient, RealtimeChannel } from '@supabase/supabase-js';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from '../constants';

// One shared Supabase client for realtime only (uses anon key, read-only pubsub)
const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: {
    persistSession: false,
    autoRefreshToken: false,
  },
  realtime: {
    params: {
      eventsPerSecond: 10,
    },
  },
});

export type OrderChangeCallback = (payload: {
  eventType: 'INSERT' | 'UPDATE' | 'DELETE';
  new: Record<string, unknown>;
  old: Record<string, unknown>;
}) => void;

/** Registry of active channels keyed by the caller-supplied channel name. */
const channelRegistry = new Map<string, RealtimeChannel>();

/**
 * Subscribe to order table changes under a named channel.
 *
 * If a channel with the same name already exists it is removed and replaced,
 * so calling this again with the same name safely refreshes the subscription.
 * Different names coexist independently — opening a tracking sheet no longer
 * destroys the orders-screen subscription.
 */
export function subscribeToOrders(
  channelName: string,
  onInsert: OrderChangeCallback,
  onUpdate: OrderChangeCallback
): RealtimeChannel {
  // Remove any stale channel with the same name before creating a fresh one.
  const existing = channelRegistry.get(channelName);
  if (existing) {
    supabase.removeChannel(existing);
    channelRegistry.delete(channelName);
  }

  const channel = supabase
    .channel(channelName)
    .on(
      'postgres_changes' as any,
      { event: 'INSERT', schema: 'public', table: 'orders' },
      (payload: any) => onInsert({ eventType: 'INSERT', new: payload.new, old: payload.old ?? {} })
    )
    .on(
      'postgres_changes' as any,
      { event: 'UPDATE', schema: 'public', table: 'orders' },
      (payload: any) => onUpdate({ eventType: 'UPDATE', new: payload.new, old: payload.old ?? {} })
    )
    .subscribe((status: string) => {
      if (status === 'SUBSCRIBED') {
        console.log(`[Realtime] ✓ ${channelName}`);
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
        console.warn(`[Realtime] ✗ ${channelName}: ${status}`);
      }
    });

  channelRegistry.set(channelName, channel);
  return channel;
}

/**
 * Unsubscribe a single named channel.
 * Use this in component cleanup instead of unsubscribeAll() so other
 * components' subscriptions are not affected.
 */
export function unsubscribeChannel(channelName: string): void {
  const ch = channelRegistry.get(channelName);
  if (ch) {
    supabase.removeChannel(ch);
    channelRegistry.delete(channelName);
  }
}

/**
 * Authenticate the realtime WebSocket connection with the customer's Supabase JWT.
 *
 * The orders table has RLS policy `orders_restaurant_read` checking
 * `auth.uid() = customer_id`. Without a JWT, auth.uid() is null and Supabase
 * never delivers UPDATE events for that customer — the subscription connects
 * successfully but receives nothing (the realtime "greying out" bug).
 *
 * Customer tokens ARE valid Supabase JWTs: the NIVA backend verifies them
 * using SUPABASE_JWT_SECRET, so sub = customer UUID = auth.uid().
 *
 * Call once after login (before subscribing) and again on token refresh.
 * setAuth propagates the new JWT to all existing and future channels.
 */
export function setRealtimeAuth(jwt: string | null): void {
  try {
    if (jwt) {
      // RealtimeClient.setAuth is part of @supabase/realtime-js (included in
      // @supabase/supabase-js v2). It pushes the JWT to the WebSocket so that
      // Supabase evaluates RLS policies with auth.uid() = customer UUID.
      (supabase.realtime as any).setAuth(jwt);
    }
  } catch {
    // Swallow — the polling fallback in orders.tsx covers this case.
  }
}

/**
 * Unsubscribe every active channel (e.g. on logout).
 */
export function unsubscribeAll(): void {
  for (const ch of channelRegistry.values()) {
    supabase.removeChannel(ch);
  }
  channelRegistry.clear();
}

export { supabase as realtimeSupabase };
