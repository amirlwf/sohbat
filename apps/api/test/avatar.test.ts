import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';
import { AVATAR_MAX_BYTES, buildApp, detectAvatarType } from '../src/app.ts';
import type { AppConfig } from '../src/config.ts';
import { SqliteRepository } from '../src/repository.ts';

const baseConfig = (databasePath: string): AppConfig => ({
  databasePath,
  authRateLimitMax: 20,
  authRateLimitWindowMs: 60_000,
});

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

// Minimal byte strings that satisfy each format's magic/trailer checks.
const jpeg = (fill = 0x11, size = 64): Buffer => {
  const data = Buffer.alloc(size, fill);
  data[0] = 0xff; data[1] = 0xd8; data[2] = 0xff; data[3] = 0xe0;
  data[size - 2] = 0xff; data[size - 1] = 0xd9;
  return data;
};
const png = (): Buffer => {
  const data = Buffer.alloc(64, 0x22);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(data, 0);
  Buffer.from('IEND', 'ascii').copy(data, 64 - 8);
  return data;
};
const webp = (): Buffer => {
  const data = Buffer.alloc(64, 0x33);
  data.write('RIFF', 0, 'ascii');
  data.writeUInt32LE(64 - 8, 4);
  data.write('WEBP', 8, 'ascii');
  return data;
};

test('detectAvatarType trusts magic bytes, not headers', () => {
  assert.equal(detectAvatarType(jpeg()), 'image/jpeg');
  assert.equal(detectAvatarType(png()), 'image/png');
  assert.equal(detectAvatarType(webp()), 'image/webp');
  assert.equal(detectAvatarType(Buffer.from('GIF89a not allowed here')), undefined);
  assert.equal(detectAvatarType(Buffer.from('<svg onload=alert(1)></svg>')), undefined);
  assert.equal(detectAvatarType(jpeg().subarray(0, 20)), undefined, 'truncated jpeg rejected');
  const badWebp = webp();
  badWebp.writeUInt32LE(999, 4);
  assert.equal(detectAvatarType(badWebp), undefined, 'webp size mismatch rejected');
  assert.equal(detectAvatarType(Buffer.alloc(0)), undefined);
});

test('avatar upload, fetch with ETag, replace, delete and access rules', async () => {
  const app = await buildApp({ config: baseConfig(':memory:') });
  try {
    const register = async (username: string) =>
      (
        await app.inject({
          method: 'POST',
          url: '/api/auth/register',
          payload: { username, displayName: username, password: 'avatar-password' },
        })
      ).json();
    const owner = await register('avatarowner');
    const other = await register('avatarother');
    assert.equal(owner.user.hasAvatar, false);
    assert.equal(owner.user.avatarVersion, 0);

    // Unauthenticated upload/delete/fetch are refused.
    for (const attempt of [
      { method: 'PUT' as const, url: '/api/me/avatar', headers: { 'content-type': 'image/jpeg' }, payload: jpeg() },
      { method: 'DELETE' as const, url: '/api/me/avatar' },
      { method: 'GET' as const, url: `/api/users/${owner.user.id}/avatar` },
    ]) {
      const denied = await app.inject(attempt);
      assert.equal(denied.statusCode, 401, denied.body);
    }

    // No avatar yet.
    const missing = await app.inject({
      method: 'GET',
      url: `/api/users/${owner.user.id}/avatar`,
      headers: auth(other.token),
    });
    assert.equal(missing.statusCode, 404);
    assert.equal(missing.json().error, 'avatar_not_found');

    // Invalid bytes and header/magic mismatch are rejected.
    const invalid = await app.inject({
      method: 'PUT',
      url: '/api/me/avatar',
      headers: { ...auth(owner.token), 'content-type': 'image/jpeg' },
      payload: Buffer.from('this is not an image at all........'),
    });
    assert.equal(invalid.statusCode, 400);
    assert.equal(invalid.json().error, 'invalid_avatar');

    const mismatch = await app.inject({
      method: 'PUT',
      url: '/api/me/avatar',
      headers: { ...auth(owner.token), 'content-type': 'image/png' },
      payload: jpeg(),
    });
    assert.equal(mismatch.statusCode, 400);
    assert.equal(mismatch.json().error, 'invalid_avatar');

    // Oversized body is rejected by the hard cap.
    const oversized = await app.inject({
      method: 'PUT',
      url: '/api/me/avatar',
      headers: { ...auth(owner.token), 'content-type': 'image/jpeg' },
      payload: jpeg(0x44, AVATAR_MAX_BYTES + 1),
    });
    assert.equal(oversized.statusCode, 413, oversized.body);
    assert.equal(oversized.json().error, 'avatar_too_large');

    // Upload succeeds and is reflected everywhere a user is exposed.
    const uploaded = await app.inject({
      method: 'PUT',
      url: '/api/me/avatar',
      headers: { ...auth(owner.token), 'content-type': 'image/jpeg' },
      payload: jpeg(),
    });
    assert.equal(uploaded.statusCode, 200, uploaded.body);
    assert.equal(uploaded.json().user.hasAvatar, true);
    assert.equal(uploaded.json().user.avatarVersion, 1);
    assert.equal(uploaded.json().avatar.contentType, 'image/jpeg');
    assert.equal(uploaded.json().avatar.byteSize, 64);

    const me = await app.inject({ method: 'GET', url: '/api/me', headers: auth(owner.token) });
    assert.equal(me.json().user.hasAvatar, true);
    assert.equal(me.json().user.avatarVersion, 1);

    const users = await app.inject({
      method: 'GET',
      url: '/api/admin/users',
      headers: auth(owner.token),
    });
    const listed = users.json().users.find((item: any) => item.id === owner.user.id);
    assert.equal(listed.hasAvatar, true);
    assert.equal(listed.avatarVersion, 1);
    assert.ok(!users.body.includes('passwordHash'));

    // Another logged-in user can fetch it; ETag revalidation returns 304.
    const fetched = await app.inject({
      method: 'GET',
      url: `/api/users/${owner.user.id}/avatar?v=1`,
      headers: auth(other.token),
    });
    assert.equal(fetched.statusCode, 200);
    assert.equal(fetched.headers['content-type'], 'image/jpeg');
    assert.equal(fetched.headers['cache-control'], 'private, no-cache');
    assert.ok(fetched.headers.etag);
    assert.deepEqual(fetched.rawPayload, jpeg());

    const revalidated = await app.inject({
      method: 'GET',
      url: `/api/users/${owner.user.id}/avatar`,
      headers: { ...auth(other.token), 'if-none-match': fetched.headers.etag as string },
    });
    assert.equal(revalidated.statusCode, 304);
    assert.equal(revalidated.rawPayload.length, 0);

    // A user can only change their own avatar: uploading as `other`
    // must not touch the owner's picture.
    const otherUpload = await app.inject({
      method: 'PUT',
      url: '/api/me/avatar',
      headers: { ...auth(other.token), 'content-type': 'image/webp' },
      payload: webp(),
    });
    assert.equal(otherUpload.statusCode, 200, otherUpload.body);
    const ownerStill = await app.inject({
      method: 'GET',
      url: `/api/users/${owner.user.id}/avatar`,
      headers: auth(other.token),
    });
    assert.deepEqual(ownerStill.rawPayload, jpeg());

    // Replace bumps the version and changes the ETag.
    const replaced = await app.inject({
      method: 'PUT',
      url: '/api/me/avatar',
      headers: { ...auth(owner.token), 'content-type': 'image/png' },
      payload: png(),
    });
    assert.equal(replaced.statusCode, 200, replaced.body);
    assert.equal(replaced.json().user.avatarVersion, 2);
    const fetchedPng = await app.inject({
      method: 'GET',
      url: `/api/users/${owner.user.id}/avatar`,
      headers: auth(other.token),
    });
    assert.equal(fetchedPng.headers['content-type'], 'image/png');
    assert.notEqual(fetchedPng.headers.etag, fetched.headers.etag);

    // Delete removes it, bumps the version, and is idempotent.
    const deleted = await app.inject({
      method: 'DELETE',
      url: '/api/me/avatar',
      headers: auth(owner.token),
    });
    assert.equal(deleted.statusCode, 200, deleted.body);
    assert.equal(deleted.json().user.hasAvatar, false);
    assert.equal(deleted.json().user.avatarVersion, 3);

    const gone = await app.inject({
      method: 'GET',
      url: `/api/users/${owner.user.id}/avatar`,
      headers: auth(other.token),
    });
    assert.equal(gone.statusCode, 404);

    const deletedAgain = await app.inject({
      method: 'DELETE',
      url: '/api/me/avatar',
      headers: auth(owner.token),
    });
    assert.equal(deletedAgain.statusCode, 200);
    assert.equal(deletedAgain.json().user.avatarVersion, 3, 'no-op delete keeps version');

    // Unknown user id (including traversal-shaped ids) is a plain 404.
    for (const id of ['nope', '..%2F..%2Fetc%2Fpasswd']) {
      const unknown = await app.inject({
        method: 'GET',
        url: `/api/users/${id}/avatar`,
        headers: auth(other.token),
      });
      assert.equal(unknown.statusCode, 404, unknown.body);
    }
  } finally {
    await app.close();
  }
});

test('presence carries avatar state and broadcasts avatar changes', async () => {
  const app = await buildApp({ config: baseConfig(':memory:') });
  try {
    const register = (
      await app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: { username: 'presenceavatar', displayName: 'Presence', password: 'avatar-password' },
      })
    ).json();
    await app.listen({ host: '127.0.0.1', port: 0 });
    const address = app.server.address();
    assert.ok(address && typeof address === 'object');
    const socket = new WebSocket(
      `ws://127.0.0.1:${address.port}/ws?token=${encodeURIComponent(register.token)}`,
    );
    const messages: any[] = [];
    socket.addEventListener('message', (event) => messages.push(JSON.parse(String(event.data))));
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener('open', () => resolve(), { once: true });
      socket.addEventListener('error', () => reject(new Error('websocket failed')), { once: true });
    });
    const waitFor = async (predicate: () => boolean) => {
      const deadline = Date.now() + 3_000;
      while (!predicate()) {
        if (Date.now() > deadline) throw new Error('timed out waiting for presence event');
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    };
    await waitFor(() => messages.some((message) => message.type === 'presence.snapshot'));
    const snapshot = messages.find((message) => message.type === 'presence.snapshot');
    assert.equal(snapshot.users[0].hasAvatar, false);
    assert.equal(snapshot.users[0].avatarVersion, 0);

    await app.inject({
      method: 'PUT',
      url: '/api/me/avatar',
      headers: { ...auth(register.token), 'content-type': 'image/jpeg' },
      payload: jpeg(),
    });
    await waitFor(() =>
      messages.some(
        (message) =>
          message.type === 'presence.updated' &&
          message.user.id === register.user.id &&
          message.user.hasAvatar === true &&
          message.user.avatarVersion === 1,
      ),
    );
    socket.close();
  } finally {
    await app.close();
  }
});

test('avatar migration is additive on a pre-avatar database', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sohbat-avatar-migration-'));
  const databasePath = join(dir, 'old.sqlite');
  try {
    // Recreate the old schema (users without avatar_version, no avatars table).
    const old = new Database(databasePath);
    old.exec(`
      CREATE TABLE users (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL COLLATE NOCASE UNIQUE,
        display_name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('user', 'admin')),
        created_at TEXT NOT NULL
      );
      INSERT INTO users VALUES ('u1', 'legacy', 'Legacy', 'hash', 'admin', '2026-01-01T00:00:00.000Z');
    `);
    old.close();

    const repository = new SqliteRepository(databasePath);
    try {
      const legacy = await repository.findUserById('u1');
      assert.equal(legacy?.hasAvatar, false);
      assert.equal(legacy?.avatarVersion, 0);
      const updated = await repository.setAvatar({
        userId: 'u1',
        contentType: 'image/jpeg',
        data: jpeg(),
        etag: '"test"',
        updatedAt: new Date().toISOString(),
      });
      assert.equal(updated?.hasAvatar, true);
      assert.equal(updated?.avatarVersion, 1);
      assert.deepEqual((await repository.getAvatar('u1'))?.data, jpeg());
    } finally {
      await repository.close();
    }

    // Reopening an already-migrated database is a no-op.
    const reopened = new SqliteRepository(databasePath);
    try {
      assert.equal((await reopened.findUserById('u1'))?.avatarVersion, 1);
    } finally {
      await reopened.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
