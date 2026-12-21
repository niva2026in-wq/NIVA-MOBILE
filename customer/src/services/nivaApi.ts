/**
 * NIVA Customer API
 *
 * Thin wrappers around the existing backend endpoints.
 * Mirrors the patterns from NIVA-Frontend/src/utils/apiClient.js.
 * Uses the shared `get`, `post`, `put`, `del` helpers from @niva/shared.
 *
 * All auth-required calls pass the token explicitly — the shared API layer
 * adds `Authorization: Bearer <token>` for us.
 */
import { createClient } from '@supabase/supabase-js';
import { SUPABASE_URL, SUPABASE_ANON_KEY, apiRequest } from '@niva/shared';

// ─── Public Supabase client (read-only data, no auth persistence) ─────────────
export const publicSupabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
});

// ─── Generic fetch helper ─────────────────────────────────────────────────────
//
// Delegates to the shared `apiRequest` so EVERY authenticated customer call
// (wallet, streak, orders, addresses, checkout …) gets the same transport
// guarantees the rest of the app relies on:
//   • 401 → transparent Supabase token refresh → retry once (setAuthRefresher,
//     registered in app/_layout.tsx). This is what fixes the Wallet page
//     failing with "Couldn't load your wallet" once the ~1h access token
//     expired — previously this helper used a bare fetch and surfaced the 401
//     as a hard failure instead of refreshing.
//   • 429 → exponential backoff retry.
// Errors are thrown as `Error` with `.status` / `.data`, matching the previous
// contract so existing callers (e.g. `err.status === 401`) keep working.
async function apiFetch<T>(
  path: string,
  options: RequestInit = {},
  token?: string,
): Promise<T> {
  return apiRequest<T>(path, options, token);
}

const apiGet  = <T>(path: string, token?: string) => apiFetch<T>(path, { method: 'GET' }, token);
const apiPost = <T>(path: string, body: unknown, token?: string) => apiFetch<T>(path, { method: 'POST', body: JSON.stringify(body) }, token);
const apiPut  = <T>(path: string, body: unknown, token?: string) => apiFetch<T>(path, { method: 'PUT',  body: JSON.stringify(body) }, token);
const apiDel  = <T>(path: string, body?: unknown, token?: string) => apiFetch<T>(path, { method: 'DELETE', body: body ? JSON.stringify(body) : undefined }, token);

// ─── Restaurants ─────────────────────────────────────────────────────────────
export const restaurantsApi = {
  /**
   * Public list of active restaurants from the backend.
   * When `collegeId` is passed, the backend returns ONLY restaurants allocated
   * to that college (allocation is enforced server-side). Omit it to list all
   * active restaurants (single-campus / legacy behaviour).
   */
  getActive: (collegeId?: string | null) =>
    apiGet<{ success: boolean; restaurants: Restaurant[] }>(
      `/api/restaurant-portal/restaurants/active${collegeId ? `?collegeId=${encodeURIComponent(collegeId)}` : ''}`
    ),

  /** All vendors (restaurant + vendor platforms) */
  getVendors: () =>
    apiGet<{ success: boolean; vendors: VendorInfo[] }>('/api/vendors/list'),
};

// ─── Colleges ────────────────────────────────────────────────────────────────
// College names are admin-configured in the DB (never hardcoded in the app).
// Cached for the session since the list changes rarely.
let _collegesCache: Array<{ id: string; name: string; code?: string }> | null = null;

export const collegesApi = {
  list: async () => {
    if (_collegesCache) return _collegesCache;
    const res = await apiGet<{ success: boolean; colleges: Array<{ id: string; name: string; code?: string }> }>(
      '/api/colleges'
    );
    _collegesCache = res.colleges || [];
    return _collegesCache;
  },

  /** Resolve a college_id from a (free-text) college name, case/space-insensitive. */
  resolveId: async (name?: string | null): Promise<string | null> => {
    if (!name || !name.trim()) return null;
    const list = await collegesApi.list();
    const n = name.trim().toLowerCase();
    const match = list.find((c) => (c.name || '').trim().toLowerCase() === n);
    return match ? match.id : null;
  },

  /**
   * Authoritative college_id for a customer: the stored structured
   * `college_id` wins; only when it's missing do we fall back to matching the
   * free-text college name. This is what every college-specific customer read
   * must use, so visibility/price/availability always key off the real id.
   */
  resolveCustomerCollegeId: async (
    customer?: { college_id?: string | null; college?: string | null } | null
  ): Promise<string | null> => {
    if (customer?.college_id) return customer.college_id;
    return collegesApi.resolveId(customer?.college);
  },
};

// ─── Menu ────────────────────────────────────────────────────────────────────

/** Everything the restaurant menu screen needs in one cacheable unit. */
export interface MenuBundle {
  restaurant: Restaurant | null;
  items: MenuItem[];
  restaurant_open: boolean;
  bestsellers: string[];
}

// Session-lifetime, in-memory cache for menu bundles (display-only; see
// menuApi.peekBundle / loadBundle). Keyed by restaurant + college so a
// customer never sees another college's prices/availability.
// TTL: 2 minutes — peekBundle returns null after expiry, forcing a fresh loadBundle.
const _bundleCache = new Map<string, MenuBundle>();
const _bundleCacheTs = new Map<string, number>();
const BUNDLE_CACHE_TTL = 2 * 60 * 1000; // 2 minutes
const bundleKey = (restaurantId: string, collegeId: string | null) =>
  `${restaurantId}|${collegeId ?? ''}`;

// Session cache of the full per-college category list, so the search screen can
// filter category suggestions instantly on every keystroke without re-hitting
// the network (categories change rarely). Keyed by college id. Cleared on a
// college switch via menuApi.clearCache().
const _categoryCache = new Map<string, HomeCategoryLite[]>();
export type HomeCategoryLite = { name: string; count: number; image_url?: string | null; normalized_name?: string };

// Short-TTL, in-memory cache of search responses, keyed by college+type+query,
// so a repeated query (delete-then-retype, filter-pill toggle, re-open) returns
// instantly instead of re-hitting the network. Display-only — a genuinely new
// query always revalidates against the backend, which stays the source of truth
// for college allocation, open/closed status, availability and pricing.
const _searchCache = new Map<string, { ts: number; data: { restaurants: Restaurant[]; items: SearchItem[] } }>();
const SEARCH_CACHE_TTL = 30 * 1000; // 30s

export const menuApi = {
  /**
   * Fetch menu items for a restaurant. When `collegeId` is provided, the price
   * and availability are resolved for THAT college (override else base) by the
   * backend, so SRM and VIT customers can see different prices / stock for the
   * same shared item. Without a college it falls back to the direct base read.
   */
  getMenuItems: async (restaurantId: string, collegeId?: string | null) => {
    if (collegeId) {
      const res = await apiGet<{ success: boolean; items: any[] }>(
        `/api/restaurant-portal/restaurants/${restaurantId}/menu?collegeId=${encodeURIComponent(collegeId)}`
      );
      return res.items ?? [];
    }
    const { data, error } = await publicSupabase
      .from('menu_items')
      .select('*')
      .eq('restaurant_id', restaurantId)
      .eq('is_active', true)
      .order('category');
    if (error) throw new Error(error.message);
    return data ?? [];
  },

  /**
   * Like getMenuItems but also returns the restaurant's per-college Open/Closed
   * status, so the menu screen can block ordering when the restaurant is closed
   * for the customer's college. Falls back to open when no college is known.
   */
  getMenuWithStatus: async (restaurantId: string, collegeId?: string | null) => {
    if (collegeId) {
      const res = await apiGet<{ success: boolean; items: any[]; restaurant_open?: boolean }>(
        `/api/restaurant-portal/restaurants/${restaurantId}/menu?collegeId=${encodeURIComponent(collegeId)}`
      );
      return { items: res.items ?? [], restaurant_open: res.restaurant_open !== false };
    }
    const { data, error } = await publicSupabase
      .from('menu_items')
      .select('*')
      .eq('restaurant_id', restaurantId)
      .eq('is_active', true)
      .order('category');
    if (error) throw new Error(error.message);
    return { items: data ?? [], restaurant_open: true };
  },

  getRestaurant: async (restaurantId: string) => {
    const { data, error } = await publicSupabase
      .from('restaurants')
      .select('*')
      .eq('id', restaurantId)
      .single();
    if (error) throw new Error(error.message);
    return data;
  },

  /**
   * Best-selling item IDs for a restaurant, ranked by total quantity sold
   * across completed/delivered orders. Returns [] on any error so callers
   * can fall back gracefully without breaking the menu screen.
   */
  getBestsellers: async (restaurantId: string, limit = 8): Promise<string[]> => {
    try {
      const res = await apiGet<{ success: boolean; item_ids: string[] }>(
        `/api/restaurant-portal/restaurants/${encodeURIComponent(restaurantId)}/bestsellers?limit=${limit}`,
      );
      return res.item_ids ?? [];
    } catch {
      return [];
    }
  },

  /**
   * Fetch restaurant + menu + bestsellers for the menu screen in one call and
   * cache the result in memory, keyed by restaurant + college.
   *
   * The screen uses a stale-while-revalidate pattern: `peekBundle` paints the
   * last-seen data instantly on re-open / back-navigation, while `loadBundle`
   * always refetches in the background so prices and availability stay current.
   * The cache is display-only — checkout still re-validates prices, college
   * allocation and availability on the server, so no stale price is ever
   * charged.
   */
  peekBundle: (restaurantId: string, collegeId: string | null): MenuBundle | null => {
    const key = bundleKey(restaurantId, collegeId);
    const ts = _bundleCacheTs.get(key);
    // Return null when the cache entry is expired — loadBundle will fetch fresh.
    if (!ts || Date.now() - ts > BUNDLE_CACHE_TTL) return null;
    return _bundleCache.get(key) ?? null;
  },

  loadBundle: async (restaurantId: string, collegeId: string | null): Promise<MenuBundle> => {
    const [restaurant, menu, bestsellers] = await Promise.all([
      menuApi.getRestaurant(restaurantId),
      menuApi.getMenuWithStatus(restaurantId, collegeId),
      menuApi.getBestsellers(restaurantId, 8),
    ]);
    const bundle: MenuBundle = {
      restaurant: (restaurant ?? null) as Restaurant | null,
      items: (menu.items ?? []) as MenuItem[],
      restaurant_open: menu.restaurant_open !== false,
      bestsellers: bestsellers ?? [],
    };
    const key = bundleKey(restaurantId, collegeId);
    _bundleCache.set(key, bundle);
    _bundleCacheTs.set(key, Date.now());
    return bundle;
  },

  /**
   * Drop every cached menu bundle. Called when the customer switches college so
   * no college-scoped prices/availability/bestsellers from the OLD campus can
   * linger (bundles are keyed by college, so this is belt-and-braces hygiene).
   */
  clearCache: () => {
    _bundleCache.clear();
    _bundleCacheTs.clear();
    _categoryCache.clear();
    _searchCache.clear();
  },

  /** Search menu items by name OR category. */
  searchItems: async (query: string, restaurantId?: string) => {
    const safe = query.replace(/[%,]/g, ' ').trim();
    let q = publicSupabase
      .from('menu_items')
      .select('*, restaurants(name)')
      .eq('is_active', true)
      .or(`name.ilike.%${safe}%,category.ilike.%${safe}%`);
    if (restaurantId) q = q.eq('restaurant_id', restaurantId);
    const { data, error } = await q.limit(50);
    if (error) throw new Error(error.message);
    return data ?? [];
  },

  /**
   * Distinct food categories for the Home screen, filtered and enriched by
   * the backend: college-aware, with admin-managed images and ordering.
   * Falls back to the direct Supabase aggregate (no images) if the backend
   * endpoint is unavailable.
   */
  getCategories: async (
    limit = 14,
    collegeId?: string | null,
  ): Promise<Array<{ name: string; count: number; image_url?: string | null; normalized_name?: string }>> => {
    // ── Backend (preferred) — college-aware + admin images ─────────────────
    try {
      const qs = collegeId ? `?collegeId=${encodeURIComponent(collegeId)}` : '';
      const res = await apiGet<{
        success: boolean;
        categories: Array<{ name: string; item_count: number; image_url: string | null; normalized_name: string }>;
      }>(`/api/home/categories${qs}`);
      if (res.success && res.categories.length > 0) {
        return res.categories
          .slice(0, limit)
          .map((c) => ({ name: c.name, count: c.item_count, image_url: c.image_url, normalized_name: c.normalized_name }));
      }
    } catch { /* fall through to direct Supabase */ }

    // ── Direct Supabase fallback — fetches images too from home_category_images ──
    const [itemsRes, imagesRes] = await Promise.all([
      publicSupabase
        .from('menu_items')
        .select('category')
        .eq('is_active', true)
        .not('category', 'is', null)
        .limit(2000),
      publicSupabase
        .from('home_category_images')
        .select('normalized_name, category_name, image_url, display_order, is_active'),
    ]);

    if (itemsRes.error) throw new Error(itemsRes.error.message);

    // Build image map keyed by normalised category name
    const imageMap = new Map<string, { image_url: string | null; display_order: number; is_active: boolean }>();
    for (const row of imagesRes.data ?? []) {
      imageMap.set(row.normalized_name, {
        image_url: row.image_url || null,
        display_order: row.display_order ?? 999,
        is_active: row.is_active !== false,
      });
    }

    const counts = new Map<string, number>();
    for (const row of itemsRes.data ?? []) {
      const raw = (row as any).category;
      if (!raw || typeof raw !== 'string') continue;
      const name = raw.trim();
      if (!name) continue;
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }

    return Array.from(counts.entries())
      .map(([name, count]) => {
        const norm = name.toLowerCase();
        const admin = imageMap.get(norm);
        // Skip categories the admin explicitly disabled
        if (admin && admin.is_active === false) return null;
        return {
          name,
          count,
          image_url: admin?.image_url ?? null,
          normalized_name: norm,
        };
      })
      .filter(Boolean)
      .sort((a: any, b: any) => {
        // Admin-ordered categories come first (by display_order), then by count
        const aOrder = imageMap.get(a.normalized_name)?.display_order ?? 999;
        const bOrder = imageMap.get(b.normalized_name)?.display_order ?? 999;
        if (aOrder !== bOrder) return aOrder - bOrder;
        return b.count - a.count;
      })
      .slice(0, limit) as Array<{ name: string; count: number; image_url: string | null; normalized_name: string }>;
  },

  /**
   * College-aware unified search via the backend.
   * Returns restaurants AND items that are available to the given college,
   * with college-specific prices. Filters out closed/disabled restaurants and
   * out-of-stock items server-side so the client never needs to filter.
   */
  searchAll: async (
    query: string,
    collegeId?: string | null,
    type: 'all' | 'restaurants' | 'items' = 'all',
    signal?: AbortSignal,
  ): Promise<{ restaurants: Restaurant[]; items: SearchItem[] }> => {
    const q = query.trim();
    const key = `${collegeId ?? ''}|${type}|${q.toLowerCase()}`;

    // Serve a recent identical query from cache — instant, and no duplicate request.
    const hit = _searchCache.get(key);
    if (hit && Date.now() - hit.ts < SEARCH_CACHE_TTL) return hit.data;

    const qs = new URLSearchParams({ q: query, type });
    if (collegeId) qs.set('collegeId', collegeId);
    // NOTE: the backend route is `/restaurants/search` (see routes/restaurantPortal.js
    // mounted at /api/restaurant-portal). The previous `/api/restaurant-portal/search`
    // path 404'd on every keystroke, which is why search returned no results.
    // `signal` lets the search screen cancel a superseded keystroke's request.
    const res = await apiRequest<{
      success: boolean;
      restaurants: Restaurant[];
      items: SearchItem[];
    }>(`/api/restaurant-portal/restaurants/search?${qs.toString()}`, { method: 'GET', signal });
    const data = {
      restaurants: res.restaurants ?? [],
      items: res.items ?? [],
    };
    _searchCache.set(key, { ts: Date.now(), data });
    if (_searchCache.size > 60) {
      const oldest = _searchCache.keys().next().value;
      if (oldest) _searchCache.delete(oldest);
    }
    return data;
  },

  /**
   * Live category suggestions for the search screen. Reuses the existing,
   * college-aware getCategories() (admin images + ordering) and filters the
   * cached list client-side so typing stays instant. Prefix matches rank first,
   * then by item count. Duplicates (by normalised name) are removed.
   */
  searchCategories: async (
    query: string,
    collegeId?: string | null,
    limit = 8,
  ): Promise<HomeCategoryLite[]> => {
    const q = (query || '').trim().toLowerCase();
    if (!q) return [];
    const key = collegeId ?? '';
    let all = _categoryCache.get(key);
    if (!all) {
      all = await menuApi.getCategories(200, collegeId).catch(() => [] as HomeCategoryLite[]);
      _categoryCache.set(key, all);
    }
    const seen = new Set<string>();
    const matches: HomeCategoryLite[] = [];
    for (const c of all) {
      const norm = (c.normalized_name || c.name || '').toLowerCase();
      if (!norm || seen.has(norm)) continue;
      if (norm.includes(q) || (c.name || '').toLowerCase().includes(q)) {
        seen.add(norm);
        matches.push(c);
      }
    }
    matches.sort((a, b) => {
      const ap = a.name.toLowerCase().startsWith(q) ? 0 : 1;
      const bp = b.name.toLowerCase().startsWith(q) ? 0 : 1;
      if (ap !== bp) return ap - bp;
      return (b.count || 0) - (a.count || 0);
    });
    return matches.slice(0, limit);
  },

  /**
   * All in-stock, available items for a category, filtered by college.
   * Used by the category results screen.
   */
  getCategoryItems: async (
    categoryName: string,
    collegeId?: string | null,
  ): Promise<SearchItem[]> => {
    const name = (categoryName || '').trim();
    if (!name) return [];

    // ── Backend (preferred) — college-aware pricing + availability ─────────
    try {
      const qs = new URLSearchParams({ category: name });
      if (collegeId) qs.set('collegeId', collegeId);
      const res = await apiGet<{ success: boolean; items: SearchItem[] }>(
        `/api/restaurant-portal/restaurants/category-items?${qs.toString()}`,
      );
      if (res.success && (res.items?.length ?? 0) > 0) return res.items;
      // If the backend responds successfully with an empty list we still fall
      // through to the direct read below — the dedicated endpoint may be absent
      // on an older deployment, in which case it can return nothing.
    } catch { /* fall through to direct Supabase read */ }

    // ── Direct Supabase fallback — resilient when the backend route is
    //    unavailable (older deployment) or errors. Shows all in-stock,
    //    active items for the category from open restaurants. College-specific
    //    pricing/allocation is not applied here (degraded, read-only path). ──
    try {
      const { data, error } = await publicSupabase
        .from('menu_items')
        .select(
          'id, name, description, category, image_url, is_veg, in_stock, price, restaurant_id, ' +
          'restaurants!inner(id, name, is_active, restaurant_available, badge_url, image_url, delivery_time_min, delivery_time_max, rating, rating_count)'
        )
        .eq('is_active', true)
        .eq('in_stock', true)
        .ilike('category', name)
        .eq('restaurants.is_active', true)
        .eq('restaurants.restaurant_available', true)
        .order('name', { ascending: true })
        .limit(200);

      if (error) throw new Error(error.message);

      return (data ?? []).map((it: any): SearchItem => {
        const r = Array.isArray(it.restaurants) ? it.restaurants[0] : it.restaurants;
        return {
          id: it.id,
          name: it.name,
          description: it.description,
          category: it.category,
          image_url: it.image_url,
          is_veg: it.is_veg,
          in_stock: it.in_stock !== false,
          price: it.price,
          restaurant_id: it.restaurant_id,
          college_open: r ? r.restaurant_available !== false : false,
          restaurants: r
            ? {
                id: r.id,
                name: r.name,
                badge_url: r.badge_url,
                image_url: r.image_url,
                delivery_time_min: r.delivery_time_min,
                delivery_time_max: r.delivery_time_max,
                rating: r.rating,
                rating_count: r.rating_count,
              }
            : null,
        };
      });
    } catch {
      return [];
    }
  },

  searchRestaurants: async (query: string) => {
    const { data, error } = await publicSupabase
      .from('restaurants')
      .select('*')
      .eq('is_active', true)
      .or(`name.ilike.%${query}%,cuisine.ilike.%${query}%`)
      .limit(20);
    if (error) throw new Error(error.message);
    return data ?? [];
  },
};

// ─── Hero Banners ─────────────────────────────────────────────────────────────
export const bannersApi = {
  // Pass the customer's collegeId so college-specific banners are honoured. The
  // backend returns global banners (college_id NULL) + this college's banners;
  // a college-specific banner never leaks to another college.
  getBanners: (platform: 'foods' | 'deliveries', collegeId?: string | null) =>
    apiGet<{ success: boolean; banners: HeroBanner[] }>(
      `/api/hero-banners?platform=${platform}${collegeId ? `&collegeId=${encodeURIComponent(collegeId)}` : ''}`
    ),
};

// ─── Customer Orders ──────────────────────────────────────────────────────────
export const ordersApi = {
  // Returns { success, data: Order[] }
  getMyOrders: (customerId: string, token: string) =>
    apiGet<{ success: boolean; data: any[] }>(`/api/orders/customer/${customerId}`, token),

  /**
   * Convenience: fetch a single order from the customer's order list by ID.
   * No single-order endpoint exists on the backend — this filters the full list.
   * Returns null when the order is not found or on error.
   */
  getOrderById: async (customerId: string, orderId: string, token: string): Promise<any | null> => {
    try {
      const res = await ordersApi.getMyOrders(customerId, token);
      if (!res.success) return null;
      return (res.data ?? []).find((o: any) => o.id === orderId) ?? null;
    } catch {
      return null;
    }
  },
};

// ─── Single Order — no dedicated endpoint; fetch from customer list ───────────
// Use Supabase Realtime for live status (see realtimeService in @niva/shared).

// ─── Saved Addresses ─────────────────────────────────────────────────────────
// Backend returns { success, data: address[] }
export const addressApi = {
  getAddresses: (customerId: string, token: string) =>
    apiGet<{ success: boolean; data: SavedAddress[] }>(`/api/customers/${customerId}/addresses`, token),

  addAddress: (customerId: string, address: Partial<SavedAddress> & { hostelName: string; roomNumber: string }, token: string) =>
    apiPost<{ success: boolean; data: SavedAddress }>(`/api/customers/${customerId}/addresses`, address, token),

  updateAddress: (customerId: string, addressId: string, updates: Partial<SavedAddress>, token: string) =>
    apiPut<{ success: boolean; data: SavedAddress }>(`/api/customers/${customerId}/addresses/${addressId}`, updates, token),

  setDefault: (customerId: string, addressId: string, token: string) =>
    apiPut<{ success: boolean }>(`/api/customers/${customerId}/addresses/${addressId}/default`, {}, token),

  deleteAddress: (customerId: string, addressId: string, token: string) =>
    apiDel<{ success: boolean }>(`/api/customers/${customerId}/addresses/${addressId}`, undefined, token),
};

// ─── Streak ───────────────────────────────────────────────────────────────────
export const streakApi = {
  getStreak: (token: string) =>
    apiGet<{ success: boolean; campaigns: any[] }>('/api/streak', token),

  getRewardCoupons: (token: string) =>
    apiGet<{ success: boolean; coupons: any[] }>('/api/streak/coupons', token),
};

// ─── Wallet ───────────────────────────────────────────────────────────────────
// All money math is server-side (lib/walletService). The app only renders what
// the backend returns — it never computes or fabricates a balance/amount.
export const walletApi = {
  getWallet: (token: string) =>
    apiGet<{ success: boolean; wallet: WalletSummary }>('/api/wallet', token),

  /** @param limit max 200 */
  getTransactions: (token: string, limit = 50) =>
    apiGet<{ success: boolean; transactions: WalletTransaction[] }>(`/api/wallet/transactions?limit=${limit}`, token),

  getRewards: (token: string) =>
    apiGet<{ success: boolean; rewards: WalletReward[] }>('/api/wallet/rewards', token),

  /**
   * Ensure a scratch-card reward exists for `orderId` (creates one if the
   * backend hasn't generated it yet) and return it.  Used by the post-order
   * scratch-card experience so the card is ready the moment the success
   * animation finishes.  Amount is hidden (null) until the customer scratches.
   */
  getRewardByOrder: (orderId: string, token: string) =>
    apiGet<{ success: boolean; reward: WalletReward | null }>(`/api/wallet/rewards/by-order/${orderId}`, token),

  claimReward: (rewardId: string, token: string) =>
    apiPost<ClaimRewardResult>(`/api/wallet/rewards/${rewardId}/claim`, {}, token),
};

// ─── Delivery Availability ────────────────────────────────────────────────────
export const deliveryApi = {
  checkAvailability: () =>
    apiGet<{ available: boolean; reason?: string; slots?: DeliverySlotInfo }>('/api/delivery-availability'),
};

// ─── Partner Availability (Block + Room Delivery) ─────────────────────────────
// Called at checkout to check whether a delivery partner is available before
// the customer commits to placing an order.
//
// Block Delivery: any active+online partner qualifies (no gender restriction).
// Room Delivery:  partner gender must match the selected hostel's gender.
//
// The backend enforces this again at order creation — this pre-flight check is
// to give the customer early, accurate feedback before they enter the payment flow.
export const partnerAvailabilityApi = {
  /**
   * Check if an eligible delivery partner is available.
   *
   * @param deliveryType  'block' | 'room'
   * @param hostelType    'boys' | 'girls'  — required when deliveryType='room'
   * @returns { available: boolean, message?: string }
   *
   * Strategy: attempt the unified /partner-availability endpoint first (added
   * in backend PR X). If it 404s (not yet deployed), fall back to:
   *   room  → /instant-availability (the production endpoint that already exists)
   *   block → optimistically return available=true (the backend enforces this at
   *            order creation anyway; a false negative just blocks the UI without
   *            any server-side benefit).
   */
  check: async (
    deliveryType: 'block' | 'room',
    hostelType?: 'boys' | 'girls',
  ): Promise<{ success: boolean; available: boolean; message?: string }> => {
    // ── Primary: unified endpoint (present after backend deploy) ─────────
    try {
      const params = new URLSearchParams({ deliveryType });
      if (deliveryType === 'room' && hostelType) params.set('hostelType', hostelType);
      return await apiGet<{ success: boolean; available: boolean; message?: string }>(
        `/api/delivery/partner-availability?${params.toString()}`,
      );
    } catch { /* 404 or network error — try fallbacks below */ }

    // ── Room delivery fallback: use the existing production endpoint ───────
    if (deliveryType === 'room' && hostelType) {
      try {
        return await apiGet<{ success: boolean; available: boolean; message?: string }>(
          `/api/delivery/instant-availability?hostelType=${encodeURIComponent(hostelType)}`,
        );
      } catch { /* fall through */ }
    }

    // ── Block delivery fallback: treat as available (backend double-checks) ─
    // The backend independently prevents order placement if no partner is free,
    // so returning true here is safe — it just skips the pre-flight grey-out.
    if (deliveryType === 'block') {
      return { success: true, available: true };
    }

    return { success: true, available: false, message: 'Could not check partner availability.' };
  },
};

// ─── Delivery Blocks (Block Delivery) ─────────────────────────────────────────
// GET /api/delivery/blocks?collegeId= returns the per-college block list from
// the delivery_blocks table (migration 023). Used by the customer checkout to
// show selectable block options and display the preview fee; the backend
// recomputes the ACTUAL charge at order creation from the same table.
//
// Strategy:
//   1. Direct Supabase query — delivery_blocks has a public read policy so the
//      anon key can SELECT it directly (no backend round-trip needed).
//   2. Backend API fallback — in case the Supabase table is not yet reachable.
//   3. Hardcoded seed fallback — if migration 023 hasn't been applied yet the
//      table is empty; return the seeded SRM University AP blocks so the UI
//      always shows something usable.
export interface DeliveryBlock {
  id: string;
  name: string;
  fee_upto: number;
  fee_above: number;
  packet_threshold: number;
  is_active: boolean;
  sort_order: number;
}

/** Default SRM University AP college UUID (see migration 023 seed). */
const SRM_COLLEGE_ID = '00000000-0000-0000-0000-0000000000a1';

/** Static fallback blocks (mirrors migration 023 seed) used when the DB table
 *  is not yet populated.  The backend still recomputes actual charges at order
 *  creation, so these are display-only placeholders. */
const FALLBACK_BLOCKS: DeliveryBlock[] = [
  { id: 'fb-v',   name: 'V-Block',   fee_upto:  9, fee_above: 19, packet_threshold: 4, is_active: true, sort_order: 1 },
  { id: 'fb-sr',  name: 'SR-Block',  fee_upto:  9, fee_above: 19, packet_threshold: 4, is_active: true, sort_order: 2 },
  { id: 'fb-xl',  name: 'X-Lab',     fee_upto:  9, fee_above: 19, packet_threshold: 4, is_active: true, sort_order: 3 },
  { id: 'fb-cv',  name: 'CV Raman',  fee_upto: 19, fee_above: 29, packet_threshold: 4, is_active: true, sort_order: 4 },
  { id: 'fb-nab', name: 'NAB',       fee_upto: 19, fee_above: 29, packet_threshold: 4, is_active: true, sort_order: 5 },
];

export const blocksApi = {
  getBlocks: async (collegeId?: string | null): Promise<{ success: boolean; blocks: DeliveryBlock[] }> => {
    const cid = collegeId || SRM_COLLEGE_ID;

    // ── 1. Supabase direct query (public read policy on delivery_blocks) ────
    try {
      const { data, error } = await publicSupabase
        .from('delivery_blocks')
        .select('id, name, fee_upto, fee_above, packet_threshold, is_active, sort_order')
        .eq('college_id', cid)
        .eq('is_active', true)
        .order('sort_order', { ascending: true });
      if (!error && Array.isArray(data)) {
        // Return whatever the DB has (may be empty — that's correct for colleges
        // with no blocks configured). Do NOT fall through to SRM fallback.
        if (data.length > 0) {
          return { success: true, blocks: data as DeliveryBlock[] };
        }
        // DB query succeeded but returned empty — this college has no blocks.
        // Only use static fallback if this IS the SRM college (migration 023 seed
        // may not yet be applied). For all other colleges an empty list is correct.
        if (cid !== SRM_COLLEGE_ID) {
          return { success: true, blocks: [] };
        }
      }
    } catch { /* fall through */ }

    // ── 2. Backend API fallback ────────────────────────────────────────────
    try {
      const result = await apiGet<{ success: boolean; blocks: DeliveryBlock[] }>(
        `/api/delivery/blocks?collegeId=${encodeURIComponent(cid)}`,
      );
      if (result.success) {
        // Backend correctly returns only this college's blocks (empty is fine).
        if (result.blocks.length > 0 || cid !== SRM_COLLEGE_ID) {
          return result;
        }
      }
    } catch { /* fall through */ }

    // ── 3. Static seed fallback — ONLY for SRM when migration 023 not yet applied ──
    // For Amrita / VIT with no configured blocks we return empty; the customer
    // app shows the proper "No Block Delivery available" message.
    if (cid === SRM_COLLEGE_ID) {
      return { success: true, blocks: FALLBACK_BLOCKS };
    }
    return { success: true, blocks: [] };
  },
};

// ─── Room Delivery Order Creation ─────────────────────────────────────────────
export const roomDeliveryApi = {
  createOrder: (payload: RoomDeliveryPayload, token: string) =>
    apiPost<RoomDeliveryOrderResult>('/api/orders/external-room-delivery', payload, token),

  verifyPayment: (payload: RazorpayVerifyPayload, token: string) =>
    apiPost<PaymentVerifyResult>('/api/payment/verify', payload, token),

  verifyPaymentCod: (payload: RazorpayVerifyPayload, token: string) =>
    apiPost<PaymentVerifyResult>('/api/payment/verify-external-room-delivery-cod', payload, token),
};

// ─── Restaurant Order (checkout) ─────────────────────────────────────────────
//
// Contract mirrors the production website (NIVA-Frontend/src/pages/CheckoutPage.js):
//   • Prepaid  → POST /api/payment/create-order → { key, order:{ id, amount } }
//                then open Razorpay, then POST /api/payment/verify.
//   • COD      → two-step advance flow: POST /api/orders/foods-cod-initiate
//                → open Razorpay for the advance → POST /api/payment/verify-foods-cod-advance.
// The backend is authoritative for every amount; the client never computes the
// payable total for order creation.
export const checkoutApi = {
  /** Prepaid: create a server-priced Razorpay order. */
  createOrder: (payload: CheckoutPayload, token: string) =>
    apiPost<CreateOrderResult>('/api/payment/create-order', payload, token),

  /** Prepaid: verify a captured payment (webhook is the source of truth). */
  verifyPayment: (payload: RazorpayVerifyPayload & { customer_id?: string }, token: string) =>
    apiPost<VerifyPaymentResult>('/api/payment/verify', payload, token),

  /** Prepaid: recover an order when verify never confirmed. */
  recoverPayment: (payload: { razorpay_order_id: string; razorpay_payment_id?: string; customer_id?: string }, token: string) =>
    apiPost<VerifyPaymentResult>('/api/payment/recover', payload, token),

  /** COD step 1: create a Razorpay order for the COD advance only. */
  initiateCod: (payload: CheckoutPayload, token: string) =>
    apiPost<CodInitiateResult>('/api/orders/foods-cod-initiate', payload, token),

  /** COD step 2: verify the advance payment and create the COD order. */
  verifyCod: (payload: RazorpayVerifyPayload & { customer_id?: string }, token: string) =>
    apiPost<CodVerifyResult>('/api/payment/verify-foods-cod-advance', payload, token),
};

// ─── College-wise Ordering Slots ──────────────────────────────────────────────
// Reuses the existing public slot system (slot_templates → slot_instances).
// GET /api/slots?collegeId=&restaurantId=&days= returns the ADMIN-configured
// slots for that college only — never hardcoded timings. Availability and
// capacity are recomputed server-side; the DB trigger is the final authority at
// order creation.
export interface CustomerSlotAvailability {
  roomBoys: boolean;
  roomGirls: boolean;
  block: boolean;
}
export interface CustomerSlot {
  id: string;            // slot_instance_id — what the order stores
  date: string;          // 'YYYY-MM-DD'
  startTs: string;
  endTs: string;
  label: string;         // e.g. "12:00 PM – 1:00 PM"
  availability: CustomerSlotAvailability;
  bookable: boolean;
  capacityRemaining: number | null;
}
export interface SlotsResult {
  success: boolean;
  collegeId: string;
  scheduled: CustomerSlot[];
  anyScheduledBookable: boolean;
  availableNow?: {
    restaurantOpen: boolean; roomBoys: boolean; roomGirls: boolean; block: boolean; normal: boolean;
  };
}
export const slotsApi = {
  /** Admin-configured slots for the selected college (chronological). */
  getSlots: (opts: { collegeId?: string | null; restaurantId?: string | null; days?: number }) => {
    const params = new URLSearchParams();
    params.set('days', String(opts.days ?? 7));
    if (opts.restaurantId) params.set('restaurantId', opts.restaurantId);
    if (opts.collegeId) params.set('collegeId', opts.collegeId);
    return apiGet<SlotsResult>(`/api/slots?${params.toString()}`);
  },
};

// ─── Coupons ──────────────────────────────────────────────────────────────────
// Mirrors the website: POST /api/coupon/validate (singular). The backend
// re-prices the cart from the DB and returns the authoritative discount in
// `pricing.discountAmount`. This is a preview; order creation re-validates.
export interface CouponValidateBody {
  couponCode: string;
  cartItems: Array<{ id: string; quantity: number; price?: number; name?: string; restaurant_id?: string | null }>;
  deliveryType?: string;
  hostelType?: string | null;
  hostelName?: string | null;
  customerId?: string | null;
}

export interface CouponValidateResult {
  success: boolean;
  message?: string;
  error_code?: string;
  coupon?: {
    code: string;
    name?: string;
    discountType?: string;
    discountValue?: number;
    freeRoomDelivery?: boolean;
    waiveGst?: boolean;
  };
  pricing?: {
    discountAmount?: number;
    finalTotal?: number;
    roomDeliveryDiscount?: number;
    originalRoomDeliveryCharge?: number;
    finalRoomDeliveryCharge?: number;
  };
}

export const couponApi = {
  validateCoupon: (body: CouponValidateBody, token?: string) =>
    apiPost<CouponValidateResult>('/api/coupon/validate', body, token),
};

// ─── Types (matches backend / shared types) ───────────────────────────────────
export interface Restaurant {
  id: string;
  name: string;
  cuisine?: string;
  location?: string;
  restaurant_available?: boolean;
  is_active?: boolean;
  /** Per-college Open/Closed (owner toggle) for the customer's selected college. */
  college_open?: boolean;
  rating?: number;
  rating_count?: number;
  image_url?: string;
  badge_url?: string;
  banner_url?: string;
  owner_phone?: string;
  description?: string;
  min_order?: number;
  avg_delivery_time?: string;
  /** Backend returns these as separate numbers; derived delivery time display */
  delivery_time_min?: number;
  delivery_time_max?: number;
}

export interface VendorInfo {
  id: string;
  slug: string;
  name: string;
  tagline?: string;
  description?: string;
  banner_image?: string;
  logo_image?: string;
  isOpen?: boolean;
  acceptingOrders?: boolean;
}

export interface MenuItem {
  id: string;
  name: string;
  category: string;
  price: number;
  image_url?: string;
  is_veg: boolean;
  in_stock: boolean;
  restaurant_id: string;
  description?: string;
  rating?: number;
}

export interface HeroBanner {
  id: string;
  platform: 'foods' | 'deliveries';
  image_url: string;
  title?: string;
  description?: string;
  button_text?: string;
  redirect_link?: string;
  display_order: number;
}

export interface SavedAddress {
  id: string;
  customer_id?: string;
  label?: string;
  hostel_name: string;
  hostel_type: 'boys' | 'girls';
  room_number: string;
  college?: string;
  landmark?: string;
  delivery_notes?: string;
  recipient_name?: string;
  recipient_phone?: string;
  address_type?: 'self' | 'other';
  is_default?: boolean;
  created_at?: string;
}

/**
 * Wallet summary — mirrors the backend `getWalletSummary` response EXACTLY
 * (lib/walletService.js). All money is server-computed; the app only renders
 * what the backend returns. Fields are camelCase to match the JSON payload.
 *
 * ₹10 unlock: `unlockThreshold` (rupees) / `unlockThresholdPaise` (1000).
 * Unlock is sticky and backend-authoritative via `unlocked`; the app never
 * decides eligibility. `remainingToUnlock` is already clamped ≥ 0 server-side.
 */
export interface WalletSummary {
  exists?: boolean;
  balance: number;
  spendable: number;
  totalEarned: number;
  totalSpent: number;
  unlocked: boolean;
  unlockThreshold: number;        // rupees (10)
  remainingToUnlock: number;      // rupees, never negative
  // Paise-precision fields for exact progress math (optional on older backends)
  balancePaise?: number;
  spendablePaise?: number;
  totalEarnedPaise?: number;
  totalSpentPaise?: number;
  unlockThresholdPaise?: number;  // 1000
  remainingToUnlockPaise?: number;
  progressPaise?: number;         // min(totalEarned, threshold)
  unlockedAt?: string | null;
}

export interface WalletReward {
  id: string;
  /** pending (unscratched) | scratched | credited | void */
  status: 'pending' | 'scratched' | 'credited' | 'void';
  /** null while still pending — the backend never leaks an unscratched amount. */
  amount: number | null;
  orderId: string;
  orderNumber?: string;
  vendorName?: string;
  rewardTier?: string;
  isFirstOrder?: boolean;
  deliveredAt?: string | null;
  createdAt: string;
  scratchedAt?: string | null;
}

export interface WalletTransaction {
  id: string;
  orderId?: string | null;
  rewardId?: string | null;
  /** credit | debit | cashback | refund | hold | release (server-defined). */
  type: string;
  amount: number;
  balanceBefore?: number;
  balanceAfter?: number;
  description?: string;
  status?: string;
  createdAt: string;
}

export interface ClaimRewardResult {
  success: boolean;
  amount: number;
  rewardStatus?: WalletReward['status'];
  credited?: boolean;
  pendingDelivery?: boolean;
  void?: boolean;
  newBalance?: number;
  unlocked?: boolean;
  alreadyClaimed?: boolean;
  isFirstOrder?: boolean;
  message: string;
}

export interface DeliverySlotInfo {
  lunch?: { available: boolean; label: string };
  evening?: { available: boolean; label: string };
}

export interface RoomDeliveryPayload {
  customerId: string;
  hostelName: string;
  hostelType: 'boys' | 'girls';
  roomNumber?: string;
  numberOfPackets: number;
  vendorPlatform: string;
  paymentMethod: 'online' | 'cod';
  foodAmount?: number;
  vendorOrderType: 'prepaid' | 'cod';
  description?: string;
  recipientName?: string;
  recipientPhone?: string;
  college?: string;
}

export interface RoomDeliveryOrderResult {
  success: boolean;
  razorpayOrderId?: string;
  orderId?: string;
  amount?: number;
  key?: string;
  message?: string;
}

export interface RazorpayVerifyPayload {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
  customer_name?: string;
  customer_email?: string;
  customer_phone?: string;
  customer_college?: string;
}

/** Order row returned by the backend after a successful order creation. */
export interface OrderRecord {
  id: string;
  order_number?: string;
  customer_id?: string;
  total_amount?: number;
  status?: string;
  [key: string]: unknown;
}

export interface VerifyPaymentResult {
  success: boolean;
  order?: OrderRecord;
  message?: string;
  error_code?: string;
}

/**
 * Verify result for the NIVA Deliveries (external room-delivery) flow.
 * That family of endpoints returns `orderId` directly; kept separate from the
 * restaurant checkout's VerifyPaymentResult to avoid conflating the two.
 */
export interface PaymentVerifyResult {
  success: boolean;
  orderId?: string;
  orderNumber?: string;
  order?: OrderRecord;
  message?: string;
}

/** A menu item returned by the unified search or category-items endpoint. */
export interface SearchItem {
  id: string;
  name: string;
  description?: string;
  category: string;
  image_url?: string;
  is_veg: boolean;
  in_stock: boolean;
  price: number;
  restaurant_id: string;
  college_open?: boolean;
  restaurants?: {
    id: string;
    name: string;
    badge_url?: string;
    image_url?: string;
    delivery_time_min?: number;
    delivery_time_max?: number;
    rating?: number;
    rating_count?: number;
  } | null;
}

/** Admin-managed category entry returned by GET /api/home/categories. */
export interface HomeCategory {
  name: string;
  normalized_name: string;
  image_url: string | null;
  display_order: number;
  item_count: number;
}
/**
 * Checkout request — identical in shape to the website's create-order /
 * foods-cod-initiate body. `deliveryMode` (WHEN) and `deliveryType` (WHERE) are
 * orthogonal, and `deliverySlot` + `deliveryDate` are ALWAYS required by the
 * backend (instant orders send 'Instant Delivery' + today's date).
 */
export interface CheckoutPayload {
  customerId: string;
  vendorId: string | null;
  cartItems: Array<{ id: string; name: string; quantity: number; productType: string; type: string }>;
  deliveryMode: 'instant' | 'slot';
  deliverySlot: string;
  deliveryDate: string;
  deliveryType: 'room' | 'block' | 'normal';
  hostelName?: string | null;
  hostelType?: string | null;
  roomNumber?: string | null;
  deliveryBlock?: string | null;
  roomDeliveryCharge?: number;
  couponCode?: string | null;
  /** Customer's selected college — backend validates it against the
   *  restaurant's allocation and stores it on the order. */
  collegeId?: string | null;
  /** Slot delivery: 'scheduled' (a college slot_instance) or 'available_now'. */
  orderMode?: 'scheduled' | 'available_now';
  /** The booked college slot_instance id (null for Instant/Available-Now). */
  slotInstanceId?: string | null;
}

/** POST /api/payment/create-order response (prepaid). */
export interface CreateOrderResult {
  success: boolean;
  key?: string;
  order?: { id: string; amount: number; amountInRupees?: number; currency?: string; receipt?: string };
  pricing?: { finalAmount?: number; grossAmount?: number; [key: string]: unknown };
  message?: string;
  error_code?: string;
}

/** POST /api/orders/foods-cod-initiate response (COD advance). */
export interface CodInitiateResult {
  success: boolean;
  key?: string;
  razorpayOrderId?: string;
  amount?: number;          // paise — Razorpay uses this
  amountInRupees?: number;  // for display
  codAdvance?: number;      // advance collected online
  message?: string;
  error_code?: string;
  /**
   * Direct COD order: returned when the admin has disabled COD advance for
   * this college OR the calculated advance is ₹0.
   * When true, NO Razorpay payment is required — navigate straight to the
   * order confirmation screen using `orderId`.
   */
  freeAdvance?: boolean;
  orderId?: string;         // set when freeAdvance === true
}

/** POST /api/payment/verify-foods-cod-advance response. */
export interface CodVerifyResult {
  success: boolean;
  orderId?: string;
  codAdvance?: number;
  message?: string;
}

// ─── Campus Pricing Config ─────────────────────────────────────────────────────
// Customer-facing read of charge_config.  All amounts come from the backend
// (never hardcoded in the app).  Used by the cart/checkout screen to render
// accurate fee breakdowns with FREE strikethrough for ₹0 charges, and to
// compute the customer savings summary.
export interface CollegePricingConfig {
  // Delivery fees
  normal_delivery_fee:        number;
  room_delivery_fee_standard: number;
  room_delivery_fee_premium:  number;
  // Per-college Room Delivery enabled flag (migration 040).
  // When false, customers cannot place room-delivery orders for this college.
  room_delivery_enabled:      boolean;
  // Prepaid percentage charge (waived by backend promotion; exposed here so the
  // cart can show the correct total savings figure, e.g. 9% × subtotal for Amrita).
  prepaid_percent:            number;
  // Platform fee (prepaid only)
  platform_fee:               number;
  platform_fee_enabled:       boolean;
  // COD advance
  cod_advance_enabled:        boolean;
  cod_flat_amount:            number;
  cod_flat_threshold:         number;
  cod_percent:                number;
  // GST + handling (usually off)
  gst_enabled:                boolean;
  gst_percent:                number;
  gst_applies_to:             string;
  handling_enabled:           boolean;
  handling_amount:            number;
  // Reference/list amounts for FREE strikethrough display
  platform_fee_ref:           number;
  cod_advance_ref:            number;
  normal_delivery_fee_ref:    number;
  room_delivery_fee_ref:      number;
}

/** Hard-coded defaults that mirror pricing.js constants.  Used as a fallback
 *  when the backend is unreachable so the checkout never breaks. */
export const DEFAULT_PRICING_CONFIG: CollegePricingConfig = {
  normal_delivery_fee:        0,
  room_delivery_fee_standard: 19,
  room_delivery_fee_premium:  29,
  room_delivery_enabled:      true,
  prepaid_percent:            0.03, // matches pricing.js PREPAID_PERCENT default
  platform_fee:               9,
  platform_fee_enabled:       true,
  cod_advance_enabled:        true,
  cod_flat_amount:            9,
  cod_flat_threshold:         500,
  cod_percent:                0.04,
  gst_enabled:                false,
  gst_percent:                0,
  gst_applies_to:             'food_subtotal',
  handling_enabled:           false,
  handling_amount:            0,
  platform_fee_ref:           9,
  cod_advance_ref:            9,
  normal_delivery_fee_ref:    0,
  room_delivery_fee_ref:      29,
};

export const pricingApi = {
  /**
   * Load the college's price config from the backend.
   * Returns the full charge_config row (delivery fees, platform fee, COD
   * advance, reference amounts for FREE display).
   * Falls back to DEFAULT_PRICING_CONFIG on any error so checkout never blocks.
   */
  getCollegeConfig: async (
    collegeId?: string | null,
    restaurantId?: string | null,
  ): Promise<CollegePricingConfig> => {
    try {
      // Pass restaurantId as a fallback so the backend resolves the SAME college
      // that create-order / foods-cod-initiate will price from when the
      // customer's college is unknown. This keeps the displayed fee breakdown
      // identical to the amount Razorpay actually charges.
      const params = new URLSearchParams();
      if (collegeId) params.set('collegeId', collegeId);
      else if (restaurantId) params.set('restaurantId', restaurantId);
      const qs = params.toString();
      const path = `/api/pricing/public-config${qs ? `?${qs}` : ''}`;
      const res = await apiGet<{ success: boolean; config: CollegePricingConfig }>(path);
      if (res.success && res.config) return { ...DEFAULT_PRICING_CONFIG, ...res.config };
    } catch { /* fall through */ }
    return { ...DEFAULT_PRICING_CONFIG };
  },
};
