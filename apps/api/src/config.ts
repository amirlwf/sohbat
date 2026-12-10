export interface LiveKitConfig {
  url: string;
  apiKey: string;
  apiSecret: string;
}

import type { LogLevel } from './logger.js';

export interface AppConfig {
  databasePath: string;
  livekit?: LiveKitConfig;
  authRateLimitMax: number;
  authRateLimitWindowMs: number;
  logLevel?: LogLevel;
  logFile?: string;
  logMaxBytes?: number;
  logMaxFiles?: number;
  logToStdout?: boolean;
  webDistPath?: string;
}

const LOG_LEVELS: LogLevel[] = ['debug', 'info', 'warn', 'error', 'fatal'];

function parseLogLevel(value: string | undefined): LogLevel {
  const normalized = value?.trim().toLowerCase() as LogLevel | undefined;
  return normalized && LOG_LEVELS.includes(normalized) ? normalized : 'info';
}

function parsePositiveInt(value: string | undefined, fallback: number, max: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? Math.min(parsed, max) : fallback;
}

export function configFromEnv(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const url = env.LIVEKIT_URL?.trim();
  const apiKey = env.LIVEKIT_API_KEY?.trim();
  const apiSecret = env.LIVEKIT_API_SECRET?.trim();

  return {
    databasePath: env.DATABASE_PATH?.trim() || './data/sohbat.sqlite',
    livekit: url && apiKey && apiSecret ? { url, apiKey, apiSecret } : undefined,
    authRateLimitMax: 20,
    authRateLimitWindowMs: 15 * 60 * 1000,
    logLevel: parseLogLevel(env.LOG_LEVEL),
    // Set LOG_FILE=none to disable the file sink; stdout stays enabled.
    logFile:
      env.LOG_FILE?.trim().toLowerCase() === 'none'
        ? undefined
        : env.LOG_FILE?.trim() || './logs/sohbat-api.log',
    logMaxBytes: parsePositiveInt(env.LOG_MAX_BYTES, 5 * 1024 * 1024, 100 * 1024 * 1024),
    logMaxFiles: parsePositiveInt(env.LOG_MAX_FILES, 5, 20),
    logToStdout: env.LOG_STDOUT?.trim().toLowerCase() !== 'false',
    webDistPath: env.WEB_DIST_PATH?.trim() || undefined,
  };
}
