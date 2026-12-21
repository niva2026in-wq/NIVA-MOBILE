/**
 * Razorpay checkout — NATIVE (Android / iOS).
 *
 * Re-exports react-native-razorpay's default export unchanged, preserving the
 * existing `.open(options).then(onSuccess).catch(onError)` contract the cart
 * and deliveries screens rely on. The web counterpart (razorpayCheckout.web.ts)
 * implements the SAME contract on top of Razorpay's Checkout.js.
 *
 * Metro resolves this file on native and the .web.ts file in the browser, so
 * the Android payment flow is completely untouched.
 */
// react-native-razorpay ships no type declarations; use require() exactly as
// the original call sites did so this stays `any` without a TS implicit-any error.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const RazorpayCheckout = require('react-native-razorpay').default;

export default RazorpayCheckout;
