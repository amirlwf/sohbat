export type ClientLogLevel = 'info' | 'warn' | 'error';

export interface ClientLogEntry {
  timestamp: string;
  level: ClientLogLevel;
  event: string;
  message: string;
  version: '0.1';
  requestId?: string;
  context?: Record<string, unknown>;
}

export const CLIENT_LOG_KEY = 'sohbat.clientLogs';
export const CLIENT_LOG_MAX = 200;

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const SENSITIVE_KEY = /(password|passwd|token|authorization|cookie|secret|credential|invite)/i;

export function sanitizeLogString(value: string): string {
  return value
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/\b(token|password|secret|api[_-]?key|invite[_-]?code)=([^&\s]+)/gi, '$1=[REDACTED]')
    .replace(/(\/api\/invites\/)(?!:code(?:\/|$))[^/\s]+/gi, '$1[REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[REDACTED_JWT]')
    .slice(0, 2000);
}

export function sanitizeLogValue(value: unknown, depth = 0): unknown {
  if (depth > 5) return '[TRUNCATED]';
  if (typeof value === 'string') return sanitizeLogString(value);
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value;
  if (value instanceof Error) {
    return {
      name: sanitizeLogString(value.name),
      message: sanitizeLogString(value.message),
      stack: value.stack ? sanitizeLogString(value.stack).slice(0, 4000) : undefined,
    };
  }
  if (Array.isArray(value)) return value.slice(0, 30).map((item) => sanitizeLogValue(item, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>).slice(0, 40)) {
      out[key] = SENSITIVE_KEY.test(key) ? '[REDACTED]' : sanitizeLogValue(item, depth + 1);
    }
    return out;
  }
  return String(value);
}

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function readClientLogs(storage: StorageLike | null = defaultStorage()): ClientLogEntry[] {
  if (!storage) return [];
  try {
    const parsed = JSON.parse(storage.getItem(CLIENT_LOG_KEY) ?? '[]') as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is ClientLogEntry =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as ClientLogEntry).timestamp === 'string' &&
        typeof (item as ClientLogEntry).event === 'string' &&
        typeof (item as ClientLogEntry).message === 'string',
    ).slice(-CLIENT_LOG_MAX);
  } catch {
    return [];
  }
}

export function addClientLog(
  level: ClientLogLevel,
  event: string,
  message: string,
  options: { requestId?: string; context?: Record<string, unknown>; storage?: StorageLike | null } = {},
): ClientLogEntry {
  const entry: ClientLogEntry = {
    timestamp: new Date().toISOString(),
    level,
    event: sanitizeLogString(event).slice(0, 120),
    message: sanitizeLogString(message),
    version: '0.1',
    ...(options.requestId ? { requestId: sanitizeLogString(options.requestId).slice(0, 120) } : {}),
    ...(options.context
      ? { context: sanitizeLogValue(options.context) as Record<string, unknown> }
      : {}),
  };
  const storage = options.storage === undefined ? defaultStorage() : options.storage;
  if (storage) {
    try {
      const next = [...readClientLogs(storage), entry].slice(-CLIENT_LOG_MAX);
      storage.setItem(CLIENT_LOG_KEY, JSON.stringify(next));
    } catch {
      // Logging must never break the app, including when storage is full.
    }
  }
  return entry;
}

export function clearClientLogs(storage: StorageLike | null = defaultStorage()): void {
  try {
    storage?.removeItem(CLIENT_LOG_KEY);
  } catch {
    // Ignore storage failures.
  }
}

export function clientLogsJson(storage: StorageLike | null = defaultStorage()): string {
  return JSON.stringify(
    {
      app: 'SohBat',
      version: '0.1',
      exportedAt: new Date().toISOString(),
      logs: readClientLogs(storage),
    },
    null,
    2,
  );
}

let handlersInstalled = false;

export function installClientLogHandlers(): void {
  if (handlersInstalled || typeof window === 'undefined') return;
  handlersInstalled = true;
  window.addEventListener('error', (event) => {
    addClientLog('error', 'window.error', event.message || 'خطای پیش‌بینی‌نشده در رابط کاربری', {
      context: {
        source: event.filename ? sanitizeLogString(event.filename) : undefined,
        line: event.lineno,
        column: event.colno,
        error: event.error instanceof Error ? event.error : undefined,
      },
    });
  });
  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason;
    addClientLog(
      'error',
      'window.unhandledrejection',
      reason instanceof Error ? reason.message : 'یک عملیات پس‌زمینه با خطا تمام شد.',
      { context: { error: reason instanceof Error ? reason : sanitizeLogValue(reason) } },
    );
  });
}
