/**
 * NIVA — Unified Cart + Checkout (single screen)
 *
 * This screen IS the checkout. There is no separate /checkout page in the
 * customer flow anymore: Restaurant → Add items → View Cart → (this screen) →
 * Place Order → Order confirmation.
 *
 * All order-creation, payment (Razorpay prepaid + COD advance), coupon
 * validation, slot, address and college logic is preserved exactly from the
 * previous CheckoutScreen — the backend remains the single source of truth for
 * every amount and for order creation.
 */
import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  View, Text, StyleSheet, ScrollView, TouchableOpacity, Animated,
  Alert, ActivityIndicator,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { router, useFocusEffect } from 'expo-router';
import { theme } from '../src/theme';
import { useCart } from '../src/services/cartStore';
import type { PriceChange } from '../src/services/cartStore';
import { useCustomerStore } from '../src/services/customerStore';
import { addressApi, checkoutApi, couponApi, collegesApi, streakApi, blocksApi, pricingApi, partnerAvailabilityApi } from '../src/services/nivaApi';
import type { SavedAddress, CheckoutPayload, CustomerSlot, DeliveryBlock, CollegePricingConfig } from '../src/services/nivaApi';
import { SlotSelector } from '../src/components/SlotSelector';
import { SegmentedSlider } from '../src/components/SegmentedSlider';
import { CouponSheet, type RewardCoupon } from '../src/components/CouponSheet';
import { PaymentSheet } from '../src/components/PaymentSheet';
import { Confetti } from '../src/components/Confetti';
import { OrderSuccessOverlay } from '../src/components/OrderSuccessOverlay';
import { ScratchCardSheet } from '../src/components/ScratchCardSheet';
import { CachedImage } from '../src/components/CachedImage';
import { ErrorBoundary } from '../src/components/ErrorBoundary';
import { normalizeGender } from '../src/data/hostelData';

type DeliveryType = 'room' | 'block' | 'normal';
type DeliveryMode = 'instant' | 'slot';
type PaymentMethod = 'online' | 'cod';

const pad = (n: number) => String(n).padStart(2, '0');
const toDateStr = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const todayStr = () => toDateStr(new Date());
const DARK = '#1A1A1A';

/**
 * Two-pulse success haptic: a notification hit followed 80ms later by a
 * medium impact, producing a satisfying "double knock" that is noticeably
 * stronger than a single notification pulse.
 */
function triggerSuccessHaptic(): void {
  Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
  setTimeout(
    () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {}),
    80,
  );
}

/* ─── small UI atoms ─────────────────────────────────────────────────────── */
function VegBox({ isVeg }: { isVeg?: boolean }) {
  const c = isVeg ? '#16A34A' : '#DC2626';
  return (
    <View style={[cv.vegBox, { borderColor: c }]}>
      <View style={[cv.vegFill, { backgroundColor: c }]} />
    </View>
  );
}

function Stepper({ qty, onDec, onInc }: { qty: number; onDec: () => void; onInc: () => void }) {
  return (
    <View style={cv.stepper}>
      <TouchableOpacity style={cv.stepBtn} onPress={onDec} hitSlop={6} activeOpacity={0.7}>
        <Text style={cv.stepOp}>−</Text>
      </TouchableOpacity>
      <Text style={cv.stepQty}>{qty}</Text>
      <TouchableOpacity style={cv.stepBtn} onPress={onInc} hitSlop={6} activeOpacity={0.7}>
        <Text style={cv.stepOp}>+</Text>
      </TouchableOpacity>
    </View>
  );
}

function Header({ subtitle }: { subtitle: string | null }) {
  return (
    <View style={cv.navBar}>
      <TouchableOpacity onPress={() => router.back()} style={cv.backBtn} hitSlop={8}>
        <Ionicons name="arrow-back" size={22} color={theme.colors.textPrimary} />
      </TouchableOpacity>
      <View style={{ flex: 1 }}>
        <Text style={cv.navTitle}>Your Cart</Text>
        {subtitle ? <Text style={cv.navSub} numberOfLines={1}>{subtitle}</Text> : null}
      </View>
    </View>
  );
}

// Fixed promotional waivers shown on EVERY order (display-only; never added to
// the payable amount). Delivery ₹10 → FREE, GST ₹9 → FREE, so total savings ₹19.
const PROMO_DELIVERY_REF = 10;
const PROMO_GST_REF = 9;
const PROMO_SAVINGS = PROMO_DELIVERY_REF + PROMO_GST_REF; // ₹19

function BillRow({ label, value, accent, muted }: { label: string; value: string; accent?: boolean; muted?: boolean }) {
  return (
    <View style={cv.billRow}>
      <Text style={cv.billLabel}>{label}</Text>
      <Text style={[cv.billValue, accent && { color: '#16A34A' }, muted && { color: theme.colors.textMuted }]}>{value}</Text>
    </View>
  );
}

/**
 * A bill row that shows a "FREE" badge when the actual charge is ₹0, with the
 * reference amount struck through. When both are ₹0 it just shows "FREE".
 */
function BillRowFree({
  label,
  actualAmount,
  refAmount,
}: {
  label: string;
  actualAmount: number;
  refAmount: number;
}) {
  if (actualAmount > 0) {
    return <BillRow label={label} value={`₹${actualAmount}`} />;
  }
  return (
    <View style={cv.billRow}>
      <Text style={cv.billLabel}>{label}</Text>
      <View style={cv.freeWrap}>
        {refAmount > 0 && (
          <Text style={cv.freeStrike}>₹{refAmount}</Text>
        )}
        <Text style={cv.freeTag}>FREE</Text>
      </View>
    </View>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
   MAIN
══════════════════════════════════════════════════════════════════════════ */
function CartCheckoutScreen() {
  const {
    items, updateQuantity, totalItems, subtotal,
    restaurantName, restaurantId, vendorId, refreshPrices, clearCart,
    isLoading: cartLoading,
  } = useCart();
  const { session, customer } = useCustomerStore();
  const insets = useSafeAreaInsets();
  const orderVendorId = vendorId ?? restaurantId;

  const [addresses, setAddresses] = useState<SavedAddress[]>([]);
  const [selectedAddressId, setSelectedAddressId] = useState<string | null>(null);
  const [deliveryType, setDeliveryType] = useState<DeliveryType>('normal');
  const [deliveryMode, setDeliveryMode] = useState<DeliveryMode>('slot');
  // True once the customer manually picks a delivery timing, so the automatic
  // "no slots today → switch to Instant" never overrides their choice.
  const userPickedModeRef = useRef(false);
  const pickDeliveryMode = useCallback((m: DeliveryMode) => {
    userPickedModeRef.current = true;
    setDeliveryMode(m);
  }, []);
  const [deliveryBlock, setDeliveryBlock] = useState<string | null>(null);
  const [blocks, setBlocks] = useState<DeliveryBlock[]>([]);
  const [loadingBlocks, setLoadingBlocks] = useState(false);
  const [selectedSlotInstanceId, setSelectedSlotInstanceId] = useState('');
  const [selectedSlotLabel, setSelectedSlotLabel] = useState('');
  const [selectedSlotDate, setSelectedSlotDate] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('cod');
  const [couponApplied, setCouponApplied] = useState<{ discount: number; code: string } | null>(null);
  const [couponError, setCouponError] = useState('');
  const [checkingCoupon, setCheckingCoupon] = useState(false);
  const [couponSheetOpen, setCouponSheetOpen] = useState(false);
  const [paymentSheetOpen, setPaymentSheetOpen] = useState(false);
  const [rewardCoupons, setRewardCoupons] = useState<RewardCoupon[]>([]);
  const [loading, setLoading] = useState(false);
  /** True while an order-placement request is in flight — guards against double-taps
   *  that could slip through before the first render with loading=true arrives. */
  const placingRef = useRef(false);
  const [loadingAddresses, setLoadingAddresses] = useState(true);
  const [collegeId, setCollegeId] = useState<string | null>(null);
  const [collegeResolved, setCollegeResolved] = useState(false);
  const [priceChanges, setPriceChanges] = useState<PriceChange[]>([]);
  const [confettiKey, setConfettiKey] = useState(0);
  /** Set to the confirmed order ID to trigger the green success overlay. */
  const [successOrderId, setSuccessOrderId] = useState<string | null>(null);
  /** Set after the success overlay completes to trigger the scratch card experience. */
  const [scratchOrderId, setScratchOrderId] = useState<string | null>(null);
  /** Backend-sourced charge configuration for the customer's college. */
  const [pricingCfg, setPricingCfg] = useState<CollegePricingConfig | null>(null);

  /**
   * Partner availability for Block and Room Delivery.
   *   null  = not yet checked (spinner / initial state)
   *   true  = at least one eligible partner is online → delivery type available
   *   false = no eligible partner → delivery type unavailable
   *
   * Block Delivery: any active+online partner qualifies (no gender restriction).
   * Room Delivery:  partner gender must match the selected hostel's gender.
   */
  const [blockPartnerAvailable, setBlockPartnerAvailable] = useState<boolean | null>(null);
  const [roomPartnerAvailable, setRoomPartnerAvailable] = useState<boolean | null>(null);

  const fade = useRef(new Animated.Value(1)).current;   // start visible — no white flash
  const slide = useRef(new Animated.Value(20)).current;
  useEffect(() => {
    Animated.timing(slide, { toValue: 0, duration: 260, useNativeDriver: true }).start();
  }, [slide]);

  useEffect(() => {
    let alive = true;
    collegesApi.resolveCustomerCollegeId(customer)
      .then((id) => { if (alive) { setCollegeId(id); setCollegeResolved(true); } })
      .catch(() => { if (alive) setCollegeResolved(true); }); // mark resolved even on error
    return () => { alive = false; };
  }, [customer?.college_id, customer?.college]);

  // ── Load college-specific pricing config (delivery fees, platform fee, COD) ──
  // Triggers whenever the resolved college changes so the breakdown always
  // reflects the correct campus pricing.
  useEffect(() => {
    let alive = true;
    // Pass the restaurant as a fallback so, when the customer's college is
    // unknown, the displayed config resolves to the SAME college create-order
    // will charge — keeping the cart breakdown and the Razorpay amount in sync.
    pricingApi.getCollegeConfig(collegeId, orderVendorId)
      .then((cfg) => { if (alive) setPricingCfg(cfg); })
      .catch(() => {}); // falls back to null → hardcoded defaults in render
    return () => { alive = false; };
  }, [collegeId, orderVendorId]);

  useEffect(() => {
    setSelectedSlotInstanceId(''); setSelectedSlotLabel(''); setSelectedSlotDate('');
  }, [collegeId, deliveryType]);

  // ── Proactive availability check on mount ────────────────────────────────────
  // Check block delivery availability as soon as the college resolves so the
  // SegmentedSlider shows the correct disabled state immediately — before the
  // customer even taps "Block Delivery". Room availability depends on the
  // selected address so it is checked in the separate selectedAddressId effect.
  useEffect(() => {
    if (!collegeResolved) return;
    checkPartnerAvail('block');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [collegeResolved]);

  // ── Reset delivery block when delivery type changes ──────────────────────────
  useEffect(() => {
    setDeliveryBlock(null);
  }, [deliveryType]);

  // ── Partner availability checks (Block + Room Delivery) ──────────────────────
  // Called proactively so the customer sees accurate availability BEFORE tapping
  // Place Order. The backend enforces this again at order creation — this is an
  // early-warning pre-flight check only.
  //
  // Block: any active+online partner suffices (no gender restriction).
  // Room: partner gender must match the hostel (boys→male, girls→female).
  const checkPartnerAvail = useCallback(async (
    type: 'block' | 'room',
    hostelType?: 'boys' | 'girls',
  ): Promise<boolean | null> => {
    try {
      const res = await partnerAvailabilityApi.check(type, hostelType);
      if (type === 'block') setBlockPartnerAvailable(res.available);
      else setRoomPartnerAvailable(res.available);
      return res.available;
    } catch {
      // On network error or 404 (backend not yet restarted with new endpoint),
      // default to FALSE — treat as no partner available. This is the safe
      // fallback: the slider greys out and the customer cannot place the order.
      // The backend enforces this independently at order creation anyway.
      if (type === 'block') setBlockPartnerAvailable(false);
      else setRoomPartnerAvailable(false);
      return false;
    }
  }, []);

  // Re-check block delivery availability whenever the customer switches to Block.
  useEffect(() => {
    if (deliveryType === 'block') {
      setBlockPartnerAvailable(null); // reset while re-checking
      checkPartnerAvail('block');
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deliveryType, collegeId]);

  // Re-check room delivery availability whenever the customer switches to Room
  // or changes their selected hostel address (hostel gender may differ).
  // Also fires on initial load when selectedAddressId first resolves so returning
  // customers with a saved default address see the correct greyed-out state immediately.
  useEffect(() => {
    if (deliveryType !== 'room') return;
    const ht = selectedAddress?.hostel_type
      ? normalizeGender(selectedAddress.hostel_type)
      : null;
    if (!ht) {
      setRoomPartnerAvailable(null); // unknown until an address is selected
      return;
    }
    setRoomPartnerAvailable(null); // reset while re-checking
    checkPartnerAvail('room', ht);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deliveryType, selectedAddressId]);

  // ── Fetch delivery blocks for the customer's college ─────────────────────────
  // The backend returns only active blocks for the resolved college. The
  // customer sees names and preview fees; the actual charge is computed
  // server-side at order creation from the same delivery_blocks table row.
  useEffect(() => {
    if (!collegeResolved) return;
    setLoadingBlocks(true);
    blocksApi.getBlocks(collegeId)
      .then((r) => { if (r.success) setBlocks(r.blocks ?? []); })
      .catch(() => {})
      .finally(() => setLoadingBlocks(false));
  }, [collegeId, collegeResolved]);

  useEffect(() => {
    if (!session || !customer) { setLoadingAddresses(false); return; }
    addressApi.getAddresses(customer.id, session.token)
      .then((r) => {
        const list = r.data ?? [];
        setAddresses(list);
        const def = list.find((a) => a.is_default);
        if (def) setSelectedAddressId(def.id);
        else if (list.length > 0) setSelectedAddressId(list[0].id);
      })
      .catch(() => {})
      .finally(() => setLoadingAddresses(false));
  }, [session, customer]);

  useEffect(() => {
    if (!session) return;
    streakApi.getRewardCoupons(session.token)
      .then((r) => { if (r.success) setRewardCoupons((r.coupons ?? []) as RewardCoupon[]); })
      .catch(() => {});
  }, [session]);

  // ── Refresh cart prices on every screen focus ───────────────────────────────
  // useFocusEffect re-runs whenever the cart screen becomes active — both on
  // initial mount AND when navigating back to it. This guarantees the customer
  // always sees current prices even if the restaurant updated them while the
  // cart was mounted in the background.
  useFocusEffect(
    useCallback(() => {
      if (!restaurantId || items.length === 0) return;
      let alive = true;
      collegesApi.resolveCustomerCollegeId(customer)
        .then((cid) => refreshPrices(restaurantId, cid))
        .then(({ priceChanges: ch }) => { if (alive && ch.length > 0) setPriceChanges(ch); })
        .catch(() => {});

      // Re-check partner availability so the customer always sees the current
      // state without needing to restart the app or navigate away.
      if (deliveryType === 'block') {
        checkPartnerAvail('block');
      } else if (deliveryType === 'room' && selectedAddress?.hostel_type) {
        checkPartnerAvail('room', normalizeGender(selectedAddress.hostel_type));
      }

      return () => { alive = false; };
    // items.length tracks whether the cart is non-empty without being a referentially
    // unstable array dependency. customer is stable across a session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [restaurantId, items.length, deliveryType, selectedAddressId]),
  );

  const selectedAddress = addresses.find((a) => a.id === selectedAddressId);

  // ── Delivery fee from DB config (falls back to hardcoded defaults) ────────────
  const roomFee = (() => {
    if (pricingCfg) {
      return totalItems <= 4
        ? Number(pricingCfg.room_delivery_fee_standard)
        : Number(pricingCfg.room_delivery_fee_premium);
    }
    return totalItems <= 4 ? 19 : 29; // hardcoded fallback
  })();

  const getDeliveryFee = () => {
    if (deliveryType === 'room') return roomFee;
    if (deliveryType === 'block') {
      // Mirror the backend exactly: packets > threshold → fee_above, else fee_upto
      // (packets = total item quantity). Previously only fee_upto was shown, so a
      // >threshold block order displayed LESS than Razorpay actually charged.
      const sel = blocks.find((b) => b.name === deliveryBlock);
      if (!sel) return 9; // fallback while loading / no block selected
      const threshold = Number(sel.packet_threshold) || 4;
      return totalItems > threshold ? Number(sel.fee_above) : Number(sel.fee_upto);
    }
    // Normal delivery — from config
    return pricingCfg ? Number(pricingCfg.normal_delivery_fee) : 0;
  };
  const deliveryFee = getDeliveryFee();

  // Reference amounts for FREE display
  const roomDeliveryRef = pricingCfg ? Number(pricingCfg.room_delivery_fee_ref) : 29;
  const normalDeliveryRef = pricingCfg ? Number(pricingCfg.normal_delivery_fee_ref) : 0;
  const deliveryFeeRef = deliveryType === 'room' ? roomDeliveryRef : normalDeliveryRef;

  // Platform fee — only for prepaid; ₹0 for COD
  const platformFee = (() => {
    if (paymentMethod !== 'online') return 0;
    if (!pricingCfg) return 9; // hardcoded fallback
    return pricingCfg.platform_fee_enabled ? Number(pricingCfg.platform_fee) : 0;
  })();
  const platformFeeRef = pricingCfg ? Number(pricingCfg.platform_fee_ref) : 9;

  // COD advance estimate — only shown for COD; computed server-side at order creation
  const codAdvanceDisplayed = (() => {
    if (paymentMethod !== 'cod') return 0;
    if (!pricingCfg || !pricingCfg.cod_advance_enabled) return 0;
    const flat = Number(pricingCfg.cod_flat_amount);
    const flatSafe = flat > 0 ? flat : 9; // backend's Rs.9 misconfig fallback
    // Mirror backend pricing.calculateFoodsCodAdvance EXACTLY so the "Pay Now"
    // advance shown here equals what the backend charges via Razorpay:
    //   foodValue (= subtotal − coupon discount) <= threshold → flat
    //   foodValue >  threshold                                → percent × foodValue
    // Integer-paise arithmetic, identical to the server. Previously this always
    // showed the flat amount, which UNDERSTATED the advance for COD orders over
    // the ₹500 threshold (server charges 4%) — causing the Razorpay sheet to
    // demand more than the cart displayed.
    //
    // Reference couponApplied?.discount directly (not the `couponDiscount`
    // const declared below) to avoid a temporal-dead-zone error, since this
    // runs during render before that declaration.
    const discount = couponApplied?.discount ?? 0;
    const threshold = Number(pricingCfg.cod_flat_threshold);
    const thresholdRupees = threshold > 0 ? threshold : 500;
    const percent = Number(pricingCfg.cod_percent) || 0.04;
    const foodValueRupees = Math.max(subtotal - discount, 0);
    const basePaise = Math.round(foodValueRupees * 100);
    const flatPaise = Math.round(flatSafe * 100);
    const thresholdPaise = Math.round(thresholdRupees * 100);
    let advancePaise = basePaise <= thresholdPaise
      ? flatPaise
      : Math.round(basePaise * percent);
    if (advancePaise <= 0 && flatPaise > 0) advancePaise = flatPaise;
    return advancePaise / 100;
  })();
  const codAdvanceRef = pricingCfg ? Number(pricingCfg.cod_advance_ref) : 9;

  const couponDiscount = couponApplied?.discount ?? 0;

  // ── Handling charge (admin-configurable per college) ────────────────────────
  // The backend applies this in foods-cod-initiate and create-order. The frontend
  // shows it here so the customer sees the full breakdown before tapping Place Order.
  const handlingCharge = (() => {
    if (!pricingCfg || !pricingCfg.handling_enabled) return 0;
    return Math.round(Number(pricingCfg.handling_amount) * 100) / 100;
  })();

  // ── GST (rarely enabled; shown when configured) ─────────────────────────────
  // GST base: either food subtotal only or food + delivery charges (per config).
  const gstAmount = (() => {
    if (!pricingCfg || !pricingCfg.gst_enabled || !pricingCfg.gst_percent) return 0;
    const base = pricingCfg.gst_applies_to === 'food_plus_charges'
      ? subtotal + deliveryFee
      : subtotal;
    return Math.round(base * Number(pricingCfg.gst_percent) * 100) / 100;
  })();

  // ── Dynamic savings calculation ──────────────────────────────────────────────
  // Minimum is always ₹19 (₹10 delivery promo + ₹9 GST promo).
  // Additional savings come from two backend-waived charges:
  //   1. prepaid_percent × subtotal (online only) — e.g. Amrita 9% × ₹100 = ₹9 extra
  //   2. normal_delivery_fee from config — the backend forces ₹0 for normal delivery
  //      regardless of campus (Amrita charges ₹30 normally, so saving = ₹30)
  const prepaidPercentSaved = paymentMethod === 'online' && pricingCfg
    ? Math.round(subtotal * (Number(pricingCfg.prepaid_percent) || 0))
    : 0;
  const normalDeliverySaved = deliveryType === 'normal' && pricingCfg
    ? Math.max(0, Number(pricingCfg.normal_delivery_fee) - 0)
    : 0;
  // The delivery ref shown in the bill is max(PROMO_DELIVERY_REF, normal_delivery_fee),
  // so the savings message must use that same value (not the fixed ₹10) to stay consistent.
  const deliverySaving = deliveryType === 'normal'
    ? Math.max(PROMO_DELIVERY_REF, Number(pricingCfg?.normal_delivery_fee ?? 0))
    : PROMO_DELIVERY_REF;
  const totalDisplaySavings = Math.round(
    (deliverySaving + PROMO_GST_REF + prepaidPercentSaved + couponDiscount) * 100,
  ) / 100;

  // Delivery fee (normal) and GST are FIXED promotional waivers — always ₹0
  // payable — so they are NEVER added to the total. Room/Block delivery IS a
  // real, payable premium charge. This mirrors the backend finalAmount exactly
  // (food subtotal + room/block + platform + handling − coupon), so the
  // displayed "To Pay" equals the amount the backend sends to Razorpay.
  const chargedDeliveryFee = deliveryType === 'normal' ? 0 : deliveryFee;
  const total = Math.max(0, subtotal + chargedDeliveryFee + platformFee + handlingCharge - couponDiscount);

  // ── COD split amounts ─────────────────────────────────────────────────────
  // For COD orders the customer pays in two steps:
  //   • "Pay Now" online (Razorpay): advance + delivery charges + handling
  //   • "Pay When Food Arrives" (cash to partner): food subtotal − coupon
  // This mirrors the backend totalRazorpayAmountRupees = advance + delivery + handling.
  const codPayNow = paymentMethod === 'cod'
    ? Math.max(0, codAdvanceDisplayed + chargedDeliveryFee + handlingCharge)
    : 0;
  const codPayAtDoor = paymentMethod === 'cod'
    ? Math.max(0, subtotal - couponDiscount)
    : 0;

  const hostelTypeForOrder = (): 'boys' | 'girls' | null =>
    deliveryType === 'room' && selectedAddress?.hostel_type ? normalizeGender(selectedAddress.hostel_type) : null;

  const buildPayload = (): CheckoutPayload => ({
    customerId: customer!.id,
    vendorId: orderVendorId,
    cartItems: items.map((i) => ({
      id: i.id,
      quantity: i.quantity,
      productType: i.productType ?? 'fastfood',
      name: i.name,
      type: i.productType ?? 'fastfood',
    })),
    deliveryMode,
    deliverySlot: deliveryMode === 'instant' ? 'Available Now' : selectedSlotLabel,
    deliveryDate: deliveryMode === 'instant' ? todayStr() : selectedSlotDate,
    orderMode: deliveryMode === 'slot' ? 'scheduled' : 'available_now',
    slotInstanceId: deliveryMode === 'slot' ? selectedSlotInstanceId : null,
    deliveryType,
    hostelType: hostelTypeForOrder(),
    hostelName: deliveryType === 'room' ? (selectedAddress?.hostel_name ?? null) : null,
    roomNumber: deliveryType === 'room' ? (selectedAddress?.room_number ?? null) : null,
    deliveryBlock: deliveryType === 'block' ? deliveryBlock : null,
    roomDeliveryCharge: deliveryType === 'room' ? roomFee : 0,
    couponCode: couponApplied?.code ?? null,
    collegeId: collegeId ?? null,
  });

  const validateCoupon = useCallback(async (code: string) => {
    if (!code.trim() || !session) return;
    setCheckingCoupon(true); setCouponError('');
    try {
      const res = await couponApi.validateCoupon({
        couponCode: code.trim().toUpperCase(),
        cartItems: items.map((i) => ({
          id: i.id, quantity: i.quantity, price: i.price, name: i.name, restaurant_id: i.restaurant_id ?? null,
        })),
        deliveryType,
        hostelType: hostelTypeForOrder(),
        hostelName: deliveryType === 'room' ? (selectedAddress?.hostel_name ?? null) : null,
        customerId: customer?.id ?? null,
      }, session.token);

      const discount = res.pricing?.discountAmount ?? 0;
      // Trust the backend: if success=true the coupon is valid regardless of
      // whether the benefit is a discount, free room delivery, GST waiver, etc.
      if (res.success) {
        setCouponApplied({ discount, code: res.coupon?.code ?? code.trim().toUpperCase() });
        setCouponError('');
        setCouponSheetOpen(false);
        triggerSuccessHaptic();
        setConfettiKey((k) => k + 1);
      } else {
        setCouponError(res.message ?? 'This coupon does not apply to your order.');
      }
    } catch (e: any) {
      setCouponError(e?.message ?? 'Failed to validate coupon.');
    } finally { setCheckingCoupon(false); }
  }, [session, items, deliveryType, selectedAddress, customer]);

  const removeCoupon = () => { setCouponApplied(null); setCouponError(''); };

  /**
   * Validates the current checkout selection before allowing the payment flow
   * to begin. For Block and Room delivery this is ALWAYS a live backend check —
   * never relying on potentially-stale React state — so a partner going offline
   * between screen load and "Place Order" is caught here, not at order creation.
   */
  const validateSelection = async (): Promise<boolean> => {
    if (!orderVendorId) { Alert.alert('Error', 'No restaurant selected. Please go back and add items.'); return false; }

    if (deliveryType === 'room' && pricingCfg && pricingCfg.room_delivery_enabled === false) {
      Alert.alert(
        'Room Delivery Unavailable',
        `Room Delivery is still not available to your ${customer?.college || 'college'}. Please choose Normal Delivery or Block Delivery.`,
      );
      return false;
    }

    // ── Live partner availability gate (always fresh — never rely on cached state) ──
    // Block: any active+online partner suffices (no gender restriction).
    // Room:  partner gender must match the hostel (boys→male, girls→female).
    if (deliveryType === 'block') {
      const avail = await checkPartnerAvail('block');
      if (avail !== true) {
        Alert.alert('Delivery Unavailable', 'No delivery partners are available.');
        return false;
      }
    }
    if (deliveryType === 'room') {
      const ht = hostelTypeForOrder();
      if (ht) {
        const avail = await checkPartnerAvail('room', ht);
        if (avail !== true) {
          Alert.alert('Delivery Unavailable', 'No delivery partners are available.');
          return false;
        }
      }
    }

    if (deliveryType === 'room' && !selectedAddress) { Alert.alert('Select Address', 'Please select a delivery address first.'); return false; }
    if (deliveryType === 'block' && !deliveryBlock) { Alert.alert('Select Block', 'Please select a delivery block.'); return false; }
    if (deliveryMode === 'slot' && !selectedSlotInstanceId) { Alert.alert('Select Slot', 'Please select an ordering slot.'); return false; }
    return true;
  };

  const verifyCustomerFields = () => ({
    customer_id: customer!.id,
    customer_name: customer!.name,
    customer_email: customer!.email,
    customer_phone: customer!.phone ?? '',
    customer_college: customer!.college ?? '',
  });

  const handleApiError = (res: { message?: string; error_code?: string }, fallback: string) => {
    const code = res.error_code || '';
    if (code === 'SLOT_EXPIRED' || code === 'SLOT_UNAVAILABLE') {
      setSelectedSlotInstanceId(''); setSelectedSlotLabel(''); setSelectedSlotDate('');
      Alert.alert('Slot Unavailable', res.message ?? 'That ordering slot is no longer available. Please select another slot.');
      return;
    }
    // Partner went offline between checkout and order creation — refresh availability
    // so the UI immediately reflects the current state.
    if (code === 'NO_ROOM_DELIVERY_PARTNER') {
      setRoomPartnerAvailable(false);
      Alert.alert('Delivery Unavailable', 'No delivery partners are available. Please try again later.');
      return;
    }
    if (code === 'NO_BLOCK_DELIVERY_PARTNER') {
      setBlockPartnerAvailable(false);
      Alert.alert('Delivery Unavailable', 'No delivery partners are available. Please try again later.');
      return;
    }
    Alert.alert('Could not place order', res.message ?? fallback);
  };

  const handlePlaceOrder = async () => {
    if (!session) { router.push('/(auth)/login'); return; }
    if (!customer || items.length === 0) return;
    if (placingRef.current || loading) return;  // Guard duplicate taps
    // ── Immediate feedback — button responds on first frame ───────────────
    // Lock the button and start the spinner BEFORE the partner-availability
    // network check so the UI never appears frozen while validateSelection runs.
    placingRef.current = true;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    setLoading(true);
    try {
      if (!await validateSelection()) {
        placingRef.current = false;
        setLoading(false);
        return;
      }
      const payload = buildPayload();
      if (paymentMethod === 'cod') await placeCodOrder(payload);
      else await placeOnlineOrder(payload);
    } catch (e: any) {
      placingRef.current = false;
      setLoading(false);
      Alert.alert('Error', e?.message ?? 'Something went wrong. Please try again.');
    }
  };

  const placeOnlineOrder = async (payload: CheckoutPayload) => {
    const res = await checkoutApi.createOrder(payload, session!.token);
    if (!res.success || !res.order?.id || !res.key) {
      placingRef.current = false;
      setLoading(false);
      handleApiError(res, 'Could not start payment. Please try again.');
      return;
    }
    openRazorpay({
      key: res.key, amount: res.order.amount, orderId: res.order.id,
      name: 'NIVA', description: restaurantName ?? 'Food Order',
      customerName: customer!.name, customerEmail: customer!.email, customerPhone: customer!.phone ?? '',
      onSuccess: async (paymentRes: any) => {
        try {
          let orderId: string | undefined;
          try {
            const verifyRes = await checkoutApi.verifyPayment({
              razorpay_order_id: paymentRes.razorpay_order_id,
              razorpay_payment_id: paymentRes.razorpay_payment_id,
              razorpay_signature: paymentRes.razorpay_signature,
              ...verifyCustomerFields(),
            }, session!.token);
            orderId = verifyRes.order?.id;
          } catch {
            try {
              const recover = await checkoutApi.recoverPayment({
                razorpay_order_id: paymentRes.razorpay_order_id,
                razorpay_payment_id: paymentRes.razorpay_payment_id,
                customer_id: customer!.id,
              }, session!.token);
              orderId = recover.order?.id;
            } catch { /* fall through */ }
          }
          triggerSuccessHaptic();  // payment confirmed and order finalised
          if (orderId) {
            // Show green success overlay — it will clear cart + navigate after 2.6s
            setSuccessOrderId(orderId);
          } else {
            clearCart();
            Alert.alert('Payment Recorded', "Payment succeeded. If your order doesn't appear within 2 minutes, contact support.");
            router.replace('/(tabs)/orders');
          }
        } finally { placingRef.current = false; setLoading(false); }
      },
      onDismiss: () => { placingRef.current = false; setLoading(false); },
      onError: (err: any) => { placingRef.current = false; setLoading(false); Alert.alert('Payment Failed', err?.description ?? 'Payment failed. Please try again.'); },
    });
  };

  const placeCodOrder = async (payload: CheckoutPayload) => {
    const res = await checkoutApi.initiateCod(payload, session!.token);

    // Backend authoritative check: COD advance disabled OR advance is ₹0.
    // The backend creates the order directly without Razorpay and returns
    // freeAdvance: true. Navigate to order confirmation immediately.
    if (res.success && res.freeAdvance === true) {
      triggerSuccessHaptic();  // order successfully placed
      placingRef.current = false;
      setLoading(false);
      const orderId = res.orderId;
      if (orderId) {
        setSuccessOrderId(orderId);
      } else {
        clearCart();
        router.replace('/(tabs)/orders');
      }
      return;
    }

    if (!res.success || !res.razorpayOrderId || !res.key || res.amount == null) {
      placingRef.current = false;
      setLoading(false);
      // Log the full response so the issue is visible in the Metro/Expo console
      console.warn('[COD-ADVANCE] initiateCod bad response:', JSON.stringify({
        success: res.success, freeAdvance: res.freeAdvance,
        hasKey: !!res.key, hasOrderId: !!res.razorpayOrderId, amount: res.amount,
        message: res.message, error_code: res.error_code,
      }));
      handleApiError(res, 'Could not start the COD advance payment. Please try again.');
      return;
    }
    console.log('[COD-ADVANCE] Opening Razorpay:', { amount: res.amount, orderId: res.razorpayOrderId, keyPrefix: res.key?.slice(0, 12) });
    openRazorpay({
      key: res.key, amount: res.amount, orderId: res.razorpayOrderId,
      name: 'NIVA', description: `COD Advance — ₹${res.codAdvance ?? ''}`,
      customerName: customer!.name, customerEmail: customer!.email, customerPhone: customer!.phone ?? '',
      onSuccess: async (paymentRes: any) => {
        try {
          let orderId: string | undefined;
          try {
            const verifyRes = await checkoutApi.verifyCod({
              razorpay_order_id: paymentRes.razorpay_order_id,
              razorpay_payment_id: paymentRes.razorpay_payment_id,
              razorpay_signature: paymentRes.razorpay_signature,
              ...verifyCustomerFields(),
            }, session!.token);
            orderId = verifyRes.orderId;
          } catch { /* handled below */ }
          triggerSuccessHaptic();  // advance paid, order confirmed
          if (orderId) {
            setSuccessOrderId(orderId);
          } else {
            clearCart();
            Alert.alert('Advance Paid', "Your COD advance was received. If your order doesn't appear within 2 minutes, contact support.");
            router.replace('/(tabs)/orders');
          }
        } finally { placingRef.current = false; setLoading(false); }
      },
      onDismiss: () => { placingRef.current = false; setLoading(false); },
      onError: (err: any) => {
        placingRef.current = false;
        setLoading(false);
        // Log the full Razorpay error so it's visible in Metro console
        console.error('[COD-ADVANCE] Razorpay error:', JSON.stringify(err));
        const msg = err?.description || err?.reason || err?.message || 'Advance payment failed. Please try again.';
        Alert.alert('Payment Failed', msg);
      },
    });
  };

  const canPlace =
    !!session &&
    !(deliveryType === 'room' && !selectedAddress) &&
    !(deliveryMode === 'slot' && !selectedSlotInstanceId);

  /* ── EMPTY CART ── */
  // IMPORTANT: Do NOT show empty-cart UI while either post-order overlay is
  // active. clearCart() is called inside the onComplete handler of
  // OrderSuccessOverlay, which immediately sets scratchOrderId. If this guard
  // only checks items.length the component takes this early return branch and
  // the ScratchCardSheet (which lives in the full render path below) never
  // mounts — causing the app to show the empty cart screen instead of the
  // scratch card. Keeping the full render path alive while either overlay is
  // visible fixes the bug without touching any navigation or payment logic.
  // ── CART STILL HYDRATING ──
  // The cart state is restored from AsyncStorage asynchronously. Until that
  // finishes, render a loading state instead of a blank screen or a premature
  // "empty cart" flash. (cartLoading flips to false permanently after the first
  // hydration, so it never affects the post-order success/scratch overlays.)
  if (cartLoading) {
    return (
      <SafeAreaView style={cv.root} edges={['top']}>
        <Header subtitle={null} />
        <View style={cv.emptyWrap}>
          <ActivityIndicator color={DARK} size="large" />
        </View>
      </SafeAreaView>
    );
  }

  if (items.length === 0 && !successOrderId && !scratchOrderId) {
    return (
      <SafeAreaView style={cv.root} edges={['top']}>
        <Header subtitle={null} />
        <View style={cv.emptyWrap}>
          <Text style={cv.emptyTitle}>Your cart is empty</Text>
          <Text style={cv.emptySub}>Browse restaurants and add items to get started.</Text>
          <TouchableOpacity style={cv.emptyBtn} onPress={() => router.push('/(tabs)')} activeOpacity={0.88}>
            <Text style={cv.emptyBtnText}>Browse Restaurants</Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  return (
  <>
    <SafeAreaView style={cv.root} edges={['top']}>
      <Header subtitle={restaurantName ? `${restaurantName} · ${totalItems} item${totalItems !== 1 ? 's' : ''}` : `${totalItems} item${totalItems !== 1 ? 's' : ''}`} />

      <Animated.View style={{ flex: 1, transform: [{ translateY: slide }] }}>
        <ScrollView
          contentContainerStyle={[cv.scroll, { paddingBottom: Math.max(insets.bottom, 16) + 96 }]}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        >
          {priceChanges.length > 0 && (
            <View style={cv.priceBanner}>
              <Text style={cv.priceBannerText}>Some prices were updated since you added these items.</Text>
              <TouchableOpacity onPress={() => setPriceChanges([])} hitSlop={8}>
                <Ionicons name="close" size={15} color="#166534" />
              </TouchableOpacity>
            </View>
          )}

          {/* ITEMS */}
          <View style={cv.card}>
            {items.map((item, idx) => (
              <React.Fragment key={item.id}>
                {idx > 0 && <View style={cv.itemSep} />}
                <View style={cv.itemRow}>
                  <CachedImage uri={item.image_url} style={cv.itemImg} fallbackIcon="fast-food-outline" fallbackIconSize={18} />
                  <View style={cv.itemInfo}>
                    <View style={cv.itemNameRow}>
                      <VegBox isVeg={item.is_veg} />
                      <Text style={cv.itemName} numberOfLines={2}>{item.name}</Text>
                    </View>
                    <Text style={cv.itemUnit}>₹{item.price}</Text>
                  </View>
                  <View style={cv.itemRight}>
                    <Stepper
                      qty={item.quantity}
                      onDec={() => {
                        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                        updateQuantity(item.id, item.quantity - 1);
                      }}
                      onInc={() => { triggerSuccessHaptic(); updateQuantity(item.id, item.quantity + 1); }}
                    />
                    <Text style={cv.itemTotal}>₹{item.price * item.quantity}</Text>
                  </View>
                </View>
              </React.Fragment>
            ))}
            {restaurantId && (
              <>
                <View style={cv.sep} />
                <TouchableOpacity style={cv.addMoreRow} onPress={() => router.push(`/restaurant/${restaurantId}` as any)} activeOpacity={0.7}>
                  <Ionicons name="add" size={18} color={DARK} />
                  <Text style={cv.addMoreText}>Add more items</Text>
                </TouchableOpacity>
              </>
            )}
          </View>

          {/* COUPON */}
          {session && (
            <View style={cv.card}>
              {couponApplied ? (
                <View style={cv.couponAppliedRow}>
                  <View style={cv.couponAppliedLeft}>
                    <Ionicons name="pricetag" size={16} color="#16A34A" />
                    <View style={{ flex: 1 }}>
                      <Text style={cv.couponAppliedCode}>{couponApplied.code} applied</Text>
                      <Text style={cv.couponAppliedSub}>You saved ₹{couponApplied.discount} on this order</Text>
                    </View>
                  </View>
                  <TouchableOpacity onPress={removeCoupon} hitSlop={8}>
                    <Text style={cv.couponRemove}>REMOVE</Text>
                  </TouchableOpacity>
                </View>
              ) : (
                <TouchableOpacity style={cv.couponRow} onPress={() => { setCouponError(''); setCouponSheetOpen(true); }} activeOpacity={0.7}>
                  <View style={cv.couponIcon}><Ionicons name="pricetag-outline" size={18} color={DARK} /></View>
                  <View style={{ flex: 1 }}>
                    <Text style={cv.couponTitle}>Apply Coupon</Text>
                    <Text style={cv.couponSub}>Save more on your order</Text>
                  </View>
                  <Ionicons name="chevron-forward" size={18} color={theme.colors.textMuted} />
                </TouchableOpacity>
              )}
            </View>
          )}

          {/* DELIVERY TYPE — Normal | Block | Room */}
          {session && (
            <View style={cv.card}>
              <Text style={cv.cardTitle}>Delivery Type</Text>
              <SegmentedSlider<DeliveryType>
                options={[
                  { key: 'normal', label: 'Normal Delivery' },
                  { key: 'block',  label: 'Block Delivery'  },
                  { key: 'room',   label: 'Room Delivery'   },
                ]}
                value={deliveryType}
                onChange={setDeliveryType}
                compact
                disabledKeys={[
                  // Block Delivery: grey out when no partner (false) OR while the
                  // check is in progress / failed (null). Only enable when the
                  // backend explicitly confirms a partner is online (true).
                  ...(blockPartnerAvailable !== true ? (['block'] as DeliveryType[]) : []),
                  // Room Delivery disabled when no gender-matched partner is available,
                  // or when the admin has disabled Room Delivery for this college.
                  ...((roomPartnerAvailable === false || (pricingCfg != null && !pricingCfg.room_delivery_enabled))
                    ? (['room'] as DeliveryType[]) : []),
                ]}
              />

              {/* Block: show DB-driven block list for the customer's college */}
              {deliveryType === 'block' && (
                <View style={cv.subBlock}>
                  {/* No partner available — show spec-mandated message first */}
                  {blockPartnerAvailable === false ? (
                    <View style={cv.unavailableBox}>
                      <Ionicons name="person-outline" size={20} color="#6B7280" />
                      <View style={{ flex: 1 }}>
                        <Text style={cv.unavailableText}>No delivery partners are available.</Text>
                        <TouchableOpacity onPress={() => setDeliveryType('normal')} hitSlop={6}>
                          <Text style={cv.tryNormalLink}>Try Normal Delivery →</Text>
                        </TouchableOpacity>
                      </View>
                    </View>
                  ) : loadingBlocks ? (
                    <ActivityIndicator color={DARK} />
                  ) : blocks.length === 0 ? (
                    <View style={cv.unavailableBox}>
                      <Ionicons name="business-outline" size={20} color="#6B7280" />
                      <View style={{ flex: 1 }}>
                        <Text style={cv.unavailableText}>
                          Block Delivery is still not available in {customer?.college || 'your college'}.
                        </Text>
                        <TouchableOpacity onPress={() => setDeliveryType('normal')} hitSlop={6}>
                          <Text style={cv.tryNormalLink}>Try Normal Delivery →</Text>
                        </TouchableOpacity>
                      </View>
                    </View>
                  ) : (
                    blocks.map((block) => {
                      const active = deliveryBlock === block.name;
                      return (
                        <TouchableOpacity
                          key={block.id}
                          style={[cv.addrRow, active && cv.addrRowActive]}
                          onPress={() => setDeliveryBlock(block.name)}
                          activeOpacity={0.7}
                        >
                          <View style={cv.addrInfo}>
                            <Text style={cv.addrLabel}>{block.name}</Text>
                            <Text style={cv.addrDetail}>
                              Delivery fee: ₹{block.fee_upto}
                              {block.fee_above !== block.fee_upto
                                ? ` – ₹${block.fee_above} depending on order size`
                                : ''}
                            </Text>
                          </View>
                          {active && <Ionicons name="checkmark-circle" size={20} color={DARK} />}
                        </TouchableOpacity>
                      );
                    })
                  )}
                </View>
              )}

              {/* Room: check college-level availability before showing addresses */}
              {deliveryType === 'room' && (
                <View style={cv.subBlock}>
                  {/* Room Delivery disabled by admin for this college */}
                  {pricingCfg && pricingCfg.room_delivery_enabled === false ? (
                    <View style={cv.unavailableBox}>
                      <Ionicons name="home-outline" size={20} color="#6B7280" />
                      <View style={{ flex: 1 }}>
                        <Text style={cv.unavailableText}>
                          Room Delivery is still not available in {customer?.college || 'your college'}.
                        </Text>
                        <TouchableOpacity onPress={() => setDeliveryType('normal')} hitSlop={6}>
                          <Text style={cv.tryNormalLink}>Try Normal Delivery →</Text>
                        </TouchableOpacity>
                      </View>
                    </View>
                  ) : roomPartnerAvailable === false ? (
                    /* No gender-matched partner online for this hostel */
                    <View style={cv.unavailableBox}>
                      <Ionicons name="person-outline" size={20} color="#6B7280" />
                      <View style={{ flex: 1 }}>
                        <Text style={cv.unavailableText}>No delivery partners are available.</Text>
                        <TouchableOpacity onPress={() => setDeliveryType('normal')} hitSlop={6}>
                          <Text style={cv.tryNormalLink}>Try Normal Delivery →</Text>
                        </TouchableOpacity>
                      </View>
                    </View>
                  ) : loadingAddresses ? (
                    <ActivityIndicator color={DARK} />
                  ) : addresses.length === 0 ? (
                    <TouchableOpacity style={cv.addAddressBtn} onPress={() => router.push('/addresses')}>
                      <Ionicons name="add-circle-outline" size={18} color={DARK} />
                      <Text style={cv.addAddressText}>Add a delivery address</Text>
                    </TouchableOpacity>
                  ) : (
                    <>
                      {addresses.map((addr) => {
                        const active = selectedAddressId === addr.id;
                        return (
                          <TouchableOpacity key={addr.id} style={[cv.addrRow, active && cv.addrRowActive]} onPress={() => setSelectedAddressId(addr.id)}>
                            <View style={cv.addrInfo}>
                              <Text style={cv.addrLabel}>{addr.label || addr.hostel_name}</Text>
                              <Text style={cv.addrDetail}>{addr.hostel_name}, Room {addr.room_number}</Text>
                            </View>
                            {active && <Ionicons name="checkmark-circle" size={20} color={DARK} />}
                          </TouchableOpacity>
                        );
                      })}
                      <TouchableOpacity style={cv.addAddressBtn} onPress={() => router.push('/addresses')}>
                        <Ionicons name="add" size={16} color={DARK} />
                        <Text style={cv.addAddressText}>Add new address</Text>
                      </TouchableOpacity>
                    </>
                  )}
                </View>
              )}
            </View>
          )}

          {/* DELIVERY TIMING — same slider style as Delivery Type; Schedule first */}
          {session && (
            <View style={cv.card}>
              <Text style={cv.cardTitle}>Delivery Timing</Text>
              <SegmentedSlider<DeliveryMode>
                options={[
                  { key: 'slot',    label: 'Schedule' },
                  { key: 'instant', label: 'Instant'  },
                ]}
                value={deliveryMode}
                onChange={pickDeliveryMode}
              />

              {deliveryMode === 'slot' && (
                <View style={cv.subBlock}>
                  {!collegeResolved ? (
                    <ActivityIndicator color={DARK} size="small" />
                  ) : (
                    <SlotSelector
                      restaurantId={orderVendorId}
                      collegeId={collegeId}
                      deliveryType={deliveryType}
                      hostelType={hostelTypeForOrder()}
                      selectedSlotInstanceId={selectedSlotInstanceId}
                      onSelect={(slot: CustomerSlot) => {
                        setSelectedSlotInstanceId(slot.id);
                        setSelectedSlotLabel(slot.label);
                        setSelectedSlotDate(slot.date);
                      }}
                      onPreferInstant={() => {
                        // Auto-switch to Instant when today has no slots but the
                        // restaurant/partner is online — unless the customer has
                        // already chosen a timing themselves.
                        if (!userPickedModeRef.current) setDeliveryMode('instant');
                      }}
                      onPreferNormal={() => {
                        // No room delivery partners for any active slot today.
                        // Switch to Normal delivery so the customer isn't stuck.
                        // Mark as user-picked so the auto-switch logic doesn't
                        // override this choice afterwards.
                        userPickedModeRef.current = true;
                        setDeliveryType('normal');
                      }}
                    />
                  )}
                </View>
              )}
            </View>
          )}

          {/* PRICE BREAKDOWN */}
          <View style={cv.card}>
            <Text style={cv.cardTitle}>Bill Details</Text>
            <BillRow label="Item total" value={`₹${subtotal}`} />
            {session && (
              <>
                {/* Delivery fee — shows actual config delivery fee struck through,
                    minimum ₹10 reference so the promo is always visible even when
                    the campus normal_delivery_fee is configured as ₹0. */}
                <BillRowFree
                  label="Delivery fee"
                  actualAmount={0}
                  refAmount={deliveryType === 'normal'
                    ? Math.max(PROMO_DELIVERY_REF, Number(pricingCfg?.normal_delivery_fee ?? 0))
                    : PROMO_DELIVERY_REF}
                />
                {/* Premium room/block delivery is a separate, payable charge */}
                {deliveryType === 'room' && chargedDeliveryFee > 0 && (
                  <BillRow label="Room delivery (to your door)" value={`₹${chargedDeliveryFee}`} />
                )}
                {deliveryType === 'block' && (
                  <BillRow
                    label={`Block delivery${deliveryBlock ? ` · ${deliveryBlock}` : ''}`}
                    value={chargedDeliveryFee > 0 ? `₹${chargedDeliveryFee}` : 'Free'}
                  />
                )}
                {/* GST charges — fixed promo ref ₹9, always FREE */}
                <BillRowFree label="GST charges" actualAmount={0} refAmount={PROMO_GST_REF} />
                {/* Service / prepaid charge — only shown when the college has a
                    non-zero prepaid_percent so the customer can see exactly what
                    they're saving (e.g. Amrita 9% × ₹200 = ₹18 → ~~₹18~~ FREE). */}
                {paymentMethod === 'online' && prepaidPercentSaved > 0 && (
                  <BillRowFree label="Service charge" actualAmount={0} refAmount={prepaidPercentSaved} />
                )}
                {paymentMethod === 'online' && (
                  <BillRowFree label="Platform fee" actualAmount={platformFee} refAmount={platformFeeRef} />
                )}
                {paymentMethod === 'cod' && (
                  <BillRowFree label="COD advance" actualAmount={codAdvanceDisplayed} refAmount={codAdvanceRef} />
                )}
                {handlingCharge > 0 && (
                  <BillRow label="Handling charge" value={`₹${handlingCharge}`} />
                )}
                {couponApplied && <BillRow label={`Coupon (${couponApplied.code})`} value={`−₹${couponDiscount}`} accent />}
              </>
            )}
            {session && (
              <View style={cv.savingsRow}>
                <Ionicons name="pricetag" size={13} color="#16A34A" />
                <Text style={cv.savingsText}>
                  {`You're saving ₹${totalDisplaySavings} on this order!`}
                </Text>
              </View>
            )}
            <View style={cv.totalSep} />
            {/* COD: two separate totals — what goes to Razorpay vs what the partner collects */}
            {session && paymentMethod === 'cod' ? (
              <>
                <View style={cv.billRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={cv.totalLabel}>Pay Now</Text>
                    <Text style={cv.codPayNowSub}>Online via Razorpay</Text>
                  </View>
                  <Text style={cv.totalValue}>₹{codPayNow}</Text>
                </View>
                <View style={cv.codSep} />
                <View style={cv.billRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={cv.codAtDoorLabel}>Pay When Food Arrives</Text>
                    <Text style={cv.codPayNowSub}>Cash to delivery partner</Text>
                  </View>
                  <Text style={cv.codAtDoorValue}>₹{codPayAtDoor}</Text>
                </View>
              </>
            ) : (
              <View style={cv.billRow}>
                <Text style={cv.totalLabel}>{session ? 'To Pay' : 'Subtotal'}</Text>
                <Text style={cv.totalValue}>₹{session ? total : subtotal}</Text>
              </View>
            )}
            <Text style={cv.billNote}>Final amount is confirmed securely by NIVA at payment.</Text>
          </View>
        </ScrollView>
      </Animated.View>

      {/* STICKY BOTTOM BAR — matches reference: address row above, PAY USING | total + Place Order below */}
      <View style={[cv.bottomWrap, { paddingBottom: Math.max(insets.bottom, 10) }]}>

        {/* Address row (shows when room delivery selected and an address exists) */}
        {session && deliveryType === 'room' && selectedAddress && (
          <View style={cv.addrBar}>
            <Ionicons name="home-outline" size={22} color={DARK} style={{ marginRight: 10 }} />
            <View style={{ flex: 1 }}>
              <Text style={cv.addrBarTitle}>
                Delivering to <Text style={{ fontFamily: theme.fonts.bold }}>{selectedAddress.label || selectedAddress.hostel_name}</Text>
              </Text>
              <Text style={cv.addrBarDetail} numberOfLines={1}>
                {selectedAddress.hostel_name}, Room {selectedAddress.room_number}
              </Text>
            </View>
            <TouchableOpacity onPress={() => router.push('/addresses')} hitSlop={8}>
              <Text style={cv.addrBarChange}>Change</Text>
            </TouchableOpacity>
          </View>
        )}

        {/* Payment + Place Order row */}
        <View style={cv.bar}>
          {/* Left: PAY USING selector */}
          {session ? (
            <TouchableOpacity style={cv.paySelector} onPress={() => setPaymentSheetOpen(true)} activeOpacity={0.8}>
              <Ionicons name="card-outline" size={18} color={DARK} />
              <View>
                <Text style={cv.paySelectorLabel}>PAY USING  ▲</Text>
                <Text style={cv.paySelectorMethod} numberOfLines={1}>
                  {paymentMethod === 'cod' ? 'Pay on Delivery' : 'Pay Online'}
                </Text>
              </View>
            </TouchableOpacity>
          ) : (
            <View style={{ width: 10 }} />
          )}

          {/* Right: amount inside Place Order button */}
          <TouchableOpacity
            style={[cv.placeBtn, (loading || (!!session && !canPlace)) && cv.placeBtnDim]}
            onPress={handlePlaceOrder}
            disabled={loading}
            activeOpacity={0.9}
          >
            {loading ? (
              <ActivityIndicator color="#fff" />
            ) : (
              <View style={cv.placeBtnInner}>
                <View style={cv.placeBtnAmtWrap}>
                  <Text style={cv.placeBtnAmt}>₹{session ? (paymentMethod === 'cod' ? codPayNow : total) : subtotal}</Text>
                  <Text style={cv.placeBtnAmtLabel}>{paymentMethod === 'cod' && session ? 'PAY NOW' : 'TOTAL'}</Text>
                </View>
                <View style={cv.placeBtnDivider} />
                <Text style={cv.placeBtnText}>{!session ? 'Login / Sign Up' : 'Place Order'}</Text>
                <Ionicons name="chevron-forward" size={16} color="#fff" />
              </View>
            )}
          </TouchableOpacity>
        </View>
      </View>

      <CouponSheet
        visible={couponSheetOpen}
        onClose={() => setCouponSheetOpen(false)}
        coupons={rewardCoupons}
        checking={checkingCoupon}
        error={couponError}
        onApply={validateCoupon}
      />
      <PaymentSheet
        visible={paymentSheetOpen}
        method={paymentMethod}
        onSelect={setPaymentMethod}
        onClose={() => setPaymentSheetOpen(false)}
      />
      <Confetti fireKey={confettiKey} />
    </SafeAreaView>

    {/* ── Order Success Overlay ─────────────────────────────────────────
         Shown after confirmed order creation. Clears cart, then opens
         the scratch-card reward experience before navigating.           */}
    <OrderSuccessOverlay
      visible={!!successOrderId}
      onComplete={() => {
        const id = successOrderId;
        setSuccessOrderId(null);
        clearCart();
        if (id) {
          // Hand off to the scratch card — it will handle navigation to
          // wallet / order detail once the customer has scratched.
          setScratchOrderId(id);
        } else {
          router.replace('/(tabs)/orders');
        }
      }}
    />

    {/* ── Scratch Card Reward Experience ─────────────────────────────────
         Opens after the success animation.  Fetches the reward for the
         order, renders the interactive scratch surface, calls the claim
         API on ≥10% coverage, then navigates to the Wallet.             */}
    <ScratchCardSheet
      visible={!!scratchOrderId}
      orderId={scratchOrderId}
      token={session?.token ?? null}
      onDone={() => setScratchOrderId(null)}
    />
  </>
  );
}

/**
 * Default export — the Cart route.
 *
 * Wraps the Cart + Checkout screen in a screen-scoped error boundary. If any
 * child render throws (a malformed slot/price payload, a sheet, a future
 * regression, etc.) the customer sees a recoverable "we couldn't open your
 * cart" screen with Try Again + Back to Home — never a blank white screen —
 * and the rest of the app stays navigable. The error is logged by the boundary.
 */
export default function CartRoute() {
  return (
    <ErrorBoundary
      name="cart"
      title="We couldn't open your cart"
      subtitle="Something went wrong loading your cart. Your items are saved — tap Try Again, or head back home."
      secondaryActionLabel="Back to Home"
      onSecondaryAction={() => router.replace('/(tabs)')}
    >
      <CartCheckoutScreen />
    </ErrorBoundary>
  );
}

// ── Razorpay wrapper (unchanged contract) ────────────────────────────────────
function openRazorpay({
  key, amount, orderId, name, description, customerName, customerEmail, customerPhone,
  onSuccess, onDismiss, onError,
}: {
  key: string; amount: number; orderId: string; name: string; description: string;
  customerName: string; customerEmail: string; customerPhone: string;
  onSuccess: (res: any) => void; onDismiss: () => void; onError: (err: any) => void;
}) {
  try {
    // Platform-split: native → react-native-razorpay; web → Razorpay Checkout.js.
    // Both expose the same `.open(options).then().catch()` contract.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const RazorpayCheckout = require('../src/services/razorpayCheckout').default;
    // IMPORTANT: Do NOT pass `method` — that restricts available payment options.
    // UPI visibility depends on the Razorpay merchant account having UPI enabled
    // in the Razorpay Dashboard → Settings → Payment Methods. No code change
    // can enable a payment method that is disabled at the account level.
    // The `config.display` block below requests UPI as the first displayed block
    // but Razorpay will silently ignore it if UPI is not activated on the account.
    RazorpayCheckout.open({
      description, currency: 'INR', key, amount: String(amount), name, order_id: orderId,
      prefill: { email: customerEmail, contact: customerPhone, name: customerName },
      theme: { color: '#1A1A1A' },
    })
      .then(onSuccess)
      .catch((err: any) => { if (err?.code === 0 || err?.code === 2) onDismiss(); else onError(err); });
  } catch {
    Alert.alert('Payment Not Available', 'The payment module is missing from this build. Rebuild the app with react-native-razorpay installed.');
    onDismiss();
  }
}

const cv = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#F4F4F4' },

  navBar: {
    flexDirection: 'row', alignItems: 'center',
    paddingHorizontal: 16, paddingVertical: 12, gap: 8,
    backgroundColor: '#fff',
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: '#E8E8E8',
  },
  backBtn: { padding: 4 },
  navTitle: { fontFamily: theme.fonts.bold, fontSize: 18, color: theme.colors.textPrimary },
  navSub: { fontFamily: theme.fonts.regular, fontSize: theme.fontSize.xs, color: theme.colors.textMuted, marginTop: 1 },

  emptyWrap: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32, gap: 12 },
  emptyTitle: { fontFamily: theme.fonts.bold, fontSize: theme.fontSize.xl, color: theme.colors.textPrimary, textAlign: 'center' },
  emptySub: { fontFamily: theme.fonts.regular, fontSize: theme.fontSize.sm, color: theme.colors.textSecondary, textAlign: 'center', lineHeight: 20 },
  emptyBtn: { marginTop: 8, backgroundColor: DARK, paddingHorizontal: 28, paddingVertical: 14, borderRadius: 12 },
  emptyBtnText: { fontFamily: theme.fonts.bold, fontSize: theme.fontSize.md, color: '#fff' },

  scroll: { paddingHorizontal: 14, paddingTop: 14, gap: 12 },

  priceBanner: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    backgroundColor: '#F0FDF4', borderRadius: 10, padding: 12, borderWidth: 1, borderColor: '#BBF7D0',
  },
  priceBannerText: { flex: 1, fontFamily: theme.fonts.regular, fontSize: theme.fontSize.sm, color: '#166534' },

  card: {
    backgroundColor: '#fff', borderRadius: 16, padding: 16,
    shadowColor: '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.06, shadowRadius: 6, elevation: 2,
  },
  cardTitle: { fontFamily: theme.fonts.bold, fontSize: theme.fontSize.md, color: theme.colors.textPrimary, marginBottom: 14 },

  sep: { height: StyleSheet.hairlineWidth, backgroundColor: '#E8E8E8', marginVertical: 12 },
  itemSep: { height: StyleSheet.hairlineWidth, backgroundColor: '#F0F0F0', marginVertical: 12 },

  itemRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  itemImg: { width: 48, height: 48, borderRadius: 10 },
  itemInfo: { flex: 1, minWidth: 0 },
  itemNameRow: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  itemName: { flex: 1, fontFamily: theme.fonts.semibold, fontSize: theme.fontSize.sm, color: theme.colors.textPrimary, lineHeight: 18 },
  itemUnit: { fontFamily: theme.fonts.regular, fontSize: theme.fontSize.xs, color: theme.colors.textMuted, marginTop: 3, marginLeft: 23 },
  itemRight: { alignItems: 'flex-end', gap: 6 },
  itemTotal: { fontFamily: theme.fonts.bold, fontSize: theme.fontSize.sm, color: theme.colors.textPrimary },

  vegBox: { width: 16, height: 16, borderRadius: 3, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
  vegFill: { width: 7, height: 7, borderRadius: 3.5 },

  stepper: { flexDirection: 'row', alignItems: 'center', borderWidth: 1.5, borderColor: DARK, borderRadius: 999, backgroundColor: '#fff' },
  stepBtn: { paddingHorizontal: 9, paddingVertical: 4 },
  stepOp: { fontFamily: theme.fonts.bold, fontSize: 14, color: DARK, lineHeight: 18 },
  stepQty: { fontFamily: theme.fonts.bold, fontSize: 12, color: DARK, minWidth: 18, textAlign: 'center', paddingHorizontal: 2 },

  addMoreRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  addMoreText: { fontFamily: theme.fonts.semibold, fontSize: theme.fontSize.sm, color: DARK },

  hint: { fontFamily: theme.fonts.regular, fontSize: theme.fontSize.xs, color: theme.colors.textMuted, marginTop: 10 },

  // Unavailable delivery type notice (room delivery disabled / no blocks)
  unavailableBox: {
    flexDirection: 'row', alignItems: 'flex-start', gap: 10,
    backgroundColor: '#F9FAFB', borderRadius: 10,
    borderWidth: 1, borderColor: '#E5E7EB',
    padding: 12, marginTop: 2,
  },
  unavailableText: {
    fontFamily: theme.fonts.regular,
    fontSize: theme.fontSize.sm,
    color: '#6B7280',
    lineHeight: 20,
  },
  tryNormalLink: {
    fontFamily: theme.fonts.bold,
    fontSize: theme.fontSize.sm,
    color: DARK,
    marginTop: 6,
  },
  subBlock: { marginTop: 14, gap: 8 },

  couponRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  couponIcon: { width: 38, height: 38, borderRadius: 10, backgroundColor: '#F3F3F3', alignItems: 'center', justifyContent: 'center' },
  couponTitle: { fontFamily: theme.fonts.bold, fontSize: theme.fontSize.md, color: theme.colors.textPrimary },
  couponSub: { fontFamily: theme.fonts.regular, fontSize: theme.fontSize.xs, color: theme.colors.textMuted, marginTop: 2 },
  couponAppliedRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  couponAppliedLeft: { flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1 },
  couponAppliedCode: { fontFamily: theme.fonts.bold, fontSize: theme.fontSize.sm, color: theme.colors.textPrimary },
  couponAppliedSub: { fontFamily: theme.fonts.regular, fontSize: theme.fontSize.xs, color: '#16A34A', marginTop: 1 },
  couponRemove: { fontFamily: theme.fonts.bold, fontSize: theme.fontSize.xs, color: theme.colors.error },

  radio: { width: 20, height: 20, borderRadius: 10, borderWidth: 2, borderColor: '#CFCFCF', alignItems: 'center', justifyContent: 'center' },
  radioActive: { borderColor: DARK },
  radioDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: DARK },

  addrRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10, paddingHorizontal: 10, borderRadius: 10, borderWidth: 1, borderColor: '#EDEDED' },
  addrRowActive: { borderColor: DARK, backgroundColor: '#FAFAFA' },
  addrInfo: { flex: 1 },
  addrLabel: { fontFamily: theme.fonts.semibold, fontSize: theme.fontSize.sm, color: theme.colors.textPrimary },
  addrDetail: { fontFamily: theme.fonts.regular, fontSize: theme.fontSize.xs, color: theme.colors.textMuted, marginTop: 2 },
  addAddressBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 6 },
  addAddressText: { fontFamily: theme.fonts.semibold, fontSize: theme.fontSize.sm, color: DARK },

  payRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, paddingHorizontal: 12, borderRadius: 12, borderWidth: 1, borderColor: '#EDEDED', marginBottom: 10 },
  payRowActive: { borderColor: DARK, backgroundColor: '#FAFAFA' },
  payLabel: { fontFamily: theme.fonts.semibold, fontSize: theme.fontSize.md, color: theme.colors.textPrimary },
  paySub: { fontFamily: theme.fonts.regular, fontSize: theme.fontSize.xs, color: theme.colors.textMuted, marginTop: 2 },

  billRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 },
  billLabel: { fontFamily: theme.fonts.regular, fontSize: theme.fontSize.sm, color: theme.colors.textSecondary },
  billValue: { fontFamily: theme.fonts.medium, fontSize: theme.fontSize.sm, color: theme.colors.textPrimary },
  totalSep: { height: StyleSheet.hairlineWidth, backgroundColor: '#E8E8E8', marginVertical: 12 },
  totalLabel: { fontFamily: theme.fonts.bold, fontSize: theme.fontSize.md, color: theme.colors.textPrimary },
  totalValue: { fontFamily: theme.fonts.bold, fontSize: theme.fontSize.lg, color: theme.colors.textPrimary },
  billNote: { fontFamily: theme.fonts.regular, fontSize: theme.fontSize.xs, color: theme.colors.textMuted, marginTop: 10 },

  // ── COD split totals ───────────────────────────────────────────────────────
  codSep: { height: StyleSheet.hairlineWidth, backgroundColor: '#E8E8E8', marginVertical: 10 },
  codPayNowSub: { fontFamily: theme.fonts.regular, fontSize: theme.fontSize.xs, color: theme.colors.textMuted, marginTop: 1 },
  codAtDoorLabel: { fontFamily: theme.fonts.semibold, fontSize: theme.fontSize.sm, color: theme.colors.textSecondary },
  codAtDoorValue: { fontFamily: theme.fonts.semibold, fontSize: theme.fontSize.md, color: theme.colors.textSecondary },

  // ── FREE display ──────────────────────────────────────────────────────────
  freeWrap: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  freeStrike: {
    fontFamily: theme.fonts.medium,
    fontSize: theme.fontSize.xs,
    color: theme.colors.textMuted,
    textDecorationLine: 'line-through',
  },
  freeTag: {
    fontFamily: theme.fonts.bold,
    fontSize: theme.fontSize.xs,
    color: '#16A34A',
    letterSpacing: 0.3,
  },

  // ── Savings summary row ───────────────────────────────────────────────────
  savingsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginTop: 4,
    marginBottom: 4,
    backgroundColor: '#F0FDF4',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  savingsText: {
    fontFamily: theme.fonts.semibold,
    fontSize: theme.fontSize.xs,
    color: '#166534',
    flex: 1,
  },

  bar: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    paddingHorizontal: 14, paddingTop: 10,
    backgroundColor: '#fff',
    borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: '#E8E8E8',
  },
  /* Outer container that holds address row + bar */
  bottomWrap: {
    backgroundColor: '#fff',
    borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: '#E0E0E0',
  },
  /* Address row shown above payment/order row */
  addrBar: {
    flexDirection: 'row', alignItems: 'center',
    paddingHorizontal: 14, paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: '#E8E8E8',
  },
  addrBarTitle: {
    fontFamily: theme.fonts.regular, fontSize: theme.fontSize.sm,
    color: theme.colors.textPrimary,
  },
  addrBarDetail: {
    fontFamily: theme.fonts.regular, fontSize: theme.fontSize.xs,
    color: theme.colors.textMuted, marginTop: 1,
  },
  addrBarChange: {
    fontFamily: theme.fonts.bold, fontSize: theme.fontSize.sm,
    color: '#1D7A4F',
  },
  /* Payment selector (left of bar) */
  paySelector: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    paddingVertical: 6,
  },
  paySelectorLabel: {
    fontFamily: theme.fonts.bold, fontSize: 10,
    color: DARK, letterSpacing: 0.5,
  },
  paySelectorMethod: {
    fontFamily: theme.fonts.regular, fontSize: theme.fontSize.xs,
    color: theme.colors.textSecondary,
  },
  /* Place order button (flex:1, right side) */
  placeBtn: {
    flex: 1, backgroundColor: DARK, borderRadius: 14, overflow: 'hidden',
    minHeight: 54, alignItems: 'center', justifyContent: 'center',
  },
  placeBtnDim: { opacity: 0.45 },
  placeBtnInner: {
    flexDirection: 'row', alignItems: 'center',
    paddingHorizontal: 16, paddingVertical: 10, gap: 8,
  },
  placeBtnAmtWrap: { alignItems: 'flex-start' },
  placeBtnAmt: { fontFamily: theme.fonts.bold, fontSize: 18, color: '#fff' },
  placeBtnAmtLabel: {
    fontFamily: theme.fonts.regular, fontSize: 9,
    color: 'rgba(255,255,255,0.65)', letterSpacing: 0.5,
  },
  placeBtnDivider: { width: 1, height: 26, backgroundColor: 'rgba(255,255,255,0.3)', marginHorizontal: 4 },
  placeBtnText: { fontFamily: theme.fonts.bold, fontSize: theme.fontSize.md, color: '#fff' },
  /* Delivery type radio rows */
  dtRow: { flexDirection: 'row', alignItems: 'flex-start', paddingVertical: 12, gap: 12 },
  dtSep: { height: StyleSheet.hairlineWidth, backgroundColor: '#F0F0F0' },
  dtLabel: { fontFamily: theme.fonts.medium, fontSize: theme.fontSize.md, color: theme.colors.textSecondary },
  dtLabelActive: { fontFamily: theme.fonts.semibold, color: theme.colors.textPrimary },
  dtDesc: { fontFamily: theme.fonts.regular, fontSize: theme.fontSize.xs, color: theme.colors.textMuted, marginTop: 2 },
});
