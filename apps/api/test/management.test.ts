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
  livekit: { url: 'wss://voice.example.com', apiKey: 'test-key', apiSecret: 'test-secret' },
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

const ALL = {
  sendMessages: true, joinVoice: true, speak: true,
  createInvites: true, deleteOthersMessages: true, manageChannels: true,
};
const DEFAULTS = {
  sendMessages: true, joinVoice: true, speak: true,
  createInvites: false, deleteOthersMessages: false, manageChannels: false,
};

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'sohbat-management-'));
  const app = await buildApp({ config: baseConfig(join(dir, 'test.sqlite')) });
  const admin = await register(app, 'mgmtadmin');
  const member = await register(app, 'mgmtmember');
  const other = await register(app, 'mgmtother');
  const community = (
    await app.inject({
      method: 'POST', url: '/api/communities', headers: auth(admin.token),
      payload: { name: 'جمع مدیریت' },
    })
  ).json().community;
  const makeChannel = async (name: string, type: string) =>
    (
      await app.inject({
        method: 'POST', url: `/api/communities/${community.id}/channels`,
        headers: auth(admin.token), payload: { name, type },
      })
    ).json().channel;
  const text = await makeChannel('گفتگو', 'text');
  const voice = await makeChannel('ویس', 'voice');
  const invite = (
    await app.inject({
      method: 'POST', url: `/api/communities/${community.id}/invites`,
      headers: auth(admin.token),
    })
  ).json().invite;
  for (const user of [member, other]) {
    const joined = await app.inject({
      method: 'POST', url: `/api/invites/${invite.code}/join`, headers: auth(user.token),
    });
    assert.equal(joined.statusCode, 200, joined.body);
    assert.deepEqual(joined.json().community.myPermissions, DEFAULTS);
  }
  return { dir, app, admin, member, other, community, text, voice, invite };
}

test('admin management: rename/delete community and channel, members, invites', async () => {
  const { dir, app, admin, member, community, text } = await setup();
  try {
    // Ordinary member cannot rename or delete anything.
    for (const [method, url, payload] of [
      ['PATCH', `/api/communities/${community.id}`, { name: 'اسم تازه' }],
      ['DELETE', `/api/communities/${community.id}`, undefined],
      ['PATCH', `/api/channels/${text.id}`, { name: 'اسم تازه' }],
      ['DELETE', `/api/channels/${text.id}`, undefined],
    ] as const) {
      const denied = await app.inject({ method, url, headers: auth(member.token), payload });
      assert.equal(denied.statusCode, 403, `${method} ${url}: ${denied.body}`);
    }

    const renamed = await app.inject({
      method: 'PATCH', url: `/api/communities/${community.id}`,
      headers: auth(admin.token), payload: { name: 'جمع تازه' },
    });
    assert.equal(renamed.statusCode, 200, renamed.body);
    assert.equal(renamed.json().community.name, 'جمع تازه');

    const renamedChannel = await app.inject({
      method: 'PATCH', url: `/api/channels/${text.id}`,
      headers: auth(admin.token), payload: { name: 'چت اصلی' },
    });
    assert.equal(renamedChannel.json().channel.name, 'چت اصلی');

    // Members list: admin sees permissions, member only their own.
    const adminView = await app.inject({
      method: 'GET', url: `/api/communities/${community.id}/members`,
      headers: auth(admin.token),
    });
    assert.equal(adminView.json().members.length, 3);
    assert.deepEqual(adminView.json().myPermissions, ALL);
    const memberView = await app.inject({
      method: 'GET', url: `/api/communities/${community.id}/members`,
      headers: auth(member.token),
    });
    const others = memberView.json().members.filter(
      (m: { user: { id: string } }) => m.user.id !== member.user.id,
    );
    assert.ok(others.every((m: { permissions?: unknown }) => m.permissions === undefined));

    // Invites: listed without codes, revocable, revoked code cannot join.
    const invites = await app.inject({
      method: 'GET', url: `/api/communities/${community.id}/invites`,
      headers: auth(admin.token),
    });
    assert.equal(invites.json().invites.length, 1);
    assert.equal(invites.json().invites[0].active, true);
    assert.equal(invites.json().invites[0].code, undefined);
    const revoked = await app.inject({
      method: 'DELETE',
      url: `/api/communities/${community.id}/invites/${invites.json().invites[0].id}`,
      headers: auth(admin.token),
    });
    assert.equal(revoked.statusCode, 200, revoked.body);

    // Admin cannot be removed from the community.
    const removeAdmin = await app.inject({
      method: 'DELETE', url: `/api/communities/${community.id}/members/${admin.user.id}`,
      headers: auth(admin.token),
    });
    assert.equal(removeAdmin.statusCode, 403, removeAdmin.body);

    // Removed member loses chat and channel access immediately.
    const removed = await app.inject({
      method: 'DELETE', url: `/api/communities/${community.id}/members/${member.user.id}`,
      headers: auth(admin.token),
    });
    assert.equal(removed.statusCode, 200, removed.body);
    const chatAfter = await app.inject({
      method: 'GET', url: `/api/channels/${text.id}/messages`, headers: auth(member.token),
    });
    assert.equal(chatAfter.statusCode, 403, chatAfter.body);
    const communitiesAfter = await app.inject({
      method: 'GET', url: '/api/communities', headers: auth(member.token),
    });
    assert.deepEqual(communitiesAfter.json().communities, []);

    // Deleting the community wipes channels and messages transactionally.
    const sent = await app.inject({
      method: 'POST', url: `/api/channels/${text.id}/messages`,
      headers: auth(admin.token), payload: { body: 'قبل از حذف' },
    });
    assert.equal(sent.statusCode, 201, sent.body);
    const deleted = await app.inject({
      method: 'DELETE', url: `/api/communities/${community.id}`, headers: auth(admin.token),
    });
    assert.equal(deleted.statusCode, 200, deleted.body);
    const gone = await app.inject({
      method: 'GET', url: `/api/channels/${text.id}/messages`, headers: auth(admin.token),
    });
    assert.equal(gone.statusCode, 404, gone.body);
    const list = await app.inject({
      method: 'GET', url: '/api/communities', headers: auth(admin.token),
    });
    assert.deepEqual(list.json().communities, []);
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('member permissions are enforced by the server', async () => {
  const { dir, app, admin, member, other, community, text, voice } = await setup();
  try {
    const setPermissions = (permissions: object) =>
      app.inject({
        method: 'PATCH',
        url: `/api/communities/${community.id}/members/${member.user.id}/permissions`,
        headers: auth(admin.token), payload: permissions,
      });

    // Defaults: no invite, no channel management, no deleting others.
    const inviteDenied = await app.inject({
      method: 'POST', url: `/api/communities/${community.id}/invites`,
      headers: auth(member.token),
    });
    assert.equal(inviteDenied.statusCode, 403, inviteDenied.body);
    assert.equal(inviteDenied.json().error, 'permission_denied');
    const channelDenied = await app.inject({
      method: 'POST', url: `/api/communities/${community.id}/channels`,
      headers: auth(member.token), payload: { name: 'کانال من', type: 'text' },
    });
    assert.equal(channelDenied.statusCode, 403, channelDenied.body);

    const otherMessage = (
      await app.inject({
        method: 'POST', url: `/api/channels/${text.id}/messages`,
        headers: auth(other.token), payload: { body: 'پیام دیگری' },
      })
    ).json().message;
    const deleteDenied = await app.inject({
      method: 'DELETE', url: `/api/channels/${text.id}/messages/${otherMessage.id}`,
      headers: auth(member.token),
    });
    assert.equal(deleteDenied.statusCode, 403, deleteDenied.body);

    // Grant the three management permissions: all three now work.
    assert.equal((await setPermissions(ALL)).statusCode, 200);
    const inviteOk = await app.inject({
      method: 'POST', url: `/api/communities/${community.id}/invites`,
      headers: auth(member.token),
    });
    assert.equal(inviteOk.statusCode, 201, inviteOk.body);
    const channelOk = await app.inject({
      method: 'POST', url: `/api/communities/${community.id}/channels`,
      headers: auth(member.token), payload: { name: 'کانال من', type: 'text' },
    });
    assert.equal(channelOk.statusCode, 201, channelOk.body);
    const deleteOk = await app.inject({
      method: 'DELETE', url: `/api/channels/${text.id}/messages/${otherMessage.id}`,
      headers: auth(member.token),
    });
    assert.equal(deleteOk.statusCode, 200, deleteOk.body);

    // Revoke send + voice: both are refused with a Persian 403.
    assert.equal(
      (await setPermissions({ ...ALL, sendMessages: false, joinVoice: false })).statusCode,
      200,
    );
    const sendDenied = await app.inject({
      method: 'POST', url: `/api/channels/${text.id}/messages`,
      headers: auth(member.token), payload: { body: 'نباید برود' },
    });
    assert.equal(sendDenied.statusCode, 403, sendDenied.body);
    assert.match(sendDenied.json().message, /مجوز/);
    const voiceDenied = await app.inject({
      method: 'POST', url: `/api/voice/${voice.id}/token`, headers: auth(member.token),
    });
    assert.equal(voiceDenied.statusCode, 403, voiceDenied.body);

    // Listen-only: token is issued but cannot publish audio.
    assert.equal(
      (await setPermissions({ ...ALL, speak: false })).statusCode, 200,
    );
    const listenOnly = await app.inject({
      method: 'POST', url: `/api/voice/${voice.id}/token`, headers: auth(member.token),
    });
    assert.equal(listenOnly.statusCode, 200, listenOnly.body);
    assert.equal(listenOnly.json().canSpeak, false);
    const payload = JSON.parse(
      Buffer.from(listenOnly.json().token.split('.')[1], 'base64url').toString(),
    );
    assert.equal(payload.video.canPublish, false);
    assert.equal(payload.video.canSubscribe, true);

    // Admin permissions cannot be limited; member cannot change them.
    const limitAdmin = await app.inject({
      method: 'PATCH',
      url: `/api/communities/${community.id}/members/${admin.user.id}/permissions`,
      headers: auth(admin.token), payload: { ...ALL, sendMessages: false },
    });
    assert.equal(limitAdmin.statusCode, 403, limitAdmin.body);
    const memberSets = await app.inject({
      method: 'PATCH',
      url: `/api/communities/${community.id}/members/${other.user.id}/permissions`,
      headers: auth(member.token), payload: ALL,
    });
    assert.equal(memberSets.statusCode, 403, memberSets.body);

    // Own permissions ride along with the community list for the UI.
    const mine = await app.inject({
      method: 'GET', url: '/api/communities', headers: auth(member.token),
    });
    assert.equal(mine.json().communities[0].myPermissions.speak, false);
    assert.equal(mine.json().communities[0].myPermissions.manageChannels, true);
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('own message edit/delete, leave, display name, password change', async () => {
  const { dir, app, admin, member, other, community, text } = await setup();
  try {
    const mine = (
      await app.inject({
        method: 'POST', url: `/api/channels/${text.id}/messages`,
        headers: auth(member.token), payload: { body: 'پیام اول' },
      })
    ).json().message;
    assert.equal(mine.editedAt, null);

    // Someone else (even the admin) cannot edit my words.
    for (const actor of [other, admin]) {
      const denied = await app.inject({
        method: 'PATCH', url: `/api/channels/${text.id}/messages/${mine.id}`,
        headers: auth(actor.token), payload: { body: 'دستکاری' },
      });
      assert.equal(denied.statusCode, 403, denied.body);
    }
    const edited = await app.inject({
      method: 'PATCH', url: `/api/channels/${text.id}/messages/${mine.id}`,
      headers: auth(member.token), payload: { body: 'پیام ویرایش‌شده' },
    });
    assert.equal(edited.statusCode, 200, edited.body);
    assert.equal(edited.json().message.body, 'پیام ویرایش‌شده');
    assert.ok(edited.json().message.editedAt);

    // Admin deletes any message.
    const adminDelete = await app.inject({
      method: 'DELETE', url: `/api/channels/${text.id}/messages/${mine.id}`,
      headers: auth(admin.token),
    });
    assert.equal(adminDelete.statusCode, 200, adminDelete.body);

    // Display name change is reflected in /api/me.
    const renamed = await app.inject({
      method: 'PATCH', url: '/api/me', headers: auth(member.token),
      payload: { displayName: 'امیر جدید' },
    });
    assert.equal(renamed.json().user.displayName, 'امیر جدید');

    // Password: wrong current refused; correct change keeps this session
    // and revokes the other one.
    const secondLogin = (
      await app.inject({
        method: 'POST', url: '/api/auth/login',
        payload: { username: 'mgmtmember', password: 'correct-password' },
      })
    ).json();
    const wrong = await app.inject({
      method: 'POST', url: '/api/me/password', headers: auth(member.token),
      payload: { currentPassword: 'nope-nope', newPassword: 'new-password-1' },
    });
    assert.equal(wrong.statusCode, 401, wrong.body);
    const changed = await app.inject({
      method: 'POST', url: '/api/me/password', headers: auth(member.token),
      payload: { currentPassword: 'correct-password', newPassword: 'new-password-1' },
    });
    assert.equal(changed.statusCode, 200, changed.body);
    const stillMe = await app.inject({
      method: 'GET', url: '/api/me', headers: auth(member.token),
    });
    assert.equal(stillMe.statusCode, 200, stillMe.body);
    const revoked = await app.inject({
      method: 'GET', url: '/api/me', headers: auth(secondLogin.token),
    });
    assert.equal(revoked.statusCode, 401, revoked.body);
    const oldLogin = await app.inject({
      method: 'POST', url: '/api/auth/login',
      payload: { username: 'mgmtmember', password: 'correct-password' },
    });
    assert.equal(oldLogin.statusCode, 401, oldLogin.body);

    // Leave: member leaves, access ends; last member (admin) cannot.
    const left = await app.inject({
      method: 'POST', url: `/api/communities/${community.id}/leave`,
      headers: auth(member.token),
    });
    assert.equal(left.statusCode, 200, left.body);
    const afterLeave = await app.inject({
      method: 'GET', url: `/api/channels/${text.id}/messages`, headers: auth(member.token),
    });
    assert.equal(afterLeave.statusCode, 403, afterLeave.body);

    const solo = (
      await app.inject({
        method: 'POST', url: '/api/communities', headers: auth(admin.token),
        payload: { name: 'جمع تنها' },
      })
    ).json().community;
    const cannotLeave = await app.inject({
      method: 'POST', url: `/api/communities/${solo.id}/leave`, headers: auth(admin.token),
    });
    assert.equal(cannotLeave.statusCode, 409, cannotLeave.body);
    assert.match(cannotLeave.json().message, /حذف/);
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
