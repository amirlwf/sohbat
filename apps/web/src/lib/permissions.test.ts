import assert from 'node:assert/strict';
import test from 'node:test';
import { canManageServer } from './permissions.ts';

test('only admins can manage communities, channels and invites', () => {
  assert.equal(canManageServer({ role: 'admin' }), true);
  assert.equal(canManageServer({ role: 'user' }), false);
  assert.equal(canManageServer(null), false);
  assert.equal(canManageServer(undefined), false);
});
