import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CLIENT_LOG_MAX,
  addClientLog,
  clearClientLogs,
  clientLogsJson,
  readClientLogs,
  sanitizeLogValue,
} from './clientLog.ts';

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  };
}

test('client log is bounded and sanitizes secrets', () => {
  const storage = memoryStorage();
  for (let index = 0; index < CLIENT_LOG_MAX + 5; index += 1) {
    addClientLog('error', 'api.failed', `Bearer abc.def.ghi token=secret-${index}`, {
      requestId: `req-${index}`,
      context: { password: 'hunter2', inviteCode: 'ABC123', route: '/api/invites/ABC123/join' },
      storage,
    });
  }
  const logs = readClientLogs(storage);
  assert.equal(logs.length, CLIENT_LOG_MAX);
  assert.equal(logs[0].requestId, 'req-5');
  const json = clientLogsJson(storage);
  assert.doesNotMatch(json, /hunter2|ABC123|secret-/);
  assert.match(json, /REDACTED/);
  clearClientLogs(storage);
  assert.deepEqual(readClientLogs(storage), []);
});

test('sanitizeLogValue redacts nested sensitive keys and JWTs', () => {
  const value = sanitizeLogValue({
    nested: { authorization: 'Bearer x', note: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature' },
  }) as { nested: { authorization: string; note: string } };
  assert.equal(value.nested.authorization, '[REDACTED]');
  assert.equal(value.nested.note, '[REDACTED_JWT]');
});
