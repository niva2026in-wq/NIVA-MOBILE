/**
 * College synchronisation — single source of truth for the customer's campus.
 *
 * The selected college lives on the Customer profile (`customers.college_id` +
 * `customers.college`), persisted in the DB and in the CustomerStore session.
 * Every college-scoped read in the app (restaurants, categories, menu prices,
 * blocks, delivery fees, slots, checkout) resolves from that profile via
 * `collegesApi.resolveCustomerCollegeId`, so updating the profile re-scopes the
 * whole app at once.
 *
 * This module centralises the WRITE side so Profile/Edit-Profile and the
 * campus-gate sheet all change college the same way and trigger the same
 * cascade — no screen keeps its own stale copy.
 *
 * Why it matters (the bug this fixes): the Home top bar used to render the
 * college from the persisted *delivery address* snapshot, which is never
 * rewritten when the profile college changes. Switching SRM → VIT left the old
 * campus on screen. The fix is twofold: Home now reads the college from the
 * profile, and switching college clears the now-invalid address snapshot +
 * college-scoped caches here.
 */
import { useCallback } from 'react';
import { customerApi } from '@niva/shared';
import type { Customer } from '@niva/shared';
import { useCustomerStore } from './customerStore';
import { useSelectedAddress } from './selectedAddressStore';
import { menuApi, type SavedAddress } from './nivaApi';

export interface CollegeChoice {
  id: string;
  name: string;
}

const norm = (s?: string | null) => (s || '').trim().toLowerCase();

/** True when `next` is a genuinely different campus from the customer's current one. */
export function isCollegeChange(prev: Customer | null | undefined, next: CollegeChoice): boolean {
  if (!prev) return true;
  if (prev.college_id && next.id) return prev.college_id !== next.id;
  return norm(prev.college) !== norm(next.name);
}

/**
 * Side-effects that MUST run whenever the selected college changes, so no stale
 * college-scoped data survives the switch:
 *   • drop the college-keyed menu bundle cache (prices / availability / bestsellers)
 *   • drop the selected delivery address if it was saved for the OLD campus, so
 *     the Home top bar never shows a previous college's hostel / name.
 */
export function applyCollegeChangeSideEffects(
  nextName: string,
  selectedAddress: SavedAddress | null,
  clearSelectedAddress: () => void,
): void {
  menuApi.clearCache();
  const addrCollege = norm(selectedAddress?.college);
  // Only clear when we can tell the address belongs to a different campus.
  if (selectedAddress && addrCollege && addrCollege !== norm(nextName)) {
    clearSelectedAddress();
  }
}

/**
 * Change the customer's college everywhere, atomically from the app's view:
 *   1. save to the backend (customers.college_id + college)
 *   2. update the shared CustomerStore (re-scopes every college-dependent read
 *      immediately — Home restaurants/categories/prices, blocks, slots, etc.)
 *   3. invalidate college-scoped caches + any stale selected address
 *
 * Returns true when the backend save succeeded. If the network fails we STILL
 * update locally (so the UI reflects the choice and checkout re-validates), but
 * report false so callers can surface a soft warning if they want.
 */
export function useChangeCollege() {
  const { session, customer, setCustomer } = useCustomerStore();
  const { selectedAddress, clearSelectedAddress } = useSelectedAddress();

  return useCallback(
    async (choice: CollegeChoice): Promise<boolean> => {
      if (!session || !customer) return false;
      const changed = isCollegeChange(customer, choice);

      let savedOk = false;
      try {
        const res = await customerApi.updateProfile(
          customer.id,
          { college_id: choice.id, college: choice.name },
          session.token,
        );
        if (res.data) {
          setCustomer({ ...customer, ...res.data });
          savedOk = true;
        }
      } catch {
        /* fall through to local update */
      }
      // Always reflect the choice locally so the whole app re-scopes at once,
      // even if the save failed (checkout still re-validates server-side).
      if (!savedOk) {
        setCustomer({ ...customer, college_id: choice.id, college: choice.name } as Customer);
      }

      if (changed) {
        applyCollegeChangeSideEffects(choice.name, selectedAddress, clearSelectedAddress);
      }
      return savedOk;
    },
    [session, customer, setCustomer, selectedAddress, clearSelectedAddress],
  );
}
