/**
 * Profile preferences — gender (and optionally other non-auth UI prefs).
 *
 * Since migration 034, gender is stored in `customers.gender` in Supabase.
 * The source of truth is the Customer object in CustomerStore (fetched from DB
 * on every login). AsyncStorage is used only as:
 *   1. A pre-login cache for the email-confirmation signup flow
 *      (stashPendingProfile / applyPendingProfile), where the customer has
 *      filled in the form but hasn't confirmed their email yet.
 *   2. A local write-through cache so gender renders immediately after
 *      the user picks it, before the server round-trip confirms.
 *
 * Gender options (matches the DB CHECK constraint):
 *   'male' | 'female' | 'other' | 'prefer_not_to_say'
 */
import React, {
  createContext, useContext, useState, useEffect, useCallback, useMemo, ReactNode,
} from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { customerApi } from '@niva/shared';
import { useCustomerStore } from './customerStore';

/**
 * Gender type for new selections — Male and Female only.
 * Legacy DB values ('other', 'prefer_not_to_say') are handled gracefully in
 * GenderAvatar (shows neutral avatar) but are no longer offered as options.
 */
export type Gender = 'male' | 'female';

/** Returns true if a raw string from the DB is a valid current gender choice. */
export function isValidGender(v: string | null | undefined): v is Gender {
  return v === 'male' || v === 'female';
}

/** Legacy per-user key (kept for backward-compat read on upgrade). */
const legacyKeyFor = (id: string) => `niva_gender_${id}`;

/** Stashed during signup before email confirmation is complete. */
const PENDING_PROFILE_KEY = 'niva_pending_profile_v2';

export interface PendingProfile {
  /** Lowercased + trimmed email to match against login. */
  email: string;
  name?: string;
  phone?: string;
  gender?: Gender;
  college?: string;
  college_id?: string;
}

/** Save full profile data before email confirmation. */
export async function stashPendingProfile(email: string, data: Omit<PendingProfile, 'email'>): Promise<void> {
  try {
    const payload: PendingProfile = { email: email.trim().toLowerCase(), ...data };
    await AsyncStorage.setItem(PENDING_PROFILE_KEY, JSON.stringify(payload));
  } catch { /* ignore */ }
}

/**
 * Load stashed pending profile if the email matches; clears it on match.
 * Returns null if nothing is stashed or emails don't match.
 */
export async function popPendingProfile(email?: string | null): Promise<PendingProfile | null> {
  try {
    const raw = await AsyncStorage.getItem(PENDING_PROFILE_KEY);
    if (!raw) return null;
    const parsed: PendingProfile = JSON.parse(raw);
    if (email && parsed.email && email.trim().toLowerCase() === parsed.email) {
      await AsyncStorage.removeItem(PENDING_PROFILE_KEY);
      return parsed;
    }
  } catch { /* ignore */ }
  return null;
}

/** ---- Legacy helpers (kept for backward compat on first upgrade) ---- */
export async function saveGenderFor(customerId: string, gender: Gender): Promise<void> {
  try { await AsyncStorage.setItem(legacyKeyFor(customerId), gender); } catch { /* ignore */ }
}
export async function loadGenderFor(customerId: string): Promise<Gender | null> {
  try {
    const v = await AsyncStorage.getItem(legacyKeyFor(customerId));
    return isValidGender(v) ? v : null;
  } catch { return null; }
}
/** @deprecated use stashPendingProfile */
export async function stashPendingGender(email: string, gender: Gender): Promise<void> {
  await stashPendingProfile(email, { gender });
}
/** @deprecated use popPendingProfile */
export async function applyPendingGender(customerId: string, email?: string): Promise<Gender | null> {
  const pending = await popPendingProfile(email);
  if (pending?.gender) { await saveGenderFor(customerId, pending.gender); return pending.gender; }
  return null;
}

// ─── Context ──────────────────────────────────────────────────────────────────

interface ProfilePrefsStore {
  gender: Gender | null;
  /**
   * Update gender locally AND persist to the backend DB.
   * No-op if the user is not authenticated.
   */
  setGender: (g: Gender) => void;
  hydrated: boolean;
}

const Ctx = createContext<ProfilePrefsStore | null>(null);

export function ProfilePrefsProvider({ children }: { children: ReactNode }) {
  const { customer, session, setCustomer } = useCustomerStore();

  // Primary source: DB via CustomerStore. Fallback: legacy AsyncStorage cache.
  // Cast DB gender safely — legacy values ('other', 'prefer_not_to_say') become
  // null so the user is prompted to pick Male or Female on next login.
  const dbGender: Gender | null = isValidGender(customer?.gender) ? customer!.gender as Gender : null;
  const [localGender, setLocalGender] = useState<Gender | null>(null);
  const [hydrated, setHydrated] = useState(false);

  // On mount / customer change: hydrate from DB (via customer.gender), falling
  // back to the legacy AsyncStorage key for users who set gender before 034.
  useEffect(() => {
    let alive = true;
    setHydrated(false);
    if (!customer?.id) { setLocalGender(null); setHydrated(true); return; }
    if (dbGender) { setLocalGender(dbGender); setHydrated(true); return; }
    // Legacy fallback read
    loadGenderFor(customer.id).then((g) => { if (alive) { setLocalGender(g); setHydrated(true); } });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customer?.id, dbGender]);

  const setGender = useCallback((g: Gender) => {
    // Optimistic local update
    setLocalGender(g);
    // Persist to legacy AsyncStorage
    if (customer?.id) saveGenderFor(customer.id, g);
    // Persist to DB (best-effort — the complete-profile + edit-profile screens
    // also call updateProfile on save, so this is an extra safety write).
    if (session && customer) {
      customerApi.updateProfile(customer.id, { gender: g }, session.token)
        .then((res) => { if (res.data) setCustomer({ ...customer, ...res.data }); })
        .catch(() => { /* non-critical; DB sync happens on next save anyway */ });
    }
  }, [session, customer, setCustomer]);

  const gender = localGender;
  const value = useMemo<ProfilePrefsStore>(
    () => ({ gender, setGender, hydrated }),
    [gender, setGender, hydrated]
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useProfilePrefs(): ProfilePrefsStore {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useProfilePrefs must be used inside ProfilePrefsProvider');
  return ctx;
}
