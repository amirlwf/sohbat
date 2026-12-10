import { appendFile, mkdir, rename, rm, stat } from 'node:fs/promises';
import { dirname } from 'node:path';

export const SERVICE_NAME = 'sohbat-api';
export const SERVICE_VERSION = '0.1';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'fatal';

export interface LogEntry {
  timestamp: string;
  level: LogLevel;
  service: string;
  version: string;
  event: string;
  message: string;
  requestId?: string;
  method?: string;
  route?: string;
  status?: number;
  durationMs?: number;
  errorCode?: string;
  context?: Record<string, unknown>;
  error?: { name: string; message: string; stack?: string };
}

export type LogFields = Omit<
  LogEntry,
  'timestamp' | 'level' | 'service' | 'version' | 'event' | 'message' | 'error'
> & { error?: unknown };

export interface ErrorSummary {
  fingerprint: string;
  level: LogLevel;
  event: string;
  message: string;
  errorCode?: string;
  route?: string;
  status?: number;
  count: number;
  firstSeen: string;
  lastSeen: string;
  lastRequestId?: string;
}

export interface SmartLoggerOptions {
  level?: LogLevel;
  filePath?: string;
  maxBytes?: number;
  maxFiles?: number;
  stdout?: boolean;
  sink?: (line: string, entry: LogEntry) => void;
  maxRecentErrors?: number;
}

const LEVEL_ORDER: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  fatal: 50,
};

const SENSITIVE_KEY =
  /^(password|passwd|pwd|token|accessToken|refreshToken|sessionToken|authorization|cookie|setCookie|secret|apiKey|apiSecret|livekitApiKey|livekitApiSecret|inviteCode|code|credential|credentials)$/i;
const SENSITIVE_KEY_PART = /(password|passwd|token|authorization|cookie|secret|credential)/i;

export function sanitizeString(value: string): string {
  return value
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/\b(token|password|secret|api[_-]?key|invite[_-]?code)=([^&\s]+)/gi, '$1=[REDACTED]')
    .replace(/(\/api\/invites\/)(?!:code(?:\/|$))[^/\s]+/gi, '$1[REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[REDACTED_JWT]');
}

export function sanitizeValue(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[TRUNCATED]';
  if (typeof value === 'string') return sanitizeString(value).slice(0, 2_000);
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value;
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Error) {
    return {
      name: value.name,
      message: sanitizeString(value.message).slice(0, 2_000),
    };
  }
  if (Array.isArray(value)) return value.slice(0, 50).map((item) => sanitizeValue(item, depth + 1));
  if (typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>).slice(0, 100)) {
      result[key] =
        SENSITIVE_KEY.test(key) || SENSITIVE_KEY_PART.test(key)
          ? '[REDACTED]'
          : sanitizeValue(item, depth + 1);
    }
    return result;
  }
  return String(value);
}

export function sanitizeContext(
  context?: Record<string, unknown>,
): Record<string, unknown> | undefined {
  if (!context || Object.keys(context).length === 0) return undefined;
  return sanitizeValue(context) as Record<string, unknown>;
}

function errorDetails(error: unknown): LogEntry['error'] | undefined {
  if (!error) return undefined;
  if (error instanceof Error) {
    return {
      name: error.name,
      message: sanitizeString(error.message).slice(0, 2_000),
      stack: error.stack ? sanitizeString(error.stack).slice(0, 8_000) : undefined,
    };
  }
  return { name: 'UnknownError', message: sanitizeString(String(error)).slice(0, 2_000) };
}

export class SmartLogger {
  private readonly minLevel: number;
  private readonly maxBytes: number;
  private readonly maxFiles: number;
  private readonly maxRecentErrors: number;
  private readonly summaries = new Map<string, ErrorSummary>();
  private writeQueue: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(private readonly options: SmartLoggerOptions = {}) {
    this.minLevel = LEVEL_ORDER[options.level ?? 'info'];
    this.maxBytes = Math.max(1_024, options.maxBytes ?? 5 * 1024 * 1024);
    this.maxFiles = Math.max(1, Math.min(20, options.maxFiles ?? 5));
    this.maxRecentErrors = Math.max(10, Math.min(1_000, options.maxRecentErrors ?? 200));
  }

  debug(event: string, message: string, fields: LogFields = {}): void {
    this.log('debug', event, message, fields);
  }

  info(event: string, message: string, fields: LogFields = {}): void {
    this.log('info', event, message, fields);
  }

  warn(event: string, message: string, fields: LogFields = {}): void {
    this.log('warn', event, message, fields);
  }

  error(event: string, message: string, fields: LogFields = {}): void {
    this.log('error', event, message, fields);
  }

  fatal(event: string, message: string, fields: LogFields = {}): void {
    this.log('fatal', event, message, fields);
  }

  log(
    level: LogLevel,
    event: string,
    message: string,
    fields: LogFields = {},
  ): void {
    if (LEVEL_ORDER[level] < this.minLevel) return;
    const { error, context, route, ...rest } = fields;
    const entry: LogEntry = {
      timestamp: new Date().toISOString(),
      level,
      service: SERVICE_NAME,
      version: SERVICE_VERSION,
      event,
      message: sanitizeString(message).slice(0, 2_000),
      ...rest,
      route: route ? sanitizeString(route.split('?')[0] ?? route) : undefined,
      context: sanitizeContext(context),
      error: errorDetails(error),
    };
    // Remove undefined keys so JSON lines stay compact and predictable.
    for (const key of Object.keys(entry) as Array<keyof LogEntry>) {
      if (entry[key] === undefined) delete entry[key];
    }

    if (level === 'warn' || level === 'error' || level === 'fatal') {
      this.recordErrorSummary(entry);
    }

    const line = `${JSON.stringify(entry)}\n`;
    if (this.options.stdout) process.stdout.write(line);
    this.options.sink?.(line, entry);
    if (this.options.filePath && !this.closed) {
      this.writeQueue = this.writeQueue
        .then(() => this.appendToFile(line))
        .catch(() => {
          // Logging must never break request handling. Stdout/admin memory remain available.
        });
    }
  }

  recentErrors(limit = 50): ErrorSummary[] {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit) || 50));
    return Array.from(this.summaries.values())
      .sort((a, b) => b.lastSeen.localeCompare(a.lastSeen))
      .slice(0, safeLimit)
      .map((summary) => ({ ...summary }));
  }

  async flush(): Promise<void> {
    await this.writeQueue;
  }

  async close(): Promise<void> {
    await this.flush();
    this.closed = true;
  }

  private recordErrorSummary(entry: LogEntry): void {
    const fingerprint = [
      entry.event,
      entry.errorCode ?? '',
      entry.route ?? '',
      entry.status ?? '',
      entry.message,
    ].join('|');
    const existing = this.summaries.get(fingerprint);
    if (existing) {
      existing.count += 1;
      existing.lastSeen = entry.timestamp;
      existing.lastRequestId = entry.requestId;
      existing.level = entry.level;
      return;
    }
    if (this.summaries.size >= this.maxRecentErrors) {
      const oldest = Array.from(this.summaries.values()).sort((a, b) =>
        a.lastSeen.localeCompare(b.lastSeen),
      )[0];
      if (oldest) this.summaries.delete(oldest.fingerprint);
    }
    this.summaries.set(fingerprint, {
      fingerprint,
      level: entry.level,
      event: entry.event,
      message: entry.message,
      errorCode: entry.errorCode,
      route: entry.route,
      status: entry.status,
      count: 1,
      firstSeen: entry.timestamp,
      lastSeen: entry.timestamp,
      lastRequestId: entry.requestId,
    });
  }

  private async appendToFile(line: string): Promise<void> {
    const filePath = this.options.filePath;
    if (!filePath) return;
    await mkdir(dirname(filePath), { recursive: true });
    let currentSize = 0;
    try {
      currentSize = (await stat(filePath)).size;
    } catch {
      currentSize = 0;
    }
    if (currentSize > 0 && currentSize + Buffer.byteLength(line) > this.maxBytes) {
      await this.rotate(filePath);
    }
    await appendFile(filePath, line, 'utf8');
  }

  private async rotate(filePath: string): Promise<void> {
    await rm(`${filePath}.${this.maxFiles}`, { force: true }).catch(() => undefined);
    for (let index = this.maxFiles - 1; index >= 1; index -= 1) {
      await rename(`${filePath}.${index}`, `${filePath}.${index + 1}`).catch(() => undefined);
    }
    await rename(filePath, `${filePath}.1`).catch(() => undefined);
  }
}
