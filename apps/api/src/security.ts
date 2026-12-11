import argon2 from 'argon2';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { LiveKitConfig } from './config.js';
import type { User } from './types.js';

let dummyPasswordHash: Promise<string> | undefined;

export async function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, {
    type: argon2.argon2id,
    memoryCost: 19_456,
    timeCost: 2,
    parallelism: 1,
  });
}

export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, password);
  } catch {
    return false;
  }
}

export async function verifyMissingUserPassword(password: string): Promise<void> {
  dummyPasswordHash ??= hashPassword(randomBytes(32).toString('base64url'));
  await verifyPassword(await dummyPasswordHash, password);
}

export function createOpaqueToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function createInviteCode(): string {
  // Crockford-like alphabet: readable when copied from chat, no ambiguous glyphs.
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const bytes = randomBytes(12);
  return Array.from(bytes, (byte) => alphabet[byte % alphabet.length]).join('');
}

function base64UrlJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

export function mintLiveKitToken(
  config: LiveKitConfig,
  user: User,
  room: string,
  ttlSeconds = 10 * 60,
  canPublish = true,
): string {
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlJson({ alg: 'HS256', typ: 'JWT' });
  const payload = base64UrlJson({
    iss: config.apiKey,
    sub: user.id,
    name: user.displayName,
    nbf: now,
    exp: now + ttlSeconds,
    video: {
      room,
      roomJoin: true,
      // Listen-only members get a token that cannot publish audio at
      // all; the grant is enforced by LiveKit, not by hiding a button.
      canPublish,
      canSubscribe: true,
      canPublishData: false,
    },
  });
  const unsigned = `${header}.${payload}`;
  const signature = createHmac('sha256', config.apiSecret).update(unsigned).digest('base64url');
  return `${unsigned}.${signature}`;
}

export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
