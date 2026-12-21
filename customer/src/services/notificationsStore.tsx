/**
 * Notifications Store — NIVA Customer App
 *
 * Provides the unread notification count to any component that needs it
 * (e.g. the bell icon badge in the Orders screen header).
 *
 * Uses the NIVA backend API (/api/notifications) for all reads/writes,
 * which enforces customer ownership via the JWT.
 *
 * API functions are also exported directly for use in screen components
 * without necessarily going through the React Context.
 */

import React, {
  createContext, useContext, useState, useCallback, useRef,
} from 'react';
import { API_BASE_URL } from '@niva/shared';

// ─── Types ────────────────────────────────────────────────────────────────────

export interface CustomerNotification {
  id: string;
  order_id: string | null;
  order_number: string | null;
  restaurant_name: string | null;
  type: string;
  title: string;
  body: string;
  is_read: boolean;
  created_at: string;
}

export interface NotificationsResponse {
  success: boolean;
  notifications: CustomerNotification[];
  unreadCount: number;
  total: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
}

// ─── API helpers ──────────────────────────────────────────────────────────────

function apiHeaders(token: string) {
  return {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${token}`,
  };
}

export const notificationsApi = {
  /**
   * Fetch paginated notifications + unread count.
   */
  getNotifications: async (token: string, page = 1, pageSize = 20): Promise<NotificationsResponse> => {
    const res = await fetch(
      `${API_BASE_URL}/api/notifications?page=${page}&pageSize=${pageSize}`,
      { headers: apiHeaders(token) }
    );
    const data = await res.json();
    if (!res.ok) throw new Error(data.message || 'Failed to fetch notifications');
    return data;
  },

  /**
   * Mark a single notification as read.
   */
  markRead: async (id: string, token: string): Promise<void> => {
    const res = await fetch(
      `${API_BASE_URL}/api/notifications/${id}/read`,
      { method: 'PUT', headers: apiHeaders(token) }
    );
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error((data as any).message || 'Failed to mark read');
    }
  },

  /**
   * Mark all notifications as read.
   */
  markAllRead: async (token: string): Promise<void> => {
    const res = await fetch(
      `${API_BASE_URL}/api/notifications/read-all`,
      { method: 'PUT', headers: apiHeaders(token) }
    );
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error((data as any).message || 'Failed to mark all as read');
    }
  },

  /**
   * Soft-delete a notification.
   */
  deleteNotification: async (id: string, token: string): Promise<void> => {
    const res = await fetch(
      `${API_BASE_URL}/api/notifications/${id}`,
      { method: 'DELETE', headers: apiHeaders(token) }
    );
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error((data as any).message || 'Failed to delete notification');
    }
  },
};

// ─── Context ──────────────────────────────────────────────────────────────────

interface NotificationsContextType {
  unreadCount: number;
  setUnreadCount: (count: number) => void;
  refreshUnreadCount: (token: string) => Promise<void>;
}

const NotificationsContext = createContext<NotificationsContextType>({
  unreadCount: 0,
  setUnreadCount: () => {},
  refreshUnreadCount: async () => {},
});

export function NotificationsProvider({ children }: { children: React.ReactNode }) {
  const [unreadCount, setUnreadCount] = useState(0);
  const lastFetchRef = useRef<number>(0);

  const refreshUnreadCount = useCallback(async (token: string) => {
    // Throttle: don't refetch if we fetched within the last 10 seconds
    if (Date.now() - lastFetchRef.current < 10_000) return;
    lastFetchRef.current = Date.now();

    try {
      const res = await notificationsApi.getNotifications(token, 1, 1);
      setUnreadCount(res.unreadCount);
    } catch {
      // Non-fatal — notification count failure must not break the app
    }
  }, []);

  return (
    <NotificationsContext.Provider value={{ unreadCount, setUnreadCount, refreshUnreadCount }}>
      {children}
    </NotificationsContext.Provider>
  );
}

export function useNotifications() {
  return useContext(NotificationsContext);
}
