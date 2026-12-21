/**
 * gen-splash.js — Regenerate the native Android-12 splash icon for the CUSTOMER app.
 *
 * WHY THIS EXISTS
 * ---------------
 * On Android 12+ the launch splash is drawn by the OS from the app theme
 * (res/values/styles.xml → Theme.App.SplashScreen):
 *     windowSplashScreenBackground      = @color/splashscreen_background (#000000)
 *     windowSplashScreenAnimatedIcon    = @drawable/splashscreen_logo
 * The OS shows ONLY that centred icon on the background colour — it never shows
 * a full-bleed image. The previously-generated splashscreen_logo.png was a
 * white-canvas "badge", so launching the app flashed a white box instead of the
 * NIVA splash. Changing the JS/app.json splash alone does NOT fix this — the
 * native drawable is authoritative.
 *
 * WHAT THIS DOES
 * --------------
 * Rebuilds splashscreen_logo.png at every density straight from the real NIVA
 * splash artwork (assets/splash.png — identical to NIVA-SPLASH.webp): it finds
 * the bright "NIVA" wordmark, crops it, and centres it on a pure-black square
 * with generous padding so Android's icon scaling cannot clip it. The result is
 * a seamless black screen with the NIVA wordmark that matches the splash design.
 *
 * Re-run after changing the splash artwork:  node scripts/gen-splash.js
 */
const path = require('path');
const fs = require('fs');
const Jimp = require('jimp-compact');

const CUSTOMER_ROOT = path.resolve(__dirname, '..');
const SRC = path.join(CUSTOMER_ROOT, 'assets', 'splash.png'); // PNG (jimp-readable)
const RES = path.join(CUSTOMER_ROOT, 'android', 'app', 'src', 'main', 'res');
const BG = 0x000000ff; // must match @color/splashscreen_background (#000000)

// Android splash-icon densities (base 288dp → ×1 ×1.5 ×2 ×3 ×4). These match
// the sizes Expo's splash generator produces, so this is a drop-in replacement.
const DENSITIES = {
  'drawable-mdpi': 288,
  'drawable-hdpi': 432,
  'drawable-xhdpi': 576,
  'drawable-xxhdpi': 864,
  'drawable-xxxhdpi': 1152,
};

// Fraction of the square the wordmark may occupy. 0.70 keeps it well inside the
// Android-12 icon safe zone so it is never cropped by the OS.
const CONTENT_FRACTION = 0.70;
const LUMA_THRESHOLD = 60; // pixels brighter than this are "the wordmark"

async function run() {
  if (!fs.existsSync(SRC)) throw new Error(`Splash source not found: ${SRC}`);
  const src = await Jimp.read(SRC);
  const W = src.bitmap.width;
  const H = src.bitmap.height;

  // Find the bounding box of the bright (white) wordmark + tagline on the
  // black splash so we crop exactly the branded content, ignoring the margins.
  let minX = W, minY = H, maxX = 0, maxY = 0, found = false;
  src.scan(0, 0, W, H, (x, y, idx) => {
    const r = src.bitmap.data[idx];
    const g = src.bitmap.data[idx + 1];
    const b = src.bitmap.data[idx + 2];
    const luma = 0.299 * r + 0.587 * g + 0.114 * b;
    if (luma > LUMA_THRESHOLD) {
      found = true;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  });
  if (!found) throw new Error('No bright wordmark pixels detected in splash source.');

  // Small margin around the detected content.
  const pad = Math.round(Math.max(W, H) * 0.01);
  minX = Math.max(0, minX - pad);
  minY = Math.max(0, minY - pad);
  maxX = Math.min(W - 1, maxX + pad);
  maxY = Math.min(H - 1, maxY + pad);
  const cropW = maxX - minX + 1;
  const cropH = maxY - minY + 1;
  const wordmark = src.clone().crop(minX, minY, cropW, cropH);
  console.log(`[gen-splash] wordmark bbox = ${cropW}x${cropH} at (${minX},${minY}) of ${W}x${H}`);

  for (const [dir, size] of Object.entries(DENSITIES)) {
    const content = wordmark.clone();
    // scaleToFit preserves aspect and fits within the safe-zone box.
    const box = Math.round(size * CONTENT_FRACTION);
    content.scaleToFit(box, box);
    const canvas = new Jimp(size, size, BG);
    const cx = Math.round((size - content.bitmap.width) / 2);
    const cy = Math.round((size - content.bitmap.height) / 2);
    canvas.composite(content, cx, cy);
    const outDir = path.join(RES, dir);
    if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
    const outFile = path.join(outDir, 'splashscreen_logo.png');
    await canvas.writeAsync(outFile);
    console.log(`[gen-splash] wrote ${dir}/splashscreen_logo.png (${size}x${size})`);
  }
  console.log('[gen-splash] done.');
}

run().catch((e) => {
  console.error('[gen-splash] FAILED:', e.message);
  process.exit(1);
});
