export const API_URL_KEY = 'sohbat.apiUrl';
export const DEFAULT_API_URL = 'http://localhost:8787';

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/**
 * Normalizes a user-entered SohBat API address. A bare host gets http:// so
 * a LAN address such as 192.168.1.20:8787 works without typing the scheme.
 * Paths, credentials, query strings, and fragments are rejected because the
 * client appends fixed API routes to this origin.
 */
export function normalizeServerAddress(input: string): string {
  const raw = input.trim();
  if (!raw) throw new Error('آدرس سرور را وارد کن.');
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new Error('آدرس سرور درست نیست. مثلا http://localhost:8787 را وارد کن.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('آدرس سرور باید با http یا https شروع شود.');
  }
  if (!url.hostname) throw new Error('نام یا آی‌پی سرور را وارد کن.');
  if (url.username || url.password) {
    throw new Error('نام کاربری و رمز عبور را داخل آدرس سرور ننویس.');
  }
  if ((url.pathname && url.pathname !== '/') || url.search || url.hash) {
    throw new Error('فقط آدرس اصلی سرور را وارد کن، بدون مسیر اضافه.');
  }
  return url.origin;
}

export function getStoredApiUrl(
  fallback: string = DEFAULT_API_URL,
  storage: StorageLike | null = defaultStorage(),
): string {
  const stored = storage?.getItem(API_URL_KEY);
  if (stored) {
    try {
      return normalizeServerAddress(stored);
    } catch {
      // A damaged stored value falls back instead of bricking startup.
    }
  }
  try {
    return normalizeServerAddress(fallback);
  } catch {
    return DEFAULT_API_URL;
  }
}

export function setStoredApiUrl(
  input: string,
  storage: StorageLike | null = defaultStorage(),
): string {
  const normalized = normalizeServerAddress(input);
  storage?.setItem(API_URL_KEY, normalized);
  return normalized;
}

export interface LocationLike {
  protocol: string;
  hostname: string;
  port: string;
  origin: string;
}

/**
 * Default API origin. When the panel is served by a SohBat server (domain or
 * IP:8080) it talks to that same origin with no setup. Desktop (ephemeral
 * 127.0.0.1 port), Android (https://localhost) and Vite dev keep the local
 * API default, and an explicit build-time VITE_API_URL always wins.
 */
export function getDefaultApiUrl(
  buildApiUrl?: string,
  location: LocationLike | null =
    typeof window === 'undefined' ? null : window.location,
): string {
  if (buildApiUrl?.trim()) {
    try {
      return normalizeServerAddress(buildApiUrl);
    } catch {
      // Fall through to same-origin/local default on a bad build value.
    }
  }
  if (location && (location.protocol === 'http:' || location.protocol === 'https:')) {
    const localHost = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
    if (!localHost || location.port === '8787') return location.origin;
  }
  return DEFAULT_API_URL;
}
