import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildApp } from '../src/app.ts';
import type { AppConfig } from '../src/config.ts';
import { SmartLogger, sanitizeValue } from '../src/logger.ts';
import { SqliteRepository, type Repository } from '../src/repository.ts';

const baseConfig = (): AppConfig => ({
  databasePath: ':memory:',
  authRateLimitMax: 20,
  authRateLimitWindowMs: 60_000,
});
const auth = (token: string) => ({ authorization: `Bearer ${token}` });

test('logger redacts sensitive keys and credential-like strings recursively', () => {
  const sanitized = sanitizeValue({
    password: 'plain-password',
    nested: {
      authorization: 'Bearer abc.def.ghi',
      inviteCode: 'INVITE123',
      safe: 'token=abc123 and /api/invites/SECRET99/join',
    },
    errorCode: 'voice_not_configured',
  }) as any;
  assert.equal(sanitized.password, '[REDACTED]');
  assert.equal(sanitized.nested.authorization, '[REDACTED]');
  assert.equal(sanitized.nested.inviteCode, '[REDACTED]');
  assert.ok(!JSON.stringify(sanitized).includes('abc123'));
  assert.ok(!JSON.stringify(sanitized).includes('SECRET99'));
  assert.equal(sanitized.errorCode, 'voice_not_configured');
});

test('logger rotates files and deduplicates recent error summaries', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sohbat-log-'));
  const filePath = join(dir, 'api.log');
  const logger = new SmartLogger({ filePath, maxBytes: 1_024, maxFiles: 2 });
  try {
    for (let index = 0; index < 12; index += 1) {
      logger.warn('voice.not_configured', 'request failed', {
        requestId: `request-${index}`,
        method: 'POST',
        route: '/api/voice/:channelId/token',
        status: 503,
        durationMs: 3,
        errorCode: 'voice_not_configured',
        context: { padding: 'x'.repeat(180), password: 'must-not-appear' },
      });
    }
    await logger.flush();
    const rotated = await stat(`${filePath}.1`);
    assert.ok(rotated.size > 0);
    const current = await readFile(filePath, 'utf8');
    assert.ok(!current.includes('must-not-appear'));
    for (const line of current.trim().split('\n')) {
      const entry = JSON.parse(line);
      assert.equal(entry.service, 'sohbat-api');
      assert.equal(entry.version, '0.1');
      assert.ok(entry.timestamp);
    }
    const summaries = logger.recentErrors(10);
    assert.equal(summaries.length, 1);
    assert.equal(summaries[0].count, 12);
    assert.ok(summaries[0].firstSeen <= summaries[0].lastSeen);
    assert.equal(summaries[0].lastRequestId, 'request-11');
  } finally {
    await logger.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('admin error summaries are sanitized, deduplicated and admin-only', async () => {
  const lines: string[] = [];
  const smartLogger = new SmartLogger({ sink: (line) => lines.push(line) });
  const app = await buildApp({ config: baseConfig(), smartLogger });
  try {
    const owner = (
      await app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: { username: 'logowner', displayName: 'Log Owner', password: 'owner-secret-password' },
      })
    ).json();
    const member = (
      await app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: { username: 'logmember', displayName: 'Log Member', password: 'member-secret-password' },
      })
    ).json();

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const badLogin = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { username: 'logowner', password: 'wrong-secret-password' },
      });
      assert.equal(badLogin.statusCode, 401);
      assert.ok(badLogin.json().requestId);
      assert.equal(badLogin.headers['x-request-id'], badLogin.json().requestId);
    }

    const community = (
      await app.inject({
        method: 'POST',
        url: '/api/communities',
        headers: auth(owner.token),
        payload: { name: 'Logging Community' },
      })
    ).json().community;
    const channel = (
      await app.inject({
        method: 'POST',
        url: `/api/communities/${community.id}/channels`,
        headers: auth(owner.token),
        payload: { name: 'Voice', type: 'voice' },
      })
    ).json().channel;
    const invite = (
      await app.inject({
        method: 'POST',
        url: `/api/communities/${community.id}/invites`,
        headers: auth(owner.token),
      })
    ).json().invite;

    const wrongInvite = await app.inject({
      method: 'POST',
      url: '/api/invites/WRONGSECRETCODE/join',
      headers: auth(member.token),
    });
    assert.equal(wrongInvite.statusCode, 404);

    const voice = await app.inject({
      method: 'POST',
      url: `/api/voice/${channel.id}/token`,
      headers: auth(owner.token),
    });
    assert.equal(voice.statusCode, 503);
    assert.equal(voice.json().error, 'voice_not_configured');

    const forbidden = await app.inject({
      method: 'GET',
      url: '/api/admin/errors',
      headers: auth(member.token),
    });
    assert.equal(forbidden.statusCode, 403);

    const invalidLimit = await app.inject({
      method: 'GET',
      url: '/api/admin/errors?limit=0',
      headers: auth(owner.token),
    });
    assert.equal(invalidLimit.statusCode, 400);

    const response = await app.inject({
      method: 'GET',
      url: '/api/admin/errors?limit=20',
      headers: auth(owner.token),
    });
    assert.equal(response.statusCode, 200, response.body);
    const errors = response.json().errors;
    const authFailure = errors.find((entry: any) => entry.event === 'auth.failed');
    assert.equal(authFailure.count, 2);
    assert.equal(authFailure.errorCode, 'invalid_credentials');
    assert.ok(errors.some((entry: any) => entry.event === 'voice.not_configured'));
    assert.ok(errors.some((entry: any) => entry.route === '/api/invites/:code/join'));

    const allLogs = lines.join('');
    for (const secret of [
      'owner-secret-password',
      'member-secret-password',
      'wrong-secret-password',
      owner.token,
      member.token,
      invite.code,
      'WRONGSECRETCODE',
    ]) {
      assert.ok(!allLogs.includes(secret), `log leaked ${secret}`);
      assert.ok(!response.body.includes(secret), `admin errors leaked ${secret}`);
    }
    const parsed = lines.map((line) => JSON.parse(line));
    assert.ok(parsed.some((entry) => entry.event === 'app.started'));
    assert.ok(
      parsed.every(
        (entry) => entry.timestamp && entry.level && entry.service === 'sohbat-api' && entry.version === '0.1',
      ),
    );
  } finally {
    await app.close();
  }
});

test('unhandled route errors return requestId and appear in admin summaries', async () => {
  const lines: string[] = [];
  const smartLogger = new SmartLogger({ sink: (line) => lines.push(line) });
  const repository = new SqliteRepository(':memory:');
  const failingRepository = new Proxy(repository, {
    get(target, property) {
      if (property === 'counts') {
        return async () => {
          throw new Error('database exploded with Bearer should-not-leak');
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  }) as Repository;
  const app = await buildApp({ config: baseConfig(), repository: failingRepository, smartLogger });
  try {
    const owner = (
      await app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: { username: 'errorowner', displayName: 'Error Owner', password: 'error-password' },
      })
    ).json();
    const response = await app.inject({
      method: 'GET',
      url: '/api/admin/overview',
      headers: auth(owner.token),
    });
    assert.equal(response.statusCode, 500);
    assert.equal(response.json().error, 'internal_error');
    assert.ok(response.json().requestId);

    const errors = (
      await app.inject({
        method: 'GET',
        url: '/api/admin/errors',
        headers: auth(owner.token),
      })
    ).json().errors;
    const unhandled = errors.find((entry: any) => entry.event === 'request.unhandled_error');
    assert.equal(unhandled.errorCode, 'internal_error');
    assert.equal(unhandled.lastRequestId, response.json().requestId);
    assert.ok(!lines.join('').includes('should-not-leak'));
  } finally {
    await app.close();
  }
});
