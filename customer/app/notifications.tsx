/**
 * NIVA — Notification Centre Screen
 *
 * Displays all customer notifications with:
 *   • Today / Yesterday / Earlier grouping
 *   • Unread indicator (blue dot on left)
 *   • Mark as read (tap item), Mark all as read (header button)
 *   • Pull-to-refresh
 *   • Pagination (loads more as user scrolls down)
 *   • Empty state
 *   • Navigation to order tracking on tap (opens Orders screen with orderId param)
 *
 * Accessible via the bell icon in the Orders screen header.
 */

import React, {
  useState, useEffect, useCallback, useRef,
} from 'react';
import {
  View, Text, StyleSheet, FlatList, TouchableOpacity,
  RefreshControl, ActivityIndicator,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { theme } from '../src/theme';
import { useCustomerStore } from '../src/services/customerStore';
import {
  notificationsApi,
  useNotifications,
  type CustomerNotification,
} from '../src/services/notificationsStore';

const PAGE_SIZE = 20;

// ─── Helpers ──────────────────────────────────────────────────────────────────

function getDateGroup(iso: string): 'Today' | 'Yesterday' | 'Earlier' {
  const now    = new Date();
  const date   = new Date(iso);
  const diffMs = now.getTime() - date.getTime();
  const diffDays = diffMs / (1000 * 60 * 60 * 24);
  if (diffDays < 1 && now.getDate() === date.getDate()) return 'Today';
  if (diffDays < 2 && (now.getDate() - date.getDate() === 1 || diffDays < 2)) return 'Yesterday';
  return 'Earlier';
}

function formatRelative(iso: string): string {
  const now = new Date();
  const d   = new Date(iso);
  const diff = (now.getTime() - d.getTime()) / 1000; // seconds
  if (diff < 60)   return 'Just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

type GroupedItem =
  | { type: 'header'; title: string; key: string }
  | { type: 'notification'; data: CustomerNotification; key: string };

function groupNotifications(list: CustomerNotification[]): GroupedItem[] {
  const groups: Record<string, CustomerNotification[]> = { Today: [], Yesterday: [], Earlier: [] };
  for (const n of list) {
    const g = getDateGroup(n.created_at);
    groups[g].push(n);
  }
  const result: GroupedItem[] = [];
  for (const title of ['Today', 'Yesterday', 'Earlier']) {
    if (groups[title].length === 0) continue;
    result.push({ type: 'header', title, key: `header-${title}` });
    for (const n of groups[title]) {
      result.push({ type: 'notification', data: n, key: n.id });
    }
  }
  return result;
}

// ─── Main Screen ──────────────────────────────────────────────────────────────

export default function NotificationsScreen() {
  const { session }  = useCustomerStore();
  const { setUnreadCount } = useNotifications();

  const [notifications, setNotifications]   = useState<CustomerNotification[]>([]);
  const [loading, setLoading]               = useState(true);
  const [refreshing, setRefreshing]         = useState(false);
  const [loadingMore, setLoadingMore]       = useState(false);
  const [hasMore, setHasMore]               = useState(false);
  const [page, setPage]                     = useState(1);
  const [totalUnread, setTotalUnread]       = useState(0);

  // ── Fetch ──────────────────────────────────────────────────────────────────
  const load = useCallback(async (silent = false, pageNum = 1) => {
    if (!session) return;
    if (!silent) setLoading(true);
    try {
      const res = await notificationsApi.getNotifications(session.token, pageNum, PAGE_SIZE);
      if (pageNum === 1) {
        setNotifications(res.notifications);
      } else {
        setNotifications(prev => [...prev, ...res.notifications]);
      }
      setHasMore(res.hasMore);
      setTotalUnread(res.unreadCount);
      setUnreadCount(res.unreadCount);
      setPage(pageNum);
    } catch {}
    finally { setLoading(false); setRefreshing(false); setLoadingMore(false); }
  }, [session, setUnreadCount]);

  useEffect(() => { load(); }, [load]);

  const handleRefresh = useCallback(() => {
    setRefreshing(true);
    load(true, 1);
  }, [load]);

  const handleLoadMore = useCallback(() => {
    if (loadingMore || !hasMore) return;
    setLoadingMore(true);
    load(true, page + 1);
  }, [loadingMore, hasMore, load, page]);

  // ── Mark all read ──────────────────────────────────────────────────────────
  const handleMarkAllRead = useCallback(async () => {
    if (!session || totalUnread === 0) return;
    try {
      await notificationsApi.markAllRead(session.token);
      setNotifications(prev => prev.map(n => ({ ...n, is_read: true })));
      setTotalUnread(0);
      setUnreadCount(0);
    } catch {}
  }, [session, totalUnread, setUnreadCount]);

  // ── Mark single read + navigate ────────────────────────────────────────────
  const handleTap = useCallback(async (n: CustomerNotification) => {
    if (!session) return;
    if (!n.is_read) {
      try {
        await notificationsApi.markRead(n.id, session.token);
        setNotifications(prev => prev.map(x => x.id === n.id ? { ...x, is_read: true } : x));
        const newUnread = Math.max(0, totalUnread - 1);
        setTotalUnread(newUnread);
        setUnreadCount(newUnread);
      } catch {}
    }

    // Navigate to order if applicable; admin_broadcast notifications have no order
    if (n.order_id && n.type !== 'admin_broadcast') {
      router.push({ pathname: '/(tabs)/orders', params: { orderId: n.order_id } });
    }
    // Admin broadcast notifications: just mark read — no navigation needed
  }, [session, totalUnread, setUnreadCount]);

  // ── Auth guard ─────────────────────────────────────────────────────────────
  if (!session) {
    router.replace('/(auth)/login');
    return null;
  }

  const grouped = groupNotifications(notifications);

  return (
    <SafeAreaView style={s.root} edges={['top']}>
      {/* Header */}
      <View style={s.header}>
        <TouchableOpacity onPress={() => router.back()} style={s.backBtn} hitSlop={12}>
          <Ionicons name="arrow-back" size={22} color={theme.colors.textPrimary} />
        </TouchableOpacity>
        <Text style={s.headerTitle}>Notifications</Text>
        {totalUnread > 0 && (
          <TouchableOpacity onPress={handleMarkAllRead} style={s.markAllBtn}>
            <Text style={s.markAllText}>Mark all read</Text>
          </TouchableOpacity>
        )}
      </View>

      {loading ? (
        <View style={s.loadingWrap}>
          <ActivityIndicator color={theme.colors.primary} />
        </View>
      ) : notifications.length === 0 ? (
        <View style={s.emptyWrap}>
          <Ionicons name="notifications-off-outline" size={52} color={theme.colors.textMuted} />
          <Text style={s.emptyTitle}>No notifications yet</Text>
          <Text style={s.emptySubtitle}>
            Order status updates and important alerts will appear here.
          </Text>
        </View>
      ) : (
        <FlatList
          data={grouped}
          keyExtractor={item => item.key}
          renderItem={({ item }) => {
            if (item.type === 'header') {
              return <GroupHeader title={item.title} />;
            }
            return (
              <NotificationItem
                notification={item.data}
                onPress={() => handleTap(item.data)}
              />
            );
          }}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={handleRefresh}
              tintColor={theme.colors.primary}
            />
          }
          onEndReached={handleLoadMore}
          onEndReachedThreshold={0.4}
          ListFooterComponent={
            loadingMore ? (
              <View style={s.footerLoad}>
                <ActivityIndicator size="small" color={theme.colors.primary} />
              </View>
            ) : null
          }
          contentContainerStyle={s.list}
          showsVerticalScrollIndicator={false}
        />
      )}
    </SafeAreaView>
  );
}

// ─── Sub-components ───────────────────────────────────────────────────────────

function GroupHeader({ title }: { title: string }) {
  return (
    <View style={s.groupHeader}>
      <Text style={s.groupHeaderText}>{title}</Text>
    </View>
  );
}

function NotificationItem({
  notification: n,
  onPress,
}: {
  notification: CustomerNotification;
  onPress: () => void;
}) {
  return (
    <TouchableOpacity
      style={[s.item, !n.is_read && s.itemUnread]}
      onPress={onPress}
      activeOpacity={0.72}
    >
      {/* Unread dot */}
      <View style={s.itemDotWrap}>
        {!n.is_read && <View style={s.unreadDot} />}
      </View>

      {/* Icon */}
      <View style={s.iconWrap}>
        <Ionicons
          name={getNotifIcon(n.type)}
          size={20}
          color={getNotifColor(n.type)}
        />
      </View>

      {/* Content */}
      <View style={s.itemContent}>
        <Text style={[s.itemTitle, !n.is_read && s.itemTitleBold]}>
          {n.title}
        </Text>
        <Text style={s.itemBody} numberOfLines={2}>{n.body}</Text>
        <View style={s.itemMeta}>
          {n.order_number && (
            <Text style={s.itemOrderNum}>#{n.order_number}</Text>
          )}
          <Text style={s.itemTime}>{formatRelative(n.created_at)}</Text>
        </View>
      </View>
    </TouchableOpacity>
  );
}

function getNotifIcon(type: string): React.ComponentProps<typeof Ionicons>['name'] {
  switch (type) {
    case 'order_placed':          return 'checkmark-circle-outline';
    case 'order_accepted':        return 'restaurant-outline';
    case 'order_preparing':
    case 'order_prepared':        return 'flame-outline';
    case 'order_arrived':
    case 'order_out_for_delivery':return 'bicycle-outline';
    case 'order_delivered':       return 'checkmark-done-circle-outline';
    case 'order_cancelled':       return 'close-circle-outline';
    case 'admin_broadcast':       return 'megaphone-outline';
    default:                      return 'notifications-outline';
  }
}

function getNotifColor(type: string): string {
  switch (type) {
    case 'order_placed':           return theme.colors.info;
    case 'order_accepted':
    case 'order_preparing':
    case 'order_prepared':         return '#8B5CF6';
    case 'order_arrived':
    case 'order_out_for_delivery': return theme.colors.primary;
    case 'order_delivered':        return theme.colors.success;
    case 'order_cancelled':        return theme.colors.error;
    case 'admin_broadcast':        return '#7C3AED'; // purple — admin message
    default:                       return theme.colors.textMuted;
  }
}

// ─── Styles ───────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#FFFFFF' },

  header: {
    flexDirection:     'row',
    alignItems:        'center',
    paddingHorizontal: 16,
    paddingVertical:   12,
    borderBottomWidth: 1,
    borderBottomColor: '#F3F4F6',
  },
  backBtn: { marginRight: 8, padding: 4 },
  headerTitle: {
    fontFamily: theme.fonts.bold,
    fontSize:   theme.fontSize.lg,
    color:      theme.colors.textPrimary,
    flex:       1,
  },
  markAllBtn: { paddingHorizontal: 4 },
  markAllText: {
    fontFamily: theme.fonts.semibold,
    fontSize:   theme.fontSize.sm,
    color:      theme.colors.primary,
  },

  loadingWrap: { flex: 1, alignItems: 'center', justifyContent: 'center' },

  emptyWrap: {
    flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32,
  },
  emptyTitle: {
    fontFamily:  theme.fonts.bold,
    fontSize:    theme.fontSize.lg,
    color:       theme.colors.textPrimary,
    marginTop:   16,
    marginBottom: 8,
  },
  emptySubtitle: {
    fontFamily: theme.fonts.regular,
    fontSize:   theme.fontSize.md,
    color:      theme.colors.textSecondary,
    textAlign:  'center',
    lineHeight: 22,
  },

  list: { paddingBottom: 100 },

  groupHeader: {
    paddingHorizontal: 16,
    paddingVertical:   10,
    backgroundColor:   '#F9FAFB',
  },
  groupHeaderText: {
    fontFamily:    theme.fonts.semibold,
    fontSize:      theme.fontSize.xs,
    color:         theme.colors.textMuted,
    letterSpacing: 0.5,
    textTransform: 'uppercase',
  },

  item: {
    flexDirection:     'row',
    alignItems:        'flex-start',
    paddingHorizontal: 16,
    paddingVertical:   14,
    borderBottomWidth: 1,
    borderBottomColor: '#F3F4F6',
    backgroundColor:   '#FFFFFF',
  },
  itemUnread: { backgroundColor: '#FAFBFF' },

  itemDotWrap: { width: 10, paddingTop: 6 },
  unreadDot: {
    width:        7,
    height:       7,
    borderRadius: 4,
    backgroundColor: theme.colors.info,
  },

  iconWrap: {
    width:          36,
    height:         36,
    borderRadius:   18,
    backgroundColor: '#F3F4F6',
    alignItems:     'center',
    justifyContent: 'center',
    marginRight:    12,
  },

  itemContent: { flex: 1 },
  itemTitle: {
    fontFamily:   theme.fonts.medium,
    fontSize:     theme.fontSize.sm,
    color:        theme.colors.textPrimary,
    marginBottom: 3,
  },
  itemTitleBold: { fontFamily: theme.fonts.bold },
  itemBody: {
    fontFamily:   theme.fonts.regular,
    fontSize:     theme.fontSize.sm,
    color:        theme.colors.textSecondary,
    lineHeight:   18,
    marginBottom: 6,
  },
  itemMeta: {
    flexDirection: 'row',
    alignItems:    'center',
    gap:           8,
  },
  itemOrderNum: {
    fontFamily: theme.fonts.semibold,
    fontSize:   theme.fontSize.xs,
    color:      theme.colors.textMuted,
  },
  itemTime: {
    fontFamily: theme.fonts.regular,
    fontSize:   theme.fontSize.xs,
    color:      theme.colors.textMuted,
  },
  footerLoad: { paddingVertical: 20, alignItems: 'center' },
});
