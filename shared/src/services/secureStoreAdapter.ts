/**
 * Secure-storage primitive adapter — NATIVE (iOS / Android).
 *
 * Thin wrapper over expo-secure-store (iOS Keychain / Android Keystore). The
 * shared session layer (secureStorage.ts) talks to THIS adapter instead of
 * importing expo-secure-store directly, so the only thing that differs between
 * platforms is which adapter Metro resolves:
 *
 *   native  →  secureStoreAdapter.ts      (this file, Keychain/Keystore)
 *   web     →  secureStoreAdapter.web.ts  (localStorage)
 *
 * Native behaviour is byte-for-byte identical to the previous direct
 * expo-secure-store usage — the Android app is unaffected.
 */
import * as SecureStore from 'expo-secure-store';

export function setItemAsync(key: string, value: string): Promise<void> {
  return SecureStore.setItemAsync(key, value);
}

export function getItemAsync(key: string): Promise<string | null> {
  return SecureStore.getItemAsync(key);
}

export function deleteItemAsync(key: string): Promise<void> {
  return SecureStore.deleteItemAsync(key);
}
