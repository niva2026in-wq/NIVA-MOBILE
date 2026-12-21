/**
 * Razorpay checkout — WEB (browser).
 *
 * react-native-razorpay is a native-only SDK with no browser build. On the web
 * we load Razorpay's official Checkout.js and drive it through the EXACT same
 * promise contract the native module exposes, so the cart / deliveries code is
 * identical on both platforms:
 *
 *   RazorpayCheckout.open(options)
 *     .then(res => { res.razorpay_payment_id, res.razorpay_order_id, res.razorpay_signature })
 *     .catch(err => { if (err.code === 0) <user dismissed> else <failed> })
 *
 * The backend stays the single source of truth: it creates the Razorpay order
 * (server-authoritative amount, in paise) and verifies the signature after
 * payment. This file ONLY renders the checkout UI — it never computes an amount.
 * `options` are forwarded as-is (key, amount, currency, name, description,
 * order_id, prefill, theme), so the same amount the backend returned is used.
 */

type RazorpayOptions = {
  key: string;
  amount: string | number;
  currency?: string;
  name?: string;
  description?: string;
  order_id: string;
  prefill?: { name?: string; email?: string; contact?: string };
  theme?: { color?: string };
  [k: string]: unknown;
};

type RazorpaySuccess = {
  razorpay_payment_id: string;
  razorpay_order_id: string;
  razorpay_signature: string;
};

type RazorpayError = { code: number; description: string; error?: unknown };

const CHECKOUT_SRC = 'https://checkout.razorpay.com/v1/checkout.js';
let scriptPromise: Promise<void> | null = null;

function loadCheckoutScript(): Promise<void> {
  if (typeof document === 'undefined') {
    return Promise.reject(new Error('Razorpay checkout is only available in a browser.'));
  }
  if ((window as any).Razorpay) return Promise.resolve();
  if (scriptPromise) return scriptPromise;

  scriptPromise = new Promise<void>((resolve, reject) => {
    const done = () => ((window as any).Razorpay ? resolve() : reject(new Error('Razorpay failed to initialise.')));
    const existing = document.querySelector<HTMLScriptElement>(`script[src="${CHECKOUT_SRC}"]`);
    if (existing) {
      if ((window as any).Razorpay) { resolve(); return; }
      existing.addEventListener('load', done);
      existing.addEventListener('error', () => { scriptPromise = null; reject(new Error('Failed to load Razorpay Checkout.')); });
      return;
    }
    const script = document.createElement('script');
    script.src = CHECKOUT_SRC;
    script.async = true;
    script.onload = done;
    script.onerror = () => { scriptPromise = null; reject(new Error('Failed to load Razorpay Checkout.')); };
    document.body.appendChild(script);
  });
  return scriptPromise;
}

const RazorpayCheckout = {
  /**
   * Mirrors react-native-razorpay's `open`. Resolves with the Razorpay payment
   * result; rejects with `{ code: 0 }` when the user dismisses the sheet (so the
   * callers' `err.code === 0 → onDismiss` branch works unchanged) and
   * `{ code: 1, ... }` on an actual payment failure.
   */
  open(options: RazorpayOptions): Promise<RazorpaySuccess> {
    return new Promise<RazorpaySuccess>((resolve, reject) => {
      loadCheckoutScript()
        .then(() => {
          const Razorpay = (window as any).Razorpay;
          if (!Razorpay) {
            reject({ code: 1, description: 'Razorpay failed to load.' } as RazorpayError);
            return;
          }
          let settled = false;
          const rzp = new Razorpay({
            ...options,
            handler: (response: RazorpaySuccess) => {
              settled = true;
              resolve(response);
            },
            modal: {
              ondismiss: () => {
                // Defer so a success `handler` that fires first wins the race.
                setTimeout(() => {
                  if (!settled) reject({ code: 0, description: 'Payment cancelled by user.' } as RazorpayError);
                }, 0);
              },
            },
          });
          rzp.on('payment.failed', (resp: any) => {
            settled = true;
            reject({ code: 1, description: resp?.error?.description ?? 'Payment failed.', error: resp?.error } as RazorpayError);
          });
          rzp.open();
        })
        .catch((err) => reject({ code: 1, description: err?.message ?? 'Razorpay unavailable.' } as RazorpayError));
    });
  },
};

export default RazorpayCheckout;
