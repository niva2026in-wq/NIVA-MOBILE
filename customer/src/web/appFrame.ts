/**
 * Web app frame — NATIVE no-op.
 *
 * On Android/iOS there is no browser frame to install. The real implementation
 * lives in appFrame.web.ts; Metro resolves this file on native so nothing in
 * the mobile build changes.
 */
export function installAppFrame(): void {
  /* no-op on native */
}
