import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canDeleteMessage, clampCropOffset, effectivePermissions, formatCallDuration,
  mergeMessages, micCaptureOptions, micPublishDtx, validateMessageBody,
} from './features.ts';
import type { ChatMessage } from '../types.ts';

const msg = (seq: number, body = 'سلام'): ChatMessage => ({
  id: `m${seq}`, seq, channelId: 'c1', communityId: 'g1',
  author: { id: 'u1', username: 'a', displayName: 'الف', hasAvatar: false, avatarVersion: 0 },
  body, createdAt: '2026-01-01T00:00:00Z', editedAt: null,
});

test('admin always has all permissions, member defaults are safe', () => {
  assert.equal(effectivePermissions({ role: 'admin' }, undefined).manageChannels, true);
  const member = effectivePermissions({ role: 'user' }, undefined);
  assert.equal(member.sendMessages, true);
  assert.equal(member.manageChannels, false);
  assert.equal(effectivePermissions({ role: 'user' }, { ...member, sendMessages: false }).sendMessages, false);
});

test('message delete rights', () => {
  const perms = effectivePermissions({ role: 'user' }, undefined);
  assert.equal(canDeleteMessage({ id: 'u1', role: 'user' }, msg(1), perms), true);
  assert.equal(canDeleteMessage({ id: 'u2', role: 'user' }, msg(1), perms), false);
  assert.equal(canDeleteMessage({ id: 'u2', role: 'user' }, msg(1), { ...perms, deleteOthersMessages: true }), true);
  assert.equal(canDeleteMessage({ id: 'u2', role: 'admin' }, msg(1), perms), true);
});

test('merge dedupes, edits replace, order by seq, cap applies', () => {
  const merged = mergeMessages([msg(2), msg(1)], [msg(2, 'ویرایش'), msg(3)]);
  assert.deepEqual(merged.map((m) => m.seq), [1, 2, 3]);
  assert.equal(merged[1].body, 'ویرایش');
  assert.equal(mergeMessages([msg(1), msg(2), msg(3)], [], 2).length, 2);
});

test('message validation', () => {
  assert.ok(validateMessageBody('   '));
  assert.ok(validateMessageBody('x'.repeat(2001)));
  assert.equal(validateMessageBody(' سلام '), null);
});

test('mic settings mapping', () => {
  assert.equal(micCaptureOptions({ noiseCancellation: true, sensitivity: 'high' }).noiseSuppression, true);
  assert.equal(micCaptureOptions({ noiseCancellation: false, sensitivity: 'high' }).noiseSuppression, false);
  assert.equal(micCaptureOptions({ noiseCancellation: true, sensitivity: 'low' }).autoGainControl, false);
  assert.equal(micCaptureOptions({ noiseCancellation: true, sensitivity: 'high' }).echoCancellation, true);
  assert.equal(micPublishDtx({ noiseCancellation: true, sensitivity: 'high' }), false);
  assert.equal(micPublishDtx({ noiseCancellation: true, sensitivity: 'medium' }), true);
});

test('call duration format', () => {
  assert.equal(formatCallDuration(0), '۰۰:۰۰');
  assert.equal(formatCallDuration(65_000), '۰۱:۰۵');
  assert.equal(formatCallDuration(3_723_000), '۱:۰۲:۰۳');
  assert.equal(formatCallDuration(-5), '۰۰:۰۰');
});

test('crop offset never leaves empty frame', () => {
  assert.deepEqual(clampCropOffset(280, 1000, 500, 1, 100, -9999), { x: 0, y: 0 });
  const p = clampCropOffset(280, 500, 1000, 1, -9999, 100);
  assert.equal(p.x, 0);
  assert.ok(p.y <= 0 && p.y >= -280);
});
