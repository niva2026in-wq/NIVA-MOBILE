// ─── Order search (client-side) ───────────────────────────────────────────────
//
// Pure, synchronous, dependency-free helpers for filtering an ALREADY-LOADED,
// permission-scoped list of orders by a free-text query. Used by the Available
// and Active screens, whose lists are already downloaded for display — so no
// separate bulk download happens just to search.
//
// The set of searchable fields is kept deliberately in sync with the backend
// search columns (NIVA-Backend/lib/orderSearch.js → SEARCH_FIELDS) so that
// local search and server-side search behave the same way for the partner.

import type { Order } from '../types';

/**
 * Fields matched during a client-side search. Mirrors the backend SEARCH_FIELDS.
 * All values are coerced to string before comparison.
 */
export const SEARCHABLE_ORDER_FIELDS: (keyof Order)[] = [
  'order_number',    // Order ID (e.g. "MR102")
  'customer_name',
  'customer_phone',  // partner is already authorized to see this on their orders
  'hostel_name',
  'room_number',     // delivery location
  'delivery_block',  // academic block
  'vendor_name',     // restaurant name
];

/** Normalize a raw query: trim, collapse internal whitespace, lowercase. */
export function normalizeQuery(raw: string | null | undefined): string {
  return (raw ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * True when `order` matches the ALREADY-normalized term in any searchable
 * field (case-insensitive substring). An empty term matches everything.
 */
export function matchesOrder(order: Order, normalizedTerm: string): boolean {
  if (!normalizedTerm) return true;
  for (const field of SEARCHABLE_ORDER_FIELDS) {
    const value = order[field];
    if (value == null) continue;
    if (String(value).toLowerCase().includes(normalizedTerm)) return true;
  }
  return false;
}

/**
 * Filter an already-loaded list of orders by a free-text query.
 *
 * - Empty / whitespace query returns the SAME array reference unchanged, so
 *   callers can rely on identity to skip re-renders when nothing is searched.
 * - Otherwise returns a new array of matches, preserving the input order.
 */
export function filterOrders<T extends Order>(
  orders: T[],
  query: string | null | undefined
): T[] {
  const term = normalizeQuery(query);
  if (!term) return orders;
  return orders.filter((o) => matchesOrder(o, term));
}
