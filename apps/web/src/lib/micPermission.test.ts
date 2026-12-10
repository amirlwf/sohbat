import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyMicError } from './micPermission.ts';

test('mic errors classify into permission states', () => {
  const denied = new Error('no'); denied.name = 'NotAllowedError';
  const missing = new Error('no'); missing.name = 'NotFoundError';
  assert.equal(classifyMicError(denied), 'denied');
  assert.equal(classifyMicError(missing), 'unsupported');
  assert.equal(classifyMicError(new Error('boom')), 'unknown');
});
