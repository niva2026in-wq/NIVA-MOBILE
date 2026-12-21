/**
 * Secure-storage primitive adapter — WEB (browser).
 *
 * expo-secure-store has NO web implementation — it is backed by the native
 * Keychain / Keystore. On the web the NIVA customer app runs as a first-party
 * app on its own origin (https://niva2026.in), so the session is persisted in
 * localStorage. This keeps the customer logged in across reloads and tabs,
 * exactly like the native secure-store session.
 *
 * Only the same data the native app already persists is stored: the Supabase
 * access/refresh tokens, the (non-sensitive) customer profile and the role.
 * No passwords are ever stored. localStorage on a dedicated first-party origin
 * is the standard place for a browser SPA to keep its own auth tokens.
 *
 * localStorage is synchronous; the functions are async to match the native
 * contract so secureStorage.ts is identical on both platforms. An in-memory
 * fallback keeps the app usable if localStorage is unavailable (private mode /
 * storage disabled) — the session simply will not survive a reload in that case.
 */
const memoryFallback = new Map<string, string>();

function hasLocalStorage(): boolean {
  try {
    return typeof window !== 'undefined' && !!window.localStorage;
  } catch {
    return false;
  }
}

export async function setItemAsync(key: string, value: string): Promise<void> {
  if (hasLocalStorage()) {
    try {
      window.localStorage.setItem(key, value);
      return;
    } catch {
      /* fall through to memory */
    }
  }
  memoryFallback.set(key, value);
}

export async function getItemAsync(key: string): Promise<string | null> {
  if (hasLocalStorage()) {
    try {
      return window.localStorage.getItem(key);
    } catch {
      /* fall through to memory */
    }
  }
  return memoryFallback.has(key) ? (memoryFallback.get(key) as string) : null;
}

export async function deleteItemAsync(key: string): Promise<void> {
  if (hasLocalStorage()) {
    try {
      window.localStorage.removeItem(key);
    } catch {
      /* fall through to memory */
    }
  }
  memoryFallback.delete(key);
}
