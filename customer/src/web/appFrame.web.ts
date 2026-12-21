/**
 * Web app frame — presents the EXISTING NIVA mobile app inside a centered,
 * phone-width column in the browser. No screen is redesigned; this only shapes
 * the shell around them.
 *
 *   desktop / laptop:   gutter (empty) | 430px NIVA app | gutter (empty)
 *   mobile browser:     full viewport width, no gutters
 *
 * Why runtime injection: with web.output = "single" (SPA) Expo does not use
 * app/+html.tsx, so we inject the frame stylesheet + viewport at startup. It is
 * idempotent and runs before any screen mounts (imported first in app/_layout).
 *
 * Two things make the "app in a frame" faithful:
 *
 * 1. transform on <body> — react-native-web's <Modal> portals a
 *    `position: fixed` overlay onto <body> (bottom sheets, payment / coupon
 *    sheets, address & university pickers, order tracking). A transform turns
 *    <body> into the containing block for those fixed overlays, so they are
 *    clipped to the 430px column instead of spanning the whole browser width.
 *
 * 2. Dimensions clamp — many screens derive layout (menu grid card width, login
 *    hero image height, scratch-card width …) from Dimensions.get('window').width
 *    at module load. In a browser that is the full window, not the column, which
 *    would overflow/distort inside the frame. We clamp the perceived window
 *    width to the column width, because on web the app's "window" IS the column.
 */
import { Dimensions } from 'react-native';

const STYLE_ID = 'niva-web-frame';
const APP_MAX_WIDTH = 430;
// Keep in sync with the CSS media breakpoint below: at/below this width the
// column is the full viewport, above it the column is fixed at APP_MAX_WIDTH.
const MOBILE_BREAKPOINT = 480;

const CSS = `
:root { --niva-app-max: ${APP_MAX_WIDTH}px; }

/* Gutters outside the app column (desktop / laptop). */
html { background-color: #E9EBEE; }

/* The app column itself. Height/overflow are left to Expo's web reset so the
   app scrolls internally exactly like the native app. */
body {
  position: relative;
  max-width: var(--niva-app-max);
  margin-left: auto;
  margin-right: auto;
  background-color: #FFF9F3;
  box-shadow: 0 0 28px rgba(0, 0, 0, 0.12);
  overflow-x: hidden;
  /* Containing block for react-native-web Modal portals (position: fixed). */
  transform: translateZ(0);
}

/* Mobile browsers: edge-to-edge, no gutters, no shadow. */
@media (max-width: ${MOBILE_BREAKPOINT}px) {
  body {
    max-width: 100%;
    box-shadow: none;
  }
}
`;

// ─── aria-hidden focus fix ────────────────────────────────────────────────────
//
// React Navigation hides inactive Stack screens by setting aria-hidden="true"
// on their container. When the browser's focused element is inside that
// container at the moment it gets hidden, Chrome logs:
//   "Blocked aria-hidden on an element because its descendant retained focus."
//
// The fix: watch for aria-hidden="true" being applied to any element and
// immediately blur any focused descendant. This is a MutationObserver that
// runs only on web and has zero effect on native.
function installAriaHiddenFocusFix(): void {
  if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;

  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      if (mutation.type !== 'attributes' || mutation.attributeName !== 'aria-hidden') continue;
      const target = mutation.target as Element;
      if (target.getAttribute('aria-hidden') !== 'true') continue;
      // If any descendant has focus, move focus away before the browser complains.
      const focused = target.querySelector(':focus') as HTMLElement | null;
      if (focused) focused.blur();
    }
  });

  const startObserver = () => {
    if (document.body) {
      observer.observe(document.body, {
        subtree: true,
        attributes: true,
        attributeFilter: ['aria-hidden'],
      });
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startObserver, { once: true });
  } else {
    startObserver();
  }
}

let widthPatched = false;

/** Clamp Dimensions.get('window').width to the visible app-column width. */
function clampWindowWidth(): void {
  if (widthPatched) return;
  widthPatched = true;
  const original = Dimensions.get.bind(Dimensions);
  // Dimensions.get is a writable static method on react-native-web's class.
  (Dimensions as unknown as { get: typeof Dimensions.get }).get = ((dim: 'window' | 'screen') => {
    const value = original(dim);
    if (dim === 'window' && value.width > MOBILE_BREAKPOINT) {
      return { ...value, width: APP_MAX_WIDTH };
    }
    return value;
  }) as typeof Dimensions.get;
}

export function installAppFrame(): void {
  // The Dimensions clamp must be active before any screen reads
  // Dimensions.get('window') at module load. This module is imported from the
  // custom entry (index.js) BEFORE expo-router/entry, and also runs on import
  // below, so the clamp is always in place first.
  clampWindowWidth();

  if (typeof document === 'undefined') return;

  // Viewport: behave like a native mobile app (device width, no pinch-zoom of
  // the shell, respect notches).
  let viewport = document.querySelector('meta[name="viewport"]') as HTMLMetaElement | null;
  if (!viewport) {
    viewport = document.createElement('meta');
    viewport.setAttribute('name', 'viewport');
    document.head.appendChild(viewport);
  }
  viewport.setAttribute(
    'content',
    'width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover'
  );

  if (!document.getElementById(STYLE_ID)) {
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.appendChild(document.createTextNode(CSS));
    document.head.appendChild(style);
  }

  if (document.title !== 'NIVA') document.title = 'NIVA';

  // Fix: React Navigation aria-hidden focus warnings on web.
  installAriaHiddenFocusFix();
}

// Run on import. index.js imports this module before expo-router/entry, so the
// Dimensions clamp is installed before the router evaluates any route module.
installAppFrame();
