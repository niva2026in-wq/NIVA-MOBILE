/**
 * SlotSelector — Today/Tomorrow date picker + horizontally scrollable slot chips.
 *
 * Design (per requirements §4-§7):
 *   • Two-pill date selector: Today | Tomorrow — same sliding-pill style as
 *     the Delivery Type / Timing SegmentedSlider.
 *   • Horizontal scrollable row of compact slot chips below.
 *   • Past slots: grey background, grey strikethrough text, disabled.
 *   • Full/inactive slots: grey, disabled (no strikethrough).
 *   • Available slots: white background, dark border.
 *   • Selected slot: solid black background, white text.
 *
 * Fetches only 2 days (days=2) so the backend only returns today's and
 * tomorrow's instances — no unused weekly data downloaded.
 *
 * IST comparison: slot.startTs is UTC ISO; `new Date(slot.startTs) < new Date()`
 * is timezone-independent. Dates (slot.date) are YYYY-MM-DD in IST as stored
 * by the backend; we compute today/tomorrow in IST for filtering.
 *
 * Auto-selection:
 *   • If today has valid slots → auto-select the first one.
 *   • If today has NO valid slots but tomorrow does → auto-switch to Tomorrow.
 *   • Runs again when the selected day changes or the slot list refreshes.
 *
 * The backend is polled every 30 s so capacity updates propagate quickly.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  View, Text, TouchableOpacity, ActivityIndicator, StyleSheet, ScrollView,
} from 'react-native';
import { theme } from '../theme';
import { slotsApi } from '../services/nivaApi';
import type { CustomerSlot } from '../services/nivaApi';

const DARK = '#1A1A1A';

// ─── Pure helpers ─────────────────────────────────────────────────────────────

function slotEnabledForType(
  slot: CustomerSlot,
  deliveryType: string,
  hostelType?: string | null,
): boolean {
  const a = slot.availability || ({} as CustomerSlot['availability']);
  if (deliveryType === 'room')  return hostelType === 'girls' ? !!a.roomGirls : !!a.roomBoys;
  if (deliveryType === 'block') return !!a.block;
  return true; // normal — no partner restriction
}

/** Can this delivery type be ordered RIGHT NOW (Instant / Available-Now)?
 *  Uses the backend's live availability: restaurant open + an eligible online
 *  partner (room: matching gender, block: any). Normal only needs the
 *  restaurant open. */
type AvailableNow = {
  restaurantOpen: boolean; roomBoys: boolean; roomGirls: boolean; block: boolean; normal: boolean;
} | null;

function instantAvailableForType(
  an: AvailableNow,
  deliveryType: string,
  hostelType?: string | null,
): boolean {
  if (!an) return false;
  if (deliveryType === 'normal') return !!an.normal;
  if (deliveryType === 'block')  return !!an.block;
  return hostelType === 'girls' ? !!an.roomGirls : !!an.roomBoys;
}

/** A slot is 'completed' when its END time has passed (endTs ≤ now, UTC).
 *
 * Per NIVA business rules: a slot is not disabled just because it has started —
 * customers can still book during an active slot window. Only after the slot's
 * end time passes is it truly completed and unselectable.
 */
function isSlotCompleted(slot: CustomerSlot): boolean {
  return new Date(slot.endTs).getTime() <= Date.now();
}

/** A slot is "active" for booking when it hasn't ended and still has capacity.
 *  Partner registration is NOT considered here — used to tell "slot window
 *  passed / full" apart from "no delivery partner registered". */
function isSlotActive(slot: CustomerSlot): boolean {
  if (isSlotCompleted(slot)) return false;
  if (slot.capacityRemaining === 0) return false;
  return true;
}

function isSlotSelectable(
  slot: CustomerSlot,
  deliveryType: string,
  hostelType: string | null | undefined,
): boolean {
  if (!isSlotActive(slot)) return false;
  // Normal delivery: no partner restriction.
  if (deliveryType === 'normal') return true;
  // Room/Block: the backend sets availability per slot from the partners
  // REGISTERED for that specific slot (today AND future days alike), so a
  // tomorrow slot is only selectable when a partner has registered for it.
  return slotEnabledForType(slot, deliveryType, hostelType);
}

/** YYYY-MM-DD in IST (UTC+5:30) with optional day offset. */
function getISTInfo(offsetDays = 0): { dateStr: string; day: number; month: string } {
  const IST_MS = 5.5 * 3600 * 1000;
  const ms = Date.now() + offsetDays * 86400000 + IST_MS;
  const d  = new Date(ms);
  const y  = d.getUTCFullYear();
  const mo = d.getUTCMonth();
  const da = d.getUTCDate();
  const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  return {
    dateStr: `${y}-${String(mo + 1).padStart(2, '0')}-${String(da).padStart(2, '0')}`,
    day: da,
    month: months[mo],
  };
}

// ─── Component ────────────────────────────────────────────────────────────────

export interface SlotSelectorProps {
  restaurantId: string | null;
  collegeId: string | null;
  deliveryType: 'room' | 'block' | 'normal';
  hostelType?: 'boys' | 'girls' | null;
  selectedSlotInstanceId: string;
  onSelect: (slot: CustomerSlot) => void;
  /** Called when today has no bookable slots but the order CAN be placed right
   *  now (restaurant/partner online). The parent should switch to Instant. */
  onPreferInstant?: () => void;
  /**
   * Called when room delivery is enabled for the college but no delivery
   * partners are registered for any active slot on the selected day. The
   * parent should switch delivery type to Normal.
   */
  onPreferNormal?: () => void;
}

export function SlotSelector({
  restaurantId, collegeId, deliveryType, hostelType, selectedSlotInstanceId, onSelect, onPreferInstant, onPreferNormal,
}: SlotSelectorProps) {
  const [slots,        setSlots]        = useState<CustomerSlot[]>([]);
  const [availableNow, setAvailableNow] = useState<AvailableNow>(null);
  const [loading,      setLoading]      = useState(true);
  const [error,        setError]        = useState('');
  const [selectedDay,  setSelectedDay]  = useState<'today' | 'tomorrow'>('today');

  // Stable IST day info (doesn't change during the session).
  const today    = useMemo(() => getISTInfo(0), []);
  const tomorrow = useMemo(() => getISTInfo(1), []);

  // ── Fetch ─────────────────────────────────────────────────────────────────
  const load = useCallback(async () => {
    try {
      setError('');
      // days=2 → only today + tomorrow returned from the backend.
      const res = await slotsApi.getSlots({ collegeId, restaurantId, days: 2 });
      setSlots(res?.success ? (res.scheduled || []) : []);
      setAvailableNow(res?.success ? (res.availableNow ?? null) : null);
      if (res && !res.success) setError('Could not load ordering slots.');
    } catch {
      setError('Could not load ordering slots.');
    } finally {
      setLoading(false);
    }
  }, [collegeId, restaurantId]);

  useEffect(() => {
    setLoading(true);
    load();
    const t = setInterval(load, 30000);
    return () => clearInterval(t);
  }, [load]);

  // ── Auto-switch to tomorrow when today has no valid slots ─────────────────
  // Triggers when: today slots are all past (backend returns none) OR all
  // disabled (no partner / full). Runs any time slots, deliveryType, hostelType
  // or selectedDay changes so it re-evaluates when the user switches type.
  // Prevents repeatedly asking the parent to switch to Instant.
  const preferInstantRef = useRef(false);

  useEffect(() => {
    if (loading) return;
    const todayValid = slots
      .filter(s => s.date === today.dateStr)
      .some(s => isSlotSelectable(s, deliveryType, hostelType));
    if (todayValid || selectedDay !== 'today') return;

    // No bookable slots today. If an order can be placed RIGHT NOW (restaurant
    // online + eligible partner), prefer Instant — the customer shouldn't need
    // a slot at all. The parent decides whether to honour this (it won't fight
    // a manual choice).
    if (!preferInstantRef.current && onPreferInstant
        && instantAvailableForType(availableNow, deliveryType, hostelType)) {
      preferInstantRef.current = true;
      onPreferInstant();
      return;
    }

    // Otherwise fall back to Tomorrow when it has bookable (partner) slots.
    const tomorrowValid = slots
      .filter(s => s.date === tomorrow.dateStr)
      .some(s => isSlotSelectable(s, deliveryType, hostelType));
    if (tomorrowValid) setSelectedDay('tomorrow');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slots, availableNow, loading, deliveryType, hostelType, today.dateStr, tomorrow.dateStr, selectedDay]);

  // ── Auto-select first valid slot for the active day ───────────────────────
  // Using a ref to hold `onSelect` avoids adding it to deps (prevents infinite loop).
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;

  useEffect(() => {
    if (!slots.length) return;
    const dateStr  = selectedDay === 'today' ? today.dateStr : tomorrow.dateStr;
    const daySlots = slots.filter(s => s.date === dateStr);

    // Keep existing selection if it's still valid for the current day.
    const currentOk = daySlots.some(
      s => s.id === selectedSlotInstanceId && isSlotSelectable(s, deliveryType, hostelType),
    );
    if (currentOk) return;

    // Otherwise pick the first valid slot.
    const first = daySlots.find(s => isSlotSelectable(s, deliveryType, hostelType));
    if (first) onSelectRef.current(first);
  }, [slots, selectedDay, deliveryType, hostelType, selectedSlotInstanceId, today.dateStr, tomorrow.dateStr]);

  // ── Render ────────────────────────────────────────────────────────────────
  if (loading) {
    return (
      <View style={st.center}>
        <ActivityIndicator color={DARK} size="small" />
      </View>
    );
  }
  if (error) {
    return (
      <View style={st.center}>
        <Text style={st.errorText}>{error}</Text>
      </View>
    );
  }

  const isPartnerType = deliveryType === 'room' || deliveryType === 'block';
  const selectedDate = selectedDay === 'today' ? today.dateStr : tomorrow.dateStr;
  const daySlots     = slots.filter(s => s.date === selectedDate);

  // Is there at least one bookable slot today? Used to grey-out the Today pill.
  const todaySlots    = slots.filter(s => s.date === today.dateStr);
  const todayHasValid = todaySlots.some(s => isSlotSelectable(s, deliveryType, hostelType));
  // "Done" = no valid today slots, whether because they've all passed their end
  // time (backend filters them out before returning) OR they exist but are all
  // disabled (full / no partner).  We also trigger when today has zero returned
  // slots — that always means every today slot has already started.
  const todayAllDone = !todayHasValid;

  // ── Why can't the selected day be booked? ─────────────────────────────────
  // For Room/Block we distinguish "no delivery partner registered" (slots are
  // still within their window but no eligible partner signed up) from "slots
  // have passed / are full". This drives the explanatory message below.
  const activeDaySlots      = daySlots.filter(isSlotActive);
  const selectableDaySlots  = daySlots.filter(s => isSlotSelectable(s, deliveryType, hostelType));
  const partnerMissingToday = isPartnerType
    && selectableDaySlots.length === 0
    && activeDaySlots.length > 0;
  // Does the OTHER day have partner-registered (selectable) slots to offer?
  const otherDay            = selectedDay === 'today' ? 'tomorrow' : 'today';
  const otherDate           = selectedDay === 'today' ? tomorrow.dateStr : today.dateStr;
  const otherHasSelectable  = slots
    .filter(s => s.date === otherDate)
    .some(s => isSlotSelectable(s, deliveryType, hostelType));

  return (
    <View style={st.root}>

      {/* Today / Tomorrow pill selector */}
      <View style={st.dayRow}>
        {([
          { key: 'today'    as const, info: today    },
          { key: 'tomorrow' as const, info: tomorrow },
        ]).map(({ key, info }) => {
          const active = selectedDay === key;
          const done   = key === 'today' && todayAllDone;
          return (
            <TouchableOpacity
              key={key}
              style={[st.dayBtn, active && !done && st.dayBtnActive, done && st.dayBtnDone]}
              onPress={() => setSelectedDay(key)}
              activeOpacity={0.8}
            >
              <Text style={[st.dayBtnTop, active && !done && st.dayBtnTopActive, done && st.dayBtnTopDone]}>
                {key === 'today' ? 'Today' : 'Tomorrow'}
              </Text>
              <Text style={[st.dayBtnSub, active && !done && st.dayBtnSubActive, done && st.dayBtnSubDone]}>
                {info.day} {info.month}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>

      {/* No delivery partner registered for this day's slots (Room/Block).
           For room delivery: clearly tell the customer no room partners are
           available and offer a one-tap escape to Normal Delivery. */}
      {partnerMissingToday && (
        <View style={st.doneBannerWrap}>
          <Text style={st.doneBannerText}>
            No delivery partners available for{' '}
            {selectedDay === 'today' ? "today's" : "tomorrow's"}{' '}
            {deliveryType === 'room' ? 'room delivery' : ''} slots.
          </Text>
          <View style={st.doneBannerActions}>
            {otherHasSelectable && (
              <TouchableOpacity onPress={() => setSelectedDay(otherDay)} hitSlop={8}>
                <Text style={st.doneBannerLink}>
                  {otherDay === 'tomorrow' ? 'Check Tomorrow →' : 'Check Today →'}
                </Text>
              </TouchableOpacity>
            )}
            {deliveryType === 'room' && onPreferNormal && (
              <TouchableOpacity onPress={onPreferNormal} hitSlop={8}>
                <Text style={st.doneBannerLink}>Try Normal Delivery →</Text>
              </TouchableOpacity>
            )}
          </View>
        </View>
      )}

      {/* When today is selected but ALL slots are past — show banner + link.
          Suppressed when the partner-missing banner above is already shown. */}
      {selectedDay === 'today' && todayAllDone && !partnerMissingToday && (
        <View style={st.doneBanner}>
          <Text style={st.doneBannerText}>No active slots for today.</Text>
          {otherHasSelectable && (
            <TouchableOpacity onPress={() => setSelectedDay('tomorrow')} hitSlop={8}>
              <Text style={st.doneBannerLink}>Try Tomorrow →</Text>
            </TouchableOpacity>
          )}
        </View>
      )}

      {/* Slot chips — horizontal scroll */}
      {daySlots.length === 0 ? (
        // When todayAllDone=true the banner above already says "No active slots for
        // today / Try Tomorrow". Only show the separate empty message for tomorrow
        // (or for today when it's truly empty for a reason other than "all done").
        !(selectedDay === 'today' && todayAllDone) && (
          <View style={st.emptyWrap}>
            <Text style={st.emptyText}>No slots available for this day.</Text>
          </View>
        )
      ) : (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={st.chipsRow}
          decelerationRate="fast"
        >
          {daySlots.map(slot => {
            const done        = isSlotCompleted(slot);
            const full        = slot.capacityRemaining === 0;
            // Room/Block: a slot is only eligible when a partner registered for
            // it (true for both today and future days — backend derives this
            // per slot from partner_slot_registrations).
            const noEligible  = isPartnerType && !slotEnabledForType(slot, deliveryType, hostelType);
            const disabled    = done || full || noEligible;
            const selected    = slot.id === selectedSlotInstanceId;
            const lowCapacity = !done && !full && slot.capacityRemaining != null && slot.capacityRemaining <= 3;

            return (
              <TouchableOpacity
                key={slot.id}
                style={[
                  st.chip,
                  selected && st.chipSelected,
                  disabled && st.chipDisabled,
                ]}
                onPress={() => { if (!disabled) onSelectRef.current(slot); }}
                disabled={disabled}
                activeOpacity={0.8}
              >
                <Text
                  style={[
                    st.chipLabel,
                    selected && st.chipLabelSelected,
                    disabled && st.chipLabelDisabled,
                    done     && st.chipLabelPast,
                  ]}
                  numberOfLines={1}
                >
                  {slot.label}
                </Text>

                {done && !full && (
                  <Text style={st.badgePast}>Done</Text>
                )}
                {!done && full && (
                  <Text style={st.badgeFull}>Full</Text>
                )}
                {!done && !full && noEligible && (
                  <Text style={st.badgeNoPartner}>No partner</Text>
                )}
                {lowCapacity && (
                  <Text style={[st.badgeLow, selected && st.badgeLowSel]}>
                    {slot.capacityRemaining} left
                  </Text>
                )}
              </TouchableOpacity>
            );
          })}
        </ScrollView>
      )}

    </View>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────
const st = StyleSheet.create({
  root: { gap: 12, marginTop: 2 },

  center: { paddingVertical: 16, alignItems: 'center' },
  errorText: {
    fontFamily: theme.fonts.medium, fontSize: theme.fontSize.sm,
    color: theme.colors.error, textAlign: 'center',
  },

  /* Today / Tomorrow */
  dayRow: { flexDirection: 'row', gap: 10 },
  dayBtn: {
    flex: 1, paddingVertical: 10,
    borderWidth: 1.5, borderColor: '#E0E0E0', borderRadius: 999,
    alignItems: 'center', backgroundColor: '#fff',
  },
  dayBtnActive: { backgroundColor: DARK, borderColor: DARK },
  /* Today pill when all slots have passed */
  dayBtnDone: { backgroundColor: '#F5F5F5', borderColor: '#E0E0E0', opacity: 0.75 },
  dayBtnTop: {
    fontFamily: theme.fonts.bold, fontSize: 13,
    color: theme.colors.textSecondary,
  },
  dayBtnTopActive: { color: '#fff' },
  dayBtnTopDone:   { color: '#B8B8B8' },
  dayBtnSub: {
    fontFamily: theme.fonts.regular, fontSize: 11,
    color: theme.colors.textMuted, marginTop: 2,
  },
  dayBtnSubActive: { color: 'rgba(255,255,255,0.65)' },
  dayBtnSubDone:   { color: '#C8C8C8' },

  /* "No active slots for today" banner — single-line row (text + one link) */
  doneBanner: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    backgroundColor: '#F5F5F5', borderRadius: 10,
    paddingHorizontal: 14, paddingVertical: 10,
  },
  /**
   * Partner-missing banner — column layout so the message text is fully
   * readable and there is room for up to two action links below it.
   * Used when room/block delivery has active slots but no eligible partner.
   */
  doneBannerWrap: {
    flexDirection: 'column',
    backgroundColor: '#FFF7ED',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#FDE68A',
    paddingHorizontal: 14,
    paddingVertical: 11,
    gap: 8,
  },
  doneBannerActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 14,
  },
  doneBannerText: {
    fontFamily: theme.fonts.medium, fontSize: theme.fontSize.sm,
    color: '#B0B0B0',
  },
  doneBannerLink: {
    fontFamily: theme.fonts.bold, fontSize: theme.fontSize.sm,
    color: DARK,
  },

  /* Horizontal chip row */
  chipsRow: { gap: 8, paddingVertical: 2, paddingHorizontal: 1 },

  chip: {
    minWidth: 108, paddingHorizontal: 12, paddingVertical: 10,
    borderWidth: 1.5, borderColor: '#E0E0E0', borderRadius: 10,
    backgroundColor: '#fff', alignItems: 'center',
  },
  chipSelected: { backgroundColor: DARK, borderColor: DARK },
  chipDisabled: { backgroundColor: '#F5F5F5', borderColor: '#EBEBEB' },

  chipLabel: {
    fontFamily: theme.fonts.semibold, fontSize: 12,
    color: theme.colors.textPrimary, textAlign: 'center',
  },
  chipLabelSelected: { color: '#fff' },
  chipLabelDisabled: { color: '#B8B8B8' },
  chipLabelPast:     { textDecorationLine: 'line-through' },

  badgePast: {
    fontFamily: theme.fonts.regular, fontSize: 10,
    color: '#B8B8B8', marginTop: 2,
  },
  badgeFull: {
    fontFamily: theme.fonts.medium, fontSize: 10,
    color: theme.colors.error, marginTop: 2,
  },
  badgeNoPartner: {
    fontFamily: theme.fonts.medium, fontSize: 9.5,
    color: '#B8B8B8', marginTop: 2,
  },
  badgeLow: {
    fontFamily: theme.fonts.medium, fontSize: 10,
    color: theme.colors.textMuted, marginTop: 2,
  },
  badgeLowSel: { color: 'rgba(255,255,255,0.7)' },

  /* Empty state */
  emptyWrap: { paddingVertical: 14, alignItems: 'center', gap: 8 },
  emptyText: {
    fontFamily: theme.fonts.regular, fontSize: theme.fontSize.sm,
    color: theme.colors.textMuted, textAlign: 'center',
  },
  emptyLink: {
    fontFamily: theme.fonts.semibold, fontSize: theme.fontSize.sm,
    color: DARK,
  },
});
