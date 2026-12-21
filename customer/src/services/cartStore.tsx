/**
 * NIVA Customer Cart Store
 *
 * Mirrors the website's cartStorage.js but uses AsyncStorage instead of
 * localStorage. Single-vendor enforcement: mixing items from two different
 * restaurants returns a vendor_mismatch result so the UI can confirm before
 * clearing.
 *
 * Cart is persisted across app restarts and survives unauthenticated sessions.
 * Authentication is NEVER required just to add items to the cart.
 *
 * NOTE: Requires @react-native-async-storage/async-storage.
 * Install: npx expo install @react-native-async-storage/async-storage
 */
import React, {
  createContext, useContext, useState, useCallback,
  useEffect, useMemo, useRef, ReactNode,
} from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { menuApi } from './nivaApi';

const CART_KEY = 'niva_cart_v2';

export interface CartItem {
  id: string;
  name: string;
  price: number;
  quantity: number;
  image_url?: string;
  image?: string;
  category?: string;
  is_veg?: boolean;
  in_stock?: boolean;
  restaurant_id?: string;
  restaurant_name?: string;
  /** Backend catalog type. Restaurant menu items are 'fastfood' (website default). */
  productType?: string;
  vendorId?: string;
}

/** Default backend catalog type for restaurant menu items (matches the website). */
const DEFAULT_PRODUCT_TYPE = 'fastfood';

export interface CartState {
  vendorId: string | null;
  restaurantId: string | null;
  restaurantName: string | null;
  items: CartItem[];
  updatedAt: number;
}

export type AddToCartResult =
  | { ok: true }
  | { ok: false; reason: 'vendor_mismatch'; currentVendorId: string; currentRestaurantName?: string };

/** A price that changed during a DB refresh. Used to show banners to the user. */
export interface PriceChange {
  id: string;
  name: string;
  oldPrice: number;
  newPrice: number;
}

const EMPTY: CartState = {
  vendorId: null, restaurantId: null, restaurantName: null, items: [], updatedAt: 0,
};

interface CartStore {
  items: CartItem[];
  vendorId: string | null;
  restaurantId: string | null;
  restaurantName: string | null;
  totalItems: number;
  subtotal: number;
  addItem: (vendorId: string, item: CartItem) => AddToCartResult;
  removeItem: (itemId: string) => void;
  updateQuantity: (itemId: string, qty: number) => void;
  clearCart: () => void;
  replaceCart: (vendorId: string, item: CartItem, restaurantName?: string) => void;
  isLoading: boolean;
  /**
   * Refresh cart item prices from the backend (college-aware). Call on cart open
   * to ensure the displayed price matches what the backend will charge at checkout.
   * Returns the list of items whose price changed so the UI can notify the user.
   */
  refreshPrices: (restaurantId: string | null, collegeId: string | null) => Promise<{ changed: boolean; priceChanges: PriceChange[] }>;
}

const CartContext = createContext<CartStore | null>(null);

export function CartProvider({ children }: { children: ReactNode }) {
  const [cart, setCart] = useState<CartState>(EMPTY);
  const [isLoading, setIsLoading] = useState(true);

  // Mirror of cart state accessible from async callbacks without stale closure risk.
  const cartRef = useRef<CartState>(EMPTY);
  useEffect(() => { cartRef.current = cart; }, [cart]);

  // ── Hydrate from AsyncStorage on mount ──────────────────────────────────
  useEffect(() => {
    AsyncStorage.getItem(CART_KEY)
      .then((raw) => { if (raw) setCart(JSON.parse(raw)); })
      .catch(() => {})
      .finally(() => setIsLoading(false));
  }, []);

  const save = useCallback((next: CartState) => {
    setCart(next);
    AsyncStorage.setItem(CART_KEY, JSON.stringify(next)).catch(() => {});
  }, []);

  const addItem = useCallback((vendorId: string, item: CartItem): AddToCartResult => {
    let result: AddToCartResult = { ok: true };
    setCart((prev) => {
      // Vendor mismatch — caller must confirm before clearing
      if (prev.vendorId && prev.vendorId !== vendorId && prev.items.length > 0) {
        result = {
          ok: false,
          reason: 'vendor_mismatch',
          currentVendorId: prev.vendorId,
          currentRestaurantName: prev.restaurantName ?? undefined,
        };
        return prev;
      }
      const existing = prev.items.find((i) => i.id === item.id);
      const newItems = existing
        ? prev.items.map((i) => i.id === item.id ? { ...i, quantity: i.quantity + 1 } : i)
        : [...prev.items, { ...item, vendorId, productType: item.productType ?? DEFAULT_PRODUCT_TYPE, quantity: item.quantity || 1 }];
      const next: CartState = {
        vendorId,
        restaurantId: item.restaurant_id ?? prev.restaurantId ?? null,
        restaurantName: item.restaurant_name ?? prev.restaurantName ?? null,
        items: newItems,
        updatedAt: Date.now(),
      };
      AsyncStorage.setItem(CART_KEY, JSON.stringify(next)).catch(() => {});
      return next;
    });
    return result;
  }, []);

  const removeItem = useCallback((itemId: string) => {
    setCart((prev) => {
      const newItems = prev.items.filter((i) => i.id !== itemId);
      const next = newItems.length === 0 ? EMPTY : { ...prev, items: newItems, updatedAt: Date.now() };
      AsyncStorage.setItem(CART_KEY, JSON.stringify(next)).catch(() => {});
      return next;
    });
  }, []);

  const updateQuantity = useCallback((itemId: string, qty: number) => {
    if (qty <= 0) { removeItem(itemId); return; }
    setCart((prev) => {
      const newItems = prev.items.map((i) => i.id === itemId ? { ...i, quantity: qty } : i);
      const next = { ...prev, items: newItems, updatedAt: Date.now() };
      AsyncStorage.setItem(CART_KEY, JSON.stringify(next)).catch(() => {});
      return next;
    });
  }, [removeItem]);

  const clearCart = useCallback(() => {
    setCart(EMPTY);
    AsyncStorage.setItem(CART_KEY, JSON.stringify(EMPTY)).catch(() => {});
  }, []);

  const replaceCart = useCallback((vendorId: string, item: CartItem, restaurantName?: string) => {
    const next: CartState = {
      vendorId,
      restaurantId: item.restaurant_id ?? null,
      restaurantName: restaurantName ?? item.restaurant_name ?? null,
      items: [{ ...item, vendorId, productType: item.productType ?? DEFAULT_PRODUCT_TYPE, quantity: item.quantity || 1 }],
      updatedAt: Date.now(),
    };
    setCart(next);
    AsyncStorage.setItem(CART_KEY, JSON.stringify(next)).catch(() => {});
  }, []);

  const totalItems = useMemo(() => cart.items.reduce((s, i) => s + i.quantity, 0), [cart.items]);
  const subtotal   = useMemo(() => cart.items.reduce((s, i) => s + i.price * i.quantity, 0), [cart.items]);

  /**
   * Refresh cart item prices from the backend using the college-aware menu endpoint.
   * This is the mobile equivalent of the website's `refreshCartPricesCollegeAware`.
   * Uses the existing `/api/restaurant-portal/restaurants/:id/menu?collegeId=`
   * endpoint which applies `menu_item_college_overrides` — matching exactly what
   * the backend charges at checkout.
   */
  const refreshPrices = useCallback(async (
    restaurantId: string | null,
    collegeId: string | null,
  ): Promise<{ changed: boolean; priceChanges: PriceChange[] }> => {
    if (!restaurantId) return { changed: false, priceChanges: [] };
    const currentItems = cartRef.current.items;
    if (currentItems.length === 0) return { changed: false, priceChanges: [] };

    try {
      const result = await menuApi.getMenuWithStatus(restaurantId, collegeId);
      const priceMap = new Map(
        (result.items || []).map((i: any) => [String(i.id), Number(i.price)])
      );

      const priceChanges: PriceChange[] = [];
      let hasChanges = false;
      const updatedItems = currentItems.map((item) => {
        const newPrice = priceMap.get(String(item.id));
        if (newPrice == null || !Number.isFinite(newPrice)) return item;
        // Integer paise comparison to avoid floating-point noise.
        if (Math.round(newPrice * 100) !== Math.round(item.price * 100)) {
          hasChanges = true;
          priceChanges.push({ id: item.id, name: item.name, oldPrice: item.price, newPrice });
          return { ...item, price: newPrice };
        }
        return item;
      });

      if (hasChanges) {
        const next: CartState = { ...cartRef.current, items: updatedItems, updatedAt: Date.now() };
        setCart(next);
        AsyncStorage.setItem(CART_KEY, JSON.stringify(next)).catch(() => {});
      }
      return { changed: hasChanges, priceChanges };
    } catch {
      return { changed: false, priceChanges: [] };
    }
  }, []);

  const value = useMemo<CartStore>(() => ({
    items: cart.items,
    vendorId: cart.vendorId,
    restaurantId: cart.restaurantId,
    restaurantName: cart.restaurantName,
    totalItems, subtotal,
    addItem, removeItem, updateQuantity, clearCart, replaceCart, isLoading,
    refreshPrices,
  }), [cart, totalItems, subtotal, addItem, removeItem, updateQuantity, clearCart, replaceCart, isLoading, refreshPrices]);

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

export function useCart(): CartStore {
  const ctx = useContext(CartContext);
  if (!ctx) throw new Error('useCart must be used inside CartProvider');
  return ctx;
}
