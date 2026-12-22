/**
 * NIVA API Service — shared between restaurant and partner apps.
 * All requests go to the existing NIVA backend.
 * No secrets are stored here — token is passed per-call from secure storage.
 */

import { API_BASE_URL } from '../constants';
import type {
  Order,
  Restaurant,
  Partner,
  MenuItem,
  SettlementDay,
  RestaurantLoginPayload,
  RestaurantSession,
  DeviceTokenPayload,
  AppVersionInfo,
  Customer,
} from '../types';

// ─── HTTP helpers ─────────────────────────────────────────────────────────────

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * How many times to transparently retry a request that is rejected with
 * HTTP 429 (Too Many Requests). A 429 means the server never processed the
 * request, so retrying — even for PUT/POST — is safe and idempotent.
 * This absorbs transient rate-limit bursts (e.g. many devices behind the same
 * campus NAT / realtime refetch storms) so they never surface to the user.
 */
const MAX_429_RETRIES = 3;

// ─── 401 → token-refresh → retry (opt-in) ─────────────────────────────────────
//
// Root problem this solves: both apps authenticate with a Supabase access
// token (JWT) that expires after ~1 hour. When it expires, every authenticated
// request returns 401. Without an automatic refresh, the partner app treated
// that 401 as a permanent logout.
//
// An app registers a refresher via setAuthRefresher(). When a request that
// carried a bearer token receives a 401, the request layer transparently:
//   1. calls the refresher (which uses the stored refresh token to obtain a
//      new access token, persists it, and updates the in-memory session),
//   2. retries the ORIGINAL request ONCE with the new token.
// If no refresher is registered, or the refresh fails, the 401 propagates
// unchanged — so behaviour for apps that don't opt in is identical to before.
//
// Concurrency: many requests can 401 at the same moment (e.g. a screen firing
// several fetches). A single in-flight refresh promise is shared so we never
// burn the (single-use, rotating) Supabase refresh token on parallel refreshes.

type AuthRefresher = () => Promise<string | null>;
let _authRefresher: AuthRefresher | null = null;
let _refreshInFlight: Promise<string | null> | null = null;

/** Register (or clear with null) the token refresher for 401 auto-recovery. */
export function setAuthRefresher(fn: AuthRefresher | null): void {
  _authRefresher = fn;
}

/** Run the registered refresher, de-duplicating concurrent calls. */
async function runAuthRefresh(): Promise<string | null> {
  if (!_authRefresher) return null;
  if (!_refreshInFlight) {
    _refreshInFlight = Promise.resolve()
      .then(() => (_authRefresher ? _authRefresher() : null))
      .catch(() => null)
      .finally(() => { _refreshInFlight = null; });
  }
  return _refreshInFlight;
}

async function request<T>(
  path: string,
  options: RequestInit = {},
  token?: string
): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers as Record<string, string>),
  };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  let attempt = 0;
  let authRetried = false;
  // Loop for retryable (429) responses and a single 401 refresh retry;
  // every other outcome returns/throws.
  // eslint-disable-next-line no-constant-condition
  while (true) {
    const response = await fetch(`${API_BASE_URL}${path}`, {
      ...options,
      headers,
    });

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      body = { success: false, error: 'Invalid JSON response', status: response.status };
    }

    if (!response.ok) {
      // Access token expired → try one transparent refresh + retry.
      // Only when this request carried a bearer token and a refresher exists.
      if (response.status === 401 && token && !authRetried && _authRefresher) {
        authRetried = true;
        const newToken = await runAuthRefresh();
        if (newToken) {
          headers['Authorization'] = `Bearer ${newToken}`;
          continue;
        }
        // Refresh unavailable/failed — fall through and surface the 401.
      }

      // Transparently retry rate-limit responses with exponential backoff.
      if (response.status === 429 && attempt < MAX_429_RETRIES) {
        // Honour a Retry-After header if present, else back off exponentially
        // with a little jitter to avoid a thundering-herd retry.
        const retryAfterHeader = parseInt(response.headers.get('Retry-After') || '', 10);
        const backoff = Number.isFinite(retryAfterHeader) && retryAfterHeader > 0
          ? retryAfterHeader * 1000
          : Math.min(500 * 2 ** attempt, 4000) + Math.floor(Math.random() * 250);
        attempt += 1;
        await sleep(backoff);
        continue;
      }

      const msg =
        (body as any)?.message || (body as any)?.error || `HTTP ${response.status}`;
      const err = new Error(msg) as Error & { status: number; data: unknown };
      err.status = response.status;
      err.data = body;
      throw err;
    }

    return body as T;
  }
}

const get = <T>(path: string, token?: string) =>
  request<T>(path, { method: 'GET' }, token);

const post = <T>(path: string, body: unknown, token?: string) =>
  request<T>(path, { method: 'POST', body: JSON.stringify(body) }, token);

const put = <T>(path: string, body: unknown, token?: string) =>
  request<T>(path, { method: 'PUT', body: JSON.stringify(body) }, token);

const del = <T>(path: string, body?: unknown, token?: string) =>
  request<T>(path, { method: 'DELETE', body: body ? JSON.stringify(body) : undefined }, token);

/**
 * Authenticated request helper exposed for app-specific API wrappers that need
 * the SAME transport guarantees as the pre-built *Api objects above —
 * specifically the customer app's `nivaApi`, which previously used its own bare
 * `fetch` and therefore never participated in the shared `401 → refresh → retry`
 * recovery. That gap made the Wallet/Streak screens fail permanently the moment
 * the ~1h Supabase access token expired (surfacing as a generic "check your
 * connection" error) even though a valid refresh token was available.
 *
 * Behaves exactly like the internal `request`: attaches the bearer token,
 * transparently refreshes + retries once on 401 (via the registered
 * setAuthRefresher), backs off on 429, parses JSON, and throws an Error
 * carrying `.status` and `.data` on a non-OK response.
 */
export const apiRequest = <T>(
  path: string,
  options: RequestInit = {},
  token?: string,
): Promise<T> => request<T>(path, options, token);

// ─── Restaurant Portal APIs ───────────────────────────────────────────────────

export const restaurantApi = {
  /** Public — no auth needed */
  getActiveRestaurants: () =>
    get<{ success: boolean; restaurants: Restaurant[] }>(
      '/api/restaurant-portal/restaurants/active'
    ),

  login: (payload: RestaurantLoginPayload) =>
    post<RestaurantSession>('/api/restaurant-portal/login', payload),

  logout: (token: string) =>
    post<{ success: boolean }>('/api/restaurant-portal/logout', {}, token),

  getOrders: (token: string) =>
    get<{ success: boolean; orders: Order[] }>('/api/restaurant-portal/orders', token),

  getOrder: (orderId: string, token: string) =>
    get<{ success: boolean; order: Order }>(
      `/api/restaurant-portal/orders/${orderId}`,
      token
    ),

  updateOrderStatus: (orderId: string, status: string, token: string) =>
    put<{ success: boolean; order: Partial<Order> }>(
      `/api/restaurant-portal/orders/${orderId}/status`,
      { status },
      token
    ),

  getOrderQr: (orderId: string, token: string) =>
    get<{ success: boolean; qr_token: string; qr_generated_at: string }>(
      `/api/restaurant-portal/orders/${orderId}/qr`,
      token
    ),

  getMenu: (token: string) =>
    get<{ success: boolean; items: MenuItem[] }>('/api/restaurant-portal/menu', token),

  updateMenuItemStock: (itemId: string, inStock: boolean, token: string) =>
    put<{ success: boolean; item: MenuItem }>(
      `/api/restaurant-portal/menu/${itemId}/stock`,
      { in_stock: inStock },
      token
    ),

  /**
   * Update the price of a menu item.
   * Server-side ownership check ensures only the item's restaurant can edit.
   * Existing orders are unaffected — they store price snapshots at checkout.
   */
  updateMenuItemPrice: (itemId: string, price: number, token: string) =>
    put<{ success: boolean; item: MenuItem }>(
      `/api/restaurant-portal/menu/${itemId}/price`,
      { price },
      token
    ),

  /**
   * Create a new menu item for the authenticated owner's restaurant.
   * The server associates it with the owner's restaurant (never a client id)
   * and creates it active + in-stock by default.
   */
  createMenuItem: (
    payload: {
      name: string;
      description?: string | null;
      category: string;
      price: number;
      is_veg?: boolean;
      image_url?: string | null;
      in_stock?: boolean;
    },
    token: string
  ) =>
    post<{ success: boolean; item: MenuItem }>('/api/restaurant-portal/menu', payload, token),

  /**
   * Edit an existing menu item's details. Only the provided fields change.
   * Ownership is enforced server-side; existing orders keep their price snapshot.
   */
  updateMenuItem: (
    itemId: string,
    updates: Partial<{
      name: string;
      description: string | null;
      category: string;
      price: number;
      is_veg: boolean;
      image_url: string | null;
      in_stock: boolean;
    }>,
    token: string
  ) =>
    put<{ success: boolean; item: MenuItem }>(
      `/api/restaurant-portal/menu/${itemId}`,
      updates,
      token
    ),

  getRestaurant: (token: string) =>
    get<{ success: boolean; restaurant: Restaurant }>('/api/restaurant-portal/restaurant', token),

  setAvailability: (available: boolean, token: string) =>
    put<{ success: boolean; restaurant_available: boolean }>(
      '/api/restaurant-portal/restaurant/availability',
      { available },
      token
    ),

  getProfile: (token: string) =>
    get<{ success: boolean; profile: Partial<Restaurant> }>(
      '/api/restaurant-portal/profile',
      token
    ),

  /**
   * Colleges this restaurant is allocated to (read-only — allocation is admin
   * controlled). `allocated` are the active allocations; `all` lists every
   * active college flagged so the Profile can render "Active" vs "Not Allocated".
   */
  getColleges: (token: string) =>
    get<{
      success: boolean;
      allocated: Array<{ college_id: string; name: string; code: string | null; is_active: boolean; is_open?: boolean }>;
      all: Array<{ college_id: string; name: string; code: string | null; allocated: boolean }>;
    }>('/api/restaurant-portal/colleges', token),

  /**
   * Open/close THIS restaurant for ONE allocated college (owner toggle).
   * The backend rejects (403) if admin has disabled the allocation.
   */
  setCollegeAvailability: (collegeId: string, isOpen: boolean, token: string) =>
    put<{ success: boolean; college_id: string; is_open: boolean }>(
      `/api/restaurant-portal/colleges/${collegeId}/availability`,
      { is_open: isOpen },
      token
    ),

  /**
   * Menu for ONE college with price + availability resolved (override else the
   * shared-menu default). `has_override` / `base_*` let the UI show inherited
   * vs overridden. Owner must be allocated to the college.
   */
  getCollegeMenu: (token: string, collegeId: string) =>
    get<{
      success: boolean;
      collegeId: string;
      items: Array<MenuItem & {
        base_price: number; base_in_stock: boolean;
        has_override: boolean; override_price: number | null; override_available: boolean | null;
      }>;
    }>(`/api/restaurant-portal/menu/college?collegeId=${encodeURIComponent(collegeId)}`, token),

  /** Set the college-specific price override for one item (base price untouched). */
  setCollegeItemPrice: (itemId: string, collegeId: string, price: number, token: string) =>
    put<{ success: boolean; override: any }>(
      `/api/restaurant-portal/menu/${itemId}/college-price`,
      { collegeId, price },
      token
    ),

  /** Set the college-specific availability override for one item. */
  setCollegeItemStock: (itemId: string, collegeId: string, inStock: boolean, token: string) =>
    put<{ success: boolean; override: any }>(
      `/api/restaurant-portal/menu/${itemId}/college-stock`,
      { collegeId, in_stock: inStock },
      token
    ),

  getEarnings: (token: string) =>
    get<{ success: boolean; earnings: any }>('/api/restaurant-portal/earnings', token),

  /** College-scoped business analytics. period: '7d'|'30d'|'overall'. */
  getAnalytics: (token: string, period: string = 'overall', collegeId: string = 'all') =>
    get<{
      success: boolean;
      period: string;
      collegeId: string;
      analytics: {
        orders: { total: number; delivered: number; cancelled: number; rejected: number; active: number };
        sales: { restaurantSales: number; grossFoodValue: number; avgOrderValue: number; note: string };
        cancellation: { cancelled: number; rejected: number; rate: number };
        collegeBreakdown: Array<{ college_id: string | null; name: string; orders: number; delivered: number; sales: number }>;
        dailyTrend: Array<{ date: string; orders: number; delivered: number }>;
      };
    }>(`/api/restaurant-portal/analytics?period=${encodeURIComponent(period)}&collegeId=${encodeURIComponent(collegeId)}`, token),

  /** College-wise rankings by TOTAL ORDERS RECEIVED vs co-allocated restaurants. */
  getRankings: (token: string, period: string = 'overall') =>
    get<{
      success: boolean;
      period: string;
      colleges: Array<{
        college_id: string;
        college_name: string;
        totalRestaurants: number;
        yourRank: number | null;
        yourOrders: { d7: number; d30: number; overall: number };
        period: string;
        ranking: Array<{ restaurant_id: string; name: string; badge_url: string | null; orders: number; rank: number; isYou: boolean }>;
      }>;
    }>(`/api/restaurant-portal/rankings?period=${encodeURIComponent(period)}`, token),

  // ─── Delivery Slots (slot-based delivery system) ─────────────────────────
  getSlots: (token: string, days = 7) =>
    get<{ success: boolean; collegeId: string; slots: RestaurantSlot[] }>(
      `/api/restaurant-portal/slots?days=${days}`,
      token
    ),

  setSlotAvailability: (instanceId: string, isAvailable: boolean, token: string) =>
    // Backend uses PATCH, not PUT, for the slot availability toggle.
    request<{ success: boolean; availability: { slotInstanceId: string; isAvailable: boolean } }>(
      `/api/restaurant-portal/slots/${instanceId}/availability`,
      { method: 'PATCH', body: JSON.stringify({ is_available: isAvailable }) },
      token
    ),

  getSlotOrders: (instanceId: string, filter: 'all' | 'new' | 'active' | 'completed', token: string) =>
    get<{ success: boolean; orders: RestaurantSlotOrder[]; summary: { total: number; new: number; active: number; completed: number } }>(
      `/api/restaurant-portal/slots/${instanceId}/orders?filter=${filter}`,
      token
    ),

  getSlotPartners: (instanceId: string, token: string) =>
    get<{ success: boolean; partners: Array<{ name: string; gender: string; isOnline: boolean; registered: boolean }> }>(
      `/api/restaurant-portal/slots/${instanceId}/partners`,
      token
    ),

  // ─── Delivery OTP (restaurant-initiated confirmation) ─────────────────────
  /**
   * Verify the customer's 4-digit OTP. The owner does NOT select an order —
   * the backend identifies the correct active order itself, scoped to this
   * restaurant, and applies a delivery-type-specific transition:
   *   Normal Delivery → delivered
   *   Room/Block      → out_for_delivery (the partner still completes it)
   * Returns the resulting order (id, status, delivery_type, timestamps) so
   * the UI can show the correct confirmation message.
   */
  verifyDeliveryOtp: (otp: string, token: string) =>
    post<{
      success: boolean;
      message: string;
      order: {
        id: string;
        order_number?: string | null;
        status: string;
        delivery_type: string;
        delivered_at?: string | null;
        out_for_delivery_at?: string | null;
      };
    }>('/api/restaurant-portal/otp/verify', { otp }, token),

  // ─── Menu image upload (Cloudflare R2, gallery picker) ────────────────────
  /**
   * Request a presigned upload URL for a menu item photo. The image itself is
   * PUT directly from the device to R2 using the returned `uploadUrl` — it
   * never passes through this backend, and no storage credentials are ever
   * sent to the app.
   */
  getMenuImageUploadUrl: (contentType: string, token: string) =>
    post<{ success: boolean; uploadUrl: string; fileKey: string; publicUrl: string }>(
      '/api/upload/generate-url',
      { folder: 'menus', contentType },
      token
    ),

  /**
   * Request a presigned upload URL for the restaurant LOGO (folder 'logos').
   * Same direct-to-R2 flow as the menu image — the image never passes through
   * the backend and no storage credentials are ever sent to the app.
   */
  getRestaurantLogoUploadUrl: (contentType: string, token: string) =>
    post<{ success: boolean; uploadUrl: string; fileKey: string; publicUrl: string }>(
      '/api/upload/generate-url',
      { folder: 'logos', contentType },
      token
    ),

  /** Best-effort cleanup of a previously-uploaded menu image (e.g. on replace/remove). */
  deleteMenuImage: (fileKey: string, token: string) =>
    del<{ success: boolean; message?: string }>('/api/upload/delete-object', { fileKey }, token),

  /** Best-effort cleanup of a previously-uploaded logo image (shares the delete route). */
  deleteUploadedImage: (fileKey: string, token: string) =>
    del<{ success: boolean; message?: string }>('/api/upload/delete-object', { fileKey }, token),

  /**
   * Persist the restaurant logo URL (restaurants.badge_url) after a successful
   * R2 upload. Ownership is enforced server-side (the restaurant is derived
   * from the token). Pass null to clear the logo. Returns the updated profile.
   */
  updateLogo: (logoUrl: string | null, token: string) =>
    put<{ success: boolean; profile: Partial<Restaurant> }>(
      '/api/restaurant-portal/profile/logo',
      { logoUrl },
      token
    ),

  /**
   * Fetch the 4-digit delivery OTP for a Room/Block order owned by this
   * restaurant, so the owner can display it and share it with the assigned
   * delivery partner. Generated idempotently (stable across reopens) and only
   * returned while the order is active.
   */
  getOrderDeliveryOtp: (orderId: string, token: string) =>
    get<{ success: boolean; delivery_otp: string | null; active: boolean; delivery_type?: string }>(
      `/api/restaurant-portal/orders/${orderId}/delivery-otp`,
      token
    ),

  /**
   * Permanently delete a menu item owned by the authenticated restaurant.
   * Historical orders are unaffected — they store item details as snapshots.
   */
  deleteMenuItem: (itemId: string, token: string) =>
    del<{ success: boolean; message: string }>(
      `/api/restaurant-portal/menu/${itemId}`,
      undefined,
      token
    ),
};

/** A delivery slot as surfaced to the restaurant app. */
export interface RestaurantSlot {
  id: string;
  date: string;
  startTs: string;
  endTs: string;
  label: string;
  registeredPartners: number;
  onlinePartners: number;
  restaurantAvailable: boolean;
  orders: number;
  ordersNew: number;
  ordersActive: number;
  ordersCompleted: number;
  maxOrders: number | null;
  capacityRemaining: number | null;
}

/** An order within a slot, for the restaurant slot-wise order view. */
export interface RestaurantSlotOrder {
  id: string;
  order_number?: string | null;
  customer_name?: string | null;
  items?: unknown;
  total_amount?: number;
  status: string;
  delivery_type?: string | null;
  delivery_block?: string | null;
  hostel_name?: string | null;
  room_number?: string | null;
  slot_label?: string | null;
  assigned_partner_id?: string | null;
  partner_name?: string | null;
  deliveryTypeLabel: string;
  bucket: 'new' | 'active' | 'completed' | 'cancelled';
  created_at?: string;
}

// ─── Partner APIs ─────────────────────────────────────────────────────────────

export const partnerApi = {
  getProfile: (token: string) =>
    get<{ success: boolean; partner: Partner }>('/api/partner/profile', token),

  setOnlineStatus: (isOnline: boolean, token: string) =>
    put<{ success: boolean; partner: Partner }>(
      '/api/partner/online-status',
      { is_online: isOnline },
      token
    ),

  getAvailableOrders: (token: string) =>
    get<{ success: boolean; orders: Order[]; reason?: string }>(
      '/api/partner/available-orders',
      token
    ),

  getMyOrders: (token: string, statusFilter?: 'active' | 'completed' | 'all') =>
    get<{ success: boolean; orders: Order[] }>(
      `/api/partner/my-orders${statusFilter ? `?status=${statusFilter}` : ''}`,
      token
    ),

  /**
   * Backend-powered order search, scoped to the authenticated partner.
   * The server reuses the SAME eligibility/ownership filters as the matching
   * list, so a partner can never find an order they aren't allowed to see.
   * Used for large result sets (e.g. Completed history); the small Available
   * and Active lists are searched client-side from already-loaded data.
   */
  searchOrders: (
    q: string,
    scope: 'available' | 'active' | 'completed',
    token: string,
    limit?: number
  ) =>
    get<{ success: boolean; orders: Order[]; reason?: string }>(
      `/api/partner/orders/search?scope=${scope}&q=${encodeURIComponent(q)}` +
        (limit ? `&limit=${limit}` : ''),
      token
    ),

  acceptOrder: (orderId: string, token: string) =>
    post<{ success: boolean; message: string; order: Partial<Order> }>(
      `/api/partner/orders/${orderId}/accept`,
      {},
      token
    ),

  updateOrderStatus: (orderId: string, status: string, token: string) =>
    put<{ success: boolean; order: Partial<Order> }>(
      `/api/partner/orders/${orderId}/status`,
      { status },
      token
    ),

  scanQr: (qrToken: string, token: string) =>
    post<{ success: boolean; message: string; order: Partial<Order> }>(
      '/api/partner/scan-qr',
      { qr_token: qrToken },
      token
    ),

  scanQrForOrder: (orderId: string, qrToken: string, token: string) =>
    post<{ success: boolean; message: string; order: Partial<Order> }>(
      `/api/partner/orders/${orderId}/scan-qr`,
      { qr_token: qrToken },
      token
    ),

  /**
   * Verify the customer's 4-digit Delivery OTP for a Room/Block order and mark
   * it delivered. Independent of QR scanning — the correct OTP alone confirms
   * delivery from any active state. The backend verifies partner assignment,
   * eligibility, active status, the code, and performs the delivered transition
   * atomically (exactly-once).
   */
  verifyDeliveryOtp: (orderId: string, otp: string, token: string) =>
    post<{ success: boolean; message: string; order: Partial<Order> }>(
      `/api/partner/orders/${orderId}/verify-delivery-otp`,
      { otp },
      token
    ),

  getSettlement: (token: string) =>
    get<{ success: boolean; settlements: SettlementDay[] }>(
      '/api/partner/settlement',
      token
    ),

  updateSlotControl: (updates: Record<string, boolean>, token: string) =>
    put<{ success: boolean; partner: Partner }>(
      '/api/partner/slot-control',
      updates,
      token
    ),

  // ─── Slot registration (slot-based delivery system) ──────────────────────
  getSlots: (token: string, days = 7) =>
    get<{ success: boolean; collegeId: string; slots: PartnerSlot[] }>(
      `/api/partner/slots?days=${days}`,
      token
    ),

  getMySlots: (token: string) =>
    get<{ success: boolean; slots: PartnerSlot[] }>('/api/partner/slots/mine', token),

  registerSlots: (slotInstanceIds: string[], token: string) =>
    post<{ success: boolean; registered: string[]; results: Array<{ id: string; ok: boolean; reason?: string }>; message: string }>(
      '/api/partner/slots/register',
      { slotInstanceIds },
      token
    ),

  cancelSlots: (slotInstanceIds: string[], token: string) =>
    post<{ success: boolean; cancelled: string[] }>(
      '/api/partner/slots/cancel',
      { slotInstanceIds },
      token
    ),
};

/** A delivery slot as surfaced to the partner app. */
export interface PartnerSlot {
  id: string;
  date: string;
  startTs: string;
  endTs: string;
  label: string;
  college?: string;
  registeredMembers: number;
  currentlyOnline: number;
  maxOrders: number | null;
  /** Orders already confirmed against this slot (order capacity used). */
  confirmedOrders?: number;
  /** Remaining order capacity; null when the slot has unlimited capacity. */
  capacityRemaining?: number | null;
  isRegistered: boolean;
  registrationOpen: boolean;
}

// ─── Mobile-specific APIs (new endpoints we add to the backend) ───────────────

export const mobileApi = {
  registerDeviceToken: (payload: DeviceTokenPayload, token: string) =>
    post<{ success: boolean }>('/api/mobile/register-token', payload, token),

  unregisterDeviceToken: (fcmToken: string, token: string) =>
    del<{ success: boolean }>(
      '/api/mobile/unregister-token',
      { token: fcmToken },
      token
    ),

  getAppVersion: (appType: 'restaurant' | 'partner', installedVersion?: string) =>
    get<AppVersionInfo>(
      `/api/mobile/app-version?app=${appType}` +
        (installedVersion ? `&version=${encodeURIComponent(installedVersion)}` : '')
    ),
};

// ─── Restaurant token refresh ─────────────────────────────────────────────────

import { createClient } from '@supabase/supabase-js';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from '../constants';

/**
 * Lazy singleton: only created on first call to refreshRestaurantSession().
 *
 * Motivation: the customer web app imports everything from @niva/shared, so a
 * module-level createClient() here would create a GoTrueClient in the browser
 * even though the customer app never calls refreshRestaurantSession() (it uses
 * customerAuthApi.refreshSession() instead). Lazy creation eliminates the
 * unnecessary 3rd GoTrueClient instance on web and removes one of the
 * "Multiple GoTrueClient instances detected" console warnings.
 */
let _refreshClientInstance: ReturnType<typeof createClient> | null = null;
function getRefreshClient(): ReturnType<typeof createClient> {
  if (!_refreshClientInstance) {
    _refreshClientInstance = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
        storageKey: 'niva-refresh-client',
      },
    });
  }
  return _refreshClientInstance;
}

/**
 * Refresh a Supabase session using the stored refresh token.
 *
 * Returns the new { access_token, refresh_token } on success, or null on
 * failure. The caller must persist the new tokens.
 *
 * This is the ONLY place token refresh happens in the restaurant app.
 * Called from _layout.tsx during startup validation and from the API layer
 * when a 401 is received on any authenticated request.
 */
export async function refreshRestaurantSession(
  refreshToken: string
): Promise<{ access_token: string; refresh_token: string } | null> {
  try {
    const { data, error } = await getRefreshClient().auth.refreshSession({
      refresh_token: refreshToken,
    });
    if (error || !data?.session) return null;
    return {
      access_token: data.session.access_token,
      refresh_token: data.session.refresh_token,
    };
  } catch {
    return null;
  }
}

// ─── Partner Supabase auth (partner uses Supabase directly) ──────────────────

/**
 * Lazy singleton for partner sign-in.
 * Partner auth uses synthetic email: phone@partner.com
 *
 * Lazy creation means the customer web app does not pay the cost of a 4th
 * GoTrueClient instance even though it never performs partner authentication.
 * The partner app creates the client on its first auth call.
 *
 * storageKey is unique so the library does not emit "Multiple GoTrueClient
 * instances" console warnings when multiple clients share the same project URL.
 */
let _partnerClientInstance: ReturnType<typeof createClient> | null = null;
function getPartnerClient(): ReturnType<typeof createClient> {
  if (!_partnerClientInstance) {
    _partnerClientInstance = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
        storageKey: 'niva-partner-client',
      },
    });
  }
  return _partnerClientInstance;
}

/**
 * Direct reference to the partner client — provided for the partner app's
 * signOut call which references the client directly. Calling this getter
 * creates the client on first access; it is a no-op if already created.
 */
export function getPartnerSupabaseClient() { return getPartnerClient(); }
/** @deprecated Use getPartnerSupabaseClient() — kept for backward compatibility. */
export const partnerSupabaseClient = new Proxy(
  {} as ReturnType<typeof createClient>,
  { get: (_t, prop) => (getPartnerClient() as any)[prop] }
);

export const partnerAuthApi = {
  signIn: async (phone: string, password: string) => {
    const email = `${phone}@partner.com`;
    const { data, error } = await getPartnerClient().auth.signInWithPassword({
      email,
      password,
    });
    if (error) throw new Error(error.message);
    return data;
  },

  refreshSession: async (refreshToken: string) => {
    const { data, error } = await getPartnerClient().auth.refreshSession({
      refresh_token: refreshToken,
    });
    if (error) throw new Error(error.message);
    return data;
  },

  signOut: async (_token: string) => {
    // Sign out via supabase — best-effort
    try {
      await getPartnerClient().auth.signOut();
    } catch {
      // ignore
    }
  },
};

// ─── Customer APIs (NIVA customer app) ────────────────────────────────────────
//
// Customers authenticate with Supabase (real email/password + Google OAuth),
// exactly like the web frontend (see NIVA-Frontend/src/pages/CustomerLogin.js).
// Profile reads/writes go through the existing protected backend endpoints,
// which derive ownership from the verified JWT — never from a client-sent id.
//
// Response envelope for every /api/customers/* endpoint is { success, data }.

interface CustomerProfileResponse {
  success: boolean;
  data: Customer | null;
  message?: string;
}

export const customerApi = {
  /** Fetch the authenticated customer's profile. data is null if no record. */
  getProfile: (customerId: string, token: string) =>
    get<CustomerProfileResponse>(`/api/customers/${customerId}`, token),

  /**
   * Create or update the customer record. The backend ignores a client-sent id
   * and uses the token's user id, so this only ever writes the caller's own
   * profile. Used on first login to create the record.
   */
  upsertProfile: (
    payload: {
      id: string; name: string; email: string;
      phone?: string; college?: string; college_id?: string; gender?: string;
    },
    token: string
  ) => post<CustomerProfileResponse>('/api/customers/upsert', payload, token),

  /** Update editable profile fields. */
  updateProfile: (
    customerId: string,
    updates: {
      name?: string; phone?: string;
      college?: string; college_id?: string; gender?: string;
    },
    token: string
  ) => put<CustomerProfileResponse>(`/api/customers/update/${customerId}`, updates, token),
};

// ─── Customer Supabase auth ────────────────────────────────────────────────
//
// Mirrors the partner pattern: a lightweight client with NO auto-refresh and
// NO persisted session — the customer app persists tokens manually via
// expo-secure-store and refreshes them explicitly (startup validation + the
// 401 auto-recovery refresher registered in the app root layout).

export const customerSupabaseClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: {
    persistSession: false,
    autoRefreshToken: false,
    detectSessionInUrl: false,
    // Implicit flow returns the tokens directly in the redirect URL fragment,
    // so native (deep-link) Google sign-in can read them without a persisted
    // PKCE code verifier — which this stateless client (persistSession: false)
    // would not retain between opening the browser and the callback.
    flowType: 'implicit',
    // Unique key so the library does not emit "Multiple GoTrueClient instances"
    // when both the customer client and other shared-package clients initialise
    // from the same Supabase project URL.
    storageKey: 'niva-customer-client',
  },
});

export const customerAuthApi = {
  signIn: async (email: string, password: string) => {
    const { data, error } = await customerSupabaseClient.auth.signInWithPassword({
      email: email.trim(),
      password,
    });
    if (error) throw new Error(error.message);
    return data;
  },

  signUp: async (email: string, password: string) => {
    const { data, error } = await customerSupabaseClient.auth.signUp({
      email: email.trim(),
      password,
    });
    if (error) throw new Error(error.message);
    return data;
  },

  /**
   * Build the Google OAuth URL for a native (deep-link) redirect. The caller
   * opens this URL in an in-app browser (expo-web-browser) and, on return,
   * passes the token fragment / code back to completeOAuth().
   *
   * `redirectTo` MUST be a URL registered in the Supabase dashboard under
   * Authentication → URL Configuration → Redirect URLs (e.g. niva://auth-callback).
   */
  getOAuthUrl: async (redirectTo: string) => {
    const { data, error } = await customerSupabaseClient.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo, skipBrowserRedirect: true },
    });
    if (error) throw new Error(error.message);
    if (!data?.url) throw new Error('Could not start Google sign-in.');
    return data.url;
  },

  /** Exchange an OAuth authorization code (PKCE flow) for a session. */
  exchangeCodeForSession: async (code: string) => {
    const { data, error } = await customerSupabaseClient.auth.exchangeCodeForSession(code);
    if (error) throw new Error(error.message);
    return data;
  },

  /** Set a session directly from tokens returned in an OAuth redirect fragment. */
  setSession: async (accessToken: string, refreshToken: string) => {
    const { data, error } = await customerSupabaseClient.auth.setSession({
      access_token: accessToken,
      refresh_token: refreshToken,
    });
    if (error) throw new Error(error.message);
    return data;
  },

  refreshSession: async (refreshToken: string) => {
    const { data, error } = await customerSupabaseClient.auth.refreshSession({
      refresh_token: refreshToken,
    });
    if (error) throw new Error(error.message);
    return data;
  },

  signOut: async () => {
    try {
      await customerSupabaseClient.auth.signOut();
    } catch {
      // best-effort — local session is cleared by the caller regardless
    }
  },

  /** Send a password-reset email via Supabase. */
  resetPassword: async (email: string) => {
    const { error } = await customerSupabaseClient.auth.resetPasswordForEmail(email.trim());
    if (error) throw new Error(error.message);
    return true;
  },
};
