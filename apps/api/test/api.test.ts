import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildApp } from '../src/app.ts';
import type { AppConfig } from '../src/config.ts';
import { SqliteRepository } from '../src/repository.ts';
import { hashToken } from '../src/security.ts';

const baseConfig = (databasePath: string): AppConfig => ({
  databasePath,
  authRateLimitMax: 20,
  authRateLimitWindowMs: 60_000,
});

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

test('phase 1 account, community, invite, authorization, voice boundary and admin flow', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sohbat-api-'));
  const databasePath = join(dir, 'test.sqlite');
  const app = await buildApp({ config: baseConfig(databasePath) });

  try {
    const health = await app.inject({ method: 'GET', url: '/health' });
    assert.equal(health.statusCode, 200);
    assert.deepEqual(health.json(), { ok: true, service: 'sohbat-api', version: '0.1' });

    const unauthorized = await app.inject({ method: 'GET', url: '/api/me' });
    assert.equal(unauthorized.statusCode, 401);
    assert.equal(unauthorized.json().error, 'unauthorized');

    const ownerRegister = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'Owner', displayName: 'صاحب کامیونیتی', password: 'correct-password' },
    });
    assert.equal(ownerRegister.statusCode, 201, ownerRegister.body);
    const owner = ownerRegister.json();
    assert.equal(owner.user.username, 'owner');
    assert.equal(owner.user.role, 'admin', 'first registered user becomes admin');
    assert.ok(owner.token.length >= 32);

    const duplicate = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'owner', displayName: 'Duplicate', password: 'correct-password' },
    });
    assert.equal(duplicate.statusCode, 409);
    assert.equal(duplicate.json().error, 'username_taken');

    const badLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'owner', password: 'wrong-password' },
    });
    assert.equal(badLogin.statusCode, 401);

    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'OWNER', password: 'correct-password' },
    });
    assert.equal(login.statusCode, 200, login.body);
    const ownerToken = login.json().token as string;

    const communityResponse = await app.inject({
      method: 'POST',
      url: '/api/communities',
      headers: auth(ownerToken),
      payload: { name: 'گیمرهای صحبت' },
    });
    assert.equal(communityResponse.statusCode, 201, communityResponse.body);
    const community = communityResponse.json().community;
    assert.equal(community.memberCount, 1);
    assert.equal(community.ownerId, owner.user.id);

    const voiceResponse = await app.inject({
      method: 'POST',
      url: `/api/communities/${community.id}/channels`,
      headers: auth(ownerToken),
      payload: { name: 'ویس اصلی', type: 'voice' },
    });
    assert.equal(voiceResponse.statusCode, 201, voiceResponse.body);
    const voiceChannel = voiceResponse.json().channel;
    assert.equal(voiceChannel.position, 0);

    const textResponse = await app.inject({
      method: 'POST',
      url: `/api/communities/${community.id}/channels`,
      headers: auth(ownerToken),
      payload: { name: 'گفتگو', type: 'text' },
    });
    assert.equal(textResponse.statusCode, 201, textResponse.body);
    assert.equal(textResponse.json().channel.position, 1);

    const memberRegister = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'member', displayName: 'عضو', password: 'member-password' },
    });
    assert.equal(memberRegister.statusCode, 201, memberRegister.body);
    const member = memberRegister.json();
    assert.equal(member.user.role, 'user');

    const forbiddenChannels = await app.inject({
      method: 'GET',
      url: `/api/communities/${community.id}/channels`,
      headers: auth(member.token),
    });
    assert.equal(forbiddenChannels.statusCode, 403);

    const forbiddenVoice = await app.inject({
      method: 'POST',
      url: `/api/voice/${voiceChannel.id}/token`,
      headers: auth(member.token),
    });
    assert.equal(forbiddenVoice.statusCode, 403);

    const forbiddenAdmin = await app.inject({
      method: 'GET',
      url: '/api/admin/overview',
      headers: auth(member.token),
    });
    assert.equal(forbiddenAdmin.statusCode, 403);

    const inviteResponse = await app.inject({
      method: 'POST',
      url: `/api/communities/${community.id}/invites`,
      headers: auth(ownerToken),
    });
    assert.equal(inviteResponse.statusCode, 201, inviteResponse.body);
    const invite = inviteResponse.json().invite;
    assert.equal(invite.communityId, community.id);
    assert.ok(Date.parse(invite.expiresAt) > Date.now());

    const joinResponse = await app.inject({
      method: 'POST',
      url: `/api/invites/${invite.code}/join`,
      headers: auth(member.token),
    });
    assert.equal(joinResponse.statusCode, 200, joinResponse.body);
    assert.equal(joinResponse.json().community.memberCount, 2);

    const channels = await app.inject({
      method: 'GET',
      url: `/api/communities/${community.id}/channels`,
      headers: auth(member.token),
    });
    assert.equal(channels.statusCode, 200);
    assert.equal(channels.json().channels.length, 2);

    const voice = await app.inject({
      method: 'POST',
      url: `/api/voice/${voiceChannel.id}/token`,
      headers: auth(member.token),
    });
    assert.equal(voice.statusCode, 503);
    assert.equal(voice.json().error, 'voice_not_configured');
    assert.ok(voice.json().requestId);
    assert.equal(voice.headers['x-request-id'], voice.json().requestId);

    const textVoice = await app.inject({
      method: 'POST',
      url: `/api/voice/${textResponse.json().channel.id}/token`,
      headers: auth(member.token),
    });
    assert.equal(textVoice.statusCode, 400);
    assert.equal(textVoice.json().error, 'not_voice_channel');

    const overview = await app.inject({
      method: 'GET',
      url: '/api/admin/overview',
      headers: auth(ownerToken),
    });
    assert.equal(overview.statusCode, 200, overview.body);
    assert.deepEqual(overview.json(), { users: 2, communities: 1, channels: 2, online: 0 });

    for (const attempt of [
      {
        method: 'POST' as const,
        url: '/api/communities',
        payload: { name: 'جمع کاربر عادی' },
      },
      {
        method: 'POST' as const,
        url: `/api/communities/${community.id}/channels`,
        payload: { name: 'کانال کاربر عادی', type: 'voice' },
      },
      {
        method: 'POST' as const,
        url: `/api/communities/${community.id}/invites`,
      },
      { method: 'GET' as const, url: '/api/admin/users' },
      {
        method: 'PATCH' as const,
        url: `/api/admin/users/${member.user.id}/role`,
        payload: { role: 'admin' },
      },
    ]) {
      const denied = await app.inject({ ...attempt, headers: auth(member.token) });
      assert.equal(denied.statusCode, 403, denied.body);
      // Channel/invite creation is now permission-based, so a member
      // without the grant gets permission_denied; the rest stay admin-only.
      assert.ok(['admin_required', 'permission_denied'].includes(denied.json().error), denied.body);
    }

    const users = await app.inject({
      method: 'GET',
      url: '/api/admin/users',
      headers: auth(ownerToken),
    });
    assert.equal(users.statusCode, 200, users.body);
    assert.deepEqual(
      users.json().users.map((item: any) => [item.username, item.role]),
      [
        ['owner', 'admin'],
        ['member', 'user'],
      ],
    );
    assert.ok(!users.body.includes('passwordHash'));

    const lastAdmin = await app.inject({
      method: 'PATCH',
      url: `/api/admin/users/${owner.user.id}/role`,
      headers: auth(ownerToken),
      payload: { role: 'user' },
    });
    assert.equal(lastAdmin.statusCode, 409, lastAdmin.body);
    assert.equal(lastAdmin.json().error, 'last_admin');

    const promoted = await app.inject({
      method: 'PATCH',
      url: `/api/admin/users/${member.user.id}/role`,
      headers: auth(ownerToken),
      payload: { role: 'admin' },
    });
    assert.equal(promoted.statusCode, 200, promoted.body);
    assert.equal(promoted.json().user.role, 'admin');

    const promotedChannel = await app.inject({
      method: 'POST',
      url: `/api/communities/${community.id}/channels`,
      headers: auth(member.token),
      payload: { name: 'کانال ادمین دوم', type: 'voice' },
    });
    assert.equal(promotedChannel.statusCode, 201, promotedChannel.body);

    const demoted = await app.inject({
      method: 'PATCH',
      url: `/api/admin/users/${member.user.id}/role`,
      headers: auth(ownerToken),
      payload: { role: 'user' },
    });
    assert.equal(demoted.statusCode, 200, demoted.body);
    assert.equal(demoted.json().user.role, 'user');
  } finally {
    await app.close();
  }

  const reopened = await buildApp({ config: baseConfig(databasePath) });
  try {
    const loginAfterRestart = await reopened.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'owner', password: 'correct-password' },
    });
    assert.equal(loginAfterRestart.statusCode, 200, 'SQLite data survives app restart');
  } finally {
    await reopened.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('websocket presence snapshot and ping/pong', async () => {
  const app = await buildApp({ config: baseConfig(':memory:') });
  try {
    const register = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'socketuser', displayName: 'Socket User', password: 'socket-password' },
    });
    const { token, user } = register.json();
    await app.listen({ host: '127.0.0.1', port: 0 });
    const address = app.server.address();
    assert.ok(address && typeof address === 'object');

    const socket = new WebSocket(`ws://127.0.0.1:${address.port}/ws?token=${encodeURIComponent(token)}`);
    const messages: any[] = [];
    socket.addEventListener('message', (event) => messages.push(JSON.parse(String(event.data))));
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener('open', () => resolve(), { once: true });
      socket.addEventListener('error', () => reject(new Error('websocket failed')), { once: true });
    });
    await waitFor(() => messages.some((message) => message.type === 'presence.snapshot'));
    const snapshot = messages.find((message) => message.type === 'presence.snapshot');
    assert.equal(snapshot.online, 1);
    assert.equal(snapshot.users[0].id, user.id);
    assert.equal(snapshot.users[0].role, 'admin');
    assert.equal(snapshot.users[0].createdAt, undefined);

    socket.send(JSON.stringify({ type: 'ping' }));
    await waitFor(() => messages.some((message) => message.type === 'pong'));
    assert.ok(Date.parse(messages.find((message) => message.type === 'pong').at));

    const secondRegister = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'socketuser2', displayName: 'Socket User 2', password: 'socket-password' },
    });
    const second = secondRegister.json();
    const secondSocket = new WebSocket(
      `ws://127.0.0.1:${address.port}/ws?token=${encodeURIComponent(second.token)}`,
    );
    await new Promise<void>((resolve, reject) => {
      secondSocket.addEventListener('open', () => resolve(), { once: true });
      secondSocket.addEventListener('error', () => reject(new Error('second websocket failed')), {
        once: true,
      });
    });
    await waitFor(() =>
      messages.some(
        (message) => message.type === 'presence.joined' && message.user.id === second.user.id,
      ),
    );
    secondSocket.close();
    await waitFor(() =>
      messages.some(
        (message) => message.type === 'presence.left' && message.user.id === second.user.id,
      ),
    );
    socket.close();
  } finally {
    await app.close();
  }
});

test('configured LiveKit boundary mints a short-lived signed room token', async () => {
  const secret = 'test-secret-that-must-not-leak';
  const app = await buildApp({
    config: {
      ...baseConfig(':memory:'),
      livekit: { url: 'ws://127.0.0.1:7880', apiKey: 'test-key', apiSecret: secret },
    },
  });
  try {
    const register = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'voiceuser', displayName: 'Voice User', password: 'voice-password' },
    });
    const { token, user } = register.json();
    const community = (
      await app.inject({
        method: 'POST',
        url: '/api/communities',
        headers: auth(token),
        payload: { name: 'Voice Community' },
      })
    ).json().community;
    const channel = (
      await app.inject({
        method: 'POST',
        url: `/api/communities/${community.id}/channels`,
        headers: auth(token),
        payload: { name: 'Voice', type: 'voice' },
      })
    ).json().channel;

    const response = await app.inject({
      method: 'POST',
      url: `/api/voice/${channel.id}/token`,
      headers: auth(token),
    });
    assert.equal(response.statusCode, 200, response.body);
    assert.ok(!response.body.includes(secret));
    const body = response.json();
    assert.equal(body.url, 'ws://127.0.0.1:7880');
    const [header, payload, signature] = body.token.split('.');
    const expected = createHmac('sha256', secret).update(`${header}.${payload}`).digest('base64url');
    assert.equal(signature, expected);
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    assert.equal(claims.iss, 'test-key');
    assert.equal(claims.sub, user.id);
    assert.equal(claims.video.room, body.room);
    assert.equal(claims.video.roomJoin, true);
    assert.equal(claims.video.canPublish, true);
    assert.equal(claims.video.canSubscribe, true);
    assert.ok(claims.exp - claims.nbf <= 600);
  } finally {
    await app.close();
  }
});

test('auth attempts are rate limited', async () => {
  const app = await buildApp({
    config: { ...baseConfig(':memory:'), authRateLimitMax: 3 },
  });
  try {
    await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'limited', displayName: 'Limited', password: 'limited-password' },
    });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { username: 'limited', password: 'wrong-password' },
      });
      assert.equal(response.statusCode, 401);
    }
    const limited = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'limited', password: 'wrong-password' },
    });
    assert.equal(limited.statusCode, 429);
    assert.equal(limited.json().error, 'rate_limited');
  } finally {
    await app.close();
  }
});

test('expired invites cannot be used', async () => {
  const repository = new SqliteRepository(':memory:');
  const app = await buildApp({ config: baseConfig(':memory:'), repository });
  try {
    const register = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'inviteowner', displayName: 'Invite Owner', password: 'invite-password' },
    });
    const { token } = register.json();
    const community = (
      await app.inject({
        method: 'POST',
        url: '/api/communities',
        headers: auth(token),
        payload: { name: 'Invite Community' },
      })
    ).json().community;
    await repository.createInvite({
      id: randomUUID(),
      communityId: community.id,
      codeHash: hashToken('EXPIREDCODE'),
      expiresAt: new Date(Date.now() - 1_000).toISOString(),
      createdAt: new Date(Date.now() - 2_000).toISOString(),
    });
    const response = await app.inject({
      method: 'POST',
      url: '/api/invites/EXPIREDCODE/join',
      headers: { ...auth(token), 'content-type': 'application/json' },
    });
    assert.equal(response.statusCode, 410);
    assert.equal(response.json().error, 'invite_expired');
  } finally {
    await app.close();
  }
});

async function waitFor(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 3_000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for websocket message');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test('api serves the web panel with SPA fallback and keeps JSON 404 for api routes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sohbat-web-'));
  const webDist = join(dir, 'dist');
  await mkdir(join(webDist, 'assets'), { recursive: true });
  await writeFile(join(webDist, 'index.html'), '<h1>SohBat panel</h1>');
  await writeFile(join(webDist, 'assets', 'app.js'), 'console.log(1)');
  const app = await buildApp({
    config: { ...baseConfig(join(dir, 'test.sqlite')), webDistPath: webDist },
  });
  try {
    const root = await app.inject({ method: 'GET', url: '/' });
    assert.equal(root.statusCode, 200);
    assert.match(root.body, /SohBat panel/);
    const spa = await app.inject({ method: 'GET', url: '/some/panel/route' });
    assert.equal(spa.statusCode, 200);
    assert.match(spa.body, /SohBat panel/);
    const asset = await app.inject({ method: 'GET', url: '/assets/app.js' });
    assert.equal(asset.statusCode, 200);
    assert.match(asset.headers['content-type'] as string, /javascript/);
    const traversal = await app.inject({ method: 'GET', url: '/../secret.txt' });
    assert.equal(traversal.statusCode, 200);
    assert.match(traversal.body, /SohBat panel/);
    const api404 = await app.inject({ method: 'GET', url: '/api/nope' });
    assert.equal(api404.statusCode, 404);
    assert.equal(api404.json().error, 'not_found');
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
