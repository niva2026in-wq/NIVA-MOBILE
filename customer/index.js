// Custom app entry.
//
// On web this installs the NIVA app frame (centered phone-width column + the
// Dimensions clamp) BEFORE expo-router discovers and evaluates any route
// module, so every screen that reads Dimensions.get('window') at module load
// already sees the clamped app-column width. On native, '../web/appFrame'
// resolves to a no-op module, so the native entry is unchanged.
import './src/web/appFrame';
import 'expo-router/entry';
