import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initials, parseInviteCode } from './invite.ts';

test('parseInviteCode accepts a bare code', () => {
  assert.equal(parseInviteCode('  abc123 '), 'abc123');
});

test('parseInviteCode extracts a code from a pasted link', () => {
  assert.equal(parseInviteCode('http://localhost:5173/invites/xyz-9'), 'xyz-9');
});

test('parseInviteCode returns empty for blank input', () => {
  assert.equal(parseInviteCode('   '), '');
});

test('initials uses first letters', () => {
  assert.equal(initials('امیر رضا'), 'ار');
  assert.equal(initials(''), '؟');
});
