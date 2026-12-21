"""
NIVA rebrand — regenerate every branding asset from the two NEW source files
(NIVA-LOGO.webp, NIVA-SPLASH.webp) at each target's EXACT existing dimensions.

Surgical: it only overwrites known branding filenames and never runs a full
expo prebuild, so the committed native config (manifest, gradle, signing) is
untouched. Idempotent: re-running reads from the source webp each time.

Rules honoured:
  * Customer app: new logo everywhere + NEW SPLASH.
  * Restaurant / Partner apps: new logo on icons + in-app logo + notification
    icon, but their SPLASH screens are left untouched (per instructions).
  * The exact logo is used; it is only scaled (aspect preserved) or letterboxed
    on a matching black background — never stretched or cropped through content.
"""
import os
import sys
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
CUSTOMER = os.path.abspath(os.path.join(HERE, ".."))
MOBILE = os.path.abspath(os.path.join(CUSTOMER, ".."))
ROOT = os.path.abspath(os.path.join(MOBILE, ".."))
FRONTEND = os.path.join(ROOT, "NIVA-Frontend")

LOGO_SRC = os.path.join(CUSTOMER, "NIVA-LOGO.webp")
SPLASH_SRC = os.path.join(CUSTOMER, "NIVA-SPLASH.webp")

LOGO = Image.open(LOGO_SRC).convert("RGBA")
SPLASH = Image.open(SPLASH_SRC).convert("RGBA")

written = []


def _black(size):
    return Image.new("RGBA", size, (0, 0, 0, 255))


def flatten_black(img):
    bg = _black(img.size)
    bg.alpha_composite(img)
    return bg


def resize_to(img, size):
    return img.resize(size, Image.LANCZOS)


def padded(img, size, scale):
    """Logo scaled to `scale` of the canvas, centred on a TRANSPARENT canvas."""
    w, h = size
    target = max(1, int(min(w, h) * scale))
    im = img.copy()
    im.thumbnail((target, target), Image.LANCZOS)
    canvas = Image.new("RGBA", size, (0, 0, 0, 0))
    canvas.alpha_composite(im, ((w - im.width) // 2, (h - im.height) // 2))
    return canvas


def contain_on_black(img, size):
    """Whole image letterboxed (aspect preserved) on an opaque black canvas."""
    w, h = size
    im = img.copy()
    im.thumbnail(size, Image.LANCZOS)
    canvas = _black(size)
    canvas.alpha_composite(im, ((w - im.width) // 2, (h - im.height) // 2))
    return canvas


def white_silhouette(img, size):
    """White-on-transparent mask for Android notification small icons."""
    im = img.convert("RGBA").resize(size, Image.LANCZOS)
    lum = im.convert("L")  # white wordmark -> bright -> opaque; black bg -> 0
    out = Image.new("RGBA", size, (255, 255, 255, 0))
    out.putalpha(lum)
    return out


def save(img, path):
    ext = os.path.splitext(path)[1].lower()
    if ext == ".webp":
        img.save(path, "WEBP", lossless=True, quality=100, method=6)
    elif ext in (".jpg", ".jpeg"):
        flatten_black(img).convert("RGB").save(path, "JPEG", quality=92)
    else:
        img.save(path, "PNG")
    written.append(os.path.relpath(path, ROOT))


def size_of(path):
    with Image.open(path) as im:
        return im.size


def rebrand_native_res(res_dir, include_splash):
    if not os.path.isdir(res_dir):
        return
    for root, _, files in os.walk(res_dir):
        for f in files:
            low = f.lower()
            p = os.path.join(root, f)
            if low in ("ic_launcher.webp", "ic_launcher_round.webp"):
                save(resize_to(flatten_black(LOGO), size_of(p)), p)
            elif low == "ic_launcher_foreground.webp":
                save(padded(LOGO, size_of(p), 0.66), p)
            elif low == "notification_icon.png":
                save(white_silhouette(LOGO, size_of(p)), p)
            # NOTE: assets_nivalogo.png (partner login-screen logo) is intentionally
            # left untouched — login/signup page images must stay as-is.
            elif low == "splashscreen_logo.png" and include_splash:
                save(padded(LOGO, size_of(p), 0.52), p)


def rebrand_expo_assets(assets_dir, is_customer, include_splash):
    def a(name):
        return os.path.join(assets_dir, name)

    if os.path.exists(a("icon.png")):
        save(flatten_black(resize_to(LOGO, size_of(a("icon.png")))).convert("RGB").convert("RGBA"),
             a("icon.png"))
    if os.path.exists(a("adaptive-icon.png")):
        save(padded(LOGO, size_of(a("adaptive-icon.png")), 0.66), a("adaptive-icon.png"))
    if os.path.exists(a("notification-icon.png")):
        # Square, white-on-transparent silhouette (Android notification small icon).
        # Written square (not the old 1536x1024) so the wordmark is never stretched.
        save(white_silhouette(LOGO, (512, 512)), a("notification-icon.png"))
    # NOTE: assets/niva-logo.png (restaurant/partner login-screen logo) and
    # assets/NIVA-Login.png (customer login + signup hero) are intentionally NOT
    # touched — login/signup page images must stay exactly as they are.
    # Splash — CUSTOMER ONLY (restaurant/partner splash untouched)
    if include_splash and os.path.exists(a("splash.png")):
        SPLASH.convert("RGB").save(a("splash.png"), "PNG")
        written.append(os.path.relpath(a("splash.png"), ROOT))


def main():
    # ── Customer (logo everywhere + new splash) ──────────────────────────────
    rebrand_expo_assets(os.path.join(CUSTOMER, "assets"), is_customer=True, include_splash=True)
    rebrand_native_res(os.path.join(CUSTOMER, "android", "app", "src", "main", "res"), include_splash=True)

    # ── Restaurant (logo only, splash untouched) ─────────────────────────────
    rest = os.path.join(MOBILE, "restaurant")
    rebrand_expo_assets(os.path.join(rest, "assets"), is_customer=False, include_splash=False)
    rebrand_native_res(os.path.join(rest, "android", "app", "src", "main", "res"), include_splash=False)

    # ── Partner (logo only, splash untouched) ────────────────────────────────
    part = os.path.join(MOBILE, "partner")
    rebrand_expo_assets(os.path.join(part, "assets"), is_customer=False, include_splash=False)
    rebrand_native_res(os.path.join(part, "android", "app", "src", "main", "res"), include_splash=False)

    # ── Web favicon / logo (single file powers favicon + every <img> ref) ────
    web_logo = os.path.join(FRONTEND, "public", "niva-logo.jpeg")
    if os.path.exists(web_logo):
        # Letterbox the square logo on black at the file's existing dimensions —
        # no stretching, and no change to the aspect ratio web layouts rely on.
        save(contain_on_black(LOGO, size_of(web_logo)), web_logo)

    print("Rebranded %d files:" % len(written))
    for w in sorted(set(written)):
        print("  ", w)


if __name__ == "__main__":
    main()
