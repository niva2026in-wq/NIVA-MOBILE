/**
 * Location detection for the address picker.
 *
 * NIVA delivers to campus hostels/rooms, not street addresses, so GPS can't
 * resolve a hostel on its own. "Use current location" therefore: (1) asks for
 * permission, (2) reads the device position, (3) reverse-geocodes it to a
 * readable locality the customer can confirm, and (4) hands that locality to
 * the manual-entry flow where the hostel/room is chosen.
 *
 * expo-location is imported dynamically and everything is wrapped so a missing
 * native module or a permission denial degrades gracefully to manual entry —
 * it never throws into the UI.
 */
export type DetectedLocationStatus = 'ok' | 'denied' | 'unavailable' | 'error';

export interface DetectedLocation {
  status: DetectedLocationStatus;
  /** Readable locality, e.g. "Mangalagiri, Andhra Pradesh". */
  label?: string;
  coords?: { latitude: number; longitude: number };
}

export async function detectCurrentLocation(): Promise<DetectedLocation> {
  let Location: typeof import('expo-location');
  try {
    Location = await import('expo-location');
  } catch {
    return { status: 'unavailable' };
  }

  try {
    const perm = await Location.requestForegroundPermissionsAsync();
    if (perm.status !== 'granted') return { status: 'denied' };

    const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
    const coords = { latitude: pos.coords.latitude, longitude: pos.coords.longitude };

    let label: string | undefined;
    try {
      const places = await Location.reverseGeocodeAsync(coords);
      const p = places?.[0];
      if (p) {
        const parts = [p.name, p.district ?? p.subregion, p.city, p.region]
          .filter((v): v is string => Boolean(v));
        label = parts.filter((v, i) => parts.indexOf(v) === i).slice(0, 3).join(', ') || undefined;
      }
    } catch {
      /* geocoding is best-effort; coords alone are still useful */
    }

    return { status: 'ok', coords, label };
  } catch {
    return { status: 'error' };
  }
}
