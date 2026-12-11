import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { AppConfig } from './config.js';
import { SmartLogger } from './logger.js';
import { SqliteRepository, type Repository } from './repository.js';
import {
  createInviteCode,
  createOpaqueToken,
  hashPassword,
  hashToken,
  mintLiveKitToken,
  verifyMissingUserPassword,
  verifyPassword,
} from './security.js';
import type { AvatarContentType, MemberPermissions, User } from './types.js';
import { ALL_PERMISSIONS } from './types.js';

declare module 'fastify' {
  interface FastifyRequest {
    currentUser?: User;
    logStartedAt?: number;
    logErrorCode?: string;
    logEvent?: string;
    logError?: unknown;
  }
  interface FastifyInstance {
    smartLogger: SmartLogger;
  }
}

const VERSION = '0.1';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** Hard cap for a client-compressed avatar. Enforced by Fastify bodyLimit. */
export const AVATAR_MAX_BYTES = 256 * 1024;

const usernameSchema = z
  .string()
  .trim()
  .min(3)
  .max(32)
  .regex(/^[A-Za-z0-9_.-]+$/, 'username may contain letters, numbers, dot, dash and underscore');

const registerSchema = z.object({
  username: usernameSchema,
  displayName: z.string().trim().min(1).max(64),
  password: z.string().min(8).max(128),
});

const loginSchema = z.object({
  username: usernameSchema,
  password: z.string().min(1).max(128),
});

const communitySchema = z.object({
  name: z.string().trim().min(2).max(80),
});

const channelSchema = z.object({
  name: z.string().trim().min(1).max(64),
  type: z.enum(['voice', 'text']),
});

const userRoleSchema = z.object({
  role: z.enum(['user', 'admin']),
});

const renameCommunitySchema = communitySchema;
const renameChannelSchema = z.object({ name: z.string().trim().min(1).max(64) });
const displayNameSchema = z.object({ displayName: z.string().trim().min(1).max(64) });
const passwordChangeSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: z.string().min(8).max(128),
});
const permissionsSchema = z.object({
  sendMessages: z.boolean(),
  joinVoice: z.boolean(),
  speak: z.boolean(),
  createInvites: z.boolean(),
  deleteOthersMessages: z.boolean(),
  manageChannels: z.boolean(),
});

/** One chat message: trimmed, non-empty, bounded so a paste cannot flood. */
export const MESSAGE_MAX_CHARS = 2000;
const messageSchema = z.object({
  body: z.string().trim().min(1).max(MESSAGE_MAX_CHARS),
});

const publicPresenceUser = (user: User) => ({
  id: user.id,
  username: user.username,
  displayName: user.displayName,
  role: user.role,
  hasAvatar: user.hasAvatar,
  avatarVersion: user.avatarVersion,
});

/**
 * Detect the real image type from magic bytes (and basic trailer/size
 * sanity), never from the client-supplied Content-Type alone.
 */
export function detectAvatarType(data: Buffer): AvatarContentType | undefined {
  if (data.length < 12) return undefined;
  // JPEG: SOI + marker, and EOI at the end.
  if (
    data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff &&
    data[data.length - 2] === 0xff && data[data.length - 1] === 0xd9
  ) {
    return 'image/jpeg';
  }
  // PNG: 8-byte signature and an IEND chunk at the end.
  const pngSignature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (
    pngSignature.every((byte, index) => data[index] === byte) &&
    data.subarray(data.length - 12).includes(Buffer.from('IEND', 'ascii'))
  ) {
    return 'image/png';
  }
  // WebP: RIFF container whose declared size matches the body, WEBP form.
  if (
    data.subarray(0, 4).toString('ascii') === 'RIFF' &&
    data.subarray(8, 12).toString('ascii') === 'WEBP' &&
    data.readUInt32LE(4) === data.length - 8
  ) {
    return 'image/webp';
  }
  return undefined;
}

class ApiError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

class FixedWindowRateLimiter {
  private readonly buckets = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
  ) {}

  consume(key: string): boolean {
    const now = Date.now();
    if (this.buckets.size > 10_000) {
      for (const [bucketKey, bucket] of this.buckets) {
        if (bucket.resetAt <= now) this.buckets.delete(bucketKey);
      }
    }
    const bucket = this.buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      this.buckets.set(key, { count: 1, resetAt: now + this.windowMs });
      return true;
    }
    bucket.count += 1;
    return bucket.count <= this.max;
  }
}

interface PresenceSocket {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  on(event: 'message', listener: (data: Buffer | string) => void): void;
  on(event: 'close', listener: () => void): void;
  on(event: 'error', listener: (error?: unknown) => void): void;
}

type PresenceLogEvent = {
  event: string;
  level: 'info' | 'warn' | 'error';
  message: string;
  userId?: string;
  online: number;
  error?: unknown;
};

class PresenceHub {
  private readonly users = new Map<string, { user: User; sockets: Set<PresenceSocket> }>();

  constructor(private readonly onLog?: (event: PresenceLogEvent) => void) {}

  get onlineCount(): number {
    return this.users.size;
  }

  private send(socket: PresenceSocket, event: unknown): void {
    if (socket.readyState === 1) socket.send(JSON.stringify(event));
  }

  private broadcast(event: unknown, exceptUserId?: string): void {
    for (const [userId, entry] of this.users) {
      if (userId === exceptUserId) continue;
      for (const socket of entry.sockets) this.send(socket, event);
    }
  }

  /** Tell everyone (including the user) that a public profile field changed. */
  updateUser(user: User): void {
    const entry = this.users.get(user.id);
    if (entry) entry.user = user;
    this.broadcast({ type: 'presence.updated', user: publicPresenceUser(user), online: this.users.size });
  }

  broadcastToUsers(userIds: Iterable<string>, event: unknown): void {
    for (const userId of new Set(userIds)) {
      const entry = this.users.get(userId);
      if (!entry) continue;
      for (const socket of entry.sockets) this.send(socket, event);
    }
  }

  connect(user: User, socket: PresenceSocket): void {
    const existing = this.users.get(user.id);
    const isFirstSocket = !existing;
    if (existing) {
      existing.user = user;
      existing.sockets.add(socket);
    } else {
      this.users.set(user.id, { user, sockets: new Set([socket]) });
    }

    this.send(socket, {
      type: 'presence.snapshot',
      users: Array.from(this.users.values(), (entry) => publicPresenceUser(entry.user)),
      online: this.users.size,
    });
    if (isFirstSocket) {
      this.broadcast(
        { type: 'presence.joined', user: publicPresenceUser(user), online: this.users.size },
        user.id,
      );
    }
    this.onLog?.({
      event: 'websocket.connected',
      level: 'info',
      message: 'websocket connected',
      userId: user.id,
      online: this.users.size,
    });

    socket.on('message', (data) => {
      let message: unknown;
      try {
        message = JSON.parse(data.toString());
      } catch {
        this.onLog?.({
          event: 'websocket.invalid_message',
          level: 'warn',
          message: 'websocket message was not valid JSON',
          userId: user.id,
          online: this.users.size,
        });
        this.send(socket, { type: 'error', error: 'invalid_json' });
        return;
      }
      if (
        typeof message === 'object' &&
        message !== null &&
        'type' in message &&
        message.type === 'ping'
      ) {
        this.send(socket, { type: 'pong', at: new Date().toISOString() });
      } else {
        this.send(socket, { type: 'error', error: 'unsupported_message' });
      }
    });

    let closed = false;
    const disconnect = (error?: unknown) => {
      if (closed) return;
      closed = true;
      const entry = this.users.get(user.id);
      if (entry) {
        entry.sockets.delete(socket);
        if (entry.sockets.size === 0) {
          this.users.delete(user.id);
          this.broadcast({
            type: 'presence.left',
            user: publicPresenceUser(user),
            online: this.users.size,
          });
        }
      }
      this.onLog?.({
        event: error ? 'websocket.error' : 'websocket.disconnected',
        level: error ? 'error' : 'info',
        message: error ? 'websocket connection error' : 'websocket disconnected',
        userId: user.id,
        online: this.users.size,
        error,
      });
    };
    socket.on('close', () => disconnect());
    socket.on('error', (error: unknown) => disconnect(error));
  }
}

export interface BuildAppOptions {
  config: AppConfig;
  repository?: Repository;
  logger?: boolean;
  smartLogger?: SmartLogger;
}

function routeTemplate(request: FastifyRequest): string {
  const route = request.routeOptions?.url;
  if (route) return route;
  const pathname = request.url.split('?')[0] ?? request.url;
  return pathname
    .replace(/^\/api\/invites\/[^/]+/, '/api/invites/:code')
    .replace(/^\/api\/users\/[^/]+\/avatar$/, '/api/users/:id/avatar');
}

function safeRequestId(value: string | string[] | undefined): string {
  const candidate = Array.isArray(value) ? value[0] : value;
  return candidate && /^[A-Za-z0-9._:-]{8,128}$/.test(candidate) ? candidate : randomUUID();
}

function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw new ApiError(400, 'validation_error', result.error.issues[0]?.message ?? 'invalid input');
  }
  return result.data;
}

function requireUser(request: FastifyRequest): User {
  if (!request.currentUser) throw new ApiError(401, 'unauthorized', 'authentication required');
  return request.currentUser;
}

export async function buildApp(options: BuildAppOptions): Promise<FastifyInstance> {
  const repository = options.repository ?? new SqliteRepository(options.config.databasePath);
  const smartLogger =
    options.smartLogger ??
    new SmartLogger({
      level: options.config.logLevel,
      filePath: options.config.logFile,
      maxBytes: options.config.logMaxBytes,
      maxFiles: options.config.logMaxFiles,
      stdout: options.config.logToStdout ?? options.logger ?? false,
    });
  const presence = new PresenceHub((entry) => {
    smartLogger.log(entry.level, entry.event, entry.message, {
      route: '/ws',
      error: entry.error,
      context: { userId: entry.userId, online: entry.online },
    });
  });
  const authLimiter = new FixedWindowRateLimiter(
    options.config.authRateLimitMax,
    options.config.authRateLimitWindowMs,
  );
  const avatarLimiter = new FixedWindowRateLimiter(30, 60 * 60 * 1000);
  // Chat is lively but not a flood channel: 30 messages a minute per user.
  const messageLimiter = new FixedWindowRateLimiter(30, 60 * 1000);
  // Management actions are deliberate clicks, not a flood channel.
  const managementLimiter = new FixedWindowRateLimiter(60, 60 * 1000);
  const passwordLimiter = new FixedWindowRateLimiter(10, 15 * 60 * 1000);

  const app = Fastify({
    logger: false,
    trustProxy: false,
    genReqId: (request) => safeRequestId(request.headers['x-request-id']),
  });
  app.decorate('smartLogger', smartLogger);
  app.decorateRequest('currentUser', undefined);
  app.decorateRequest('logStartedAt', undefined);
  app.decorateRequest('logErrorCode', undefined);
  app.decorateRequest('logEvent', undefined);
  app.decorateRequest('logError', undefined);

  app.addHook('onRequest', async (request, reply) => {
    request.logStartedAt = Date.now();
    reply.header('x-request-id', request.id);
  });

  app.addHook('onResponse', async (request, reply) => {
    const status = reply.statusCode;
    const route = routeTemplate(request);
    const isAuthRoute = route.startsWith('/api/auth/');
    const isVoiceRoute = route.startsWith('/api/voice/');
    const level = status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info';
    const event =
      request.logEvent ??
      (status < 400
        ? 'request.completed'
        : isAuthRoute && (status === 401 || status === 429)
          ? 'auth.failed'
          : isVoiceRoute
            ? 'voice.token_failed'
            : status >= 500
              ? 'request.unhandled_error'
              : 'request.rejected');
    smartLogger.log(
      level,
      event,
      status >= 400 ? 'request failed' : 'request completed',
      {
        requestId: String(request.id),
        method: request.method,
        route,
        status,
        durationMs: Math.max(0, Date.now() - (request.logStartedAt ?? Date.now())),
        errorCode: request.logErrorCode,
        error: request.logError,
        context: request.currentUser ? { userId: request.currentUser.id } : undefined,
      },
    );
  });

  await app.register(cors, {
    origin(origin, callback) {
      if (!origin || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) {
        callback(null, true);
      } else {
        callback(null, false);
      }
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['authorization', 'content-type', 'x-request-id', 'if-none-match'],
    exposedHeaders: ['x-request-id', 'etag'],
  });
  await app.register(websocket);

  // Invite, join and voice-token calls legitimately have no JSON body.
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_request, body, done) => {
    if (typeof body !== 'string' || body.trim() === '') {
      done(null, {});
      return;
    }
    try {
      done(null, JSON.parse(body));
    } catch {
      const error = new Error('invalid JSON body') as Error & { statusCode: number };
      error.statusCode = 400;
      done(error);
    }
  });

  // Avatar upload is a raw binary body. The bytes are validated by magic
  // bytes in the route; the declared type is only cross-checked.
  for (const contentType of ['image/jpeg', 'image/png', 'image/webp', 'application/octet-stream']) {
    app.addContentTypeParser(contentType, { parseAs: 'buffer' }, (_request, body, done) => {
      done(null, body);
    });
  }

  app.addHook('onReady', async () => {
    smartLogger.info('app.started', 'SohBat API started', {
      context: { voiceConfigured: Boolean(options.config.livekit) },
    });
  });

  app.addHook('onClose', async () => {
    smartLogger.info('app.shutdown', 'SohBat API shutting down');
    await repository.close();
    await smartLogger.close();
  });

  app.setErrorHandler((error, request, reply) => {
    const requestId = String(request.id);
    if (error instanceof ApiError) {
      request.logErrorCode = error.code;
      return reply
        .status(error.statusCode)
        .send({ error: error.code, message: error.message, requestId });
    }
    const statusCode =
      typeof error === 'object' && error !== null && 'statusCode' in error
        ? Number(error.statusCode)
        : 500;
    if (statusCode === 413 && routeTemplate(request) === '/api/me/avatar') {
      request.logErrorCode = 'avatar_too_large';
      request.logEvent = 'avatar.rejected';
      return reply.status(413).send({
        error: 'avatar_too_large',
        message: `avatar must be at most ${AVATAR_MAX_BYTES} bytes`,
        requestId,
      });
    }
    if (statusCode >= 400 && statusCode < 500) {
      request.logErrorCode = 'bad_request';
      return reply.status(statusCode).send({
        error: 'bad_request',
        message: error instanceof Error ? error.message : 'bad request',
        requestId,
      });
    }
    request.logErrorCode = 'internal_error';
    request.logEvent = 'request.unhandled_error';
    request.logError = error;
    return reply
      .status(500)
      .send({ error: 'internal_error', message: 'internal server error', requestId });
  });

  const webDistPath = options.config.webDistPath
    ? path.resolve(options.config.webDistPath)
    : undefined;
  const mimeTypes: Record<string, string> = {
    '.css': 'text/css; charset=utf-8',
    '.html': 'text/html; charset=utf-8',
    '.ico': 'image/x-icon',
    '.jpg': 'image/jpeg',
    '.js': 'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.webmanifest': 'application/manifest+json',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
  };

  app.setNotFoundHandler(async (request, reply) => {
    const pathname = decodeURIComponent(request.url.split('?')[0] ?? '/');
    const isApiPath =
      pathname === '/health' || pathname === '/ws' || pathname.startsWith('/api/');
    if (webDistPath && request.method === 'GET' && !isApiPath) {
      const requested = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const candidate = path.resolve(webDistPath, requested);
      const insideDist =
        candidate === webDistPath || candidate.startsWith(`${webDistPath}${path.sep}`);
      const filePath = insideDist ? candidate : path.join(webDistPath, 'index.html');
      try {
        const info = await stat(filePath);
        if (info.isFile()) {
          const ext = path.extname(filePath).toLowerCase();
          reply.header('content-type', mimeTypes[ext] ?? 'application/octet-stream');
          reply.header(
            'cache-control',
            ext === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable',
          );
          return reply.send(createReadStream(filePath));
        }
      } catch {
        // SPA routes fall through to index.html below.
      }
      const indexPath = path.join(webDistPath, 'index.html');
      try {
        await stat(indexPath);
        reply.header('content-type', mimeTypes['.html']);
        reply.header('cache-control', 'no-cache');
        return reply.send(createReadStream(indexPath));
      } catch {
        // Missing web build: keep the JSON 404 contract.
      }
    }
    request.logErrorCode = 'not_found';
    return reply
      .status(404)
      .send({ error: 'not_found', message: 'route not found', requestId: String(request.id) });
  });

  const authenticate = async (request: FastifyRequest): Promise<void> => {
    const authorization = request.headers.authorization;
    if (!authorization?.startsWith('Bearer ')) {
      throw new ApiError(401, 'unauthorized', 'bearer token required');
    }
    const token = authorization.slice('Bearer '.length).trim();
    if (!token) throw new ApiError(401, 'unauthorized', 'bearer token required');
    const user = await repository.findUserBySessionTokenHash(hashToken(token), new Date().toISOString());
    if (!user) throw new ApiError(401, 'unauthorized', 'invalid or expired session');
    request.currentUser = user;
  };

  const issueSession = async (user: User): Promise<string> => {
    const token = createOpaqueToken();
    const now = new Date();
    await repository.createSession({
      id: randomUUID(),
      userId: user.id,
      tokenHash: hashToken(token),
      expiresAt: new Date(now.getTime() + SESSION_TTL_MS).toISOString(),
      createdAt: now.toISOString(),
    });
    return token;
  };

  const consumeAuthAttempt = (request: FastifyRequest, username: string): void => {
    const key = `${request.ip}:${username.toLowerCase()}`;
    if (!authLimiter.consume(key)) {
      throw new ApiError(429, 'rate_limited', 'too many authentication attempts');
    }
  };

  const requireAdmin = (request: FastifyRequest): User => {
    const user = requireUser(request);
    if (user.role !== 'admin') {
      throw new ApiError(403, 'admin_required', 'فقط ادمین می‌تواند این کار را انجام دهد.');
    }
    return user;
  };

  const requireMembership = async (communityId: string, userId: string) => {
    const community = await repository.findCommunityById(communityId);
    if (!community) throw new ApiError(404, 'community_not_found', 'community not found');
    const role = await repository.getMembershipRole(communityId, userId);
    if (!role) throw new ApiError(403, 'forbidden', 'community membership required');
    return { community, role };
  };

  const consumeManagement = (request: FastifyRequest): User => {
    const user = requireUser(request);
    if (!managementLimiter.consume(user.id)) {
      throw new ApiError(429, 'rate_limited', 'درخواست‌های زیادی پشت سر هم آمد؛ کمی صبر کن.');
    }
    return user;
  };

  /** Server admin always has every permission and cannot be limited. */
  const permissionsOf = async (
    communityId: string, user: User,
  ): Promise<MemberPermissions | undefined> =>
    user.role === 'admin'
      ? ALL_PERMISSIONS
      : repository.getPermissions(communityId, user.id);

  const requirePermission = async (
    communityId: string, user: User, key: keyof MemberPermissions, message: string,
  ): Promise<MemberPermissions> => {
    const permissions = await permissionsOf(communityId, user);
    if (!permissions) throw new ApiError(403, 'forbidden', 'عضو این جمع نیستی.');
    if (!permissions[key]) throw new ApiError(403, 'permission_denied', message);
    return permissions;
  };

  const logManagement = (
    request: FastifyRequest, event: string, context: Record<string, unknown>,
  ): void => {
    request.logEvent = event;
    smartLogger.info(event, event, {
      requestId: String(request.id),
      method: request.method,
      route: routeTemplate(request),
      context,
    });
  };

  app.get('/health', async () => ({ ok: true, service: 'sohbat-api', version: VERSION }));

  app.post('/api/auth/register', async (request, reply) => {
    const input = parseBody(registerSchema, request.body);
    consumeAuthAttempt(request, input.username);
    const username = input.username.toLowerCase();
    const passwordHash = await hashPassword(input.password);
    let user: User;
    try {
      user = await repository.createUser({
        id: randomUUID(),
        username,
        displayName: input.displayName,
        passwordHash,
        createdAt: new Date().toISOString(),
      });
    } catch (error) {
      if (error instanceof Error && error.message.includes('UNIQUE constraint failed')) {
        throw new ApiError(409, 'username_taken', 'username is already taken');
      }
      throw error;
    }
    return reply.status(201).send({ token: await issueSession(user), user });
  });

  app.post('/api/auth/login', async (request) => {
    const input = parseBody(loginSchema, request.body);
    consumeAuthAttempt(request, input.username);
    const stored = await repository.findUserByUsername(input.username.toLowerCase());
    if (!stored) {
      await verifyMissingUserPassword(input.password);
      throw new ApiError(401, 'invalid_credentials', 'invalid username or password');
    }
    if (!(await verifyPassword(stored.passwordHash, input.password))) {
      throw new ApiError(401, 'invalid_credentials', 'invalid username or password');
    }
    const { passwordHash: _passwordHash, ...user } = stored;
    return { token: await issueSession(user), user };
  });

  app.get('/api/me', { preHandler: authenticate }, async (request) => ({
    user: requireUser(request),
  }));

  app.patch('/api/me', { preHandler: authenticate }, async (request) => {
    const user = consumeManagement(request);
    const input = parseBody(displayNameSchema, request.body);
    const updated = await repository.updateDisplayName(user.id, input.displayName);
    if (!updated) throw new ApiError(404, 'user_not_found', 'کاربر پیدا نشد.');
    request.currentUser = updated;
    logManagement(request, 'profile.updated', { userId: user.id });
    presence.updateUser(updated);
    return { user: updated };
  });

  app.post('/api/me/password', { preHandler: authenticate }, async (request) => {
    const user = requireUser(request);
    if (!passwordLimiter.consume(user.id)) {
      throw new ApiError(429, 'rate_limited', 'تلاش‌های زیادی برای تغییر رمز آمد؛ کمی صبر کن.');
    }
    const input = parseBody(passwordChangeSchema, request.body);
    const stored = await repository.findStoredUserById(user.id);
    if (!stored || !(await verifyPassword(stored.passwordHash, input.currentPassword))) {
      request.logEvent = 'password.change_failed';
      throw new ApiError(401, 'invalid_credentials', 'رمز فعلی اشتباه است.');
    }
    const token = (request.headers.authorization ?? '').slice('Bearer '.length).trim();
    const changed = await repository.changePassword(
      user.id, await hashPassword(input.newPassword), hashToken(token),
    );
    if (!changed) throw new ApiError(404, 'user_not_found', 'کاربر پیدا نشد.');
    // Neither password ever enters the log; only the fact of the change.
    logManagement(request, 'password.changed', { userId: user.id });
    return { ok: true };
  });

  app.put(
    '/api/me/avatar',
    { preHandler: authenticate, bodyLimit: AVATAR_MAX_BYTES },
    async (request) => {
      const user = requireUser(request);
      if (!avatarLimiter.consume(user.id)) {
        request.logEvent = 'avatar.rejected';
        throw new ApiError(429, 'rate_limited', 'too many avatar uploads');
      }
      const data = request.body;
      if (!Buffer.isBuffer(data) || data.length === 0) {
        request.logEvent = 'avatar.rejected';
        throw new ApiError(400, 'invalid_avatar', 'avatar image body is required');
      }
      if (data.length > AVATAR_MAX_BYTES) {
        request.logEvent = 'avatar.rejected';
        throw new ApiError(413, 'avatar_too_large', `avatar must be at most ${AVATAR_MAX_BYTES} bytes`);
      }
      const contentType = detectAvatarType(data);
      const declared = (request.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase();
      if (!contentType || (declared && declared !== 'application/octet-stream' && declared !== contentType)) {
        request.logEvent = 'avatar.rejected';
        throw new ApiError(400, 'invalid_avatar', 'avatar must be a JPEG, PNG or WebP image');
      }
      const etag = `"${createHash('sha256').update(data).digest('hex')}"`;
      const updated = await repository.setAvatar({
        userId: user.id,
        contentType,
        data,
        etag,
        updatedAt: new Date().toISOString(),
      });
      if (!updated) throw new ApiError(404, 'user_not_found', 'کاربر پیدا نشد.');
      request.currentUser = updated;
      request.logEvent = 'avatar.updated';
      smartLogger.info('avatar.updated', 'avatar updated', {
        requestId: String(request.id),
        method: request.method,
        route: '/api/me/avatar',
        context: { userId: user.id, contentType, byteSize: data.length, avatarVersion: updated.avatarVersion },
      });
      presence.updateUser(updated);
      return {
        user: updated,
        avatar: {
          hasAvatar: true,
          avatarVersion: updated.avatarVersion,
          contentType,
          byteSize: data.length,
        },
      };
    },
  );

  app.delete('/api/me/avatar', { preHandler: authenticate }, async (request) => {
    const user = requireUser(request);
    const updated = await repository.deleteAvatar(user.id);
    if (!updated) throw new ApiError(404, 'user_not_found', 'کاربر پیدا نشد.');
    request.currentUser = updated;
    request.logEvent = 'avatar.deleted';
    smartLogger.info('avatar.deleted', 'avatar deleted', {
      requestId: String(request.id),
      method: request.method,
      route: '/api/me/avatar',
      context: { userId: user.id, avatarVersion: updated.avatarVersion },
    });
    presence.updateUser(updated);
    return {
      user: updated,
      avatar: { hasAvatar: false, avatarVersion: updated.avatarVersion },
    };
  });

  app.get<{ Params: { id: string } }>(
    '/api/users/:id/avatar',
    { preHandler: authenticate },
    async (request, reply) => {
      requireUser(request);
      const avatar = await repository.getAvatar(request.params.id);
      if (!avatar) {
        throw new ApiError(404, 'avatar_not_found', 'این کاربر عکس پروفایل ندارد.');
      }
      reply.header('content-type', avatar.contentType);
      reply.header('etag', avatar.etag);
      // Same URL across revisions: always revalidate, ETag makes it cheap.
      // Clients may append ?v=<avatarVersion> for their own cache key.
      reply.header('cache-control', 'private, no-cache');
      reply.header('x-content-type-options', 'nosniff');
      const ifNoneMatch = request.headers['if-none-match'];
      if (ifNoneMatch && ifNoneMatch.split(',').map((value) => value.trim()).includes(avatar.etag)) {
        return reply.status(304).send();
      }
      reply.header('content-length', String(avatar.byteSize));
      return reply.send(avatar.data);
    },
  );

  app.get('/api/communities', { preHandler: authenticate }, async (request) => ({
    communities: await repository.listCommunitiesForUser(requireUser(request).id),
  }));

  app.post('/api/communities', { preHandler: authenticate }, async (request, reply) => {
    const user = requireAdmin(request);
    const input = parseBody(communitySchema, request.body);
    const community = await repository.createCommunity({
      id: randomUUID(),
      name: input.name,
      ownerId: user.id,
      createdAt: new Date().toISOString(),
    });
    presence.broadcastToUsers([user.id], { type: 'community.created', community });
    return reply.status(201).send({ community });
  });

  app.patch<{ Params: { id: string } }>(
    '/api/communities/:id',
    { preHandler: authenticate },
    async (request) => {
      const user = requireAdmin(request);
      consumeManagement(request);
      const input = parseBody(renameCommunitySchema, request.body);
      const community = await repository.renameCommunity(request.params.id, input.name);
      if (!community) throw new ApiError(404, 'community_not_found', 'جمع پیدا نشد.');
      logManagement(request, 'community.renamed', { userId: user.id, communityId: community.id });
      presence.broadcastToUsers(await repository.listMemberIds(community.id), {
        type: 'community.updated', community,
      });
      return { community: { ...community, myPermissions: ALL_PERMISSIONS } };
    },
  );

  app.delete<{ Params: { id: string } }>(
    '/api/communities/:id',
    { preHandler: authenticate },
    async (request) => {
      const user = requireAdmin(request);
      consumeManagement(request);
      const community = await repository.findCommunityById(request.params.id);
      if (!community) throw new ApiError(404, 'community_not_found', 'جمع پیدا نشد.');
      const memberIds = await repository.listMemberIds(community.id);
      const channels = await repository.listChannels(community.id);
      const deleted = await repository.deleteCommunity(community.id);
      if (!deleted) throw new ApiError(404, 'community_not_found', 'جمع پیدا نشد.');
      logManagement(request, 'community.deleted', {
        userId: user.id, communityId: community.id, channels: channels.length,
      });
      presence.broadcastToUsers(memberIds, {
        type: 'community.deleted',
        communityId: community.id,
        channelIds: channels.map((channel) => channel.id),
      });
      return { ok: true };
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/communities/:id/members',
    { preHandler: authenticate },
    async (request) => {
      const user = requireUser(request);
      const community = await repository.findCommunityById(request.params.id);
      if (!community) throw new ApiError(404, 'community_not_found', 'جمع پیدا نشد.');
      if (user.role !== 'admin') {
        await requireMembership(community.id, user.id);
      }
      const members = await repository.listMembers(community.id);
      // Ordinary members see the roster and their own permissions; only
      // the admin gets everyone's permission switches.
      return {
        members: user.role === 'admin'
          ? members
          : members.map((member) => member.user.id === user.id
              ? member
              : { ...member, permissions: undefined }),
        myPermissions: await permissionsOf(community.id, user),
      };
    },
  );

  app.patch<{ Params: { id: string; userId: string } }>(
    '/api/communities/:id/members/:userId/permissions',
    { preHandler: authenticate },
    async (request) => {
      const user = requireAdmin(request);
      consumeManagement(request);
      const input = parseBody(permissionsSchema, request.body);
      const result = await repository.setPermissions(
        request.params.id, request.params.userId, input,
      );
      if (result === 'not_member') {
        throw new ApiError(404, 'member_not_found', 'این کاربر عضو این جمع نیست.');
      }
      if (result === 'admin_protected') {
        throw new ApiError(403, 'admin_protected', 'مجوزهای ادمین سرور قابل محدود کردن نیست.');
      }
      logManagement(request, 'member.permissions_changed', {
        userId: user.id, communityId: request.params.id, targetUserId: request.params.userId,
      });
      presence.broadcastToUsers([request.params.userId], {
        type: 'member.permissions_changed',
        communityId: request.params.id,
        permissions: input,
      });
      return { permissions: input };
    },
  );

  app.delete<{ Params: { id: string; userId: string } }>(
    '/api/communities/:id/members/:userId',
    { preHandler: authenticate },
    async (request) => {
      const user = requireAdmin(request);
      consumeManagement(request);
      const community = await repository.findCommunityById(request.params.id);
      if (!community) throw new ApiError(404, 'community_not_found', 'جمع پیدا نشد.');
      const result = await repository.removeMember(community.id, request.params.userId);
      if (result === 'not_member') {
        throw new ApiError(404, 'member_not_found', 'این کاربر عضو این جمع نیست.');
      }
      if (result === 'admin_protected') {
        throw new ApiError(403, 'admin_protected', 'ادمین سرور از جمع حذف نمی‌شود.');
      }
      logManagement(request, 'member.removed', {
        userId: user.id, communityId: community.id, targetUserId: request.params.userId,
      });
      presence.broadcastToUsers([request.params.userId], {
        type: 'member.removed', communityId: community.id,
      });
      return { ok: true };
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/communities/:id/leave',
    { preHandler: authenticate },
    async (request) => {
      const user = consumeManagement(request);
      const community = await repository.findCommunityById(request.params.id);
      if (!community) throw new ApiError(404, 'community_not_found', 'جمع پیدا نشد.');
      const result = await repository.leaveCommunity(community.id, user.id);
      if (result === 'not_member') {
        throw new ApiError(403, 'forbidden', 'عضو این جمع نیستی.');
      }
      if (result === 'last_member') {
        throw new ApiError(
          409, 'last_member',
          user.role === 'admin'
            ? 'تو تنها عضو این جمع هستی؛ برای بستنش خود جمع را حذف کن.'
            : 'تو تنها عضو این جمع هستی و نمی‌توانی ترکش کنی.',
        );
      }
      logManagement(request, 'member.left', { userId: user.id, communityId: community.id });
      return { ok: true };
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/communities/:id/invites',
    { preHandler: authenticate },
    async (request) => {
      const user = requireAdmin(request);
      const community = await repository.findCommunityById(request.params.id);
      if (!community) throw new ApiError(404, 'community_not_found', 'جمع پیدا نشد.');
      return { invites: await repository.listInvites(community.id, new Date().toISOString()) };
    },
  );

  app.delete<{ Params: { id: string; inviteId: string } }>(
    '/api/communities/:id/invites/:inviteId',
    { preHandler: authenticate },
    async (request) => {
      const user = requireAdmin(request);
      consumeManagement(request);
      const deleted = await repository.deleteInvite(request.params.id, request.params.inviteId);
      if (!deleted) throw new ApiError(404, 'invite_not_found', 'دعوت پیدا نشد.');
      logManagement(request, 'invite.revoked', {
        userId: user.id, communityId: request.params.id, inviteId: request.params.inviteId,
      });
      return { ok: true };
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/communities/:id/channels',
    { preHandler: authenticate },
    async (request) => {
      const user = requireUser(request);
      if (user.role !== 'admin') await requireMembership(request.params.id, user.id);
      else if (!(await repository.findCommunityById(request.params.id))) {
        throw new ApiError(404, 'community_not_found', 'جمع پیدا نشد.');
      }
      return { channels: await repository.listChannels(request.params.id) };
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/communities/:id/channels',
    { preHandler: authenticate },
    async (request, reply) => {
      const user = consumeManagement(request);
      const community = await repository.findCommunityById(request.params.id);
      if (!community) throw new ApiError(404, 'community_not_found', 'community not found');
      await requirePermission(
        community.id, user, 'manageChannels', 'مجوز مدیریت کانال‌ها را نداری.',
      );
      const input = parseBody(channelSchema, request.body);
      const channel = await repository.createChannel({
        id: randomUUID(),
        communityId: request.params.id,
        name: input.name,
        type: input.type,
        createdAt: new Date().toISOString(),
      });
      presence.broadcastToUsers(await repository.listMemberIds(request.params.id), {
        type: 'channel.created',
        channel,
      });
      return reply.status(201).send({ channel });
    },
  );

  app.patch<{ Params: { channelId: string } }>(
    '/api/channels/:channelId',
    { preHandler: authenticate },
    async (request) => {
      const user = consumeManagement(request);
      const existing = await repository.findChannelById(request.params.channelId);
      if (!existing) throw new ApiError(404, 'channel_not_found', 'کانال پیدا نشد.');
      await requirePermission(
        existing.communityId, user, 'manageChannels', 'مجوز مدیریت کانال‌ها را نداری.',
      );
      const input = parseBody(renameChannelSchema, request.body);
      const channel = await repository.renameChannel(existing.id, input.name);
      if (!channel) throw new ApiError(404, 'channel_not_found', 'کانال پیدا نشد.');
      logManagement(request, 'channel.renamed', {
        userId: user.id, communityId: channel.communityId, channelId: channel.id,
      });
      presence.broadcastToUsers(await repository.listMemberIds(channel.communityId), {
        type: 'channel.updated', channel,
      });
      return { channel };
    },
  );

  app.delete<{ Params: { channelId: string } }>(
    '/api/channels/:channelId',
    { preHandler: authenticate },
    async (request) => {
      const user = consumeManagement(request);
      const existing = await repository.findChannelById(request.params.channelId);
      if (!existing) throw new ApiError(404, 'channel_not_found', 'کانال پیدا نشد.');
      await requirePermission(
        existing.communityId, user, 'manageChannels', 'مجوز مدیریت کانال‌ها را نداری.',
      );
      const memberIds = await repository.listMemberIds(existing.communityId);
      const deleted = await repository.deleteChannel(existing.id);
      if (!deleted) throw new ApiError(404, 'channel_not_found', 'کانال پیدا نشد.');
      logManagement(request, 'channel.deleted', {
        userId: user.id, communityId: existing.communityId, channelId: existing.id,
      });
      presence.broadcastToUsers(memberIds, {
        type: 'channel.deleted',
        channelId: existing.id,
        communityId: existing.communityId,
      });
      return { ok: true };
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/communities/:id/invites',
    { preHandler: authenticate },
    async (request, reply) => {
      const user = consumeManagement(request);
      const community = await repository.findCommunityById(request.params.id);
      if (!community) throw new ApiError(404, 'community_not_found', 'community not found');
      await requirePermission(
        community.id, user, 'createInvites', 'مجوز ساخت دعوت را نداری.',
      );
      const code = createInviteCode();
      const now = new Date();
      const expiresAt = new Date(now.getTime() + INVITE_TTL_MS).toISOString();
      await repository.createInvite({
        id: randomUUID(),
        communityId: request.params.id,
        codeHash: hashToken(code),
        expiresAt,
        createdAt: now.toISOString(),
      });
      return reply.status(201).send({
        invite: { code, communityId: request.params.id, expiresAt },
      });
    },
  );

  app.post<{ Params: { code: string } }>(
    '/api/invites/:code/join',
    { preHandler: authenticate },
    async (request) => {
      const user = requireUser(request);
      const code = request.params.code.trim().toUpperCase();
      const invite = await repository.findInviteByCodeHash(hashToken(code));
      if (!invite) throw new ApiError(404, 'invite_not_found', 'invite not found');
      if (invite.expiresAt <= new Date().toISOString()) {
        throw new ApiError(410, 'invite_expired', 'invite has expired');
      }
      await repository.addMember(invite.communityId, user.id, 'member', new Date().toISOString());
      const community = await repository.findCommunityById(invite.communityId);
      if (!community) throw new ApiError(404, 'community_not_found', 'community not found');
      return {
        community: {
          ...community,
          myPermissions: await permissionsOf(community.id, user),
        },
      };
    },
  );

  /**
   * Text-channel chat. Access is membership of the channel's community;
   * a server admin may also read and write (they manage every community,
   * including ones they never joined). The message body is never logged.
   */
  const requireTextChannelAccess = async (channelId: string, user: User) => {
    const channel = await repository.findChannelById(channelId);
    if (!channel) throw new ApiError(404, 'channel_not_found', 'channel not found');
    if (channel.type !== 'text') {
      throw new ApiError(400, 'not_text_channel', 'channel is not a text channel');
    }
    if (user.role !== 'admin') {
      await requireMembership(channel.communityId, user.id);
    }
    return channel;
  };

  const parseSeqCursor = (value: string | undefined, name: string): number | undefined => {
    if (value === undefined) return undefined;
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < 0) {
      throw new ApiError(400, 'validation_error', `${name} must be a non-negative integer`);
    }
    return parsed;
  };

  app.get<{
    Params: { channelId: string };
    Querystring: { limit?: string; before?: string; after?: string };
  }>(
    '/api/channels/:channelId/messages',
    { preHandler: authenticate },
    async (request) => {
      const user = requireUser(request);
      const channel = await requireTextChannelAccess(request.params.channelId, user);
      const parsedLimit = request.query.limit === undefined ? 50 : Number(request.query.limit);
      if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 100) {
        throw new ApiError(400, 'validation_error', 'limit must be an integer between 1 and 100');
      }
      const beforeSeq = parseSeqCursor(request.query.before, 'before');
      const afterSeq = parseSeqCursor(request.query.after, 'after');
      if (beforeSeq !== undefined && afterSeq !== undefined) {
        throw new ApiError(400, 'validation_error', 'use either before or after, not both');
      }
      const messages = await repository.listMessages(channel.id, {
        limit: parsedLimit,
        beforeSeq,
        afterSeq,
      });
      return { messages };
    },
  );

  app.post<{ Params: { channelId: string } }>(
    '/api/channels/:channelId/messages',
    { preHandler: authenticate },
    async (request, reply) => {
      const user = requireUser(request);
      const channel = await requireTextChannelAccess(request.params.channelId, user);
      await requirePermission(
        channel.communityId, user, 'sendMessages', 'مجوز ارسال پیام در این جمع را نداری.',
      );
      const input = parseBody(messageSchema, request.body);
      if (!messageLimiter.consume(user.id)) {
        request.logEvent = 'message.rejected';
        throw new ApiError(429, 'rate_limited', 'پیام‌های زیادی پشت سر هم فرستادی؛ کمی صبر کن.');
      }
      const message = await repository.createMessage({
        id: randomUUID(),
        channelId: channel.id,
        authorId: user.id,
        body: input.body,
        createdAt: new Date().toISOString(),
      });
      request.logEvent = 'message.created';
      smartLogger.info('message.created', 'chat message created', {
        requestId: String(request.id),
        method: request.method,
        route: '/api/channels/:channelId/messages',
        // Length only: message text never enters the log.
        context: { userId: user.id, channelId: channel.id, chars: input.body.length },
      });
      const memberIds = await repository.listMemberIds(channel.communityId);
      presence.broadcastToUsers([...memberIds, user.id], {
        type: 'message.created',
        message,
      });
      return reply.status(201).send({ message });
    },
  );

  app.patch<{ Params: { channelId: string; messageId: string } }>(
    '/api/channels/:channelId/messages/:messageId',
    { preHandler: authenticate },
    async (request) => {
      const user = consumeManagement(request);
      const channel = await requireTextChannelAccess(request.params.channelId, user);
      const existing = await repository.findMessageById(request.params.messageId);
      if (!existing || existing.channelId !== channel.id) {
        throw new ApiError(404, 'message_not_found', 'پیام پیدا نشد.');
      }
      // Only the author edits, not even the admin: editing someone else's
      // words under their name is never a moderation action.
      if (existing.author.id !== user.id) {
        throw new ApiError(403, 'forbidden', 'فقط پیام خودت را می‌توانی ویرایش کنی.');
      }
      const input = parseBody(messageSchema, request.body);
      const message = await repository.updateMessage(
        existing.id, input.body, new Date().toISOString(),
      );
      if (!message) throw new ApiError(404, 'message_not_found', 'پیام پیدا نشد.');
      logManagement(request, 'message.edited', {
        userId: user.id, channelId: channel.id, chars: input.body.length,
      });
      presence.broadcastToUsers(await repository.listMemberIds(channel.communityId), {
        type: 'message.updated', message,
      });
      return { message };
    },
  );

  app.delete<{ Params: { channelId: string; messageId: string } }>(
    '/api/channels/:channelId/messages/:messageId',
    { preHandler: authenticate },
    async (request) => {
      const user = consumeManagement(request);
      const channel = await requireTextChannelAccess(request.params.channelId, user);
      const existing = await repository.findMessageById(request.params.messageId);
      if (!existing || existing.channelId !== channel.id) {
        throw new ApiError(404, 'message_not_found', 'پیام پیدا نشد.');
      }
      if (existing.author.id !== user.id) {
        await requirePermission(
          channel.communityId, user, 'deleteOthersMessages',
          'مجوز حذف پیام دیگران را نداری.',
        );
      }
      const deleted = await repository.deleteMessage(existing.id);
      if (!deleted) throw new ApiError(404, 'message_not_found', 'پیام پیدا نشد.');
      logManagement(request, 'message.deleted', {
        userId: user.id, channelId: channel.id, own: existing.author.id === user.id,
      });
      presence.broadcastToUsers(await repository.listMemberIds(channel.communityId), {
        type: 'message.deleted', channelId: channel.id, messageId: existing.id,
      });
      return { ok: true };
    },
  );

  app.post<{ Params: { channelId: string } }>(
    '/api/voice/:channelId/token',
    { preHandler: authenticate },
    async (request, reply: FastifyReply) => {
      const user = requireUser(request);
      const channel = await repository.findChannelById(request.params.channelId);
      if (!channel) throw new ApiError(404, 'channel_not_found', 'channel not found');
      if (channel.type !== 'voice') {
        throw new ApiError(400, 'not_voice_channel', 'channel is not a voice channel');
      }
      const permissions = await requirePermission(
        channel.communityId, user, 'joinVoice', 'مجوز ورود به کانال صوتی را نداری.',
      );
      if (!options.config.livekit) {
        request.logErrorCode = 'voice_not_configured';
        request.logEvent = 'voice.not_configured';
        return reply
          .status(503)
          .send({ error: 'voice_not_configured', requestId: String(request.id) });
      }
      const room = `community-${channel.communityId}-channel-${channel.id}`;
      try {
        return {
          url: options.config.livekit.url,
          token: mintLiveKitToken(
            options.config.livekit, user, room, 10 * 60, permissions.speak,
          ),
          room,
          canSpeak: permissions.speak,
        };
      } catch (error) {
        request.logEvent = 'voice.token_failed';
        request.logError = error;
        throw new ApiError(500, 'voice_token_failed', 'voice token could not be created');
      }
    },
  );

  app.get('/api/admin/overview', { preHandler: authenticate }, async (request) => {
    requireAdmin(request);
    return { ...(await repository.counts()), online: presence.onlineCount };
  });

  app.get('/api/admin/users', { preHandler: authenticate }, async (request) => {
    requireAdmin(request);
    return { users: await repository.listUsers() };
  });

  app.patch<{ Params: { id: string } }>(
    '/api/admin/users/:id/role',
    { preHandler: authenticate },
    async (request) => {
      requireAdmin(request);
      const input = parseBody(userRoleSchema, request.body);
      const result = await repository.setUserRole(request.params.id, input.role);
      if (result === 'not_found') throw new ApiError(404, 'user_not_found', 'کاربر پیدا نشد.');
      if (result === 'last_admin') {
        throw new ApiError(409, 'last_admin', 'آخرین ادمین را نمی‌شود به کاربر عادی تبدیل کرد.');
      }
      return { user: result };
    },
  );

  app.get<{ Querystring: { limit?: string } }>(
    '/api/admin/errors',
    { preHandler: authenticate },
    async (request) => {
      requireAdmin(request);
      const parsedLimit = request.query.limit === undefined ? 50 : Number(request.query.limit);
      if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 200) {
        throw new ApiError(400, 'validation_error', 'limit must be an integer between 1 and 200');
      }
      return {
        errors: smartLogger.recentErrors(parsedLimit),
        generatedAt: new Date().toISOString(),
      };
    },
  );

  app.get<{ Querystring: { token?: string } }>('/ws', { websocket: true }, async (socket, request) => {
    const token = request.query.token?.trim();
    const user = token
      ? await repository.findUserBySessionTokenHash(hashToken(token), new Date().toISOString())
      : undefined;
    if (!user) {
      request.logErrorCode = 'unauthorized';
      request.logEvent = 'websocket.unauthorized';
      smartLogger.warn('websocket.unauthorized', 'websocket authentication failed', {
        requestId: String(request.id),
        method: request.method,
        route: '/ws',
        status: 401,
        errorCode: 'unauthorized',
        context: { online: presence.onlineCount },
      });
      socket.close(4401, 'unauthorized');
      return;
    }
    presence.connect(user, socket as PresenceSocket);
  });

  return app;
}
