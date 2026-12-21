/**
 * CachedImage — the single remote-image primitive for the customer app.
 *
 * Wraps `expo-image` (not react-native's <Image>) to get the behaviour the
 * app needs for fast, smooth food imagery on average Android phones:
 *
 *   • memory + disk cache  → a restaurant's images are downloaded once and
 *     reused on re-open / back-navigation and while scrolling (no re-download).
 *   • client-side downscaling → the upload pipeline stores a single ~1600px
 *     WEBP per item (Cloudflare R2, no server-side variants). expo-image
 *     decodes that source down to the actual cell size (~150–170px here), so
 *     we don't hold full-resolution bitmaps in memory for tiny cards.
 *   • fade `transition` + a neutral placeholder colour → images appear without
 *     a flash/flicker and there's always something lightweight on screen while
 *     the bytes are in flight.
 *   • `priority` → above-the-fold images (Top Picks) can be fetched first.
 *   • `recyclingKey` → when a FlatList cell is recycled for a new item the old
 *     image is dropped immediately instead of lingering.
 *   • graceful fallback → a missing/invalid/broken URL shows an icon instead of
 *     a blank box or a crash.
 *
 * URLs are R2 CDN links stored verbatim in the DB; we only trim and
 * percent-encode stray spaces so Android's loader accepts them.
 */
import React, { useState } from 'react';
import { View, StyleSheet, type StyleProp, type ImageStyle } from 'react-native';
import { Image, type ImageContentFit } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';

export type CachedImageProps = {
  uri?: string | null;
  style: StyleProp<ImageStyle>;
  contentFit?: ImageContentFit;
  priority?: 'low' | 'normal' | 'high';
  fallbackIcon?: React.ComponentProps<typeof Ionicons>['name'];
  fallbackIconSize?: number;
};

function normalizeUri(uri?: string | null): string | null {
  if (!uri) return null;
  const t = uri.trim();
  if (!t) return null;
  // encodeURI leaves already-encoded sequences (e.g. %20) untouched.
  return /\s/.test(t) ? encodeURI(t) : t;
}

function CachedImageBase({
  uri,
  style,
  contentFit = 'cover',
  priority = 'normal',
  fallbackIcon = 'fast-food-outline',
  fallbackIconSize = 28,
}: CachedImageProps) {
  const [failed, setFailed] = useState(false);
  const clean = normalizeUri(uri);

  if (!clean || failed) {
    return (
      <View style={[style as any, styles.fallback]}>
        <Ionicons name={fallbackIcon} size={fallbackIconSize} color="#D4D4D4" />
      </View>
    );
  }

  return (
    <Image
      source={clean}
      style={[style as any, styles.placeholderBg]}
      contentFit={contentFit}
      transition={180}
      cachePolicy="memory-disk"
      priority={priority}
      recyclingKey={clean}
      onError={() => setFailed(true)}
    />
  );
}

/** Prefetch a batch of image URLs into the cache (e.g. above-the-fold items). */
export function prefetchImages(uris: Array<string | null | undefined>): void {
  const urls = uris
    .map(normalizeUri)
    .filter((u): u is string => !!u);
  if (urls.length) Image.prefetch(urls, { cachePolicy: 'memory-disk' });
}

export const CachedImage = React.memo(CachedImageBase);

const styles = StyleSheet.create({
  fallback: { backgroundColor: '#F3F4F6', alignItems: 'center', justifyContent: 'center' },
  placeholderBg: { backgroundColor: '#F0F0F0' },
});
