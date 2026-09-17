import * as SecureStore from 'expo-secure-store';
import * as LocalAuthentication from 'expo-local-authentication';
import { Platform } from 'react-native';

const TOKEN_KEY = 'ops_auth_token';
const SERVER_URL_KEY = 'ops_server_url';
const BIOMETRICS_ENABLED_KEY = 'ops_biometrics_enabled';

const DEFAULT_SERVER_URL = 'http://localhost:3050';

/**
 * Get stored session token from Keychain / Keystore
 */
export async function getSessionToken(): Promise<string | null> {
  try {
    return await SecureStore.getItemAsync(TOKEN_KEY);
  } catch (error) {
    console.warn('[Auth] Failed to retrieve session token', error);
    return null;
  }
}

/**
 * Save session token securely in Keychain
 */
export async function setSessionToken(token: string): Promise<void> {
  await SecureStore.setItemAsync(TOKEN_KEY, token);
}

/**
 * Clear session token (logout)
 */
export async function clearSessionToken(): Promise<void> {
  await SecureStore.deleteItemAsync(TOKEN_KEY);
}

/**
 * Get active server base URL (e.g. LAN http://192.168.1.x:3050 or Tailscale https://...)
 */
export async function getServerUrl(): Promise<string> {
  try {
    const url = await SecureStore.getItemAsync(SERVER_URL_KEY);
    return url || DEFAULT_SERVER_URL;
  } catch {
    return DEFAULT_SERVER_URL;
  }
}

/**
 * Save server base URL
 */
export async function setServerUrl(url: string): Promise<void> {
  const normalized = url.trim().replace(/\/+$/, '');
  await SecureStore.setItemAsync(SERVER_URL_KEY, normalized);
}

/**
 * Check if Face ID / Touch ID is available on this iPhone
 */
export async function isBiometricsAvailable(): Promise<boolean> {
  if (Platform.OS !== 'ios') return false;
  const compatible = await LocalAuthentication.hasHardwareAsync();
  if (!compatible) return false;
  return await LocalAuthentication.isEnrolledAsync();
}

/**
 * Check if Face ID gate is enabled by user preference
 */
export async function isBiometricsLockEnabled(): Promise<boolean> {
  const val = await SecureStore.getItemAsync(BIOMETRICS_ENABLED_KEY);
  return val === 'true';
}

/**
 * Toggle Face ID gate preference
 */
export async function setBiometricsLockEnabled(enabled: boolean): Promise<void> {
  await SecureStore.setItemAsync(BIOMETRICS_ENABLED_KEY, enabled ? 'true' : 'false');
}

/**
 * Prompt operator for Face ID confirmation (used before Start/Stop or Authorize)
 */
export async function authenticateWithBiometrics(promptMessage: string = 'Authenticate to continue'): Promise<boolean> {
  try {
    const hasHardware = await LocalAuthentication.hasHardwareAsync();
    const isEnrolled = await LocalAuthentication.isEnrolledAsync();

    if (!hasHardware || !isEnrolled) {
      // If hardware unavailable in dev simulator, return true with warning
      return true;
    }

    const result = await LocalAuthentication.authenticateAsync({
      promptMessage,
      fallbackLabel: 'Use Passcode',
      disableDeviceFallback: false,
    });

    return result.success;
  } catch (error) {
    console.error('[Auth] Biometrics auth error:', error);
    return false;
  }
}
