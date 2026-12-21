/**
 * /checkout — DEPRECATED route.
 *
 * The cart screen is now the unified Cart + Checkout experience, so there is
 * no separate checkout page in the customer flow. This route simply redirects
 * to /cart to keep any old deep links / history entries working without ever
 * showing a second checkout screen.
 */
import { useEffect } from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';

export default function CheckoutRedirect() {
  useEffect(() => {
    router.replace('/cart');
  }, []);
  return <View style={{ flex: 1, backgroundColor: '#F4F4F4' }} />;
}
