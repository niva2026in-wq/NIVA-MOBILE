/**
 * Order Tracking Bottom Sheet — NIVA Customer App (v2 — Enhanced)
 *
 * Unified component for all order-detail entry points:
 *   • Immediately after placing an order (auto-opened from orders tab deep-link)
 *   • Orders → View Details
 *   • Push notification tap → orders tab → auto-opens this sheet
 *
 * Features:
 *   - Dynamic status timeline with IST timestamps (green completed, grey pending)
 *   - Large 4-box OTP display (prominent, only when applicable)
 *   - COD payment breakdown: food amount / advance paid / cash to pay at door
 *   - Restaurant call button (all delivery types, when vendor_phone available)
 *   - Delivery partner call button (room delivery, after partner assigned)
 *   - Supabase Realtime live updates (partner assignment, status changes)
 *   - Cancelled / rejected order display
 *   - Professional Swiggy-style design with Gilroy font
 *   - Initial ~60% of screen height; content is scrollable
 *
 * Data contract (order object fields used):
 *   id, order_number, status, items, payment_method
 *   total_amount, food_amount, cod_advance, remaining_to_collect
 *   room_delivery_charge, block_delivery_charge
 *   delivery_otp, delivery_type, delivery_slot, delivery_date
 *   hostel_name, room_number, delivery_block
 *   vendor_name, restaurant_name, vendor_phone
 *   partner_name, partner_phone
 *   created_at, taken_at, preparing_at, prepared_at,
 *   arrived_at_campus_at, out_for_delivery_at, delivered_at
 */

import React, {
  useEffect, useRef, useCallback, useState,
} from 'react';
import {
  View, Text, StyleSheet, Modal, Animated, TouchableOpacity,
  ScrollView, Dimensions, Linking, Alert,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { theme } from '../theme';
import {
  ORDER_STATUS_LABELS, ORDER_STATUS_COLORS,
} from '@niva/shared';

const { height: SCREEN_H } = Dimensions.get('window');
// Sheet fills ~90 % of screen — same as the original design; content scrolls within.
const SHEET_MAX_H = SCREEN_H * 0.90;

// ─── Colour tokens (local) ────────────────────────────────────────────────────
const GREEN_DONE   = '#16A34A'; // completed step / cash-to-pay highlight
const GREEN_SOFT   = '#DCFCE7'; // completed step background tint
const STEP_ACTIVE  = '#1A1A2E'; // current step (dark navy)
const STEP_PENDING_BG  = '#F9FAFB';
const STEP_PENDING_BR  = '#D1D5DB';
const DIVIDER_CLR  = '#F3F4F6';

// ─── Helpers ──────────────────────────────────────────────────────────────────

function parseItems(raw: any): Array<{ name: string; quantity: number; price: number }> {
  if (Array.isArray(raw)) return raw;
  try { return JSON.parse(raw); } catch { return []; }
}

/** Format UTC ISO string → IST compact date + time. */
function formatIST(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  return (
    d.toLocaleDateString('en-IN', {
      day: '2-digit', month: 'short',
      timeZone: 'Asia/Kolkata',
    }) +
    ', ' +
    d.toLocaleTimeString('en-IN', {
      hour: '2-digit', minute: '2-digit', hour12: true,
      timeZone: 'Asia/Kolkata',
    })
  );
}

/** Delivery date only (no time). */
function formatDate(iso?: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString('en-IN', {
    weekday: 'short', day: '2-digit', month: 'short', year: 'numeric',
  });
}

// ─── Timeline step definitions ────────────────────────────────────────────────

interface TimelineStep {
  key: string;
  label: string;
  /** Order field name that holds the ISO timestamp for this step. */
  tsField: string | null;
}

/**
 * Four customer-facing timeline stages.
 *
 * The backend has more granular statuses (taken → preparing → prepared →
 * arrived_at_campus → out_for_delivery → delivered) but the customer sees
 * only four clean stages.  The intermediate restaurant/partner workflow
 * steps are intentionally hidden.
 *
 * Actual backend status values:
 *   placed/pending → restaurant accepts → "taken" (sets taken_at)
 *   Room/Block: taken → prepared → arrived_at_campus (restaurant side)
 *               then partner: → out_for_delivery → delivered
 *   Normal:     taken → out_for_delivery → delivered  (restaurant only)
 */
const TIMELINE_STEPS: TimelineStep[] = [
  { key: 'placed',           label: 'Placed',           tsField: 'created_at'           },
  { key: 'taken',            label: 'Accepted',         tsField: 'taken_at'             },
  { key: 'out_for_delivery', label: 'Out for Delivery', tsField: 'out_for_delivery_at'  },
  { key: 'delivered',        label: 'Delivered',        tsField: 'delivered_at'         },
];

/**
 * Returns the display state of a customer-facing timeline step.
 *
 * "Placed"           → always completed once the order exists.
 * "Accepted"         → active while status is taken/preparing/prepared/arrived_at_campus;
 *                      completed once out_for_delivery or delivered is reached.
 * "Out for Delivery" → active during out_for_delivery; completed when delivered.
 * "Delivered"        → completed only when backend status is 'delivered'.
 *
 * Cancelled / rejected orders: all steps shown as pending (handled separately).
 */
function getStepState(stepKey: string, currentStatus: string): 'completed' | 'active' | 'pending' {
  if (currentStatus === 'cancelled' || currentStatus === 'rejected') return 'pending';

  switch (stepKey) {
    case 'placed':
      // Always completed the moment an order object exists.
      return 'completed';

    case 'taken': {
      const ofd = currentStatus === 'out_for_delivery' || currentStatus === 'delivered';
      if (ofd) return 'completed';
      if (['taken', 'preparing', 'prepared', 'arrived_at_campus'].includes(currentStatus)) return 'active';
      return 'pending';
    }

    case 'out_for_delivery':
      if (currentStatus === 'delivered') return 'completed';
      if (currentStatus === 'out_for_delivery') return 'active';
      return 'pending';

    case 'delivered':
      return currentStatus === 'delivered' ? 'completed' : 'pending';

    default:
      return 'pending';
  }
}

// ─── Status descriptions ──────────────────────────────────────────────────────

const STATUS_DESC: Record<string, string> = {
  pending:           'Your order has been placed and is waiting for the restaurant.',
  placed:            'Your order has been placed and is waiting for the restaurant.',
  taken:             'The restaurant has accepted your order.',
  preparing:         'The restaurant is now preparing your food.',
  prepared:          'Your food is ready.',
  arrived_at_campus: 'Your order has arrived at campus.',
  out_for_delivery:  'Your order is on its way to you!',
  delivered:         'Your order was delivered successfully.',
  cancelled:         'This order has been cancelled.',
  rejected:          'This order was rejected.',
};

// ─── Props ────────────────────────────────────────────────────────────────────

interface Props {
  order: any | null;
  visible: boolean;
  onClose: () => void;
}

// ─── Component ────────────────────────────────────────────────────────────────

export function OrderTrackingSheet({ order: initialOrder, visible, onClose }: Props) {
  const insets = useSafeAreaInsets();
  const [order, setOrder] = useState<any>(initialOrder);
  const translateY = useRef(new Animated.Value(SHEET_MAX_H)).current;

  // Keep local state in sync when parent sends a fresh order
  useEffect(() => { setOrder(initialOrder); }, [initialOrder]);

  // ── Slide animation ─────────────────────────────────────────────────────────
  useEffect(() => {
    if (visible) {
      Animated.spring(translateY, {
        toValue:         0,
        useNativeDriver: true,
        bounciness:      0,
        speed:           18,
      }).start();
    } else {
      translateY.setValue(SHEET_MAX_H);
    }
  }, [visible, translateY]);

  const handleClose = useCallback(() => {
    Animated.timing(translateY, {
      toValue:         SHEET_MAX_H,
      duration:        240,
      useNativeDriver: true,
    }).start(({ finished }) => { if (finished) onClose(); });
  }, [translateY, onClose]);

  // Live status flows in via the `initialOrder` prop — the Orders screen holds
  // the single Supabase subscription and mirrors every update into selectedOrder
  // state, which propagates here through the `useEffect` above.  A second
  // subscription inside this component would destroy the Orders screen's
  // channel (singleton bug) so it has been removed.

  if (!order) return null;

  // ── Derived values ───────────────────────────────────────────────────────────
  const items       = parseItems(order.items);
  const status      = (order.status || 'placed') as string;
  const isCancelled = status === 'cancelled' || status === 'rejected';
  const isActive    = !['delivered', 'cancelled', 'rejected'].includes(status);
  const statusColor = isCancelled
    ? theme.colors.error
    : (ORDER_STATUS_COLORS as any)[status] || theme.colors.textMuted;

  const orderNum    = order.order_number || String(order.id).slice(0, 8).toUpperCase();
  const restName    = order.vendor_name || order.restaurant_name || '';
  const delivType   = order.delivery_type as string | undefined;
  const steps       = TIMELINE_STEPS;

  // Payment
  const isCod          = (order.payment_method || '').toLowerCase() === 'cod';
  const foodAmt        = order.food_amount ?? null;
  const codAdvance     = Number(order.cod_advance)         || 0;
  const remaining      = Number(order.remaining_to_collect) ?? null;
  const totalAmt       = Number(order.total_amount)        || 0;
  const roomDelivChg   = Number(order.room_delivery_charge) || 0;
  const blockDelivChg  = Number(order.block_delivery_charge) || 0;
  const delivCharge    = roomDelivChg || blockDelivChg;

  // OTP
  const showOtp = isActive && !!order.delivery_otp;
  const otpDigits = showOtp
    ? String(order.delivery_otp).padStart(4, '0').split('')
    : [];

  // Contacts
  const vendorPhone   = order.vendor_phone   || null;
  const partnerPhone  = order.partner_phone  || null;
  const partnerName   = order.partner_name   || null;
  const isRoomDeliv   = delivType === 'room';

  const callPhone = (phone: string, label: string) => {
    const url = `tel:${phone.replace(/\s/g, '')}`;
    Linking.canOpenURL(url).then((ok) => {
      if (ok) Linking.openURL(url).catch(() => {});
      else Alert.alert('Cannot Call', `${label}: ${phone}`);
    });
  };

  // ── Delivery type display ───────────────────────────────────────────────────
  const delivTypeLabel = (() => {
    if (delivType === 'room')   return 'Room Delivery';
    if (delivType === 'block')  return 'Block Delivery';
    if (delivType === 'normal') return 'Normal Delivery';
    return delivType || '—';
  })();

  // ── Location display ────────────────────────────────────────────────────────
  const locationStr = (() => {
    if (order.hostel_name) {
      const room = order.room_number ? `, Room ${order.room_number}` : '';
      return `${order.hostel_name}${room}`;
    }
    if (order.delivery_block) return `Block ${order.delivery_block}`;
    return null;
  })();

  return (
    <Modal
      visible={visible}
      transparent
      animationType="none"
      statusBarTranslucent
      onRequestClose={handleClose}
    >
      {/* Backdrop */}
      <TouchableOpacity
        style={s.backdrop}
        activeOpacity={1}
        onPress={handleClose}
      />

      {/* Sheet */}
      <Animated.View
        style={[
          s.sheet,
          { maxHeight: SHEET_MAX_H, transform: [{ translateY }] },
        ]}
        pointerEvents="box-none"
      >
        {/* ── Drag handle ──────────────────────────────────────────────── */}
        <View style={s.handle} />

        {/* ── Header ───────────────────────────────────────────────────── */}
        <View style={s.header}>
          <View style={{ flex: 1 }}>
            <Text style={s.headerTitle}>Order Details</Text>
            <Text style={s.headerSub}>#{orderNum}</Text>
          </View>
          <TouchableOpacity style={s.closeBtn} onPress={handleClose} hitSlop={12}>
            <Ionicons name="close" size={18} color={theme.colors.textSecondary} />
          </TouchableOpacity>
        </View>

        {/* ── Scrollable content ───────────────────────────────────────── */}
        <ScrollView
          showsVerticalScrollIndicator={false}
          contentContainerStyle={s.scroll}
          bounces={false}
        >
          {/* ── CURRENT STATUS ─────────────────────────────────────────── */}
          <View style={s.statusRow}>
            <View style={[s.statusDot, { backgroundColor: statusColor }]} />
            <View style={{ flex: 1 }}>
              <Text style={[s.statusLabel, { color: statusColor }]}>
                {(ORDER_STATUS_LABELS as any)[status] ?? status}
              </Text>
              <Text style={s.statusDesc} numberOfLines={2}>
                {STATUS_DESC[status] || ''}
              </Text>
            </View>
          </View>

          <View style={s.divider} />

          {/* ── DELIVERY OTP — above order progress ─────────────────────── */}
          {showOtp && (
            <>
              <Text style={s.sectionLabel}>YOUR DELIVERY OTP</Text>
              <View style={s.otpContainer}>
                <View style={s.otpBoxRow}>
                  {otpDigits.map((digit, i) => (
                    <View key={i} style={s.otpBox}>
                      <Text style={s.otpDigit}>{digit}</Text>
                    </View>
                  ))}
                </View>
                <Text style={s.otpHint}>
                  {delivType === 'normal'
                    ? 'Show this OTP to the restaurant when you pick up your order.'
                    : 'Share this OTP with your delivery partner when your order arrives.'}
                </Text>
              </View>
              <View style={s.divider} />
            </>
          )}

          {/* ── RESTAURANT CONTACT — below OTP ───────────────────────────── */}
          <Text style={s.sectionLabel}>RESTAURANT</Text>
          <View style={s.contactBlock}>
            {vendorPhone ? (
              <ContactRow
                icon="storefront-outline"
                name={restName || 'Restaurant'}
                role="Tap Call to reach the restaurant"
                onCall={() => callPhone(vendorPhone, restName || 'Restaurant')}
              />
            ) : (
              <View style={s.contactUnavailRow}>
                <Ionicons name="storefront-outline" size={16} color={theme.colors.textMuted} />
                <Text style={s.contactUnavailText}>
                  Restaurant contact not available
                </Text>
              </View>
            )}
          </View>

          <View style={s.divider} />

          {/* ── CANCELLED / REJECTED BANNER ────────────────────────────── */}
          {isCancelled && (
            <View style={s.cancelBanner}>
              <Ionicons name="close-circle" size={18} color={theme.colors.error} />
              <Text style={s.cancelText}>
                {status === 'rejected' ? 'This order was rejected by the restaurant.' : 'This order has been cancelled.'}
              </Text>
            </View>
          )}

          {/* ── ORDER PROGRESS ─────────────────────────────────────────── */}
          {!isCancelled && (
            <>
              <Text style={s.sectionLabel}>ORDER PROGRESS</Text>
              <View style={s.timeline}>
                {steps.map((step, idx) => {
                  const state   = getStepState(step.key, status);
                  const tsVal   = step.tsField ? (order[step.tsField] as string | undefined) : undefined;
                  const isLast  = idx === steps.length - 1;
                  const isDone  = state === 'completed';
                  const isNow   = state === 'active';

                  return (
                    <View key={step.key} style={s.timelineRow}>
                      {/* Circle + connector */}
                      <View style={s.timelineLeft}>
                        <View style={[
                          s.stepCircle,
                          isDone && s.stepCircleDone,
                          isNow  && s.stepCircleActive,
                          !isDone && !isNow && s.stepCirclePending,
                        ]}>
                          {(isDone || isNow) && (
                            <Ionicons name="checkmark" size={12} color="#fff" />
                          )}
                        </View>
                        {!isLast && (
                          <View style={[
                            s.connector,
                            isDone ? s.connectorDone : s.connectorPending,
                          ]} />
                        )}
                      </View>

                      {/* Label + timestamp */}
                      <View style={s.timelineRight}>
                        <Text style={[
                          s.stepLabel,
                          !isDone && !isNow && s.stepLabelPending,
                          isDone && s.stepLabelDone,
                        ]}>
                          {step.label}
                        </Text>
                        {(isDone || isNow) && tsVal ? (
                          <Text style={s.stepTs}>{formatIST(tsVal)}</Text>
                        ) : null}
                      </View>
                    </View>
                  );
                })}
              </View>
            </>
          )}

          <View style={s.divider} />

          {/* ── ITEMS ──────────────────────────────────────────────────── */}
          <Text style={s.sectionLabel}>ITEMS ({items.length})</Text>
          {items.map((item, idx) => (
            <View key={idx} style={s.itemRow}>
              <View style={s.itemLeft}>
                <Text style={s.itemName}>{item.name}</Text>
                <Text style={s.itemQty}>Qty: {item.quantity}</Text>
              </View>
              <Text style={s.itemPrice}>₹{item.price * item.quantity}</Text>
            </View>
          ))}

          <View style={s.divider} />

          {/* ── ORDER DETAILS ──────────────────────────────────────────── */}
          <Text style={s.sectionLabel}>ORDER DETAILS</Text>
          <View style={s.detailsBlock}>
            <DetailRow label="Order Date"     value={formatDate(order.created_at || order.placed_at)} />
            {!!restName && (
              <DetailRow label="Restaurant"   value={restName} />
            )}
            <DetailRow label="Delivery Type"  value={delivTypeLabel} />
            {order.delivery_slot && (
              <DetailRow label="Slot"         value={order.delivery_slot} />
            )}
            {order.delivery_date && (
              <DetailRow label="Delivery Date" value={formatDate(order.delivery_date)} />
            )}
            {!!locationStr && (
              <DetailRow label="Deliver To"   value={locationStr} />
            )}
          </View>

          <View style={s.divider} />

          {/* ── PAYMENT ────────────────────────────────────────────────── */}
          <Text style={s.sectionLabel}>PAYMENT</Text>
          <View style={s.paymentBlock}>
            {isCod ? (
              /* COD — full breakdown */
              <>
                <View style={s.payBadgeCod}>
                  <Ionicons name="cash-outline" size={14} color="#92400E" />
                  <Text style={s.payBadgeCodText}>Cash on Delivery</Text>
                </View>

                {/* Food subtotal */}
                <PayRow
                  label="Food Amount"
                  value={`₹${foodAmt != null ? foodAmt : totalAmt}`}
                />

                {/* Delivery charge */}
                {delivCharge > 0 && (
                  <PayRow
                    label={delivType === 'block' ? 'Block Delivery Fee' : 'Delivery Fee'}
                    value={`₹${delivCharge}`}
                  />
                )}

                {/* COD advance paid online */}
                {codAdvance > 0 && (
                  <PayRow
                    label="COD Advance Paid Online"
                    value={`₹${codAdvance}`}
                    muted
                    note="(already paid)"
                  />
                )}

                <View style={s.payDivider} />

                {/* Cash to pay at door — highlighted */}
                <View style={s.cashPayRow}>
                  <Text style={s.cashPayLabel}>Cash to Pay at Delivery</Text>
                  <Text style={s.cashPayValue}>
                    ₹{remaining != null ? remaining : (foodAmt ?? totalAmt)}
                  </Text>
                </View>
              </>
            ) : (
              /* Prepaid / Online */
              <>
                <View style={s.payBadgeOnline}>
                  <Ionicons name="checkmark-circle" size={14} color="#166534" />
                  <Text style={s.payBadgeOnlineText}>Paid Online</Text>
                </View>
                <PayRow label="Amount Paid" value={`₹${totalAmt}`} bold />
              </>
            )}
          </View>

          {/* ── DELIVERY PARTNER CONTACT — room delivery only ─────────── */}
          {isRoomDeliv && (
            <>
              <View style={s.divider} />
              <Text style={s.sectionLabel}>DELIVERY PARTNER</Text>
              <View style={s.contactBlock}>
                {partnerName && partnerPhone ? (
                  <ContactRow
                    icon="bicycle-outline"
                    name={partnerName}
                    role="Delivery Partner"
                    onCall={() => callPhone(partnerPhone, partnerName)}
                  />
                ) : (
                  <View style={s.contactUnavailRow}>
                    <Ionicons name="bicycle-outline" size={16} color={theme.colors.textMuted} />
                    <Text style={s.contactUnavailText}>
                      {isActive
                        ? 'Finding a delivery partner…'
                        : 'No partner assigned'}
                    </Text>
                  </View>
                )}
              </View>
            </>
          )}

          {/* Bottom spacer for close button */}
          <View style={{ height: 8 }} />
        </ScrollView>

        {/* ── Close button (fixed at bottom, safe-area aware) ──────────── */}
        <View style={[s.closeBtnWrap, { paddingBottom: Math.max(insets.bottom, 16) }]}>
          <TouchableOpacity style={s.closeFullBtn} onPress={handleClose} activeOpacity={0.85}>
            <Text style={s.closeFullText}>Close</Text>
          </TouchableOpacity>
        </View>
      </Animated.View>
    </Modal>
  );
}

// ─── Sub-components ───────────────────────────────────────────────────────────

function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <View style={s.detailRow}>
      <Text style={s.detailLabel}>{label}</Text>
      <Text style={s.detailValue} numberOfLines={2}>{value}</Text>
    </View>
  );
}

function PayRow({
  label, value, muted, bold, note,
}: {
  label: string; value: string; muted?: boolean; bold?: boolean; note?: string;
}) {
  return (
    <View style={s.payRow}>
      <View style={{ flex: 1 }}>
        <Text style={[s.payLabel, muted && s.payLabelMuted]}>{label}</Text>
        {note ? <Text style={s.payNote}>{note}</Text> : null}
      </View>
      <Text style={[s.payValue, muted && s.payLabelMuted, bold && s.payValueBold]}>
        {value}
      </Text>
    </View>
  );
}

function ContactRow({
  icon, name, role, onCall,
}: {
  icon: React.ComponentProps<typeof Ionicons>['name'];
  name: string;
  role: string;
  onCall: () => void;
}) {
  return (
    <View style={s.contactRow}>
      <View style={s.contactIconWrap}>
        <Ionicons name={icon} size={18} color={theme.colors.textSecondary} />
      </View>
      <View style={s.contactInfo}>
        <Text style={s.contactName} numberOfLines={1}>{name}</Text>
        <Text style={s.contactRole}>{role}</Text>
      </View>
      <TouchableOpacity
        style={s.callBtn}
        onPress={onCall}
        activeOpacity={0.8}
        hitSlop={8}
      >
        <Ionicons name="call-outline" size={16} color="#fff" />
        <Text style={s.callBtnText}>Call</Text>
      </TouchableOpacity>
    </View>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────

const s = StyleSheet.create({
  backdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0,0,0,0.42)',
  },
  sheet: {
    position:              'absolute',
    bottom:                0,
    left:                  0,
    right:                 0,
    backgroundColor:       '#FFFFFF',
    borderTopLeftRadius:   22,
    borderTopRightRadius:  22,
    overflow:              'hidden',
    shadowColor:           '#000',
    shadowOffset:          { width: 0, height: -4 },
    shadowOpacity:         0.10,
    shadowRadius:          14,
    elevation:             22,
  },
  handle: {
    alignSelf:       'center',
    width:           40,
    height:          4,
    borderRadius:    2,
    backgroundColor: '#D1D5DB',
    marginTop:       10,
    marginBottom:    4,
  },
  header: {
    flexDirection:     'row',
    alignItems:        'center',
    paddingHorizontal: 20,
    paddingTop:        10,
    paddingBottom:     12,
  },
  headerTitle: {
    fontFamily: theme.fonts.bold,
    fontSize:   theme.fontSize.lg,
    color:      theme.colors.textPrimary,
  },
  headerSub: {
    fontFamily: theme.fonts.regular,
    fontSize:   theme.fontSize.sm,
    color:      theme.colors.textMuted,
    marginTop:  1,
  },
  closeBtn: {
    padding:         7,
    borderRadius:    99,
    backgroundColor: '#F3F4F6',
  },

  scroll: {
    paddingBottom: 4,
  },

  // Status
  statusRow: {
    flexDirection:     'row',
    alignItems:        'flex-start',
    paddingHorizontal: 20,
    paddingVertical:   12,
    gap:               12,
  },
  statusDot: {
    width:        10,
    height:       10,
    borderRadius: 5,
    marginTop:    4,
    flexShrink:   0,
  },
  statusLabel: {
    fontFamily: theme.fonts.bold,
    fontSize:   theme.fontSize.md,
    marginBottom: 2,
  },
  statusDesc: {
    fontFamily: theme.fonts.regular,
    fontSize:   theme.fontSize.sm,
    color:      theme.colors.textSecondary,
    lineHeight: 18,
  },

  divider: {
    height:            1,
    backgroundColor:   DIVIDER_CLR,
    marginVertical:    12,
    marginHorizontal:  20,
  },

  // Cancelled banner
  cancelBanner: {
    flexDirection:     'row',
    alignItems:        'center',
    gap:               8,
    backgroundColor:   '#FEF2F2',
    marginHorizontal:  20,
    marginBottom:      12,
    padding:           12,
    borderRadius:      theme.radii.md,
    borderWidth:       1,
    borderColor:       '#FCA5A5',
  },
  cancelText: {
    fontFamily: theme.fonts.medium,
    fontSize:   theme.fontSize.sm,
    color:      theme.colors.error,
    flex:       1,
  },

  // Section label
  sectionLabel: {
    fontFamily:        theme.fonts.semibold,
    fontSize:          theme.fontSize.xs,
    color:             theme.colors.textMuted,
    letterSpacing:     0.7,
    paddingHorizontal: 20,
    marginBottom:      10,
  },

  // Timeline
  timeline: {
    paddingHorizontal: 20,
  },
  timelineRow: {
    flexDirection: 'row',
    gap:           12,
    minHeight:     44,
  },
  timelineLeft: {
    alignItems: 'center',
    width:      26,
  },
  stepCircle: {
    width:          26,
    height:         26,
    borderRadius:   13,
    alignItems:     'center',
    justifyContent: 'center',
    borderWidth:    2,
  },
  stepCircleDone: {
    backgroundColor: GREEN_DONE,
    borderColor:     GREEN_DONE,
  },
  stepCircleActive: {
    backgroundColor: STEP_ACTIVE,
    borderColor:     STEP_ACTIVE,
  },
  stepCirclePending: {
    backgroundColor: STEP_PENDING_BG,
    borderColor:     STEP_PENDING_BR,
  },
  connector: {
    width:         2,
    flex:          1,
    minHeight:     14,
    marginVertical: 2,
  },
  connectorDone:    { backgroundColor: GREEN_DONE },
  connectorPending: { backgroundColor: '#E5E7EB' },

  timelineRight: {
    flex:        1,
    paddingTop:  4,
    paddingBottom: 10,
  },
  stepLabel: {
    fontFamily: theme.fonts.medium,
    fontSize:   theme.fontSize.sm,
    color:      theme.colors.textPrimary,
  },
  stepLabelDone: {
    color: GREEN_DONE,
    fontFamily: theme.fonts.semibold,
  },
  stepLabelPending: {
    color: theme.colors.textMuted,
    fontFamily: theme.fonts.regular,
  },
  stepTs: {
    fontFamily: theme.fonts.regular,
    fontSize:   10,
    color:      theme.colors.textMuted,
    marginTop:  2,
  },

  // OTP
  otpContainer: {
    paddingHorizontal: 20,
    alignItems:        'center',
    paddingBottom:     4,
  },
  otpBoxRow: {
    flexDirection: 'row',
    gap:           10,
    marginBottom:  12,
  },
  otpBox: {
    width:           58,
    height:          62,
    borderRadius:    theme.radii.md,
    borderWidth:     1.5,
    borderColor:     '#D1D5DB',
    backgroundColor: '#F9FAFB',
    alignItems:      'center',
    justifyContent:  'center',
  },
  otpDigit: {
    fontFamily: theme.fonts.bold,
    fontSize:   26,
    color:      theme.colors.textPrimary,
    letterSpacing: 1,
  },
  otpHint: {
    fontFamily: theme.fonts.regular,
    fontSize:   theme.fontSize.sm,
    color:      theme.colors.textSecondary,
    textAlign:  'center',
    lineHeight: 18,
    paddingHorizontal: 12,
  },

  // Items
  itemRow: {
    flexDirection:     'row',
    alignItems:        'flex-start',
    justifyContent:    'space-between',
    paddingHorizontal: 20,
    marginBottom:      10,
  },
  itemLeft: { flex: 1, paddingRight: 12 },
  itemName: {
    fontFamily: theme.fonts.semibold,
    fontSize:   theme.fontSize.sm,
    color:      theme.colors.textPrimary,
    textTransform: 'uppercase',
    letterSpacing: 0.3,
  },
  itemQty: {
    fontFamily: theme.fonts.regular,
    fontSize:   theme.fontSize.xs,
    color:      theme.colors.textMuted,
    marginTop:  2,
  },
  itemPrice: {
    fontFamily: theme.fonts.bold,
    fontSize:   theme.fontSize.sm,
    color:      theme.colors.textPrimary,
  },

  // Order details
  detailsBlock: {
    paddingHorizontal: 20,
    gap:               8,
  },
  detailRow: {
    flexDirection:  'row',
    justifyContent: 'space-between',
    alignItems:     'flex-start',
    gap:            12,
  },
  detailLabel: {
    fontFamily: theme.fonts.regular,
    fontSize:   theme.fontSize.sm,
    color:      theme.colors.textSecondary,
    flexShrink: 0,
    minWidth:   90,
  },
  detailValue: {
    fontFamily: theme.fonts.medium,
    fontSize:   theme.fontSize.sm,
    color:      theme.colors.textPrimary,
    textAlign:  'right',
    flex:       1,
  },

  // Payment
  paymentBlock: {
    paddingHorizontal: 20,
    gap:               6,
  },
  payBadgeCod: {
    flexDirection:   'row',
    alignItems:      'center',
    gap:             5,
    backgroundColor: '#FEF3C7',
    paddingHorizontal: 10,
    paddingVertical:   5,
    borderRadius:    theme.radii.pill,
    alignSelf:       'flex-start',
    marginBottom:    8,
    borderWidth:     1,
    borderColor:     '#FDE68A',
  },
  payBadgeCodText: {
    fontFamily: theme.fonts.semibold,
    fontSize:   theme.fontSize.xs,
    color:      '#92400E',
  },
  payBadgeOnline: {
    flexDirection:   'row',
    alignItems:      'center',
    gap:             5,
    backgroundColor: '#DCFCE7',
    paddingHorizontal: 10,
    paddingVertical:   5,
    borderRadius:    theme.radii.pill,
    alignSelf:       'flex-start',
    marginBottom:    8,
    borderWidth:     1,
    borderColor:     '#86EFAC',
  },
  payBadgeOnlineText: {
    fontFamily: theme.fonts.semibold,
    fontSize:   theme.fontSize.xs,
    color:      '#166534',
  },
  payRow: {
    flexDirection:  'row',
    justifyContent: 'space-between',
    alignItems:     'flex-start',
    marginBottom:   4,
  },
  payLabel: {
    fontFamily: theme.fonts.regular,
    fontSize:   theme.fontSize.sm,
    color:      theme.colors.textSecondary,
  },
  payLabelMuted: {
    color: theme.colors.textMuted,
  },
  payNote: {
    fontFamily: theme.fonts.regular,
    fontSize:   10,
    color:      theme.colors.textMuted,
    marginTop:  1,
  },
  payValue: {
    fontFamily: theme.fonts.medium,
    fontSize:   theme.fontSize.sm,
    color:      theme.colors.textPrimary,
    textAlign:  'right',
  },
  payValueBold: {
    fontFamily: theme.fonts.bold,
    fontSize:   theme.fontSize.md,
  },
  payDivider: {
    height:          1,
    backgroundColor: '#E5E7EB',
    marginVertical:  8,
  },
  cashPayRow: {
    flexDirection:   'row',
    justifyContent:  'space-between',
    alignItems:      'center',
    backgroundColor: '#F0FDF4',
    borderWidth:     1.5,
    borderColor:     '#86EFAC',
    borderRadius:    theme.radii.md,
    paddingVertical:  10,
    paddingHorizontal: 14,
    marginTop:       4,
  },
  cashPayLabel: {
    fontFamily: theme.fonts.semibold,
    fontSize:   theme.fontSize.sm,
    color:      GREEN_DONE,
  },
  cashPayValue: {
    fontFamily: theme.fonts.bold,
    fontSize:   18,
    color:      GREEN_DONE,
  },

  // Contacts
  contactBlock: {
    marginHorizontal: 20,
    backgroundColor:  '#FAFAFA',
    borderRadius:     theme.radii.lg,
    borderWidth:      1,
    borderColor:      '#F0F0F0',
    overflow:         'hidden',
  },
  contactRow: {
    flexDirection:  'row',
    alignItems:     'center',
    gap:            12,
    paddingVertical: 14,
    paddingHorizontal: 14,
  },
  contactIconWrap: {
    width:          36,
    height:         36,
    borderRadius:   18,
    backgroundColor: '#F3F4F6',
    alignItems:     'center',
    justifyContent: 'center',
  },
  contactInfo: { flex: 1 },
  contactName: {
    fontFamily: theme.fonts.semibold,
    fontSize:   theme.fontSize.sm,
    color:      theme.colors.textPrimary,
  },
  contactRole: {
    fontFamily: theme.fonts.regular,
    fontSize:   theme.fontSize.xs,
    color:      theme.colors.textMuted,
    marginTop:  1,
  },
  callBtn: {
    flexDirection:   'row',
    alignItems:      'center',
    gap:             4,
    backgroundColor: '#16A34A',
    paddingHorizontal: 14,
    paddingVertical:   8,
    borderRadius:    theme.radii.pill,
  },
  callBtnText: {
    fontFamily: theme.fonts.semibold,
    fontSize:   theme.fontSize.sm,
    color:      '#fff',
  },
  contactDivider: {
    height:          1,
    backgroundColor: '#E9ECEF',
    marginHorizontal: 14,
  },
  contactUnavailRow: {
    flexDirection:  'row',
    alignItems:     'center',
    gap:            8,
    paddingVertical:  14,
    paddingHorizontal: 14,
  },
  contactUnavailText: {
    fontFamily: theme.fonts.regular,
    fontSize:   theme.fontSize.sm,
    color:      theme.colors.textMuted,
    fontStyle:  'italic',
  },

  // Close button
  closeBtnWrap: {
    paddingHorizontal: 20,
    paddingTop:        12,
    borderTopWidth:    1,
    borderTopColor:    DIVIDER_CLR,
  },
  closeFullBtn: {
    backgroundColor: '#1A1A2E',
    borderRadius:    theme.radii.md,
    paddingVertical: 15,
    alignItems:      'center',
  },
  closeFullText: {
    fontFamily: theme.fonts.bold,
    fontSize:   theme.fontSize.md,
    color:      '#FFFFFF',
  },
});
