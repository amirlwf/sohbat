import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildApp } from '../src/app.ts';
import type { AppConfig } from '../src/config.ts';

const baseConfig = (databasePath: string): AppConfig => ({
  databasePath,
  authRateLimitMax: 50,
  authRateLimitWindowMs: 60_000,
});

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

async function register(app: Awaited<ReturnType<typeof buildApp>>, username: string) {
  const response = await app.inject({
    method: 'POST',
    url: '/api/auth/register',
    payload: { username, displayName: username, password: 'correct-password' },
  });
  assert.equal(response.statusCode, 201, response.body);
  return response.json() as { token: string; user: { id: string; role: string } };
}

test('text channel chat: send, read, pagination, access control', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sohbat-messages-'));
  const app = await buildApp({ config: baseConfig(join(dir, 'test.sqlite')) });
  try {
    const admin = await register(app, 'chatadmin');
    const member = await register(app, 'chatmember');
    const outsider = await register(app, 'chatoutsider');

    const community = (
      await app.inject({
        method: 'POST',
        url: '/api/communities',
        headers: auth(admin.token),
        payload: { name: 'جمع چت' },
      })
    ).json().community;
    const textChannel = (
      await app.inject({
        method: 'POST',
        url: `/api/communities/${community.id}/channels`,
        headers: auth(admin.token),
        payload: { name: 'گفتگو', type: 'text' },
      })
    ).json().channel;
    const voiceChannel = (
      await app.inject({
        method: 'POST',
        url: `/api/communities/${community.id}/channels`,
        headers: auth(admin.token),
        payload: { name: 'ویس', type: 'voice' },
      })
    ).json().channel;
    const invite = (
      await app.inject({
        method: 'POST',
        url: `/api/communities/${community.id}/invites`,
        headers: auth(admin.token),
      })
    ).json().invite;
    const join = await app.inject({
      method: 'POST',
      url: `/api/invites/${invite.code}/join`,
      headers: auth(member.token),
    });
    assert.equal(join.statusCode, 200, join.body);

    const url = `/api/channels/${textChannel.id}/messages`;

    // Empty channel reads as an empty list for a member.
    const empty = await app.inject({ method: 'GET', url, headers: auth(member.token) });
    assert.equal(empty.statusCode, 200, empty.body);
    assert.deepEqual(empty.json().messages, []);

    // Member sends; the response carries author identity and a seq cursor.
    const sent = await app.inject({
      method: 'POST',
      url,
      headers: auth(member.token),
      payload: { body: '  سلام رفیق‌ها  ' },
    });
    assert.equal(sent.statusCode, 201, sent.body);
    const first = sent.json().message;
    assert.equal(first.body, 'سلام رفیق‌ها', 'body is trimmed');
    assert.equal(first.author.id, member.user.id);
    assert.equal(first.channelId, textChannel.id);
    assert.equal(first.communityId, community.id);
    assert.ok(Number.isInteger(first.seq) && first.seq >= 1);

    const second = (
      await app.inject({
        method: 'POST',
        url,
        headers: auth(admin.token),
        payload: { body: 'سلام! آماده بازی؟' },
      })
    ).json().message;
    assert.ok(second.seq > first.seq, 'seq grows monotonically');

    // Latest page is chronological.
    const latest = await app.inject({ method: 'GET', url, headers: auth(member.token) });
    assert.deepEqual(
      latest.json().messages.map((m: { id: string }) => m.id),
      [first.id, second.id],
    );

    // Polling cursor: only messages after the known seq.
    const polled = await app.inject({
      method: 'GET',
      url: `${url}?after=${first.seq}`,
      headers: auth(member.token),
    });
    assert.deepEqual(
      polled.json().messages.map((m: { id: string }) => m.id),
      [second.id],
    );

    // Older page cursor.
    const older = await app.inject({
      method: 'GET',
      url: `${url}?before=${second.seq}&limit=1`,
      headers: auth(member.token),
    });
    assert.deepEqual(
      older.json().messages.map((m: { id: string }) => m.id),
      [first.id],
    );

    // Non-member can neither read nor write.
    const outsiderRead = await app.inject({ method: 'GET', url, headers: auth(outsider.token) });
    assert.equal(outsiderRead.statusCode, 403, outsiderRead.body);
    const outsiderWrite = await app.inject({
      method: 'POST',
      url,
      headers: auth(outsider.token),
      payload: { body: 'من عضو نیستم' },
    });
    assert.equal(outsiderWrite.statusCode, 403, outsiderWrite.body);

    // Unauthenticated is rejected.
    const anon = await app.inject({ method: 'GET', url });
    assert.equal(anon.statusCode, 401);

    // Voice channel is the wrong place for chat.
    const voiceRead = await app.inject({
      method: 'GET',
      url: `/api/channels/${voiceChannel.id}/messages`,
      headers: auth(member.token),
    });
    assert.equal(voiceRead.statusCode, 400, voiceRead.body);
    assert.equal(voiceRead.json().error, 'not_text_channel');
    const voiceWrite = await app.inject({
      method: 'POST',
      url: `/api/channels/${voiceChannel.id}/messages`,
      headers: auth(member.token),
      payload: { body: 'اینجا ویس است' },
    });
    assert.equal(voiceWrite.statusCode, 400, voiceWrite.body);

    // Unknown channel.
    const missing = await app.inject({
      method: 'GET',
      url: '/api/channels/nope/messages',
      headers: auth(member.token),
    });
    assert.equal(missing.statusCode, 404);

    // Validation: empty, whitespace-only and oversized bodies.
    for (const body of ['', '   ', 'x'.repeat(2001)]) {
      const invalid = await app.inject({
        method: 'POST',
        url,
        headers: auth(member.token),
        payload: { body },
      });
      assert.equal(invalid.statusCode, 400, invalid.body);
    }
    const maxOk = await app.inject({
      method: 'POST',
      url,
      headers: auth(member.token),
      payload: { body: 'x'.repeat(2000) },
    });
    assert.equal(maxOk.statusCode, 201, maxOk.body);

    // Bad pagination parameters.
    for (const query of ['limit=0', 'limit=101', 'before=-1', 'after=abc', 'before=1&after=2']) {
      const invalid = await app.inject({
        method: 'GET',
        url: `${url}?${query}`,
        headers: auth(member.token),
      });
      assert.equal(invalid.statusCode, 400, `${query}: ${invalid.body}`);
    }
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('chat messages broadcast over websocket to community members only', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sohbat-messages-ws-'));
  const app = await buildApp({ config: baseConfig(join(dir, 'test.sqlite')) });
  const sockets: WebSocket[] = [];
  try {
    const admin = await register(app, 'wsadmin');
    const member = await register(app, 'wsmember');
    const outsider = await register(app, 'wsoutsider');
    const community = (
      await app.inject({
        method: 'POST',
        url: '/api/communities',
        headers: auth(admin.token),
        payload: { name: 'جمع وب‌سوکت' },
      })
    ).json().community;
    const textChannel = (
      await app.inject({
        method: 'POST',
        url: `/api/communities/${community.id}/channels`,
        headers: auth(admin.token),
        payload: { name: 'گفتگو', type: 'text' },
      })
    ).json().channel;
    const invite = (
      await app.inject({
        method: 'POST',
        url: `/api/communities/${community.id}/invites`,
        headers: auth(admin.token),
      })
    ).json().invite;
    await app.inject({
      method: 'POST',
      url: `/api/invites/${invite.code}/join`,
      headers: auth(member.token),
    });

    await app.listen({ port: 0, host: '127.0.0.1' });
    const address = app.server.address();
    assert.ok(address && typeof address === 'object');
    const connect = (token: string) =>
      new Promise<{ socket: WebSocket; events: Array<Record<string, unknown>> }>(
        (resolve, reject) => {
          const socket = new WebSocket(
            `ws://127.0.0.1:${address.port}/ws?token=${encodeURIComponent(token)}`,
          );
          sockets.push(socket);
          const events: Array<Record<string, unknown>> = [];
          socket.addEventListener('message', (event) => {
            events.push(JSON.parse(String(event.data)) as Record<string, unknown>);
          });
          socket.addEventListener('open', () => resolve({ socket, events }), { once: true });
          socket.addEventListener('error', () => reject(new Error('websocket failed')), {
            once: true,
          });
        },
      );
    const memberWs = await connect(member.token);
    const outsiderWs = await connect(outsider.token);

    const sent = await app.inject({
      method: 'POST',
      url: `/api/channels/${textChannel.id}/messages`,
      headers: auth(admin.token),
      payload: { body: 'پیام زنده' },
    });
    assert.equal(sent.statusCode, 201, sent.body);

    const deadline = Date.now() + 3000;
    while (
      !memberWs.events.some((event) => event.type === 'message.created') &&
      Date.now() < deadline
    ) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    const delivered = memberWs.events.find((event) => event.type === 'message.created') as
      | { message: { body: string } }
      | undefined;
    assert.equal(delivered?.message.body, 'پیام زنده');
    // Give a wrong broadcast a chance to arrive, then assert it never did.
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.ok(!outsiderWs.events.some((event) => event.type === 'message.created'));
  } finally {
    for (const socket of sockets) socket.close();
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('messages survive reopening the database (additive migration)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sohbat-messages-reopen-'));
  const databasePath = join(dir, 'test.sqlite');
  let channelId = '';
  let token = '';
  const first = await buildApp({ config: baseConfig(databasePath) });
  try {
    const admin = await register(first, 'reopenadmin');
    token = admin.token;
    const community = (
      await first.inject({
        method: 'POST',
        url: '/api/communities',
        headers: auth(token),
        payload: { name: 'جمع ماندگار' },
      })
    ).json().community;
    channelId = (
      await first.inject({
        method: 'POST',
        url: `/api/communities/${community.id}/channels`,
        headers: auth(token),
        payload: { name: 'گفتگو', type: 'text' },
      })
    ).json().channel.id;
    const sent = await first.inject({
      method: 'POST',
      url: `/api/channels/${channelId}/messages`,
      headers: auth(token),
      payload: { body: 'این پیام می‌ماند' },
    });
    assert.equal(sent.statusCode, 201, sent.body);
  } finally {
    await first.close();
  }
  const second = await buildApp({ config: baseConfig(databasePath) });
  try {
    const read = await second.inject({
      method: 'GET',
      url: `/api/channels/${channelId}/messages`,
      headers: auth(token),
    });
    assert.equal(read.statusCode, 200, read.body);
    assert.equal(read.json().messages[0]?.body, 'این پیام می‌ماند');
  } finally {
    await second.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('chat rate limit stops flooding', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sohbat-messages-rate-'));
  const app = await buildApp({ config: baseConfig(join(dir, 'test.sqlite')) });
  try {
    const admin = await register(app, 'rateadmin');
    const community = (
      await app.inject({
        method: 'POST',
        url: '/api/communities',
        headers: auth(admin.token),
        payload: { name: 'جمع نرخ' },
      })
    ).json().community;
    const textChannel = (
      await app.inject({
        method: 'POST',
        url: `/api/communities/${community.id}/channels`,
        headers: auth(admin.token),
        payload: { name: 'گفتگو', type: 'text' },
      })
    ).json().channel;
    const url = `/api/channels/${textChannel.id}/messages`;
    let limited = false;
    for (let i = 0; i < 35; i += 1) {
      const response = await app.inject({
        method: 'POST',
        url,
        headers: auth(admin.token),
        payload: { body: `پیام ${i}` },
      });
      if (response.statusCode === 429) {
        limited = true;
        break;
      }
      assert.equal(response.statusCode, 201, response.body);
    }
    assert.ok(limited, 'flooding is rate limited within 35 rapid messages');
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
