/**
 * Selected delivery address — persisted across restarts.
 *
 * This holds the ONE address the customer is currently ordering to. It is a
 * snapshot of a saved address (from /api/customers/:id/addresses) plus its id,
 * persisted in AsyncStorage so reopening the app lands straight on Home without
 * re-asking — unless the selection is missing or no longer valid.
 *
 * Validity is decided by the consumer (Home) which has the live saved-address
 * list: if the persisted id is gone, it clears the selection and reopens the
 * picker. We never trust this snapshot for pricing — checkout always re-reads
 * the authoritative address/charges from the backend.
 */
import React, {
  createContext, useContext, useState, useEffect, useCallback, useMemo, ReactNode,
} from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { SavedAddress } from './nivaApi';

const KEY = 'niva_selected_address_v1';

interface SelectedAddressStore {
  selectedAddress: SavedAddress | null;
  hydrated: boolean;
  selectAddress: (addr: SavedAddress) => void;
  clearSelectedAddress: () => void;
}

const Ctx = createContext<SelectedAddressStore | null>(null);

export function SelectedAddressProvider({ children }: { children: ReactNode }) {
  const [selectedAddress, setSelected] = useState<SavedAddress | null>(null);
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    AsyncStorage.getItem(KEY)
      .then((raw) => { if (raw) setSelected(JSON.parse(raw)); })
      .catch(() => {})
      .finally(() => setHydrated(true));
  }, []);

  const selectAddress = useCallback((addr: SavedAddress) => {
    setSelected(addr);
    AsyncStorage.setItem(KEY, JSON.stringify(addr)).catch(() => {});
  }, []);

  const clearSelectedAddress = useCallback(() => {
    setSelected(null);
    AsyncStorage.removeItem(KEY).catch(() => {});
  }, []);

  const value = useMemo<SelectedAddressStore>(
    () => ({ selectedAddress, hydrated, selectAddress, clearSelectedAddress }),
    [selectedAddress, hydrated, selectAddress, clearSelectedAddress]
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSelectedAddress(): SelectedAddressStore {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useSelectedAddress must be used inside SelectedAddressProvider');
  return ctx;
}
