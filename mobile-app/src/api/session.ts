import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

// On device, token material lives only in the OS keystore via SecureStore, never AsyncStorage.
// The browser has no keystore (and expo-secure-store does not run there), so the web build
// falls back to sessionStorage: it is cleared when the tab closes and never outlives the session.
const ACCESS = 'hms.accessToken';
const REFRESH = 'hms.refreshToken';

export interface Tokens {
  accessToken: string;
  refreshToken: string;
}

const isWeb = Platform.OS === 'web';

function webStorage(): Storage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null; // storage blocked (e.g. privacy mode)
  }
}

const store = {
  async get(key: string): Promise<string | null> {
    return isWeb ? (webStorage()?.getItem(key) ?? null) : SecureStore.getItemAsync(key);
  },
  async set(key: string, value: string): Promise<void> {
    if (isWeb) webStorage()?.setItem(key, value);
    else await SecureStore.setItemAsync(key, value);
  },
  async remove(key: string): Promise<void> {
    if (isWeb) webStorage()?.removeItem(key);
    else await SecureStore.deleteItemAsync(key);
  },
};

export async function saveTokens(t: Tokens): Promise<void> {
  await store.set(ACCESS, t.accessToken);
  await store.set(REFRESH, t.refreshToken);
}

export async function loadTokens(): Promise<Tokens | null> {
  const [accessToken, refreshToken] = await Promise.all([store.get(ACCESS), store.get(REFRESH)]);
  return accessToken && refreshToken ? { accessToken, refreshToken } : null;
}

export async function clearTokens(): Promise<void> {
  await Promise.all([store.remove(ACCESS), store.remove(REFRESH)]);
}
